import { CROP_DATABASE } from '@/lib/cropDatabase';
import { contextAreaUnit, fmtDisplayNum } from './deterministicChat';
import {
  areaUnitLabel,
  formatPerArea,
  type AreaUnit,
} from '@/lib/units';
import { DEFAULT_PRIORITIES } from '@/lib/fieldPresets';
import { mapLiveDecision } from '@/lib/liveDecision';
import {
  errorBodyFromThrown,
  sanitizeToolContext,
  toolMeta,
  validateToolCall,
  withToolTimeout,
  type ToolMeta,
} from './toolContracts';
import {
  fetchSimulationFromPython,
  fetchLiveDecisionFromPython,
  fetchWhatIfSimulationFromPython,
  fetchSmartIrrigationFromPython,
  fetchFieldIntelligenceFromPython,
  fetchCropRationaleFromPython
} from '@/lib/pythonBridgeClient';

export interface ToolInvocationResult {
  id?: string;
  name: string;
  labelAr: string;
  labelEn: string;
  status: 'success' | 'error' | 'not_available';
  input: any;
  output: any;
  summaryAr: string;
  summaryEn: string;
  /** Unified contract meta: dataStatus/provenance/generatedAt/units. */
  meta?: ToolMeta;
}


// ----------------------------------------------------------------------------
// Honesty helpers: a tool either computes from real inputs / a real engine
// contract, or returns not_available / error. No silent fake fallback and
// no planted default coordinates, doses, scores, or savings.
// ----------------------------------------------------------------------------
const num = (v: any): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const hasCoords = (ctx: any): boolean => {
  const lat = num(ctx?.lat);
  const lon = num(ctx?.lon);
  return lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
};
function notAvailable(
  toolName: string,
  args: any,
  labelAr: string,
  labelEn: string,
  reasonAr: string,
  reasonEn: string,
  extraOutput: Record<string, any> = {}
): ToolInvocationResult {
  const meta = toolMeta('unavailable', 'none', {}, { contextSource: 'client_supplied_unverified' });
  return {
    name: toolName,
    labelAr,
    labelEn,
    status: 'not_available',
    input: args,
    output: {
      status: 'not_available',
      reason: reasonEn,
      error: { code: 'not_available', message: reasonEn, retryable: false },
      meta,
      ...extraOutput,
    },
    summaryAr: /^(غير متاح|تعذر)/.test(reasonAr) ? reasonAr : `غير متاح: ${reasonAr}`,
    summaryEn: /^(Not available|Unavailable)/.test(reasonEn) ? reasonEn : `Not available: ${reasonEn}`,
    meta,
  };
}
function toolError(
  toolName: string,
  args: any,
  labelAr: string,
  labelEn: string,
  err: any
): ToolInvocationResult {
  const error = errorBodyFromThrown(err);
  const meta = toolMeta('error', 'none');
  return {
    name: toolName,
    labelAr,
    labelEn,
    status: 'error',
    input: args,
    output: { status: 'error', error, meta },
    // Farmer-facing failure: no error codes or internal messages (r12);
    // the structured code stays in output for logs/contracts only.
    summaryAr: 'تعذر جلب النتيجة دلوقتي — حاول تاني بعد شوية. مفيش رقم بديل مخترع.',
    summaryEn: 'Could not fetch the result right now — try again shortly. No substitute number was invented.',
    meta,
  };
}
/** Attach unified meta to a success output (provenance/date/units/degraded). */
function successMeta(
  provenance: string,
  units: Record<string, string>,
  opts: { degraded?: boolean; observationDate?: string | null } = {}
): ToolMeta {
  return toolMeta(opts.degraded ? 'degraded' : 'ok', provenance, units, {
    observationDate: opts.observationDate ?? null,
    contextSource: 'client_supplied_unverified',
  });
}
const findCrop = (query: string) => {
  const q = (query || '').toLowerCase().trim();
  if (!q) return null;
  for (const [id, c] of Object.entries(CROP_DATABASE)) {
    if (id.toLowerCase() === q || c.nameAr === q || c.nameEn.toLowerCase() === q) return { id, crop: c };
  }
  for (const [id, c] of Object.entries(CROP_DATABASE)) {
    if (id.toLowerCase().includes(q) || c.nameAr.includes(q) || c.nameEn.toLowerCase().includes(q)) {
      return { id, crop: c };
    }
  }
  return null;
};

// ============================================================================
// 1. OPENAI / GROQ AGENT TOOL SCHEMAS (FUNCTION DEFINITIONS)
// ============================================================================
export const AGENT_TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'simulate_crop_scenario',
      description: 'Simulates biophysical crop growth, FAO-56 water deficit, and soil salinity yield penalty (e.g., when a farmer asks "What if I plant Rice, Potatoes, Fava Beans, Wheat, etc.?"). Returns real expected yield ratio, water consumption in m3/feddan, and salinity compatibility.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          crop_name: {
            type: 'string', maxLength: 60,
            description: 'Name of the crop in Arabic or English (e.g. rice / أرز, potatoes / بطاطس, wheat / قمح, faba / فول, clover / برسيم, maize / ذرة, sorghum / سورجم, sunflower / عباد شمس).',
          },
          salinity_level: {
            type: 'string',
            enum: ['low', 'normal', 'moderate', 'severe'],
            description: 'Soil salinity level. Defaults to field state if omitted.',
          },
          water_availability_percent: {
            type: 'number', minimum: 0, maximum: 100,
            description: 'Percentage of water available (100 = full irrigation, 70 = 30% deficit). Defaults to 100.',
          },
        },
        required: ['crop_name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'run_topsis_rotation_optimizer',
      description: 'Executes the 3-Year / 6-Season FieldShift rotation optimizer using multi-criteria TOPSIS on water/soil/risk only. Profit is unavailable (no verified prices; never computed from catalog prices) and never ranked. Use when farmer asks to save water, break subsoil hardpan, or plan next seasons.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          primary_goal: {
            type: 'string',
            enum: ['balanced', 'water_saving', 'profit', 'soil_health'],
            description: 'The farmer objective: balanced (recommended), water_saving (drought/water cuts), profit (unavailable — ranks on water/soil/risk and says so), or soil_health (fixing nitrogen/hardpan).',
          },
          water_cut_percent: {
            type: 'number', minimum: 0, maximum: 100,
            description: 'Simulated water shortage percentage (0 to 100%). Defaults to 0.',
          },
          heatwave_c: {
            type: 'number', minimum: -5, maximum: 15,
            description: 'Simulated heatwave temperature rise above normal in Celsius (-5 to 15). Defaults to 0.',
          },
        },
        required: ['primary_goal'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_nasa_drought_telemetry',
      description: 'Requests telemetry for the active parcel from the Python engine. Requires real field coordinates in context; returns not_available without them or when the engine is unreachable. Never fabricate values.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          include_14day_forecast: {
            type: 'boolean',
            description: 'Whether to include the 14-day early warning countdown for stomatal closure.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_ithmar_knowledge_base',
      description: 'Returns INTERNAL estimated agronomic guidance (planting windows, fertilizer, pests, rough economics) from a built-in table. This is NOT official and NOT from the Ministry of Agriculture; always present it as an internal estimate.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          crop_name: {
            type: 'string', maxLength: 60,
            description: 'Target crop (e.g., wheat, rice, maize, clover, faba, potato, tomato, cotton, beet, sesame).',
          },
          topic: {
            type: 'string',
            enum: ['planting_window', 'fertilization_schedule', 'pests_and_diseases', 'economic_roi', 'all'],
            description: 'The agronomic topic to query.',
          },
        },
        required: ['crop_name', 'topic'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_field_parameters',
      description: 'Records a PROPOSED field-parameter change from chat. It does not persist anything by itself and returns not_available with the proposed values; never claim the field was updated or saved.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          area_feddan: {
            type: 'number', minimum: 0.01, maximum: 1000000,
            description: 'Updated field acreage in feddans.',
          },
          irrigation_type: {
            type: 'string',
            enum: ['تنقيط', 'غمر', 'رش', 'بيفوت', 'Drip', 'Flood', 'Sprinkler', 'Center Pivot'],
            description: 'Updated irrigation system.',
          },
          previous_crop: {
            type: 'string', maxLength: 60,
            description: 'Last harvested crop on the parcel.',
          },
          soil_type: {
            type: 'string', maxLength: 60,
            description: 'Updated soil texture.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'explain_crop_decision_xai',
      description: 'Explains why a specific crop is recommended over others using Explainable AI (XAI) multi-criteria trade-offs, why competitor crops were rejected (e.g. nematode host, water greed), and risks of deviating.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          crop_name: {
            type: 'string', maxLength: 60,
            description: 'Target crop to explain (e.g. wheat, clover, maize, sugar beet, faba bean, rice, peanut).',
          },
        },
        required: ['crop_name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'simulate_what_if_scenario',
      description: 'Executes rapid What-If scenario on the biophysical engine: simulates water shortages (e.g. -20%), heatwaves (+2°C), or switching crops, and returns the yield-ratio change. Profit is unavailable unless the user entered their own price, cost, and expected yield; never quote a catalog profit.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          water_cut_percent: {
            type: 'number', minimum: 0, maximum: 100,
            description: 'Simulated percentage cut in available irrigation water (0 to 100, e.g. 15, 20, 30).',
          },
          heatwave_c: {
            type: 'number', minimum: -5, maximum: 15,
            description: 'Simulated heatwave temperature rise above seasonal average in Celsius (-5 to 15, e.g. 2.0, 3.5).',
          },
          alternate_crop: {
            type: 'string', maxLength: 60,
            description: 'Optional different crop to simulate planting instead of the baseline.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_smart_irrigation_prescription',
      description: 'Asks the Python engine for an irrigation prescription. Requires real soil-moisture inputs (theta values, root depth, area) in context; otherwise returns not_available instead of inventing a dose.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          irrigation_type: {
            type: 'string',
            enum: ['drip', 'flood', 'sprinkler', 'pivot', 'تنقيط', 'غمر', 'رش', 'بيفوت'],
            description: 'Irrigation method (drip / تنقيط, flood / غمر, sprinkler / رش).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'compute_field_intelligence_score',
      description: 'Returns the transparent 4-pillar Field Intelligence Score (0 to 100) decomposed into: Vegetation Health (25), Water Stress (25), Soil Conditions (25), and Climate Resilience (25).',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fetch_5year_field_history',
      description: 'Requests the 5-year field history from the Python engine. Requires real coordinates and area in context; returns not_available/error instead of a fabricated history.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
    },
  },
];

