// ==============================================================================
// BlinkFarms — Deterministic chat brain (no LLM required)
//
// Rules + templates over (a) the field context actually passed by the app and
// (b) the same agent tools the Groq path uses. A tool either executes from
// real inputs or returns not_available/error; this module formats that result
// verbatim-ish (numbers + provenance) and never fills a gap with a guess.
// Anything missing is stated as «غير متاح» / "unavailable" with what is needed.
//
// Pure module: the tool executor is injected, so tests run offline with stubs
// and the route injects the real executeAgentTool.
// ==============================================================================

export type ChatLang = 'ar' | 'en';

export interface ToolResultLike {
  id?: string;
  name: string;
  labelAr: string;
  labelEn: string;
  status: 'success' | 'error' | 'not_available';
  input: any;
  output: any;
  summaryAr: string;
  summaryEn: string;
}

export type ExecuteToolFn = (
  toolName: string,
  args: Record<string, any>,
  context: Record<string, any>
) => Promise<ToolResultLike>;

export type DeterministicDisclosure = 'not_configured' | 'groq_unreachable' | 'groq_rejected';

export interface DeterministicReply {
  reply: string;
  intent: string;
  invokedTools: ToolResultLike[];
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null;

/** Arabic-Indic digits + Arabic percent sign -> ASCII, for parsing only. */
export function normalizeDigits(s: string): string {
  return (s || '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/٫/g, '.')
    .replace(/٪/g, '%');
}

// Canonical crop name (understood by agentTools) -> aliases seen in chat.
// Longest alias wins, so فول سوداني beats فول and ذرة رفيعة beats ذرة.
const CROP_ALIASES: Array<[string, string[]]> = [
  ['فول سوداني', ['فول سوداني', 'الفول السوداني', 'peanut', 'groundnut']],
  ['بنجر السكر', ['بنجر السكر', 'بنجر سكر', 'بنجر', 'sugar beet']],
  ['عباد شمس', ['عباد شمس', 'عباد الشمس', 'دوار الشمس', 'sunflower']],
  ['سورجم', ['سورجم', 'ذرة رفيعة', 'ذره رفيعه', 'sorghum']],
  ['برسيم', ['برسيم حجازي', 'برسيم بلدي', 'برسيم مسقاوي', 'برسيم', 'clover', 'berseem', 'alfalfa']],
  ['قمح', ['القمح', 'قمح', 'غلة', 'wheat']],
  ['أرز', ['الأرز', 'الارز', 'أرز', 'الرز', 'رز', 'rice', 'paddy']],
  ['ذرة', ['الذرة', 'ذرة صفراء', 'ذرة بيضاء', 'ذرة', 'ذره', 'maize', 'corn']],
  ['بطاطس', ['البطاطس', 'بطاطس', 'potato']],
  ['بطاطا', ['البطاطا', 'بطاطا', 'sweet potato']],
  ['فول', ['الفول البلدي', 'فول بلدي', 'الفول', 'فول', 'faba']],
  ['شعير', ['الشعير', 'شعير', 'barley']],
  ['سمسم', ['السمسم', 'سمسم', 'sesame']],
  ['طماطم', ['الطماطم', 'طماطم', 'tomato']],
  ['بصل', ['البصل', 'بصل', 'onion']],
  ['قطن', ['القطن', 'قطن', 'cotton']],
  ['ثوم', ['الثوم', 'ثوم', 'garlic']],
  ['خيار', ['الخيار', 'خيار', 'cucumber']],
  ['قصب السكر', ['قصب السكر', 'قصب', 'sugarcane']],
  ['عدس', ['العدس', 'عدس', 'lentil']],
  ['حمص', ['الحمص', 'حمص', 'chickpea']],
  ['لوبيا', ['اللوبيا', 'لوبيا', 'cowpea']],
  ['فاصوليا', ['الفاصوليا', 'فاصوليا', 'dry bean']],
  ['باذنجان', ['الباذنجان', 'باذنجان', 'eggplant']],
  ['فلفل', ['الفلفل', 'فلفل', 'pepper']],
  ['بطيخ', ['البطيخ', 'بطيخ', 'watermelon']],
  ['زيتون', ['الزيتون', 'زيتون', 'olive']],
  ['مانجو', ['المانجو', 'مانجو', 'mango']],
  ['نخل', ['نخيل البلح', 'النخل', 'نخل', 'date palm']],
  ['عنب', ['العنب', 'عنب', 'grape']],
  ['موالح', ['الموالح', 'برتقال', 'ليمون', 'citrus', 'orange', 'lemon']],
  ['كتان', ['الكتان', 'كتان', 'flax']],
  ['شوفان', ['الشوفان', 'شوفان', 'oats']],
  ['كانولا', ['الكانولا', 'كانولا', 'canola']],
  ['كينوا', ['الكينوا', 'كينوا', 'quinoa']],
  ['فول الصويا', ['فول الصويا', 'صويا', 'soybean', 'soy']],
];

export function extractCrop(message: string): string | null {
  const q = normalizeDigits(message).toLowerCase();
  let best: { crop: string; len: number } | null = null;
  for (const [crop, aliases] of CROP_ALIASES) {
    for (const alias of aliases) {
      if (q.includes(alias.toLowerCase()) && (!best || alias.length > best.len)) {
        best = { crop, len: alias.length };
      }
    }
  }
  return best?.crop ?? null;
}

function parsePercentNear(q: string): number | null {
  const m = q.match(/(\d+(?:\.\d+)?)\s*%/) || q.match(/(\d+(?:\.\d+)?)\s*(?:في المية|في المئة|بالمية|percent)/);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v >= 0 && v <= 100 ? v : null;
}

function parseHeatwaveC(q: string): number | null {
  if (/درجتين/.test(q)) return 2;
  const wordNums: Record<string, number> = { 'درجة واحدة': 1, 'ثلاث درجات': 3, 'أربع درجات': 4, 'خمس درجات': 5 };
  for (const [w, v] of Object.entries(wordNums)) if (q.includes(w)) return v;
  const m =
    q.match(/\+\s*(\d+(?:\.\d+)?)\s*(?:°|درجة|درجات|c\b)/) ||
    q.match(/(\d+(?:\.\d+)?)\s*(?:درجة|درجات|°c|degrees)/);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v > 0 && v <= 15 ? v : null;
}

function parseSalinity(q: string): string | null {
  if (/ملوحة (شديدة|عالية جدًا|عالية جدا)|severe salinity/.test(q)) return 'severe';
  if (/ملوحة متوسطة|moderate salinity/.test(q)) return 'moderate';
  if (/ملوحة (خفيفة|قليلة|منخفضة)|low salinity/.test(q)) return 'low';
  if (/ملوحة (طبيعية|عادية)|normal salinity/.test(q)) return 'normal';
  return null;
}

const PROVENANCE_LABEL: Record<string, [string, string]> = {
  local_model_estimate: ['تقدير نموذج محلي من معاملات الكتالوج، ليس قياسًا ميدانيًا', 'local model estimate from catalog parameters, not a field measurement'],
  python_engine_estimate: ['تقدير محرك Python من المدخلات الممررة', 'Python engine estimate from the provided inputs'],
  python_engine: ['محرك Python', 'Python engine'],
  internal_estimate_not_official: ['جدول إرشادات داخلي تقديري — ليست رسمية وليست من وزارة الزراعة', 'internal estimated guidance table — not official, not from the Ministry of Agriculture'],
};

const FIELD_LABEL: Record<string, [string, string]> = {
  expectedYieldRatio: ['نسبة العائد المتوقع', 'expected yield ratio'],
  totalYieldPenaltyPercent: ['إجمالي خصم العائد %', 'total yield penalty %'],
  salinityPenaltyPercent: ['خصم الملوحة %', 'salinity penalty %'],
  waterDeficitPenaltyPercent: ['خصم نقص المياه %', 'water-deficit penalty %'],
  waterDemandM3Feddan: ['الاحتياج المائي التقديري م³/فدان', 'estimated water demand m³/feddan'],
  salinityThresholdDsM: ['عتبة تحمل الملوحة dS/m', 'salinity threshold dS/m'],
  isSalinityCompatible: ['متوافق مع الملوحة المفترضة', 'compatible with assumed salinity'],
  totalWaterSavedPercent: ['توفير مياه تقديري %', 'estimated water saved %'],
  totalWaterSavedM3Feddan: ['توفير مياه تقديري م³/فدان', 'estimated water saved m³/feddan'],
  ureaBagsSavedPerFeddan: ['يوريا موفرة تقديريًا شيكارة/فدان', 'estimated urea saved bags/feddan'],
  fertilizerSavingsEgp: ['توفير سماد تقديري جنيه', 'estimated fertilizer savings EGP'],
  sixSeasonSequenceAr: ['تسلسل المواسم', 'season sequence'],
  strategyTitleAr: ['الاستراتيجية', 'strategy'],
  topsisScore: ['درجة TOPSIS', 'TOPSIS score'],
  observationDate: ['تاريخ الرصد', 'observation date'],
  canopyTempAnomalyC: ['فرق حرارة الغطاء °C', 'canopy temp anomaly °C'],
  isFlashDroughtAlert: ['تنبيه جفاف مفاجئ', 'flash-drought alert'],
  rootZoneMoistureMm: ['رطوبة منطقة الجذور ملم', 'root-zone moisture mm'],
  prescribedIrrigationMmToday: ['جرعة ري اليوم المحسوبة ملم', 'computed irrigation dose today mm'],
  evaporativeStressIndex: ['مؤشر الإجهاد التبخيري ESI', 'evaporative stress index'],
  currentNDVI: ['NDVI الحالي', 'current NDVI'],
  plantingWindowAr: ['ميعاد الزراعة', 'planting window'],
  fertilizationScheduleAr: ['التسميد', 'fertilization'],
  pestsAndDiseasesAr: ['الآفات والأمراض', 'pests & diseases'],
  avgCostPerFeddanEgp: ['تكلفة تقديرية جنيه/فدان', 'estimated cost EGP/feddan'],
  expectedYieldPerFeddan: ['عائد متوقع تقديري', 'estimated expected yield'],
  expectedRevenuePerFeddanEgp: ['إيراد تقديري جنيه/فدان', 'estimated revenue EGP/feddan'],
  netProfitPerFeddanEgp: ['صافي ربح تقديري جنيه/فدان', 'estimated net profit EGP/feddan'],
  overall_score: ['الدرجة الكلية /100', 'overall score /100'],
  disclaimerAr: ['تنبيه المصدر', 'source note'],
  disclaimerEn: ['تنبيه المصدر', 'source note'],
};

const SKIP_KEYS = new Set(['provenance', 'status', 'reason', 'error', 'saved', 'topicRequested', 'cropName', 'cropNameAr']);

/** Format a tool result: summary first, then its actual numbers/fields + source. */
export function formatToolResult(tool: ToolResultLike, lang: ChatLang): string {
  const ar = lang === 'ar';
  const lines: string[] = [ar ? tool.summaryAr : tool.summaryEn];
  const out = tool.output && typeof tool.output === 'object' ? tool.output : {};
  const unavailableKeys: string[] = [];
  const rows: string[] = [];

  const walk = (obj: Record<string, any>, depth: number) => {
    for (const [k, v] of Object.entries(obj)) {
      if (rows.length >= 14 || SKIP_KEYS.has(k)) continue;
      if (v === null || v === undefined) {
        if (depth === 0) unavailableKeys.push(FIELD_LABEL[k]?.[ar ? 0 : 1] || k);
        continue;
      }
      if (typeof v === 'number' && Number.isFinite(v)) {
        rows.push(`• ${FIELD_LABEL[k]?.[ar ? 0 : 1] || k}: **${v}**`);
      } else if (typeof v === 'boolean') {
        rows.push(`• ${FIELD_LABEL[k]?.[ar ? 0 : 1] || k}: **${v ? (ar ? 'نعم' : 'yes') : ar ? 'لا' : 'no'}**`);
      } else if (typeof v === 'string' && v.trim() && v.length <= 600) {
        rows.push(`• ${FIELD_LABEL[k]?.[ar ? 0 : 1] || k}: ${v.trim()}`);
      } else if (v && typeof v === 'object' && !Array.isArray(v) && depth < 1) {
        walk(v, depth + 1);
      }
    }
  };
  if (tool.status === 'success') walk(out, 0);
  if (rows.length) lines.push(rows.join('\n'));
  if (unavailableKeys.length) {
    lines.push(ar ? `• غير متاح من الأداة: ${unavailableKeys.join('، ')}` : `• Unavailable from the tool: ${unavailableKeys.join(', ')}`);
  }
  const prov = typeof out.provenance === 'string' ? PROVENANCE_LABEL[out.provenance] : null;
  if (prov) lines.push(ar ? `المصدر: ${prov[0]}.` : `Source: ${prov[1]}.`);
  else if (typeof out.provenance === 'string') lines.push(ar ? `المصدر: ${out.provenance}.` : `Source: ${out.provenance}.`);
  return lines.join('\n');
}

/** Available vs unavailable field facts, exactly as passed by the app. */
export function fieldFacts(ctx: Record<string, any>, lang: ChatLang): { available: string[]; unavailable: string[] } {
  const ar = lang === 'ar';
  const available: string[] = [];
  const unavailable: string[] = [];
  const add = (labelAr: string, labelEn: string, value: string | null) => {
    const label = ar ? labelAr : labelEn;
    if (value !== null) available.push(`• ${label}: **${value}**`);
    else unavailable.push(label);
  };
  const lat = num(ctx.lat);
  const lon = num(ctx.lon);
  add('اسم الحقل', 'Field name', str(ctx.fieldName));
  add('المساحة (فدان)', 'Area (feddans)', num(ctx.areaFeddan) !== null ? String(ctx.areaFeddan) : null);
  add('إحداثيات الحقل', 'Field coordinates',
    lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
      ? ar ? 'متاحة وممررة للأدوات (لا تُعرض رقميًا)' : 'available, passed to tools (not shown numerically)'
      : null);
  add('المحصول السابق', 'Previous crop', str(ctx.previousCrop));
  add('نوع التربة', 'Soil type', str(ctx.soilType));
  add('مستوى الملوحة المسجل', 'Recorded salinity level', str(ctx.salinityRiskLevel));
  add('ملوحة مقاسة EC (dS/m)', 'Measured salinity EC (dS/m)', num(ctx.ecSalinity) !== null ? String(ctx.ecSalinity) : null);
  add('نظام الري', 'Irrigation system', str(ctx.irrigationType));
  add('طبقة صماء (من إجاباتك، بلا عمق مقاس)', 'Hardpan (from your answers, no measured depth)',
    typeof ctx.hardpanDetected === 'boolean'
      ? ctx.hardpanDetected ? (ar ? 'مشتبه بها' : 'suspected') : ar ? 'غير مشتبه بها' : 'not suspected'
      : null);
  add('ملخص الطقس الممرر', 'Provided weather summary', str(ctx.weatherSummary));
  add('رطوبة التربة الحالية θ', 'Current soil moisture θ', num(ctx.thetaCurrent) !== null ? String(ctx.thetaCurrent) : null);
  add('NDVI الحالي', 'Current NDVI', num(ctx.currentNDVI) !== null ? String(ctx.currentNDVI) : null);
  add('مؤشر الإجهاد ESI', 'Stress index ESI', num(ctx.currentESI) !== null ? String(ctx.currentESI) : null);
  add('فرق حرارة الغطاء °C', 'Canopy temp anomaly °C', num(ctx.canopyTempAnomalyC) !== null ? String(ctx.canopyTempAnomalyC) : null);
  return { available, unavailable };
}

function disclosureFooter(lang: ChatLang, disclosure: DeterministicDisclosure): string {
  if (lang === 'ar') {
    const why =
      disclosure === 'not_configured'
        ? 'نموذج المحادثة غير مهيأ على الخادم'
        : disclosure === 'groq_unreachable'
          ? 'تعذر الوصول لنموذج المحادثة'
          : 'رُفض رد النموذج لأنه احتوى أرقامًا لا مصدر لها في بيانات الحقل/الأدوات';
    return `\n\n— وضع حتمي (قواعد + أدوات، بدون نموذج لغوي) لأن ${why}. الأرقام أعلاه من بيانات الحقل الممررة أو الأدوات المذكورة فقط، و«غير متاح» تعني غياب البيانات فعلًا.`;
  }
  const why =
    disclosure === 'not_configured'
      ? 'the chat model is not configured on the server'
      : disclosure === 'groq_unreachable'
        ? 'the chat model is unreachable'
        : 'the model reply was rejected for numbers with no source in field data/tools';
  return `\n\n— Deterministic mode (rules + tools, no language model) because ${why}. Numbers above come only from the provided field data or the named tools; "unavailable" means the data is genuinely missing.`;
}

const CAPABILITIES_AR =
  'أقدر أجاوب من بيانات حقلّك الممررة والأدوات عن: حالة الحقل وبياناته المتاحة/غير المتاحة، جرعة الري (لو قياسات الرطوبة متاحة)، عطش/بيانات الحقل من المحرك، خطة الدورة الزراعية، سيناريو «ماذا لو» (نقص مياه %/حرارة/محصول بديل)، تجربة محصول مع الملوحة، مواعيد/تسميد/آفات/اقتصاديات محصول (إرشادات داخلية تقديرية، ليست رسمية)، درجة صحة الحقل، وتاريخ الحقل. أي بيانات غائبة هقول «غير متاح» صراحة بدل التخمين.';
const CAPABILITIES_EN =
  'I can answer from your provided field data and tools about: field status (available vs unavailable data), irrigation dose (when moisture inputs exist), thirst/telemetry from the engine, rotation plan, what-if scenarios (water cut % / heatwave / alternate crop), crop trials under salinity, planting/fertilizer/pests/economics per crop (internal estimates, not official), field health score, and field history. Missing data is stated as unavailable, never guessed.';

export async function deterministicReply(opts: {
  message: string;
  lang: ChatLang;
  context: Record<string, any>;
  executeTool: ExecuteToolFn;
  disclosure: DeterministicDisclosure;
}): Promise<DeterministicReply> {
  const { lang, context: ctx, executeTool, disclosure } = opts;
  const ar = lang === 'ar';
  const raw = opts.message || '';
  const q = normalizeDigits(raw).toLowerCase();
  const crop = extractCrop(raw);
  const invokedTools: ToolResultLike[] = [];

  const runTool = async (intent: string, toolName: string, args: Record<string, any>): Promise<DeterministicReply> => {
    const tool = await executeTool(toolName, args, ctx);
    invokedTools.push(tool);
    return { reply: formatToolResult(tool, lang) + disclosureFooter(lang, disclosure), intent, invokedTools };
  };
  const plain = (intent: string, text: string): DeterministicReply => ({
    reply: text + disclosureFooter(lang, disclosure),
    intent,
    invokedTools,
  });

  // Greeting / help — short, no field recitation.
  if (/^\s*(السلام عليكم|سلام|أهلا|اهلا|مرحبا|صباح الخير|مساء الخير|hi|hello|hey)(?=\s|$|[!،.؟?])/.test(q) && q.length <= 40) {
    return plain('greeting', ar ? `أهلاً بك! ${CAPABILITIES_AR}` : `Hello! ${CAPABILITIES_EN}`);
  }
  if (/تقدر تعمل|بتعمل ايه|بتعمل إيه|مساعدة|help|what can you do/.test(q)) {
    return plain('help', ar ? CAPABILITIES_AR : CAPABILITIES_EN);
  }

  // Proposed field update — tool records a proposal only, never a save.
  if (/(غيّر|غير|عدّل|عدل|حدّث|حدث|سجّل|سجل|update|change|set)(?=\s|$)/.test(q) &&
      /(مساحة|فدان|ري|تربة|محصول سابق|area|feddan|irrigation|soil|previous crop)/.test(q) &&
      !/ماذا لو|what if/.test(q)) {
    const args: Record<string, any> = {};
    const areaMatch = q.match(/(\d+(?:\.\d+)?)\s*(?:فدان|feddan)/);
    if (areaMatch) args.area_feddan = Number(areaMatch[1]);
    const irr = q.match(/(تنقيط|غمر|رش|بيفوت|drip|flood|sprinkler|center pivot)/);
    if (irr) args.irrigation_type = irr[1];
    if (/محصول سابق|previous crop/.test(q) && crop) args.previous_crop = crop;
    const soil = q.match(/(طينية|رملية|صفراء|clay|sandy|loam)/);
    if (soil) args.soil_type = soil[1];
    return runTool('update_field', 'update_field_parameters', args);
  }

  // What-if scenario — needs at least one explicit lever.
  if (/ماذا لو|what if|لو (قللت|قللنا|نقصت|خفضت|زادت الحرارة|ارتفعت الحرارة)|نقص المياه|عجز مياه|موجة حر|heatwave|water cut/.test(q)) {
    const pct = parsePercentNear(q);
    const heat = parseHeatwaveC(q);
    if (pct === null && heat === null && !crop) {
      return plain('what_if_clarify', ar
        ? 'غير متاح تشغيل «ماذا لو» بدون سيناريو محدد. حدّد واحدًا على الأقل: نقص مياه بنسبة (مثال: ماذا لو قللت المياه ٢٠٪؟)، أو ارتفاع حرارة (مثال: +٢ درجة)، أو محصول بديل بالاسم.'
        : 'A what-if run is unavailable without a specific scenario. Give at least one lever: water cut percent (e.g. "what if water drops 20%?"), heatwave (e.g. +2°C), or an alternate crop by name.');
    }
    return runTool('what_if', 'simulate_what_if_scenario', {
      water_cut_percent: pct ?? 0,
      heatwave_c: heat ?? 0,
      ...(crop ? { alternate_crop: crop } : {}),
    });
  }

  // Rotation plan.
  if (/دورة زراعية|دورة|خطة زراعية|rotation|أزرع ايه السنة|ازرع ايه/.test(q)) {
    const goal = /توفير (مياه|ماء)|water saving|save water/.test(q)
      ? 'water_saving'
      : /ربح|profit/.test(q)
        ? 'profit'
        : /تربة|soil health/.test(q)
          ? 'soil_health'
          : 'balanced';
    const pct = parsePercentNear(q);
    const heat = parseHeatwaveC(q);
    return runTool('rotation', 'run_topsis_rotation_optimizer', {
      primary_goal: goal,
      water_cut_percent: pct ?? 0,
      heatwave_c: heat ?? 0,
    });
  }

  // Per-crop guidance (internal estimate table via tool).
  const topic = /ميعاد|امتى|إمتى|موعد زراعة|planting|when.*plant/.test(q)
    ? 'planting_window'
    : /تسميد|سماد|يوريا|fertiliz/.test(q)
      ? 'fertilization_schedule'
      : /آفات|افات|أمراض|امراض|دودة|حشرة|pest|disease/.test(q)
        ? 'pests_and_diseases'
        : /ربح|تكلفة|تكاليف|عائد|اقتصاد|سعر|profit|cost|revenue|roi/.test(q)
          ? 'economic_roi'
          : null;
  if (topic) {
    if (!crop) {
      return plain('guidance_no_crop', ar
        ? 'غير متاح: لم تذكر محصولًا، ولا توجد عندي أسعار رسمية أو إرشادات عامة بلا محصول. اذكر المحصول بالاسم (مثال: تسميد القمح؟) وسأرجع بالإرشادات الداخلية التقديرية مع وصفها بأنها ليست رسمية.'
        : 'Unavailable: no crop was named, and I have no official prices or crop-less guidance. Name the crop (e.g. "wheat fertilization?") and I will return the internal estimated guidance, labelled not official.');
    }
    return runTool('guidance', 'query_ithmar_knowledge_base', { crop_name: crop, topic });
  }

  // Why this crop (XAI rationale via engine).
  if (crop && /ليه|لماذا|سبب اختيار|why/.test(q)) {
    return runTool('explain_crop', 'explain_crop_decision_xai', { crop_name: crop });
  }

  // Crop trial under salinity/water.
  if (crop && /لو زرعت|ازرع|أزرع|ينفع|تجربة|محاكاة|simulate|plant/.test(q)) {
    const pct = parsePercentNear(q);
    const cut = /نقص|قلل|خفض|عجز|deficit|cut/.test(q);
    const salinity = parseSalinity(q);
    return runTool('crop_trial', 'simulate_crop_scenario', {
      crop_name: crop,
      ...(salinity ? { salinity_level: salinity } : {}),
      water_availability_percent: pct === null ? 100 : cut ? 100 - pct : pct,
    });
  }

  // Field health score / history.
  if (/درجة (صحة )?الحقل|مؤشر صحة|field (health )?score/.test(q)) {
    return runTool('field_score', 'compute_field_intelligence_score', {});
  }
  if (/تاريخ الحقل|السنوات الماضية|field history/.test(q)) {
    return runTool('field_history', 'fetch_5year_field_history', {});
  }

  // Irrigation dose — tool decides from real moisture inputs or not_available.
  if (/أروي|اروي|جرعة ري|(^|\s)(الري|ري)(\s|$|؟|\?)|irrigat|watering/.test(q)) {
    return runTool('irrigation', 'get_smart_irrigation_prescription', {
      ...(str(ctx.irrigationType) ? { irrigation_type: ctx.irrigationType } : {}),
    });
  }

  // Weather: only the summary actually provided, with its limits stated.
  if (/طقس|weather|مطر|rain/.test(q)) {
    const summary = str(ctx.weatherSummary);
    if (summary) {
      return plain('weather_provided', ar
        ? `ملخص الطقس الممرر من حالة الحقل: ${summary}\nالمصدر: بيانات التطبيق الممررة؛ تاريخ هذا الملخص غير متاح عندي، فلا أعامله كتوقع لحظي.`
        : `Weather summary provided by field state: ${summary}\nSource: app-provided data; its date is unavailable to me, so I do not treat it as a live forecast.`);
    }
    return plain('weather_unavailable', ar
      ? 'غير متاح: لا يوجد ملخص طقس ممرر لحقلك في هذه المحادثة، ولن أخترع توقعًا. افتح بطاقة الطقس في التطبيق أولًا ثم اسألني، أو اسأل عن بيانات الحقل من المحرك.'
      : 'Unavailable: no weather summary was provided for your field in this chat, and I will not invent a forecast. Open the weather card in the app first, or ask for engine telemetry.');
  }

  // Telemetry / thirst / vegetation.
  if (/عطش|رطوبة|حرارة الغطاء|ndvi|esi|قمر|بيانات الحقل الحالية|telemetry|drought|thirst|moisture/.test(q)) {
    return runTool('telemetry', 'fetch_nasa_drought_telemetry', { include_14day_forecast: false });
  }

  // Field status summary.
  if (/حالة الحقل|بيانات الحقل|ملخص الحقل|field status|field data|summary/.test(q)) {
    const { available, unavailable } = fieldFacts(ctx, lang);
    const parts: string[] = [];
    parts.push(ar ? 'بيانات الحقل الممررة فعليًا من التطبيق:' : 'Field data actually provided by the app:');
    parts.push(available.length ? available.join('\n') : ar ? '• لا شيء ممرر بعد.' : '• Nothing provided yet.');
    if (unavailable.length) {
      parts.push(ar ? `غير متاح (لم يُمرَّر): ${unavailable.join('، ')}.` : `Unavailable (not provided): ${unavailable.join(', ')}.`);
    }
    return plain('field_status', parts.join('\n'));
  }

  // Soil / salinity / hardpan from recorded context only.
  if (/تربة|ملوحة|صماء|انضغاط|soil|salinity|hardpan/.test(q)) {
    const lines: string[] = [];
    const soilType = str(ctx.soilType);
    const salinity = str(ctx.salinityRiskLevel);
    const ec = num(ctx.ecSalinity);
    lines.push(ar
      ? `• نوع التربة: ${soilType ? `**${soilType}** (مسجل في حالة الحقل)` : 'غير متاح (لم يُسجَّل)'}`
      : `• Soil type: ${soilType ? `**${soilType}** (recorded in field state)` : 'unavailable (not recorded)'}`);
    lines.push(ar
      ? `• مستوى الملوحة المسجل: ${salinity ? `**${salinity}**` : 'غير متاح'}${ec !== null ? `، وEC المقاسة/المسجلة **${ec} dS/m**` : '، وEC غير متاحة'}`
      : `• Recorded salinity level: ${salinity ? `**${salinity}**` : 'unavailable'}${ec !== null ? `, recorded EC **${ec} dS/m**` : ', EC unavailable'}`);
    lines.push(ar
      ? `• الطبقة الصماء: ${typeof ctx.hardpanDetected === 'boolean'
          ? ctx.hardpanDetected
            ? 'مشتبه بها من إجاباتك، بدون عمق مقاس — التأكد يحتاج فحصًا ميدانيًا'
            : 'غير مشتبه بها حسب إجاباتك، لا قياس ميداني'
          : 'غير متاح (لم تُسجَّل إجابة عنها)'}`
      : `• Hardpan: ${typeof ctx.hardpanDetected === 'boolean'
          ? ctx.hardpanDetected
            ? 'suspected from your answers, no measured depth — needs a field check'
            : 'not suspected per your answers, not a field measurement'
          : 'unavailable (no recorded answer)'}`);
    return plain('soil', lines.join('\n'));
  }

  // A named crop with no other intent: full internal guidance via tool.
  if (crop) {
    return runTool('guidance_all', 'query_ithmar_knowledge_base', { crop_name: crop, topic: 'all' });
  }

  // Unknown: honest scope, no invented answer.
  const { unavailable } = fieldFacts(ctx, lang);
  return plain('unknown', ar
    ? `غير متاح عندي إجابة موثقة عن هذا السؤال في الوضع الحتمي، ولن أخمن. ${CAPABILITIES_AR}${unavailable.length ? `\nبيانات ناقصة حاليًا تحدّ الإجابات: ${unavailable.join('، ')}.` : ''}`
    : `I have no grounded answer to that in deterministic mode, and I will not guess. ${CAPABILITIES_EN}${unavailable.length ? `\nCurrently missing data limiting answers: ${unavailable.join(', ')}.` : ''}`);
}