// ============================================================================
// 2. INTERNAL ESTIMATED GUIDANCE TABLE (formerly branded «إثمار»)
// Built-in static estimates only — NOT an official/Ministry source, no live
// connection. No economics figures live here (r11).
// ============================================================================
interface IthmarEntry {
  namesAr: string[];
  namesEn: string[];
  plantingWindowAr: string;
  plantingWindowEn: string;
  fertilizationScheduleAr: string;
  fertilizationScheduleEn: string;
  pestsAndDiseasesAr: string;
  pestsAndDiseasesEn: string;
  // No cost/revenue/profit (r11): unverified figures never surface, even
  // labelled. Only the expected-yield guidance range remains.
  expectedYieldPerFeddan: string;
}

const ITHMAR_DATABASE: Record<string, IthmarEntry> = {
  wheat: {
    namesAr: ['قمح', 'القمح', 'قمح بلدي', 'غلة'],
    namesEn: ['wheat', 'durum wheat', 'bread wheat'],
    plantingWindowAr: 'العروة الشتوية المثالية: من 15 نوفمبر إلى 30 نوفمبر (تجنب الزراعة المبكرة لتفادي حشرة المن، وتجنب التأخير بعد أول ديسمبر لضمان التفريع الكامل).',
    plantingWindowEn: 'Optimal winter window: Nov 15 to Nov 30 across Nile Delta & Upper Egypt.',
    fertilizationScheduleAr: 'تسميد الفدان: 150 كجم سوبر فوسفات مع تجهيز الأرض + 75 وحدة أزوت (حوالي 3 شكاير يوريا 46% أو 4 شكاير نترات نشادر 33.5%) تُقسم على 3 دفعات مع رية المحاياة والرية الأولى والثانية + 50 كجم سلفات بوتاسيوم مع طرد السنابل.',
    fertilizationScheduleEn: '75 N units (3 bags urea or 4 bags ammonium nitrate) split in 3 doses + 50kg potassium sulphate.',
    pestsAndDiseasesAr: 'الصدأ الأصفر (أخطر فطر في الدلتا - يُكافح بمبيد تيلت أو كافالير فور ظهور البثور) + حشرة المن على السنابل (تُكافح بالملاثيون أو الأسيتامبريد).',
    pestsAndDiseasesEn: 'Stripe yellow rust and aphids managed with Tilt or Acetamiprid.',
    expectedYieldPerFeddan: '18 - 22 إردب / فدان (بالإضافة إلى حمل تبن)',
  },
  rice: {
    namesAr: ['أرز', 'رز', 'الارز', 'الرز'],
    namesEn: ['rice', 'paddy rice'],
    plantingWindowAr: 'العروة الصيفية: المشتل في أول مايو، والشتل في الأرض المستديمة من 1 إلى 20 يونيو (محظور زراعته خارج محافظات الدلتا الشمالية المصرح بها كفر الشيخ والدقهلية لتوفير المياه).',
    plantingWindowEn: 'Summer window: nurseries in early May, transplanting in June. Restricted to designated Delta governorates.',
    fertilizationScheduleAr: 'يحتاج الفدان 60 وحدة أزوت (أصناف عريضة الحبة كجيزة 178) أو 70 وحدة لأصناف رفيعة + 100 كجم كبريتات زنك في المشتل لمنع شلل الأرز، مع تجنب إضافة اليوريا على مياه راكدة جارية.',
    fertilizationScheduleEn: '60-70 N units + zinc sulphate to prevent seedling chlorosis.',
    pestsAndDiseasesAr: 'مرض اللفحة (Blast) في الليالي الرطبة + الدودة القارضة وثاقبة الساق (الديدان الأسطوانية). حساس بشدة للملوحة (يموت فوق 3 ديسيمنز).',
    pestsAndDiseasesEn: 'Rice blast and stem borers. Highly salt sensitive (>3 dS/m leads to failure).',
    expectedYieldPerFeddan: '3.5 - 4.2 طن / فدان',
  },
  maize: {
    namesAr: ['ذرة', 'ذره', 'ذرة صفراء', 'ذرة بيضاء'],
    namesEn: ['maize', 'corn', 'yellow corn'],
    plantingWindowAr: 'العروة الصيفية المبكرة: من 15 مايو إلى 20 يونيو (أفضل إنتاجية)، والعروة النيلية حتى منتصف يوليو.',
    plantingWindowEn: 'Summer window: May 15 to June 20. Late season up to mid-July.',
    fertilizationScheduleAr: 'الفدان يحتاج 120 وحدة أزوت (حوالي 5 شكاير يوريا 46% أو 7 شكاير نترات) تُعطى قبل الريات الأولى والثانية والثالثة قبل التزهير + رشة زنك مخلبي.',
    fertilizationScheduleEn: '120 N units (5 bags urea) split before first 3 irrigations.',
    pestsAndDiseasesAr: 'دودة الحشد الخريفية (أخطر آفة حشرية تأكل قلب النبات وتكافح بمبيد كوراجين أو بروكليم في الصباح الباكر أو الغروب) + حفار الساق والمن.',
    pestsAndDiseasesEn: 'Fall armyworm (FAW) managed with Coragen or Emamectin benzoate.',
    expectedYieldPerFeddan: '24 - 28 إردب / فدان (حبوب جافة)',
  },
  clover: {
    namesAr: ['برسيم', 'برسيم بلدي', 'برسيم مسقاوي', 'برسيم فحل'],
    namesEn: ['clover', 'berseem', 'berseem clover', 'alfalfa'],
    plantingWindowAr: 'العروة الشتوية: من 20 سبتمبر إلى 20 أكتوبر (أفضل ميعاد للتحريش والربى حتى الربيع).',
    plantingWindowEn: 'Winter window: late Sept to late Oct.',
    fertilizationScheduleAr: 'محصول بقولي يثبت النيتروجين الجوي! يحتاج جرعة تنشيطية واحدة فقط (شيكارة واحدة نترات نشادر) عند الزراعة + 150 كجم سوبر فوسفات لتقوية الجذور العقدية.',
    fertilizationScheduleEn: 'Leguminous N-fixing crop: only requires 1 starter N bag + superphosphate.',
    pestsAndDiseasesAr: 'دودة ورق القطن في الحشات الأولى (سبتمبر وأكتوبر) + الحامول (نبات طفيلي يجب التخلص من بذوره بنقاوة التقاوي المعتمدة).',
    pestsAndDiseasesEn: 'Cotton leafworm on early cuts + Cuscuta parasitic weed.',
    expectedYieldPerFeddan: '4 إلى 5 حشات (إنتاجية 30 - 40 طن علف أخضر)',
  },
  faba: {
    namesAr: ['فول', 'فول بلدي', 'الفول البلدي'],
    namesEn: ['faba', 'faba bean', 'broad bean'],
    plantingWindowAr: 'الوجه البحري: النصف الأول من نوفمبر. الوجه القبلي ومصر الوسطى: النصف الثاني من أكتوبر.',
    plantingWindowEn: 'Nile Delta: early Nov. Upper Egypt: mid-to-late Oct.',
    fertilizationScheduleAr: 'بقولي يثبت النيتروجين: شيكارة واحدة سلفات نشادر تنشيطية + 200 كجم سوبر فوسفات + شيكارة سلفات بوتاسيوم عند التزهير وعقد القرون.',
    fertilizationScheduleEn: '1 starter N bag + 200kg superphosphate + potassium at pod setting.',
    pestsAndDiseasesAr: 'الهالوك (أخطر طفيلي نباتي على الفول، يُكافح بزراعة أصناف مقاومة كجيزة 843 ورش راوند آب بجرعات دقيقة) + التبقع البني وصانعات الأنفاق.',
    pestsAndDiseasesEn: 'Orobanche (broomrape) parasite + chocolate spot fungal leaf disease.',
    expectedYieldPerFeddan: '9 - 12 إردب / فدان',
  },
  potatoes: {
    namesAr: ['بطاطس', 'البطاطس'],
    namesEn: ['potatoes', 'potato'],
    plantingWindowAr: 'عروة شتوية (نوفمبر - مارس) أو عروة صيفية مبكرة (يناير - مايو). حساسة جداً للملوحة ومياه الصرف المرتفعة.',
    plantingWindowEn: 'Winter (Nov-Mar) or Early Summer (Jan-May). Highly salt-sensitive.',
    fertilizationScheduleAr: 'محصول شَرِه للتسميد: 150 وحدة أزوت + 300 كجم سوبر فوسفات + 150 كجم سلفات بوتاسيوم لملء الدرنات.',
    fertilizationScheduleEn: '150 N units + 300kg superphosphate + 150kg potassium sulphate.',
    pestsAndDiseasesAr: 'الندوة المتأخرة والندوة المبكرة (فطريات مدمرة في الرطوبة والضباب) + العفن البني وفراشة درنات البطاطس.',
    pestsAndDiseasesEn: 'Late blight (Phytophthora) and early blight.',
    expectedYieldPerFeddan: '14 - 18 طن / فدان',
  },
  sorghum: {
    namesAr: ['سورجم', 'ذرة رفيعة', 'ذره رفيعه'],
    namesEn: ['sorghum', 'milo'],
    plantingWindowAr: 'العروة الصيفية: من مايو إلى يوليو (ممتاز جداً لأراضي توشكى والوادي الجديد والصعيد لتحمله حتى 45°م وملوحة 6.8 ديسيمنز).',
    plantingWindowEn: 'Summer window: May to July. Highly resilient to 45°C heat and 6.8 dS/m salinity.',
    fertilizationScheduleAr: '80 وحدة أزوت (أقل 40% من الذرة الشامية) + 100 كجم سوبر فوسفات.',
    fertilizationScheduleEn: '80 N units (saves 40% N vs standard maize).',
    pestsAndDiseasesAr: 'مقاوم لمعظم الآفات، قليل الإصابة بدودة الحشد، ممتاز لكسر دورات الديدان الثعبانية النيماتودا.',
    pestsAndDiseasesEn: 'Resistant to pests, interrupts nematode cycles.',
    expectedYieldPerFeddan: '18 - 22 إردب / فدان',
  },
  sunflower: {
    namesAr: ['عباد شمس', 'دوار الشمس', 'عباد الشمس'],
    namesEn: ['sunflower', 'oilseed sunflower'],
    plantingWindowAr: 'يمكن زراعته في 3 عروات (صيفية مبكرة مارس-أبريل، صيفية مايو-يونيو، ونيلية يوليو-أغسطس).',
    plantingWindowEn: 'Flexible: March to August across 3 distinct plantings.',
    fertilizationScheduleAr: 'جذوره الوتدية عميقة تسحب المخزون الباطني: يحتاج فقط 40 إلى 50 وحدة أزوت + 50 كجم بوتاسيوم لتحسين نسبة الزيت.',
    fertilizationScheduleEn: 'Deep taproots bio-drill subsoil: requires 40-50 N units + potassium.',
    pestsAndDiseasesAr: 'الطيور عند نضج الأقراص + صدأ الأوراق وعفن الساق الأبيض. يتحمل الملوحة المعتدلة حتى 5.5 ديسيمنز.',
    pestsAndDiseasesEn: 'Bird scavenging on mature heads + moderate salinity tolerance (5.5 dS/m).',
    expectedYieldPerFeddan: '1.2 - 1.5 طن بذور زيتية',
  },
  peanut: {
    namesAr: ['فول سوداني', 'الفول السوداني', 'سوداني'],
    namesEn: ['peanut', 'groundnut', 'peanuts'],
    plantingWindowAr: 'العروة الصيفية الرئيسية: من أول مايو إلى منتصف يونيو (أفضل إنتاجية وجودة قرون في الأراضي الرملية الصفراء جيدة الصرف).',
    plantingWindowEn: 'Main summer window: May 1 to June 15 in well-drained sandy reclaimed soils.',
    fertilizationScheduleAr: 'تسميد الفدان: تلقيح البذور بالعقدين (Rhizobium) لتثبيت 110 كجم N/هكتار + 200 كجم سوبر فوسفات مع الخدمة + 500 كجم جبس زراعي عند التزهير والإبر لملء القرون ومنع ظاهرة "القرون الفارغة (Pop)" + 50 كجم سلفات بوتاسيوم.',
    fertilizationScheduleEn: 'Seed inoculation with Rhizobium (fixes 110 kg N/ha) + 200kg superphosphate + 500kg agricultural gypsum at pegging to prevent empty pods + 50kg potassium sulphate.',
    pestsAndDiseasesAr: 'نيماتودا تعقد الجذور (Meloidogyne spp) - حساس جداً لها في الأراضي الرملية ويحظر تكرار زراعته سنوياً أو بعد بنجر/فول صويا + عفن الجذور والذبول + فراشة دودة ورق القطن.',
    pestsAndDiseasesEn: 'High susceptibility to root-knot nematodes (Meloidogyne spp) in sandy soils; requires 3-year rotational break. Also pod rot and cotton leafworm.',
    expectedYieldPerFeddan: '1.4 - 1.8 طن قرون جافة / فدان',
  },
  sugar_beet: {
    namesAr: ['بنجر', 'بنجر السكر', 'بنجر سكر'],
    namesEn: ['sugar beet', 'beet', 'sugar_beet'],
    plantingWindowAr: '3 عروات شتوية: عروة مبكرة (أغسطس)، عروة متوسطة (سبتمبر)، عروة متأخرة (أكتوبر). عروة سبتمبر هي الأعلى وزناً وسكراً.',
    plantingWindowEn: 'Winter plantings across August, September, and October. September planting yields highest sucrose.',
    fertilizationScheduleAr: 'يحتاج الفدان 80 وحدة أزوت (توقف نهائياً قبل الحصاد بشهرين لرفع نسبة السكر) + 200 كجم سوبر فوسفات + 100 كجم سلفات بوتاسيوم مع صب الجذور + رشة بورون.',
    fertilizationScheduleEn: '80 N units (halted 2 months prior to harvest to maximize sucrose) + 200kg superphosphate + 100kg potassium + boron spray.',
    pestsAndDiseasesAr: 'ذبابة أوراق البنجر ودودة ورق القطن في العروة المبكرة + التبقع السركسبوري (فطر يصيب الأوراق مع ارتفاع الرطوبة). متحمل ممتاز للملوحة حتى 7.0 ديسيمنز.',
    pestsAndDiseasesEn: 'Beet fly, cotton leafworm, and Cercospora leaf spot. Excellent salinity tolerance (7.0 dS/m).',
    expectedYieldPerFeddan: '28 - 35 طن جذور / فدان (مع علاوات استخلاص السكر والتبكير)',
  },
  barley: {
    namesAr: ['شعير', 'الشعير'],
    namesEn: ['barley'],
    plantingWindowAr: 'العروة الشتوية: من 20 نوفمبر إلى 15 ديسمبر (يتحمل تأخير الزراعة عن القمح).',
    plantingWindowEn: 'Winter window: late Nov to mid Dec.',
    fertilizationScheduleAr: 'محصول قنوع وقليل التكاليف: يحتاج فقط 45 إلى 50 وحدة أزوت (شيكارتين نترات نشادر) + 100 كجم سوبر فوسفات. زيادته عن الحد تسبب رقاد النبات.',
    fertilizationScheduleEn: 'Low input: 45-50 N units + 100kg superphosphate. Excess N induces lodging.',
    pestsAndDiseasesAr: 'الصدأ والتبقع الشبكي + حشرة المن. بطل تحمل الملوحة القصوى (يتحمل حتى 8.0 ديسيمنز) والجفاف الشديد.',
    pestsAndDiseasesEn: 'Rust and net blotch. Champion of extreme salinity tolerance (up to 8.0 dS/m) and drought.',
    expectedYieldPerFeddan: '14 - 17 إردب / فدان (حبوب وتبن عالي القيمة)',
  },
  sesame: {
    namesAr: ['سمسم', 'السمسم'],
    namesEn: ['sesame'],
    plantingWindowAr: 'العروة الصيفية: من النصف الثاني من أبريل حتى نهاية مايو (جيزة 32 وشندويل 3).',
    plantingWindowEn: 'Summer window: mid-April to late May (Giza 32, Shandawil 3).',
    fertilizationScheduleAr: '30 وحدة أزوت فقط مع ريتي التزهير والقرون + 150 كجم سوبر فوسفات + 50 كجم بوتاسيوم. حساس جداً لغرق الجذور (عفن الجذور والذبول)، يلزم الري باعتدال على الحامي.',
    fertilizationScheduleEn: '30 N units + 150kg superphosphate + 50kg potassium. Highly sensitive to waterlogging (Pythium/Fusarium root rot); requires quick flash irrigation.',
    pestsAndDiseasesAr: 'الذبول وعفن الساق الفحمي (العدو الأول مع كثرة المياه) + دودة كبسول السمسم وحشرة السمسم. ممتاز في كسر دورات النيماتودا ومتحمل للحرارة.',
    pestsAndDiseasesEn: 'Fusarium wilt and charcoal rot. Interrupts root-knot nematode cycles and tolerates high heat.',
    expectedYieldPerFeddan: '5 - 7 إردب / فدان (600 - 850 كجم بذور ممتازة)',
  },
};

// ============================================================================
// 3. TOOL EXECUTION RUNNER
// Every tool either (a) computes locally from explicit inputs, (b) calls the
// Python engine contract with real context values, or (c) returns
// not_available / error. There is no silent fallback with planted numbers.
// ============================================================================
function toolUnits(unit: AreaUnit): Record<string, Record<string, string>> {
  const per = areaUnitLabel(unit, false);
  return {
  simulate_crop_scenario: {
    expectedYieldRatio: 'ratio', totalYieldPenaltyPercent: '%',
    waterDemandM3Feddan: `m3/${per}`, salinityThresholdDsM: 'dS/m',
  },
  run_topsis_rotation_optimizer: {
    totalWaterSavedPercent: '%', totalWaterSavedM3Feddan: `m3/${per}`,
    ureaBagsSavedPerFeddan: `bags/${per}`, fertilizerSavingsEgp: 'EGP', topsisScore: 'ratio',
  },
  fetch_nasa_drought_telemetry: {
    rootZoneMoistureMm: 'mm', prescribedIrrigationMmToday: 'mm',
    irrigationDepthRangeLowMm: 'mm', irrigationDepthRangeHighMm: 'mm',
    evaporativeStressIndex: 'ratio', currentNDVI: 'ratio',
    ndviCoveragePercent: '%', ndviAgeDays: 'days',
  },
  query_ithmar_knowledge_base: {},
  update_field_parameters: { areaFeddan: per },
  explain_crop_decision_xai: {},
  simulate_what_if_scenario: { delta: 'yield ratio; EGP only from user-entered inputs' },
  get_smart_irrigation_prescription: { prescription: `mm and m3/${per} (see field names)` },
  compute_field_intelligence_score: { overall_score: 'score/100' },
  fetch_5year_field_history: {},
  };
}

/**
 * Public entry: validate the model-proposed call against the strict tool
 * contract, sanitize the client-supplied field context, enforce the tool
 * timeout, and attach unified meta. Unknown tools / invented arguments are
 * rejected here and never reach execution.
 */
export async function executeAgentTool(
  toolName: string,
  args: any,
  context: any
): Promise<ToolInvocationResult> {
  const validation = validateToolCall(toolName, args);
  if (!validation.ok) {
    const meta = toolMeta('error', 'none');
    return {
      name: typeof toolName === 'string' ? toolName.slice(0, 64) : 'unknown_tool',
      labelAr: 'الأداة الذكية', labelEn: 'Smart Tool',
      status: 'error',
      input: args && typeof args === 'object' ? args : {},
      output: { status: 'error', error: validation.error, meta },
      summaryAr: `رُفض استدعاء الأداة قبل التنفيذ (${validation.error.code}): ${validation.error.message}`,
      summaryEn: `Tool call rejected before execution (${validation.error.code}): ${validation.error.message}`,
      meta,
    };
  }
  const { context: ctx, dropped } = sanitizeToolContext(context);
  let result: ToolInvocationResult;
  try {
    result = await withToolTimeout(
      executeValidatedTool(validation.contract.name, validation.args, ctx),
      validation.contract.timeoutMs,
      validation.contract.name
    );
  } catch (err) {
    result = toolError(validation.contract.name, validation.args, 'الأداة الذكية', 'Smart Tool', err);
  }
  if (result.status === 'success' && result.output && typeof result.output === 'object') {
    const degraded =
      result.output.irrigationDepthDegraded === true || dropped.length > 0;
    const meta = successMeta(
      typeof result.output.provenance === 'string' ? result.output.provenance : 'unknown',
      toolUnits(contextAreaUnit(context))[result.name] || {},
      {
        degraded,
        observationDate:
          typeof result.output.observationDate === 'string' ? result.output.observationDate : null,
      }
    );
    if (dropped.length) meta.droppedContextFields = dropped;
    result.output = { ...result.output, meta };
    result.meta = meta;
  } else if (dropped.length && result.meta) {
    result.meta = { ...result.meta, droppedContextFields: dropped };
    if (result.output && typeof result.output === 'object' && result.output.meta) {
      result.output = { ...result.output, meta: result.meta };
    }
  }
  return result;
}

async function executeValidatedTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: Record<string, any>
): Promise<ToolInvocationResult> {
  const a: any = args;
  try {
    switch (toolName) {
      // --------------------------------------------------------------------
      // Local deterministic estimate from the crop catalog + explicit inputs.
      // --------------------------------------------------------------------
      case 'simulate_crop_scenario': {
        const labelAr = 'محاكي المحاصيل والملوحة (تقدير محلي FAO-56)';
        const labelEn = 'Crop & Salinity Simulator (local FAO-56 estimate)';
        const found = findCrop(a.crop_name || '');
        const isRice = /رز|أرز|rice/i.test(a.crop_name || '');
        const isPotato = /بطاطس|potato/i.test(a.crop_name || '');
        if (!found && !isRice && !isPotato) {
          return notAvailable(toolName, a, labelAr, labelEn,
            `المحصول «${a.crop_name || ''}» غير موجود في كتالوج المحاصيل، فلا توجد محاكاة له.`,
            `Crop "${a.crop_name || ''}" is not in the crop catalog, so no simulation exists for it.`);
        }
        const salinity = a.salinity_level || ctx.salinityRiskLevel;
        if (!['low', 'normal', 'moderate', 'severe'].includes(salinity)) {
          return notAvailable(toolName, a, labelAr, labelEn,
            'مستوى ملوحة التربة غير معروف (غير ممرر من حالة الحقل ولا من السؤال)، والمحاكاة بدونه تخمين.',
            'Soil salinity level is unknown (not in field state or the question); simulating without it would be a guess.');
        }
        const waterAvail = num(a.water_availability_percent) ?? 100;
        const matchedCrop = found?.crop;
        // Maas-Hoffman salinity penalty + Stewart FAO-56 water-deficit penalty.
        // EC per level is a modeling assumption, disclosed in the output.
        const ecField = salinity === 'severe' ? 7.5 : salinity === 'moderate' ? 4.5 : 1.8;
        const ecThreshold = isRice ? 3.0 : isPotato ? 1.7 : matchedCrop?.salinityToleranceDsM ?? 3.0;
        const salinitySlope = isRice || isPotato ? 0.12 : 0.08;
        const salinityPenaltyPct = ecField > ecThreshold
          ? Math.min(85, Math.round((ecField - ecThreshold) * salinitySlope * 100)) : 0;
        const ky = isRice ? 1.4 : isPotato ? 1.1 : matchedCrop?.ky ?? 1.0;
        const waterPenaltyPct = Math.min(80, Math.round(Math.max(0, (100 - waterAvail) / 100) * ky * 100));
        const totalPenaltyPct = Math.min(92, salinityPenaltyPct + waterPenaltyPct);
        const expectedYieldRatio = Math.max(0.08, (100 - totalPenaltyPct) / 100);
        const waterDemandM3Feddan = isRice ? 3400 : isPotato ? 2200
          : Math.round((matchedCrop?.waterRequirementMm ?? 450) * 4.20083);
        const nameAr = isRice ? 'أرز' : isPotato ? 'بطاطس' : matchedCrop!.nameAr;
        const nameEn = isRice ? 'Rice' : isPotato ? 'Potatoes' : matchedCrop!.nameEn;
        return {
          name: toolName, labelAr, labelEn, status: 'success', input: a,
          output: {
            provenance: 'local_model_estimate',
            assumptions: {
              salinityLevel: salinity,
              assumedEcDsM: ecField,
              waterAvailabilityPercent: waterAvail,
              note: 'Estimate from catalog parameters, not a field measurement.',
            },
            cropName: nameEn, cropNameAr: nameAr,
            expectedYieldRatio: Number(expectedYieldRatio.toFixed(2)),
            totalYieldPenaltyPercent: totalPenaltyPct,
            salinityPenaltyPercent: salinityPenaltyPct,
            waterDeficitPenaltyPercent: waterPenaltyPct,
            waterDemandM3Feddan,
            salinityThresholdDsM: ecThreshold,
            isSalinityCompatible: salinityPenaltyPct < 25,
          },
          summaryAr: `تقدير محلي لمحصول ${nameAr}: عائد متوقع ${Math.round(expectedYieldRatio * 100)}% بافتراض ملوحة «${salinity}» (EC مفترضة ${fmtDisplayNum(ecField)} dS/m، ليست قياسًا) وماء متاح ${waterAvail}%، واحتياج مائي تقديري ${formatPerArea(waterDemandM3Feddan, contextAreaUnit(ctx), true, 'م³', 'm³')}.`,
          summaryEn: `Local estimate for ${nameEn}: ${(expectedYieldRatio * 100).toFixed(0)}% expected yield assuming "${salinity}" salinity (assumed EC ${fmtDisplayNum(ecField)} dS/m, not measured) and ${waterAvail}% water, ~${formatPerArea(waterDemandM3Feddan, contextAreaUnit(ctx), false, 'م³', 'm³')}.`,
        };
      }

      // --------------------------------------------------------------------
      case 'run_topsis_rotation_optimizer': {
        const labelAr = 'بدائل الدورة الزراعية';
        const labelEn = 'Crop rotation options';
        const area = num(ctx.areaFeddan);
        // Known field facts from context are the field memory (r12: account
        // fields never carried a separate overrides blob, so rotation was
        // permanently unavailable for them). Overrides merge on top; the
        // engine labels every assumption it makes from these.
        const fm: Record<string, any> = {
          ...(ctx.soilType ? { soilType: ctx.soilType } : {}),
          ...(ctx.salinityRiskLevel ? { salinityRiskLevel: ctx.salinityRiskLevel } : {}),
          ...(typeof ctx.hardpanDetected === 'boolean' ? { hardpanDetected: ctx.hardpanDetected } : {}),
          ...(ctx.previousCrop ? { previousCrop: ctx.previousCrop } : {}),
          ...(ctx.currentCropId ? { currentCropId: ctx.currentCropId } : {}),
          ...(ctx.fieldMemory && typeof ctx.fieldMemory === 'object' ? ctx.fieldMemory : {}),
        };
        if (!hasCoords(ctx) || area === null) {
          return notAvailable(toolName, a, labelAr, labelEn,
            'بدائل الدورة غير متاحة بلا حقل محدد بموقع ومساحة. اختر حقلّك الأول.',
            'Rotation options are unavailable without a field with a location and area. Pick your field first.');
        }
        const goal = a.primary_goal || 'balanced';
        const priorities = { ...DEFAULT_PRIORITIES };
        // Profit never enters the ranking (r11): no goal injects a
        // profit weight; a profit request ranks on water/soil/risk and
        // the summary says profit is unavailable without user inputs.
        if (goal === 'water_saving') Object.assign(priorities, { waterWeight: 0.65, profitWeight: 0, soilHealthWeight: 0.15 });
        else if (goal === 'profit') Object.assign(priorities, { waterWeight: 0.35, profitWeight: 0, soilHealthWeight: 0.25 });
        else if (goal === 'soil_health') Object.assign(priorities, { waterWeight: 0.25, profitWeight: 0, soilHealthWeight: 0.50 });
        try {
          const simRes = await fetchSimulationFromPython({
            lat: ctx.lat, lon: ctx.lon, priorities,
            fieldMemory: fm as any,
            whatIfWaterCutPercent: num(a.water_cut_percent) ?? 0,
            whatIfHeatwaveC: num(a.heatwave_c) ?? 0,
            areaFeddan: area,
          });
          const strategies = simRes.strategies || [];
          const chosen = strategies.find((x: any) => x.id === (goal === 'water_saving' ? 'water_saving' : 'balanced')) || strategies[0];
          if (!chosen) throw new Error('Python engine returned no strategies');
          const sequenceAr = (chosen.years || [])
            .map((y: any) => `${y.seasons?.[0]?.crop.nameAr || ''} ← ${y.seasons?.[1]?.crop.nameAr || ''}`)
            .join(' ← ');
          return {
            name: toolName, labelAr, labelEn, status: 'success', input: a,
            output: {
              provenance: 'python_engine_estimate',
              strategyTitleAr: chosen.titleAr,
              totalWaterSavedPercent: chosen.totalWaterSavedPercent,
              totalWaterSavedM3Feddan: chosen.totalWaterSavedM3Feddan,
              ureaBagsSavedPerFeddan: chosen.totalUreaBagsSavedPerFeddan,
              fertilizerSavingsEgp: chosen.totalFertilizerSavingsEgp,
              sixSeasonSequenceAr: sequenceAr,
              topsisScore:
                num(chosen.topsisCloseness) !== null
                  ? Number(chosen.topsisCloseness.toFixed(2))
                  : null,
            },
            summaryAr:
              num(chosen.totalWaterSavedPercent) === null
                ? `بدائل الدورة (تقدير): ${sequenceAr} — توفير المياه غير متاح في النتيجة.`
                : chosen.totalWaterSavedPercent < 0
                  ? `بدائل الدورة (تقدير): ${sequenceAr} — مياه أعلى من خط الأساس ${fmtDisplayNum(Math.abs(chosen.totalWaterSavedPercent))}%.`
                  : `بدائل الدورة (تقدير): ${sequenceAr} — توفير مياه تقديري ${fmtDisplayNum(chosen.totalWaterSavedPercent)}%.`,
            summaryEn:
              num(chosen.totalWaterSavedPercent) === null
                ? 'Rotation options (estimate): water saving unavailable in the result.'
                : chosen.totalWaterSavedPercent < 0
                  ? `Rotation options (estimate): ${fmtDisplayNum(Math.abs(chosen.totalWaterSavedPercent))}% more water than baseline.`
                  : `Rotation options (estimate): water saving ~${fmtDisplayNum(chosen.totalWaterSavedPercent)}%.`,
          };
        } catch (err) {
          return toolError(toolName, a, labelAr, labelEn, err);
        }
      }

      // --------------------------------------------------------------------
      case 'fetch_nasa_drought_telemetry': {
        const labelAr = 'بيانات الحقل الحية';
        const labelEn = 'Live field data';
        if (!hasCoords(ctx)) {
          return notAvailable(toolName, a, labelAr, labelEn,
            'لا توجد إحداثيات حقل حقيقية ممررة، فلا يمكن جلب بيانات لهذا الحقل (لن نستخدم موقعًا افتراضيًا).',
            'No real field coordinates were provided, so telemetry cannot be fetched (no default location is substituted).');
        }
        try {
          // Live decision (r11 integration), not the legacy telemetry
          // endpoint: the same engine path as the dashboard, so chat
          // carries the declared depth sensitivity range, the calibration
          // label, and polygon-mean NDVI/ESI when the owned field boundary
          // is in context. A point NDVI stays labelled point/point_fallback.
          const res = await fetchLiveDecisionFromPython({
            lat: ctx.lat, lon: ctx.lon,
            cropId: typeof ctx.currentCropId === 'string' ? ctx.currentCropId : undefined,
            plantingDate: typeof ctx.plantingDate === 'string' ? ctx.plantingDate : undefined,
            areaFeddan: num(ctx.areaFeddan) ?? undefined,
            polygonBoundary: Array.isArray(ctx.polygonBoundary) ? ctx.polygonBoundary : undefined,
            fieldMeasurement: ctx.fieldMeasurement ?? undefined,
            // Inside the 15 s tool contract cap.
            timeoutMs: 14_000,
          });
          const mapped = mapLiveDecision(res, {
            lat: ctx.lat, lon: ctx.lon,
            areaFeddan: num(ctx.areaFeddan) ?? 0,
            fieldName: ctx.fieldName || '',
          });
          if (!mapped) throw new Error('Python engine returned no live decision');
          const depth = mapped.telemetry.prescribedIrrigationMm;
          const range = mapped.depthRangeMm;
          const calibAr =
            mapped.calibration === 'field_measurement_applied'
              ? 'مصححة بقياسك الميداني المؤرخ'
              : mapped.calibration === 'field_measurement_stale'
                ? 'قياسك الميداني قديم فلم يُطبق — النموذج غير معاير ميدانيًا'
                : 'نموذج غير معاير ميدانيًا (من غير قياس رطوبة من الأرض)';
          const calibEn =
            mapped.calibration === 'field_measurement_applied'
              ? 'corrected by your dated field measurement'
              : mapped.calibration === 'field_measurement_stale'
                ? 'your field measurement is stale and was not applied — uncalibrated model'
                : 'uncalibrated model (no ground moisture measurement)';
          const rangeAr = depth !== null && range
            ? ` جرعة ري اليوم المحسوبة **${fmtDisplayNum(depth)} مم** (مجال حساسية معلن ${fmtDisplayNum(range.low)}–${fmtDisplayNum(range.high)} مم، مش فترة ثقة).`
            : depth !== null
              ? ` جرعة اليوم المحسوبة ${fmtDisplayNum(depth)} مم من غير مجال معلن.`
              : ' جرعة ري اليوم غير متاحة دلوقتي — سجّل قياس رطوبة من صفحة الحقل عشان تتحسب.';
          const rangeEn = depth !== null && range
            ? ` Computed irrigation dose today **${fmtDisplayNum(depth)} mm** (declared sensitivity range ${fmtDisplayNum(range.low)}–${fmtDisplayNum(range.high)} mm, not a confidence interval).`
            : depth !== null
              ? ` Computed dose today ${fmtDisplayNum(depth)} mm with no declared range.`
              : ' Today\'s irrigation dose is unavailable right now — record a moisture measurement on the field page to compute it.';
          return {
            name: toolName, labelAr, labelEn, status: 'success', input: a,
            output: {
              provenance: 'python_engine',
              observationDate: mapped.telemetry.currentDate || null,
              rootZoneMoistureMm: num(mapped.telemetry.rootZoneMoistureMm),
              prescribedIrrigationMmToday: depth,
              irrigationDepthRangeLowMm: range ? range.low : null,
              irrigationDepthRangeHighMm: range ? range.high : null,
              irrigationCalibration: mapped.calibration,
              measurementAgeDays: mapped.measurementAgeDays,
              splitRemainderMm: mapped.splitRemainderMm,
              saturationWarning: mapped.saturationWarning,
              irrigationDepthDegraded: mapped.depthWarning,
              evaporativeStressIndex: num(mapped.telemetry.currentESI),
              esiUnavailableReason: mapped.esiUnavailable,
              currentNDVI: mapped.ndvi ? mapped.ndvi.value : null,
              ndviBasis: mapped.ndvi ? mapped.ndvi.basis : null,
              ndviCoveragePercent: mapped.ndvi ? mapped.ndvi.coveragePct : null,
              ndviAgeDays: mapped.ndvi ? mapped.ndvi.ageDays : null,
            },
            summaryAr:
              (mapped.depthWarning
                ? 'تنبيه: عمق الري تقدير متدهور (أكبر من 100 مم، غالبًا اختلاف بين النماذج) — اتأكد من رطوبة الأرض قبل الري.'
                : 'بيانات حقلّك الحية:') +
              rangeAr + ` المعايرة: ${calibAr}.`,
            summaryEn:
              (mapped.depthWarning
                ? 'Warning: the irrigation depth is a degraded estimate (>100 mm, likely cross-model disagreement) — check soil moisture before irrigating.'
                : 'Your live field data:') +
              rangeEn + ` Calibration: ${calibEn}.`,
          };
        } catch (err) {
          return toolError(toolName, a, labelAr, labelEn, err);
        }
      }

      // --------------------------------------------------------------------
      // Internal estimated guidance table — explicitly NOT official.
      // --------------------------------------------------------------------
      case 'query_ithmar_knowledge_base': {
        const labelAr = 'إرشادات داخلية تقديرية (ليست رسمية)';
        const labelEn = 'Internal Estimated Guidance (not official)';
        const cropQuery = (a.crop_name || '').toLowerCase().trim();
        const topic = a.topic || 'all';
        let entry: IthmarEntry | null = null;
        for (const [key, data] of Object.entries(ITHMAR_DATABASE)) {
          if (key === cropQuery || data.namesAr.some((n) => cropQuery.includes(n)) ||
              data.namesEn.some((n) => cropQuery.includes(n))) {
            entry = data;
            break;
          }
        }
        if (!entry) {
          return notAvailable(toolName, a, labelAr, labelEn,
            `لا توجد إرشادات داخلية لمحصول «${a.crop_name || ''}» في الجدول الحالي.`,
            `No internal guidance entry exists for crop "${a.crop_name || ''}".`);
        }
        const outputData: any = {
          provenance: 'internal_estimate_not_official',
          disclaimerAr: 'إرشادات داخلية تقديرية من جدول ثابت داخل التطبيق، ليست رسمية وليست صادرة عن وزارة الزراعة.',
          disclaimerEn: 'Internal estimated guidance from a built-in static table; not official, not from the Ministry of Agriculture.',
          cropName: entry.namesAr[0],
          topicRequested: topic,
        };
        if (topic === 'planting_window' || topic === 'all') outputData.plantingWindowAr = entry.plantingWindowAr;
        if (topic === 'fertilization_schedule' || topic === 'all') outputData.fertilizationScheduleAr = entry.fertilizationScheduleAr;
        if (topic === 'pests_and_diseases' || topic === 'all') outputData.pestsAndDiseasesAr = entry.pestsAndDiseasesAr;
        if (topic === 'economic_roi' || topic === 'all') {
          // No catalog profit/revenue/cost, labelled or not (r11).
          outputData.expectedYieldPerFeddan = entry.expectedYieldPerFeddan;
          outputData.economicsAr = 'الربح غير متاح: لا أسعار موثقة، ولا يُحسب من أسعار الكتالوج. أدخل سعرك وتكلفتك ومحصولك المتوقع ليُحسب من أرقامك.';
          outputData.economicsEn = 'Profit unavailable: no verified prices, and none is computed from catalog prices. Enter your price, cost, and expected yield to compute it from your numbers.';
        }
        return {
          name: toolName, labelAr, labelEn, status: 'success', input: a,
          output: outputData,
          summaryAr: `إرشادات داخلية تقديرية عن ${entry.namesAr[0]} (ليست رسمية ولا من وزارة الزراعة).`,
          summaryEn: `Internal estimated guidance for ${entry.namesEn[0]} (not official, not Ministry-issued).`,
        };
      }

      // --------------------------------------------------------------------
      // No persistence contract exists here: never claim a save.
      // --------------------------------------------------------------------
      case 'update_field_parameters': {
        const labelAr = 'اقتراح تحديث بيانات الحقل (غير محفوظ)';
        const labelEn = 'Proposed Field Update (not saved)';
        const proposed: Record<string, any> = {};
        if (num(a.area_feddan) !== null) proposed.areaFeddan = a.area_feddan;
        if (typeof a.irrigation_type === 'string' && a.irrigation_type.trim()) proposed.irrigationType = a.irrigation_type.trim();
        if (typeof a.previous_crop === 'string' && a.previous_crop.trim()) proposed.previousCrop = a.previous_crop.trim();
        if (typeof a.soil_type === 'string' && a.soil_type.trim()) proposed.soilType = a.soil_type.trim();
        return notAvailable(toolName, a, labelAr, labelEn,
          'لا توجد وسيلة حفظ موصولة بهذه الأداة، فلم يتم تحديث أو حفظ أي بيانات. حدّث البيانات من إعدادات الحقل/المعالج الزراعي.',
          'No persistence is wired to this tool, so nothing was updated or saved. Change field data in field settings / the agronomic wizard.',
          { proposedFields: proposed, saved: false });
      }

      // --------------------------------------------------------------------
      case 'explain_crop_decision_xai': {
        const labelAr = 'تفسير اختيار المحصول (XAI)';
        const labelEn = 'Crop Decision Rationale (XAI)';
        const found = findCrop(a.crop_name || '');
        if (!found) {
          return notAvailable(toolName, a, labelAr, labelEn,
            `المحصول «${a.crop_name || ''}» غير موجود في الكتالوج.`,
            `Crop "${a.crop_name || ''}" is not in the catalog.`);
        }
        const ec = num(ctx.ecSalinity);
        if (!ctx.soilType || !/^[A-Za-z0-9_-]{1,64}$/.test(ctx.soilType) || ec === null) {
          return notAvailable(toolName, a, labelAr, labelEn,
            'يلزم نوع تربة وملوحة مقاسة/مسجلة لتفسير القرار؛ غير متاحة حاليًا.',
            'Explaining the decision needs recorded soil type and salinity; unavailable.');
        }
        try {
          const res = await fetchCropRationaleFromPython(found.id, ctx.soilType, ec);
          if (!res?.rationale) throw new Error('Python engine returned no rationale');
          return {
            name: toolName, labelAr, labelEn, status: 'success', input: a,
            output: { provenance: 'python_engine', ...res.rationale },
            summaryAr: `ليه ${res.rationale.chosen_crop_name_ar || found.crop.nameAr}؟ تفسير الاختيار (تقدير):`,
            summaryEn: `Why ${found.crop.nameEn}? Choice rationale (estimate):`,
          };
        } catch (err) {
          return toolError(toolName, a, labelAr, labelEn, err);
        }
      }

      // --------------------------------------------------------------------
      case 'simulate_what_if_scenario': {
        const labelAr = 'محاكي سيناريوهات ماذا لو';
        const labelEn = 'What-If Scenario Engine';
        const area = num(ctx.areaFeddan);
        const baseCropId =
          (typeof ctx.currentCropId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(ctx.currentCropId)
            ? ctx.currentCropId : null) || findCrop(ctx.previousCrop || '')?.id;
        if (!hasCoords(ctx) || area === null || !baseCropId || !ctx.soilType) {
          return notAvailable(toolName, a, labelAr, labelEn,
            'يلزم إحداثيات ومساحة ومحصول أساسي ونوع تربة من حالة الحقل لتشغيل المحاكاة؛ بعضها غير متاح.',
            'What-if needs coordinates, area, a base crop, and soil type from field state; some are unavailable.');
        }
        const alt = a.alternate_crop ? findCrop(a.alternate_crop) : null;
        if (a.alternate_crop && !alt) {
          return notAvailable(toolName, a, labelAr, labelEn,
            `المحصول البديل «${a.alternate_crop}» غير موجود في الكتالوج.`,
            `Alternate crop "${a.alternate_crop}" is not in the catalog.`);
        }
        try {
          const simResult = await fetchWhatIfSimulationFromPython({
            lat: ctx.lat, lon: ctx.lon,
            baseCropId,
            alternateCropId: alt?.id,
            waterCutPercent: num(a.water_cut_percent) ?? 0,
            heatwaveC: num(a.heatwave_c) ?? 0,
            areaFeddan: area,
            soilType: ctx.soilType,
          });
          return {
            name: toolName, labelAr, labelEn, status: 'success', input: a,
            output: { provenance: 'python_engine_estimate', ...simResult },
            summaryAr: simResult.summary_ar || 'محاكاة ماذا لو (تقدير):',
            summaryEn: 'What-if simulation (estimate):',
          };
        } catch (err) {
          return toolError(toolName, a, labelAr, labelEn, err);
        }
      }

      // --------------------------------------------------------------------
      case 'get_smart_irrigation_prescription': {
        const labelAr = 'حاسبة جرعة الري';
        const labelEn = 'Irrigation dose calculator';
        const thetaFc = num(ctx.thetaFc);
        const thetaCurrent = num(ctx.thetaCurrent);
        const thetaWp = num(ctx.thetaWp);
        const zrM = num(ctx.zrM);
        const area = num(ctx.areaFeddan);
        if (thetaFc !== null && thetaWp !== null && thetaWp >= thetaFc) {
          return notAvailable(toolName, a, labelAr, labelEn,
            'قياسات رطوبة متناقضة: نقطة الذبول أكبر من أو تساوي السعة الحقلية، فلا توجد جرعة صحيحة.',
            'Contradictory moisture inputs: wilting point >= field capacity, so no valid dose exists.');
        }
        if (thetaFc === null || thetaCurrent === null || thetaWp === null || zrM === null || area === null) {
          return notAvailable(toolName, a, labelAr, labelEn,
            'جرعة الري غير متاحة: مفيش قياس رطوبة تربة فعلي لحقلّك. سجّل قياس رطوبة من صفحة الحقل، أو اسأل «حالة العطش والرطوبة» لبيانات حية تقديرية.',
            'Irrigation dose unavailable: no real soil-moisture measurement for your field. Record a moisture measurement on the field page, or ask about thirst/moisture for live estimated data.');
        }
        try {
          const res = await fetchSmartIrrigationFromPython({
            thetaFc, thetaCurrent, thetaWp, zrM, areaFeddan: area,
            irrigationSystem: a.irrigation_type || ctx.irrigationType || undefined,
          });
          if (!res?.prescription) throw new Error('Python engine returned no prescription');
          return {
            name: toolName, labelAr, labelEn, status: 'success', input: a,
            output: {
              provenance: 'python_engine_estimate',
              inputs: { thetaFc, thetaCurrent, thetaWp, zrM, areaFeddan: area },
              ...res.prescription,
              irrigationDepthDegraded: (() => {
                const d =
                  num(res.prescription.prescribed_depth_mm) ??
                  num(res.prescription.gross_depth_mm) ??
                  num(res.prescription.net_depth_mm) ??
                  num(res.prescription.depthMm);
                return d !== null && d > 100;
              })(),
            },
            summaryAr: (() => {
              const d =
                num(res.prescription.prescribed_depth_mm) ??
                num(res.prescription.gross_depth_mm) ??
                num(res.prescription.net_depth_mm) ??
                num(res.prescription.depthMm);
              return d !== null && d > 100
                ? 'جرعة الري من قياسات الرطوبة الممررة، لكن العمق تقدير متدهور (أكبر من 100 مم) — اتأكد من رطوبة الأرض قبل الري.'
                : 'جرعة الري محسوبة من قياسات الرطوبة الممررة (تقدير).';
            })(),
            summaryEn: (() => {
              const d =
                num(res.prescription.prescribed_depth_mm) ??
                num(res.prescription.gross_depth_mm) ??
                num(res.prescription.net_depth_mm) ??
                num(res.prescription.depthMm);
              return d !== null && d > 100
                ? 'Dose computed from the provided moisture inputs, but the depth is a degraded estimate (>100 mm) — check soil moisture before irrigating.'
                : 'Irrigation dose computed from the provided moisture inputs (estimate).';
            })(),
          };
        } catch (err) {
          return toolError(toolName, a, labelAr, labelEn, err);
        }
      }

      // --------------------------------------------------------------------
      case 'compute_field_intelligence_score': {
        const labelAr = 'مؤشر صحة الحقل';
        const labelEn = 'Field health score';
        const required = ['currentNDVI', 'currentESI', 'canopyTempAnomalyC', 'thetaRoot', 'thetaFc', 'thetaWp', 'ecSalinity'] as const;
        const missing = required.filter((k) => num(ctx[k]) === null);
        if (missing.length > 0) {
          return notAvailable(toolName, a, labelAr, labelEn,
            'درجة صحة الحقل غير متاحة: قياسات لازمة ناقصة (خضرة/عطش/حرارة غطاء/رطوبة/ملوحة). لن تُخترع درجة بديلة.',
            'Field health score unavailable: required measurements are missing (greenness/thirst/canopy heat/moisture/salinity). No substitute score is invented.');
        }
        try {
          const res = await fetchFieldIntelligenceFromPython({
            ndvi: ctx.currentNDVI,
            savi: num(ctx.savi) ?? undefined,
            fc: num(ctx.fc) ?? undefined,
            esi: ctx.currentESI,
            canopyFeverC: ctx.canopyTempAnomalyC,
            thetaRoot: ctx.thetaRoot,
            thetaFc: ctx.thetaFc,
            thetaWp: ctx.thetaWp,
            ecSalinity: ctx.ecSalinity,
            hardpanDetected: typeof ctx.hardpanDetected === 'boolean' ? ctx.hardpanDetected : undefined,
            socGKg: num(ctx.socGKg) ?? undefined,
            flashDroughtCount: num(ctx.flashDroughtCount) ?? undefined,
            tempAnomaly: num(ctx.tempAnomaly) ?? undefined,
          });
          if (!res?.intelligence) throw new Error('Python engine returned no score');
          return {
            name: toolName, labelAr, labelEn, status: 'success', input: a,
            output: { provenance: 'python_engine_estimate', ...res.intelligence },
            summaryAr: `درجة صحة الحقل: ${fmtDisplayNum(res.intelligence.overall_score)}/100 (تقدير من القياسات الممررة).`,
            summaryEn: `Field health score: ${fmtDisplayNum(res.intelligence.overall_score)}/100 (estimate from provided measurements).`,
          };
        } catch (err) {
          return toolError(toolName, a, labelAr, labelEn, err);
        }
      }

      // --------------------------------------------------------------------
      case 'fetch_5year_field_history': {
        const labelAr = 'تاريخ الحقل';
        const labelEn = 'Field history';
        const area = num(ctx.areaFeddan);
        if (!hasCoords(ctx) || area === null) {
          return notAvailable(toolName, a, labelAr, labelEn,
            'لا توجد إحداثيات/مساحة حقل حقيقية ممررة، فلا يوجد تاريخ يمكن جلبه لهذا الحقل.',
            'No real field coordinates/area were provided, so there is no field history to fetch.');
        }
        try {
          const { ingest5YearFieldHistoryFromPython } = await import('@/lib/pythonBridgeClient');
          const historyResult = await ingest5YearFieldHistoryFromPython({
            fieldId: ctx.fieldId || `FIELD_${ctx.lat.toFixed(4)}_${ctx.lon.toFixed(4)}`,
            lat: ctx.lat, lon: ctx.lon, areaFeddan: area,
            soilType: ctx.soilType || undefined,
            irrigationSystem: ctx.irrigationType || undefined,
          });
          return {
            name: toolName, labelAr, labelEn, status: 'success', input: a,
            output: { provenance: 'python_engine', ...historyResult },
            summaryAr: 'تاريخ الحقل كما هو، دون إضافة مواسم أو أحداث مخترعة.',
            summaryEn: 'Field history as-is, with no invented seasons or events.',
          };
        } catch (err) {
          return toolError(toolName, a, labelAr, labelEn, err);
        }
      }

      default: {
        const err: any = new Error(`Unknown tool name: ${toolName}`);
        err.code = 'unknown_tool';
        return toolError(toolName, a, 'الأداة الذكية', 'Smart Tool', err);
      }
    }
  } catch (err: any) {
    return toolError(toolName, a, 'الأداة الذكية', 'Smart Tool', err);
  }
}
