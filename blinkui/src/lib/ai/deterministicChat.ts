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

import {
  areaUnitLabel,
  convertAreaFeddan,
  convertAreaToFeddan,
  convertPerArea,
  formatArea,
  formatQuantity,
  isAreaUnit,
  perAreaLabel,
  type AreaUnit,
} from '../units';

export type ChatLang = 'ar' | 'en';

/** Display unit from context; anything unrecognised is feddan. */
export function contextAreaUnit(ctx: Record<string, any> | null | undefined): AreaUnit {
  return isAreaUnit(ctx?.areaUnit) ? ctx.areaUnit : 'feddan';
}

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

export type DeterministicDisclosure = 'not_configured' | 'groq_unreachable' | 'groq_rejected' | 'none';

export interface DeterministicReply {
  reply: string;
  /** First intent kind (back-compat); `intents` carries the full plan. */
  intent: string;
  intents: string[];
  invokedTools: ToolResultLike[];
}

export interface HistoryTurn {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * User-visible text rules, applied to every generated reply/label:
 * - never names the upstream weather provider or any competition;
 * - no emoji (text replies stay text; components use SVG icons);
 * - one numeral system: Western digits 123, % after the number;
 * - Latin/number/unit runs inside Arabic text are wrapped in Unicode
 *   bidi isolates (LRI..PDI) so RTL rendering never reorders them
 *   (e.g. «الملوحة 1.2 dS/m» or a date «2026-12-10»); Arabic runs inside
 *   English text get RLI..PDI. Idempotent: existing isolates are
 *   stripped first, so re-cleaning rendered text is safe.
 */
const LRI = '\u2066';
const RLI = '\u2067';
const PDI = '\u2069';
const EMOJI_RE = /(?:[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0F\u200D])/g;
// A Latin word / number with its attached unit or %: NDVI, FAO-56, Python,
// 1.2 dS/m, 20%, +2°C, 2026-12-10, 85/100, ~50km, 2,100 m³
const LATIN_RUN_RE =
  /[~+\-]?(?:\d{1,2}:\d{2}(?::\d{2})?|[A-Za-z][A-Za-z0-9]*(?:[-_/.][A-Za-z0-9]+)*|\d[\d,]*(?:\.\d+)?(?:[-/]\d[\d,]*(?:\.\d+)?)*(?:,\s?[~+\-]?\d[\d,]*(?:\.\d+)?)*)(?:\s?(?:%|°C|°|dS\/m|m³|km|mm|cm|k|m))?/g;
const ARABIC_RUN_RE = /[\u0600-\u06FF]+(?: [\u0600-\u06FF]+)*/g;
// Markdown links / code spans / bare URLs must not gain isolate chars inside.
const PROTECTED_RE = /(`[^`\n]*`|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+)/g;

function isolateRuns(text: string, lang: ChatLang): string {
  return text
    .split(PROTECTED_RE)
    .map((seg, i) => {
      if (i % 2 === 1) return seg; // protected segment
      return lang === 'ar'
        ? seg.replace(LATIN_RUN_RE, (m) => `${LRI}${m}${PDI}`)
        : seg.replace(ARABIC_RUN_RE, (m) => `${RLI}${m}${PDI}`);
    })
    .join('');
}

export function cleanVisible(
  text: string,
  lang: ChatLang,
  opts?: { isolate?: boolean }
): string {
  const ar = lang === 'ar';
  let out = (text || '')
    .replace(/[\u2066-\u2069]/g, '')
    .replace(/fetch_nasa_drought_telemetry/gi, ar ? 'بيانات الحقل' : 'field data')
    .replace(/NASA\s*POWER/gi, ar ? 'طقس تاريخي' : 'historical weather')
    .replace(/Space\s*Apps(\s*Challenge)?/gi, '')
    .replace(/\bNASA\b/gi, ar ? 'بيانات مناخية' : 'climate data')
    .replace(/ناسا/g, 'بيانات مناخية')
    // Internal implementation names are not an answer (r12): the farmer
    // reads «المحرك» / "the engine", never the runtime it is written in.
    .replace(/محرك\s*Python/gi, 'المحرك')
    .replace(/Python\s+engine/gi, 'engine')
    .replace(/\bPython\b/g, ar ? 'المحرك' : 'engine')
    // Sequence arrows point with the reading direction.
    .replace(/[➔➜→]/g, ar ? '←' : '→')
    .replace(EMOJI_RE, '')
    // One numeral system in generated text: Western digits.
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',')
    .replace(/٪/g, '%')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([،.؛:؟!%])/g, '$1')
    .replace(/^ +/gm, '')
    .replace(/ +$/gm, '');
  if (opts?.isolate !== false) out = isolateRuns(out, lang);
  return out;
}

/** Display number: Western digits, grouped, at most 3 decimals, no trailing zeros. */
export function fmtDisplayNum(v: number): string {
  return v.toLocaleString('en-US', { maximumFractionDigits: 3 });
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null;

/** Arabic-Indic digits + Arabic percent sign -> ASCII, for parsing only. */
export function normalizeDigits(s: string): string {
  return (s || '')
    .replace(/[\u2066-\u2069]/g, '')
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
  local_model_estimate: ['تقدير نموذج محلي — ليس قياسًا', 'local model estimate — not a measurement'],
  python_engine_estimate: ['تقدير المحرك', 'engine estimate'],
  python_engine: ['المحرك', 'engine'],
  internal_estimate_not_official: ['إرشادات داخلية تقديرية — ليست رسمية', 'internal estimated guidance — not official'],
};

const FIELD_LABEL: Record<string, [string, string]> = {
  expectedYieldRatio: ['العائد المتوقع', 'expected yield'],
  totalYieldPenaltyPercent: ['إجمالي خصم العائد', 'total yield penalty'],
  salinityPenaltyPercent: ['خصم الملوحة', 'salinity penalty'],
  waterDeficitPenaltyPercent: ['خصم نقص المياه', 'water-deficit penalty'],
  waterDemandM3Feddan: ['الاحتياج المائي التقديري', 'estimated water demand'],
  salinityThresholdDsM: ['عتبة تحمل الملوحة (dS/m)', 'salinity threshold (dS/m)'],
  isSalinityCompatible: ['متوافق مع الملوحة المفترضة', 'compatible with assumed salinity'],
  totalWaterSavedPercent: ['توفير مياه تقديري', 'estimated water saved'],
  totalWaterSavedM3Feddan: ['توفير مياه تقديري', 'estimated water saved'],
  ureaBagsSavedPerFeddan: ['يوريا موفرة تقديريًا', 'estimated urea saved'],
  fertilizerSavingsEgp: ['توفير سماد تقديري (جنيه)', 'estimated fertilizer savings (EGP)'],
  sixSeasonSequenceAr: ['تسلسل المواسم', 'season sequence'],
  strategyTitleAr: ['الاستراتيجية', 'strategy'],
  topsisScore: ['درجة TOPSIS', 'TOPSIS score'],
  observationDate: ['تاريخ الرصد', 'observation date'],
  canopyTempAnomalyC: ['فرق حرارة الغطاء (°C)', 'canopy temp anomaly (°C)'],
  isFlashDroughtAlert: ['تنبيه جفاف مفاجئ', 'flash-drought alert'],
  rootZoneMoistureMm: ['رطوبة منطقة الجذور (مم)', 'root-zone moisture (mm)'],
  prescribedIrrigationMmToday: ['جرعة ري اليوم المحسوبة (مم)', 'computed irrigation dose today (mm)'],
  irrigationDepthDegraded: ['عمق الري تقدير متدهور (>100 مم)', 'irrigation depth is a degraded estimate (>100 mm)'],
  irrigationDepthRangeLowMm: ['أدنى مجال حساسية العمق المعلن (مم)', 'declared depth sensitivity range, low (mm)'],
  irrigationDepthRangeHighMm: ['أعلى مجال حساسية العمق المعلن (مم)', 'declared depth sensitivity range, high (mm)'],
  irrigationCalibration: ['معايرة جرعة الري', 'irrigation dose calibration'],
  measurementAgeDays: ['عمر القياس الميداني (أيام)', 'field measurement age (days)'],
  splitRemainderMm: ['باقي الجرعة بعد الحد الأقصى — قسّم بعد إعادة فحص (مم)', 'remainder above single-dose bound — split after re-check (mm)'],
  saturationWarning: ['تحذير تشبع التربة', 'soil saturation warning'],
  esiUnavailableReason: ['سبب غياب مؤشر العطش', 'why the stress index is unavailable'],
  ndviBasis: ['أساس قيمة NDVI', 'NDVI value basis'],
  ndviCoveragePercent: ['تغطية عينات NDVI داخل الحدود (%)', 'NDVI sample coverage inside boundary (%)'],
  ndviAgeDays: ['عمر مشهد NDVI (أيام)', 'NDVI scene age (days)'],
  salinityLevel: ['مستوى الملوحة المفترض', 'assumed salinity level'],
  assumedEcDsM: ['EC مفترضة (dS/m) — ليست قياسًا', 'assumed EC (dS/m) — not measured'],
  waterAvailabilityPercent: ['الماء المتاح المفترض', 'assumed water availability'],
  evaporativeStressIndex: ['مؤشر إجهاد العطش ESI (أقل = عطشان أكثر)', 'evaporative stress index ESI (lower = thirstier)'],
  currentNDVI: ['مؤشر خضرة النبات NDVI', 'vegetation greenness index NDVI'],
  plantingWindowAr: ['ميعاد الزراعة', 'planting window'],
  fertilizationScheduleAr: ['التسميد', 'fertilization'],
  pestsAndDiseasesAr: ['الآفات والأمراض', 'pests & diseases'],
  expectedYieldPerFeddan: ['عائد متوقع تقديري', 'estimated expected yield'],
  economicsAr: ['الاقتصاديات', 'economics'],
  economicsEn: ['الاقتصاديات', 'economics'],
  overall_score: ['الدرجة الكلية (من 100)', 'overall score (of 100)'],
  disclaimerAr: ['تنبيه المصدر', 'source note'],
  disclaimerEn: ['تنبيه المصدر', 'source note'],
};

// Enum tool values shown in the reply language, never as raw codes.
const ENUM_VALUE_LABEL: Record<string, [string, string]> = {
  uncalibrated_model: ['نموذج غير معاير ميدانيًا', 'uncalibrated model'],
  field_measurement_applied: ['مصححة بقياس ميداني مؤرخ', 'corrected by a dated field measurement'],
  field_measurement_stale: ['قياس ميداني قديم — لم يُطبق', 'stale field measurement — not applied'],
  polygon_mean: ['متوسط عينات داخل حدود الحقل', 'sample mean inside the field boundary'],
  point: ['بكسل نقطة المركز', 'centre-point pixel'],
  point_fallback: ['بكسل نقطة المركز (بديل معلن)', 'centre-point pixel (declared fallback)'],
  caller_supplied: ['قيمة مرسلة من المستدعي', 'caller-supplied value'],
  night: ['ليل — لا إشعاع شمسي للقياس', 'night — no solar radiation to measure'],
  stale_ndvi: ['مشهد NDVI قديم', 'stale NDVI scene'],
  no_ndvi: ['لا NDVI متاح', 'no NDVI available'],
  other: ['سبب غير مصنف من المحرك', 'unclassified engine reason'],
};

const SKIP_KEYS = new Set(['provenance', 'status', 'reason', 'error', 'saved', 'topicRequested', 'cropName', 'cropNameAr', 'note', 'meta',
  // Meaningless alone (r12 telemetry wall): the unclassified ESI reason.
  // Calibration stays a row unless the summary already states it.
  'esiUnavailableReason']);
/** Null keys that are noise in an «unavailable» list, not missing facts. */
const UNAVAILABLE_SKIP = new Set([
  'splitRemainderMm', 'measurementAgeDays', 'ndviCoveragePercent',
  'fertilizerSavingsEgp',
  'irrigationDepthRangeLowMm', 'irrigationDepthRangeHighMm',
  'saturationWarning', 'irrigationDepthDegraded',
]);
/** Decision numbers first; the reply is scanned top-down (r12). */
const ROW_PRIORITY = [
  'prescribedIrrigationMmToday', 'currentNDVI', 'evaporativeStressIndex',
  'rootZoneMoistureMm', 'observationDate', 'ndviAgeDays',
  'sixSeasonSequenceAr', 'totalWaterSavedPercent', 'overall_score',
];
// Disclaimer is shown once, in the reply language (both keys exist in output).
const DISCLAIMER_KEYS = new Set(['disclaimerAr', 'disclaimerEn']);

// Per-area tool fields: source basis is in the key name. Values are
// converted to the display unit and the label carries that unit, so a
// hectare user never reads a per-feddan number labelled hectare (or
// vice versa). Numerator per known key; unknown per-area keys still
// convert by key pattern with a generic label.
const PER_AREA_NUMERATOR: Record<string, [string, string]> = {
  waterDemandM3Feddan: ['م³', 'm³'],
  totalWaterSavedM3Feddan: ['م³', 'm³'],
  ureaBagsSavedPerFeddan: ['شيكارة', 'bags'],
};

function perAreaBasis(key: string): AreaUnit | null {
  if (/PerFeddan|M3Feddan|FeddanEgp|_feddan|EgpFeddan/.test(key)) return 'feddan';
  if (/KgHa|M3Ha|PerHa|_ha$/.test(key)) return 'hectare';
  return null;
}

/**
 * Catalog yield strings carry an explicit per-feddan range
 * («18 - 22 إردب / فدان»); scale that range (and a parenthetical
 * per-feddan range after it) to the display unit. Ranges without an
 * explicit area basis (e.g. number of cuts) are never scaled.
 */
export function convertYieldString(text: string, unit: AreaUnit, ar: boolean): string {
  if (unit === 'feddan') return text;
  let matched = false;
  const scaled = text.replace(
    /(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)([^()]*?)\/\s*فدان/g,
    (_m, a: string, b: string, mid: string) => {
      matched = true;
      const lo = formatQuantity(convertPerArea(Number(a), 'feddan', unit));
      const hi = formatQuantity(convertPerArea(Number(b), 'feddan', unit));
      return `${lo} - ${hi}${mid}/ ${areaUnitLabel(unit, ar)}`;
    }
  );
  if (!matched) return text;
  return scaled.replace(
    /\((\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)([^)]*)\)/g,
    (_m, a: string, b: string, rest: string) => {
      const lo = formatQuantity(convertPerArea(Number(a), 'feddan', unit));
      const hi = formatQuantity(convertPerArea(Number(b), 'feddan', unit));
      return `(${lo} - ${hi}${rest}/${areaUnitLabel(unit, ar)})`;
    }
  );
}

/** Format a tool result: summary first, then its actual numbers/fields + source. */
export function formatToolResult(tool: ToolResultLike, lang: ChatLang, unit: AreaUnit = 'feddan'): string {
  const ar = lang === 'ar';
  const lines: string[] = [cleanVisible(ar ? tool.summaryAr : tool.summaryEn, lang)];
  const out = tool.output && typeof tool.output === 'object' ? tool.output : {};
  const unavailableKeys: string[] = [];
  const rows: Array<{ key: string; text: string }> = [];
  let prosePerFeddan = false;
  const labelFor = (k: string): string => {
    const base = FIELD_LABEL[k]?.[ar ? 0 : 1] || k;
    // Yield string carries its own converted basis; no label suffix.
    if (k === 'expectedYieldPerFeddan') return base;
    const basis = perAreaBasis(k);
    if (!basis) return base;
    const numerator = PER_AREA_NUMERATOR[k];
    return numerator
      ? `${base} (${perAreaLabel(numerator[0], numerator[1], unit, ar)})`
      : `${base} (${ar ? 'لكل' : 'per'} ${areaUnitLabel(unit, ar)})`;
  };

  const walk = (obj: Record<string, any>, depth: number) => {
    for (const [k, v] of Object.entries(obj)) {
      if (rows.length >= 10 || SKIP_KEYS.has(k)) continue;
      if (k === 'irrigationCalibration' && /معاير|calibrat/i.test(lines[0])) continue;
      // Catalog money never renders (r11 econ): even if a tool emitted a
      // per-feddan cost/revenue/profit estimate, profit exists only from
      // user-entered inputs echoed as such.
      if (/(Profit|Revenue|Cost)PerFeddanEgp$|EgpEstimate$/.test(k)) continue;
      if (DISCLAIMER_KEYS.has(k) && k !== (ar ? 'disclaimerAr' : 'disclaimerEn')) continue;
      if (v === null || v === undefined) {
        if (depth === 0 && !UNAVAILABLE_SKIP.has(k)) unavailableKeys.push(labelFor(k));
        continue;
      }
      if (typeof v === 'number' && !Number.isFinite(v)) {
        if (depth === 0 && !UNAVAILABLE_SKIP.has(k)) unavailableKeys.push(labelFor(k));
      } else if (typeof v === 'number') {
        const basis = perAreaBasis(k);
        const shown =
          k === 'expectedYieldRatio'
            ? `${fmtDisplayNum(Math.round(v * 100))}%`
            : k === 'areaFeddan'
              ? (formatArea(v, unit, ar) ?? fmtDisplayNum(v))
              : basis
                ? (formatQuantity(convertPerArea(v, basis, unit)) ?? fmtDisplayNum(v))
                : `${fmtDisplayNum(v)}${/Percent$/.test(k) ? '%' : ''}`;
        rows.push({ key: k, text: `- ${labelFor(k)}: **${shown}**` });
      } else if (typeof v === 'boolean') {
        // Absence of a warning is not a fact row (keeps the reply scannable).
        if (!v && (k === 'saturationWarning' || k === 'irrigationDepthDegraded')) continue;
        rows.push({ key: k, text: `- ${labelFor(k)}: **${v ? (ar ? 'نعم' : 'yes') : ar ? 'لا' : 'no'}**` });
      } else if (typeof v === 'string' && v.trim() && v.length <= 600) {
        if (k === 'fertilizationScheduleAr' || k === 'fertilizationScheduleEn') {
          prosePerFeddan = true;
        }
        const enumText = ENUM_VALUE_LABEL[v.trim()]?.[ar ? 0 : 1];
        if (v.trim().length > 12 && lines[0].includes(v.trim().slice(0, 40))) continue;
        const text = k === 'expectedYieldPerFeddan'
          ? convertYieldString(v.trim(), unit, ar)
          : enumText ?? v.trim();
        rows.push({ key: k, text: `- ${labelFor(k)}: ${cleanVisible(text, lang)}` });
      } else if (v && typeof v === 'object' && !Array.isArray(v) && depth < 1) {
        walk(v, depth + 1);
      }
    }
  };
  if (tool.status === 'success') walk(out, 0);
  if (rows.length) {
    const rank = (k: string) => {
      const i = ROW_PRIORITY.indexOf(k);
      return i === -1 ? ROW_PRIORITY.length : i;
    };
    const shown = [...rows].sort((a, b) => rank(a.key) - rank(b.key)).slice(0, 8);
    lines.push(shown.map((r) => r.text).join('\n'));
  }
  // Catalog prose doses are written per feddan and contain percentages
  // and counts that must NOT scale, so they stay verbatim and labelled
  // with the exact factor instead of a blind rewrite.
  if (prosePerFeddan && unit !== 'feddan') {
    lines.push(
      unit === 'hectare'
        ? ar
          ? 'ملحوظة وحدة: أرقام نص التسميد للفدان؛ للهكتار اضرب في 2.38. الأرقام المنظمة أعلاه بالهكتار.'
          : 'Unit note: fertilization text amounts are per feddan; multiply by 2.38 for per hectare. Structured numbers above are per hectare.'
        : ar
          ? 'ملحوظة وحدة: أرقام نص التسميد للفدان؛ للمتر المربع اقسم على 4,200.83. الأرقام المنظمة أعلاه بالمتر المربع.'
          : 'Unit note: fertilization text amounts are per feddan; divide by 4,200.83 for per m². Structured numbers above are per m².'
    );
  }
  if (unavailableKeys.length) {
    // Short, capped: the missing facts that matter, not a wall (r12).
    const shown = unavailableKeys.slice(0, 4);
    const extra = unavailableKeys.length - shown.length;
    const tail = extra > 0 ? (ar ? ` (+${extra} غيرها)` : ` (+${extra} more)`) : '';
    lines.push('', ar ? `غير متاح: ${shown.join('، ')}${tail}.` : `Unavailable: ${shown.join(', ')}${tail}.`);
  }
  const prov = typeof out.provenance === 'string' ? PROVENANCE_LABEL[out.provenance] : null;
  if (prov) lines.push(ar ? `المصدر: ${prov[0]}.` : `Source: ${prov[1]}.`);
  else if (typeof out.provenance === 'string') lines.push(ar ? `المصدر: ${cleanVisible(out.provenance, lang)}.` : `Source: ${cleanVisible(out.provenance, lang)}.`);
  return cleanVisible(lines.join('\n'), lang);
}

/**
 * Available vs unavailable field facts, exactly as passed by the app.
 * Round 10 display only: same values, same «غير متاح» set, same
 * warnings — grouped under short headings with short labels so the
 * reply scans line by line instead of one dense block. `available`
 * carries the grouped display lines; `unavailable` stays the flat
 * label list (other replies join it), `unavailableByGroup` is the
 * same labels grouped one short line per group.
 */
/** Stored enum codes in the reply language, never raw (r12: clay/flood/maize). */
const ENUM_FACT_LABEL: Record<string, [string, string]> = {
  clay: ['طينية', 'clay'], sandy: ['رملية', 'sandy'], loam: ['طميية', 'loam'],
  silt: ['غرينية', 'silty'], clay_loam: ['طينية طميية', 'clay loam'],
  flood: ['غمر', 'flood'], drip: ['تنقيط', 'drip'], sprinkler: ['رش', 'sprinkler'],
  pivot: ['محوري', 'pivot'], furrow: ['خطوط', 'furrow'],
  normal: ['طبيعية', 'normal'], low: ['خفيفة', 'low'],
  moderate: ['متوسطة', 'moderate'], high: ['عالية', 'high'], severe: ['شديدة', 'severe'],
  wheat: ['قمح', 'wheat'], maize: ['ذرة', 'maize'], rice: ['أرز', 'rice'],
  clover: ['برسيم', 'clover'], clover_berseem: ['برسيم', 'clover'],
  potato: ['بطاطس', 'potato'], tomato: ['طماطم', 'tomato'], onion: ['بصل', 'onion'],
  cotton: ['قطن', 'cotton'], faba_bean: ['فول بلدي', 'faba bean'],
  sugar_beet: ['بنجر سكر', 'sugar beet'], barley: ['شعير', 'barley'],
};
export function enumLabel(value: unknown, lang: ChatLang): string {
  const v = str(value);
  if (!v) return '';
  return ENUM_FACT_LABEL[v.toLowerCase()]?.[lang === 'ar' ? 0 : 1] ?? v;
}

export function fieldFacts(
  ctx: Record<string, any>,
  lang: ChatLang
): { available: string[]; unavailable: string[]; unavailableByGroup: string[] } {
  const ar = lang === 'ar';
  type Entry = { group: number; label: string; value: string | null };
  const entries: Entry[] = [];
  const add = (group: number, labelAr: string, labelEn: string, value: string | null) => {
    entries.push({ group, label: ar ? labelAr : labelEn, value });
  };
  const GROUPS: Array<[string, string]> = [
    ['الحقل', 'Field'],
    ['المحصول', 'Crop'],
    ['التربة والري', 'Soil & irrigation'],
    ['الطقس والمؤشرات', 'Weather & indices'],
  ];
  const lat = num(ctx.lat);
  const lon = num(ctx.lon);
  add(0, 'الاسم', 'Name', str(ctx.fieldName));
  add(0, 'المساحة', 'Area',
    num(ctx.areaFeddan) !== null && ctx.areaFeddan > 0
      ? formatArea(ctx.areaFeddan, contextAreaUnit(ctx), ar)
      : null);
  add(0, 'الإحداثيات', 'Coordinates',
    lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
      ? ar ? 'متاحة' : 'available'
      : null);
  const CROP_LABEL: Record<string, [string, string]> = {
    wheat: ['قمح', 'Wheat'], maize: ['ذرة', 'Maize'], rice: ['أرز', 'Rice'],
    clover_berseem: ['برسيم', 'Clover'], sugar_beet: ['بنجر سكر', 'Sugar beet'],
    potato: ['بطاطس', 'Potato'], tomato: ['طماطم', 'Tomato'], onion: ['بصل', 'Onion'],
    cotton: ['قطن', 'Cotton'], faba_bean: ['فول بلدي', 'Faba bean'],
    barley: ['شعير', 'Barley'], sorghum: ['ذرة رفيعة', 'Sorghum'],
    soybean: ['فول صويا', 'Soybean'], peanut: ['فول سوداني', 'Peanut'],
    sunflower: ['عباد شمس', 'Sunflower'], garlic: ['ثوم', 'Garlic'],
    cucumber: ['خيار', 'Cucumber'], pepper: ['فلفل', 'Pepper'],
    eggplant: ['باذنجان', 'Eggplant'], watermelon: ['بطيخ', 'Watermelon'],
    alfalfa: ['برسيم حجازي', 'Alfalfa'], sugarcane: ['قصب سكر', 'Sugarcane'],
    citrus: ['موالح', 'Citrus'], olive: ['زيتون', 'Olive'],
    date_palm: ['نخيل بلح', 'Date palm'], grape: ['عنب', 'Grape'],
    mango: ['مانجو', 'Mango'], banana: ['موز', 'Banana'],
  };
  const cropId = str(ctx.currentCropId);
  add(1, 'المحصول الحالي', 'Current crop',
    cropId ? (CROP_LABEL[cropId]?.[ar ? 0 : 1] ?? cropId) : null);
  const plantingDate = str(ctx.plantingDate);
  const dap = plantingDate && /^\d{4}-\d{2}-\d{2}$/.test(plantingDate)
    ? Math.floor((Date.now() - new Date(`${plantingDate}T00:00:00Z`).getTime()) / 86_400_000)
    : null;
  add(1, 'تاريخ الزراعة', 'Planting date',
    plantingDate && dap !== null && dap >= 0
      ? ar ? `${plantingDate} (منذ ${dap} يوم)` : `${plantingDate} (${dap} days ago)`
      : null);
  add(1, 'المحصول السابق', 'Previous crop',
    str(ctx.previousCrop) ? enumLabel(ctx.previousCrop, lang) : null);
  add(2, 'نوع التربة', 'Soil type',
    str(ctx.soilType) ? enumLabel(ctx.soilType, lang) : null);
  add(2, 'الملوحة المسجلة', 'Recorded salinity',
    str(ctx.salinityRiskLevel) ? enumLabel(ctx.salinityRiskLevel, lang) : null);
  add(2, 'EC مقاسة (dS/m)', 'Measured EC (dS/m)',
    num(ctx.ecSalinity) !== null && ctx.ecSalinity >= 0 && ctx.ecSalinity <= 30
      ? fmtDisplayNum(ctx.ecSalinity) : null);
  add(2, 'نظام الري', 'Irrigation',
    str(ctx.irrigationType) ? enumLabel(ctx.irrigationType, lang) : null);
  add(2, 'طبقة صماء (إجاباتك)', 'Hardpan (your answers)',
    typeof ctx.hardpanDetected === 'boolean'
      ? ctx.hardpanDetected ? (ar ? 'مشتبه بها' : 'suspected') : ar ? 'غير مشتبه بها' : 'not suspected'
      : null);
  add(3, 'الطقس', 'Weather', str(ctx.weatherSummary) ? cleanVisible(str(ctx.weatherSummary)!, lang) : null);
  add(3, 'رطوبة التربة θ', 'Soil moisture θ',
    num(ctx.thetaCurrent) !== null && ctx.thetaCurrent >= 0 && ctx.thetaCurrent <= 0.8
      ? fmtDisplayNum(ctx.thetaCurrent) : null);
  add(3, 'NDVI (أعلى = أخضر أكثر)', 'NDVI (higher = greener)',
    num(ctx.currentNDVI) !== null && ctx.currentNDVI >= -1 && ctx.currentNDVI <= 1
      ? fmtDisplayNum(ctx.currentNDVI) : null);
  add(3, 'ESI (أقل = عطشان أكثر)', 'ESI (lower = thirstier)',
    num(ctx.currentESI) !== null && ctx.currentESI >= 0 && ctx.currentESI <= 1
      ? fmtDisplayNum(ctx.currentESI) : null);
  add(3, 'فرق حرارة الغطاء (°C)', 'Canopy anomaly (°C)', num(ctx.canopyTempAnomalyC) !== null ? fmtDisplayNum(ctx.canopyTempAnomalyC) : null);

  const available: string[] = [];
  const unavailableByGroup: string[] = [];
  GROUPS.forEach(([gAr, gEn], gi) => {
    const inGroup = entries.filter((e) => e.group === gi);
    const shown = inGroup.filter((e) => e.value !== null);
    if (shown.length) {
      // Markdown list items + blank line after the group header: single
      // newlines collapse in the chat renderer, so '•' lines became one
      // dense paragraph in the UI (round 10 screenshot proof).
      if (available.length) available.push('');
      available.push(`**${ar ? gAr : gEn}**`, '');
      for (const e of shown) available.push(`- ${e.label}: **${e.value}**`);
    }
    const missing = inGroup.filter((e) => e.value === null).map((e) => e.label);
    // Two labels per short line max — never one dense unavailable line.
    for (let i = 0; i < missing.length; i += 2) {
      const pair = missing.slice(i, i + 2).join(ar ? '، ' : ', ');
      unavailableByGroup.push(
        i === 0 ? `- ${ar ? gAr : gEn}: ${pair}` : `- ${pair}`
      );
    }
  });
  const unavailable = entries.filter((e) => e.value === null).map((e) => e.label);
  return { available, unavailable, unavailableByGroup };
}

export function disclosureFooter(lang: ChatLang, disclosure: DeterministicDisclosure): string {
  if (disclosure === 'none') return '';
  if (lang === 'ar') {
    const why =
      disclosure === 'not_configured'
        ? 'النموذج غير مهيأ'
        : disclosure === 'groq_unreachable'
          ? 'تعذر الوصول لنموذج المحادثة'
          : 'رُفض رد بلا مصدر';
    return `\n\n— وضع حتمي (${why}): الأرقام من الأدوات فقط.`;
  }
  const why =
    disclosure === 'not_configured'
      ? 'model not configured'
      : disclosure === 'groq_unreachable'
        ? 'model unreachable'
        : 'unsourced reply rejected';
  return `\n\n— Deterministic mode (${why}): numbers from tools only.`;
}

const CAPABILITIES_AR =
  'جرّب: «أروي النهاردة ولا لأ؟» · «حالة حقلّي؟» · «بدائل الدورة بعد محصولي؟»\nالناقص = «غير متاح»، من غير تخمين.';
const CAPABILITIES_EN =
  'Try: "Should I irrigate today?" · "How is my field?" · "Rotation after my crop?"\nMissing = "unavailable", never guessed.';

// ==============================================================================
// Deterministic intent routing — the programmatic brain.
//
// The model never chooses tools. This router classifies the message (multi-
// intent, follow-ups from history, cancellation, confirmation, ambiguity)
// and decides exactly which documented tools run, with which arguments.
// Precedence that matters, learned from a real defect: an irrigation
// question containing «امتى/ميعاد» («أروي القمح امتى؟») used to match the
// planting-window topic first and answer with a planting date. Irrigation
// signals therefore outrank generic time words, and a bare «امتى؟» is a
// clarification, never a guessed topic.
// ==============================================================================

export type IntentKind =
  | 'greeting' | 'help' | 'cancel' | 'confirm_none' | 'update_confirm_request'
  | 'update_field' | 'what_if' | 'what_if_clarify' | 'rotation' | 'irrigation'
  | 'guidance' | 'guidance_clarify' | 'explain_crop' | 'crop_trial'
  | 'field_score' | 'field_history' | 'weather' | 'telemetry' | 'field_status'
  | 'soil' | 'concept' | 'clarify' | 'market' | 'unknown';

export interface PlannedIntent {
  kind: IntentKind;
  /** Documented tool this intent runs, if any. Absent = answered/clarified
   *  deterministically with no tool call (no excess invocation). */
  tool?: string;
  args?: Record<string, any>;
  crop?: string | null;
  topic?: string;
  concept?: string;
  /** Position of the signal in the message, for multi-intent ordering. */
  at: number;
}

const MAX_INTENTS = 3;

/** Normalize client history ({sender|role, text|content}) to bounded turns. */
export function normalizeHistory(raw: unknown): HistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  const out: HistoryTurn[] = [];
  for (const h of raw.slice(-12)) {
    const content =
      typeof h?.content === 'string' ? h.content : typeof h?.text === 'string' ? h.text : '';
    if (!content.trim()) continue;
    out.push({
      role: h?.sender === 'assistant' || h?.role === 'assistant' ? 'assistant' : 'user',
      content: content.slice(0, 4000),
    });
  }
  return out;
}

function lastUserCrop(history: HistoryTurn[]): string | null {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role !== 'user') continue;
    const crop = extractCrop(history[i].content);
    if (crop) return crop;
  }
  return null;
}

/** Topic of the most recent user turn, so «وامتى؟» can follow up on it. */
function lastUserTopic(history: HistoryTurn[]): 'irrigation' | 'planting_window' | null {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role !== 'user') continue;
    const q = normalizeDigits(history[i].content).toLowerCase();
    if (IRRIGATION_RE.test(q)) return 'irrigation';
    if (PLANTING_RE.test(q)) return 'planting_window';
    return null;
  }
  return null;
}

// Signal patterns. Irrigation is checked before generic time words on purpose.
const IRRIGATION_RE =
  /أروي|اروي|أسقي|اسقي|سقي|ميعاد الري|موعد الري|جرعة (ال)?ري|الري(?=\s|$|؟|\?)|(^|\s)ري(?=\s|$|؟|\?)|أدي مي[هة]|ادي مي[هة]|مي[هة] قد ايه|irrigat|watering|how much water/;
const PLANTING_RE =
  /ميعاد الزراعة|موعد زراعة|ميعاد زراعة|امتى أزرع|امتى ازرع|إمتى أزرع|أزرع امتى|ازرع امتى|زراعة .* امتى|planting window|when (to|should i) plant|sowing (date|window)/;
const FERTILIZER_RE = /تسميد|سماد|يوريا|fertiliz/;
const PESTS_RE = /آفات|افات|أمراض|امراض|دودة|حشرة|pest|disease/;
const ECONOMICS_RE = /ربح|تكلفة|تكاليف|عائد|اقتصاد|سعر|profit|cost|revenue|roi/;
const CANCEL_RE =
  /بلاش|الغي|إلغاء|الغاء|متعملش|متغيرش|متعدلش|لا تغي|لا تعد|^\s*(لأ|لا|no|nope)\s*[.!؟?]*$|^\s*وقف\s*(كده|خلاص)?\s*[.!؟?]*$|cancel|never mind|forget it/;
const CONFIRM_RE =
  /^\s*(أكد|اكد|تأكيد|تمام أكد|ايوه أكد|أيوه أكد|confirm)(?=\s|$|[.!؟?،:])|^\s*(أيوه|ايوه|تمام|موافق|yes|ok|okay)\s*[.!؟?]*$/;
const CONCEPT_ASK_RE = /يعني ايه|يعني إيه|ايه هو|ايه هي|ما هو|ما هي|اشرح|explain|what is|what does .* mean/;

const CONCEPTS: Array<[string, RegExp, string, string]> = [
  ['ndvi', /ndvi|مؤشر الخضرة|خضرة النبات/i,
    'NDVI مؤشر خضرة: بيقارن انعكاس النبات للأشعة، وكل ما الرقم يعلى النبات أخضر وأنشط غالبًا. ده مؤشر من صورة/نموذج، مش قياس مباشر لصحة كل نبات في الحقل.',
    'NDVI is a greenness index from reflected light: higher usually means greener, more active plants. It is an image/model indicator, not a direct measurement of every plant.'],
  ['esi', /esi|إجهاد العطش|اجهاد العطش/i,
    'ESI مؤشر إجهاد عطش: كل ما الرقم يقل، النبات عطشان أكثر غالبًا. ده تقدير نموذج من بيانات مناخية، مش قياس رطوبة من التربة نفسها.',
    'ESI is a thirst-stress index: lower usually means thirstier plants. It is a model estimate from climate data, not a soil-moisture measurement.'],
  ['ec', /\bec\b|ملوحة|الملوحة/i,
    'الملوحة يعني أملاح ذائبة في التربة أو مياه الري، وبتتقاس بـ EC (dS/m). كل ما الرقم يعلى الأملاح أكثر والنبات يتعب أكثر. الرقم الموثوق قياس من عينة، مش تخمين.',
    'Salinity is dissolved salts in soil or irrigation water, measured as EC (dS/m). Higher means more salt and more plant stress. A trustworthy value is a sample measurement, not a guess.'],
  ['hardpan', /hardpan|طبقة صماء|الانضغاط|انضغاط/i,
    'الطبقة الصماء طبقة تربة مضغوطة تحت السطح بتصعّب نزول الجذور والمياه. وجودها من إجاباتك اشتباه، وعمقها الحقيقي محتاج فحص في الأرض.',
    'A hardpan is a compacted layer below the surface that blocks roots and water. From your answers it is only suspected; its real depth needs a field check.'],
  ['theta', /theta|رطوبة التربة|θ/i,
    'رطوبة التربة (θ) يعني نسبة المياه الموجودة في التربة دلوقتي. جرعة ري صادقة محتاجة قياس رطوبة فعلي، ومن غيره الرقم غير متاح.',
    'Soil moisture (θ) is how much water the soil holds right now. An honest irrigation dose needs a real moisture measurement; without one it is unavailable.'],
  ['feddan', /فدان|feddan/i,
    'الفدان وحدة مساحة مصرية: 1 فدان = 4,200.83 م² = 0.42 هكتار تقريبًا. العرض هنا بوحدتك المختارة من البروفايل، والتخزين والحساب بالفدان.',
    'The feddan is an Egyptian area unit: 1 feddan = 4,200.83 m² ≈ 0.42 hectare. Display here uses your profile unit; storage and calculation stay in feddan.'],
  ['hectare', /هكتار|hectare/i,
    'الهكتار وحدة مساحة: 1 هكتار = 10,000 م² = 2.38 فدان تقريبًا. العرض هنا بوحدتك المختارة من البروفايل، والتخزين والحساب بالفدان.',
    'A hectare is an area unit: 1 hectare = 10,000 m² ≈ 2.38 feddan. Display here uses your profile unit; storage and calculation stay in feddan.'],
  ['drip', /تنقيط|drip/i,
    'الري بالتنقيط بيوصل المياه نقطة نقطة جنب النبات بدل غمر الأرض كلها، فبيقلل الهدر غالبًا لكنه محتاج شبكة وصيانة.',
    'Drip irrigation delivers water drop by drop beside the plant instead of flooding the whole field, usually wasting less but needing a network and upkeep.'],
  ['compaction_fix', /انضغاط|طبقة صماء|compaction|hardpan/i,
    'علاج الانضغاط يبدأ بالتأكد: افحص عمق الطبقة المضغوطة في الأرض الأول، لأن التفتيت العميق بلا فحص ممكن يضر. عمومًا: متشتغلش والأرض مبلولة زيادة، قلّل مرور المعدات الثقيلة، وزوّد مادة عضوية/غطاء نباتي مع الوقت. دي إرشادات عامة مش وصفة لحقلّك — العمق والرطوبة عندك غير متاحين هنا.',
    'Fixing compaction starts with checking: confirm the compacted layer depth in the ground first, because deep loosening without a check can harm. Generally: avoid working very wet soil, reduce heavy machinery passes, and build organic matter/cover over time. This is general guidance, not a prescription for your field — your depth and moisture are unavailable here.'],
  ['topsis', /topsis|دورة زراعية/i,
    'الدورة الزراعية ترتيب محاصيل على مواسم متتالية عشان التربة والمياه والمخاطر يتوازنوا؛ الربح غير متاح بلا سعرك وتكلفتك ومحصولك. ترتيب التطبيق تقدير نموذج من مدخلاتك، مش وعد بنتيجة.',
    'A crop rotation sequences crops across seasons to balance soil, water, and risk; profit is unavailable without your price, cost, and yield. The app ordering is a model estimate from your inputs, not a promised outcome.'],
];

/** Parse a proposed field update out of a message (or our confirm prompt).
 *  Area may be stated in any unit; it is stored as feddan. */
export function parseFieldUpdate(q: string): Record<string, any> {
  const args: Record<string, any> = {};
  const areaMatch = q.match(
    /(\d+(?:\.\d+)?)\s*(فدان|feddan|هكتار|hectare|م²|م2|m²|m2|sqm)/
  );
  if (areaMatch) {
    const word = areaMatch[2];
    const stated: AreaUnit =
      word === 'هكتار' || word === 'hectare' ? 'hectare'
      : word === 'فدان' || word === 'feddan' ? 'feddan'
      : 'sqm';
    const feddan = convertAreaToFeddan(Number(areaMatch[1]), stated);
    if (feddan !== null && feddan > 0) {
      args.area_feddan = Number(feddan.toFixed(4));
    }
  }
  const irr = q.match(/(تنقيط|غمر|رش|بيفوت|drip|flood|sprinkler|center pivot)/);
  if (irr) args.irrigation_type = irr[1];
  const crop = extractCrop(q);
  if (/محصول سابق|previous crop/.test(q) && crop) args.previous_crop = crop;
  const soil = q.match(/(طينية|رملية|صفراء|clay|sandy|loam)/);
  if (soil) args.soil_type = soil[1];
  return args;
}

function describeUpdate(args: Record<string, any>, lang: ChatLang, unit: AreaUnit = 'feddan'): string {
  const ar = lang === 'ar';
  const parts: string[] = [];
  if (args.area_feddan !== undefined) {
    // Full precision: this line is re-parsed on confirmation, so the
    // shown value must convert back to the same feddan.
    const shown = `${formatQuantity(convertAreaFeddan(args.area_feddan, unit))} ${areaUnitLabel(unit, ar)}`;
    parts.push(ar ? `مساحة ${shown}` : `area ${shown}`);
  }
  if (args.irrigation_type) parts.push(ar ? `ري ${args.irrigation_type}` : `irrigation ${args.irrigation_type}`);
  if (args.previous_crop) parts.push(ar ? `محصول سابق ${args.previous_crop}` : `previous crop ${args.previous_crop}`);
  if (args.soil_type) parts.push(ar ? `تربة ${args.soil_type}` : `soil ${args.soil_type}`);
  return parts.join(ar ? '، ' : ', ');
}

/**
 * Pending confirmation = our own last assistant turn asked for it. The
 * proposal is re-parsed from that visible line, so state lives in the
 * conversation the user can see — never in hidden model memory.
 */
function pendingUpdate(history: HistoryTurn[]): Record<string, any> | null {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role !== 'assistant') continue;
    const content = normalizeDigits(history[i].content);
    if (/للتأكيد اكتب|reply "confirm"/i.test(content)) {
      const args = parseFieldUpdate(content.toLowerCase());
      return Object.keys(args).length ? args : null;
    }
    return null; // only the latest assistant turn can be pending
  }
  return null;
}

/**
 * Classify a message into a deterministic plan. Pure and exported so tests
 * (and any future caller) can assert routing without executing tools.
 */
export function classifyIntents(
  message: string,
  history: HistoryTurn[] = [],
  context: Record<string, any> = {}
): PlannedIntent[] {
  const raw = message || '';
  const q = normalizeDigits(raw).toLowerCase();
  const cropNow = extractCrop(raw);
  const crop = cropNow ?? lastUserCrop(history);
  const pending = pendingUpdate(history);
  const at = (re: RegExp): number => {
    const m = q.match(re);
    return m && m.index !== undefined ? m.index : -1;
  };

  // 1) Cancellation beats everything: a negated action must never execute.
  //    («لأ بلاش تغير المساحة» previously ran the update tool.)
  if (CANCEL_RE.test(q)) {
    const otherQuestion =
      /[؟?]/.test(q) && (IRRIGATION_RE.test(q) || FERTILIZER_RE.test(q) || PLANTING_RE.test(q)) &&
      !/تغير|تعدل|مساحة|update|change/.test(q);
    if (!otherQuestion) return [{ kind: 'cancel', at: 0 }];
  }

  // 2) Confirmation of a pending, user-visible proposal — or an explicit
  //    «أكد تحديث …» carrying its own values. Bare «تمام» with nothing
  //    pending clarifies instead of inventing an action.
  if (CONFIRM_RE.test(q)) {
    if (pending) {
      return [{ kind: 'update_field', tool: 'update_field_parameters', args: pending, at: 0 }];
    }
    const args = parseFieldUpdate(q);
    if (Object.keys(args).length && /تحديث|غير|عدل|مساحة|update|change/.test(q)) {
      return [{ kind: 'update_field', tool: 'update_field_parameters', args, at: 0 }];
    }
    if (q.length <= 30) return [{ kind: 'confirm_none', at: 0 }];
  }

  const intents: PlannedIntent[] = [];
  const push = (p: PlannedIntent) => {
    if (p.at < 0) p.at = q.length;
    if (!intents.some((i) => i.kind === p.kind && i.topic === p.topic && i.concept === p.concept)) {
      intents.push(p);
    }
  };

  // 3) Effectful field update: ask first, execute only after confirmation.
  const updateAt = at(/(غيّر|غير|عدّل|عدل|حدّث|حدث|سجّل|سجل|update|change|set)(?=\s|$)/);
  if (
    updateAt >= 0 &&
    /(مساحة|فدان|ري|تربة|محصول سابق|area|feddan|irrigation|soil|previous crop)/.test(q) &&
    !/ماذا لو|what if/.test(q)
  ) {
    push({ kind: 'update_confirm_request', args: parseFieldUpdate(q), at: updateAt });
  }

  // 4) Concept explanation — no tool, no field numbers. («يعني ايه NDVI؟»
  //    previously fetched telemetry instead of explaining.)
  if (CONCEPT_ASK_RE.test(q)) {
    const concept = CONCEPTS.find(([, re]) => re.test(q));
    if (concept) push({ kind: 'concept', concept: concept[0], at: at(CONCEPT_ASK_RE) });
    else if (!cropNow) push({ kind: 'clarify', topic: 'concept', at: at(CONCEPT_ASK_RE) });
  }

  // 5) What-if needs an explicit lever; otherwise clarify, never simulate 0.
  const whatIfAt = at(/ماذا لو|what if|لو (قللت|قللنا|نقصت|خفضت|زادت الحرارة|ارتفعت الحرارة)|نقص المياه|عجز مياه|موجة حر|heatwave|water cut/);
  if (whatIfAt >= 0) {
    const pct = parsePercentNear(q);
    const heat = parseHeatwaveC(q);
    if (pct === null && heat === null && !cropNow) {
      push({ kind: 'what_if_clarify', at: whatIfAt });
    } else {
      push({
        kind: 'what_if', tool: 'simulate_what_if_scenario', at: whatIfAt,
        args: { water_cut_percent: pct ?? 0, heatwave_c: heat ?? 0, ...(cropNow ? { alternate_crop: cropNow } : {}) },
      });
    }
  }

  // 5b) Market prices are not connected: say so, never route a price
  // question into crop guidance just because a crop was named (r12).
  if (/سعر|أسعار|price|prices|market/.test(q) && !/ربح|تكلفة|profit|cost/.test(q)) {
    return [{ kind: 'market', at: 0 }];
  }

  // 5c) «How do I fix compaction?» is a how-to, not a soil-facts dump.
  if (/(أعالج|اعالج|علاج|أصلح|اصلح|fix|treat|حل مشكلة)/.test(q) &&
      /انضغاط|طبقة صماء|compaction|hardpan/.test(q)) {
    push({ kind: 'concept', concept: 'compaction_fix', at: 0 });
    return intents;
  }

  // 6) Rotation plan (natural phrasings included, r12).
  const rotationAt = at(/دورة زراعية|بدائل الدورة|الدورة بعد|بعد محصولي|أزرع بعد|ازرع بعد|خطة زراعية|rotation|أزرع ايه|ازرع ايه|أزرع إيه/);
  if (rotationAt >= 0 && !CONCEPT_ASK_RE.test(q)) {
    const goal = /توفير (مياه|ماء)|water saving|save water/.test(q)
      ? 'water_saving'
      : /ربح|profit/.test(q) ? 'profit'
      : /تربة|soil health/.test(q) ? 'soil_health' : 'balanced';
    push({
      kind: 'rotation', tool: 'run_topsis_rotation_optimizer', at: rotationAt,
      args: { primary_goal: goal, water_cut_percent: parsePercentNear(q) ?? 0, heatwave_c: parseHeatwaveC(q) ?? 0 },
    });
  }

  // 7) Irrigation BEFORE any generic «امتى/ميعاد» reading (the defect).
  const irrigationAt = at(IRRIGATION_RE);
  const followUpWhen = /^\s*(طب\s*)?(و)?(امتى|إمتى|متى)\s*[؟?]?\s*$/.test(q);
  // «Should I irrigate today?» with a real field location runs the live
  // field-data path (same decision as the dashboard); the moisture-input
  // calculator only runs when real moisture inputs were passed, or when
  // there is no location to fetch live data for (r12: the quick prompt
  // used to dead-end on missing theta despite known coordinates).
  const hasCoords = num(context.lat) !== null && num(context.lon) !== null;
  const hasTheta = num(context.thetaCurrent) !== null;
  const irrigationTool = hasCoords && !hasTheta
    ? 'fetch_nasa_drought_telemetry'
    : 'get_smart_irrigation_prescription';
  if (irrigationAt >= 0 && !intents.some((i) => i.kind === 'update_confirm_request' && /ري/.test(q) && irrigationAt > updateAt && !/[؟?]/.test(q))) {
    push({
      kind: 'irrigation', tool: irrigationTool, crop, at: irrigationAt,
      args: irrigationTool === 'fetch_nasa_drought_telemetry'
        ? { include_14day_forecast: false }
        : { ...(str(context.irrigationType) ? { irrigation_type: context.irrigationType } : {}) },
    });
  } else if (followUpWhen && lastUserTopic(history) === 'irrigation') {
    push({ kind: 'irrigation', tool: irrigationTool, crop, at: 0, args: {} });
  }

  // 8) Per-crop guidance topics. Planting requires an explicit planting
  //    signal; a bare «امتى» next to a crop is ambiguous (زراعة؟ ري؟ حصاد؟).
  const guidanceTopics: Array<[string, RegExp]> = [
    ['planting_window', PLANTING_RE],
    ['fertilization_schedule', FERTILIZER_RE],
    ['pests_and_diseases', PESTS_RE],
    ['economic_roi', ECONOMICS_RE],
  ];
  for (const [topic, re] of guidanceTopics) {
    const topicAt = at(re);
    if (topicAt < 0) continue;
    if (topic === 'economic_roi' && intents.some((i) => i.kind === 'rotation')) continue;
    if (crop) {
      push({ kind: 'guidance', tool: 'query_ithmar_knowledge_base', topic, crop, at: topicAt, args: { crop_name: crop, topic } });
    } else {
      push({ kind: 'guidance_clarify', topic, at: topicAt });
    }
  }
  if (followUpWhen && lastUserTopic(history) === 'planting_window' && crop) {
    push({ kind: 'guidance', tool: 'query_ithmar_knowledge_base', topic: 'planting_window', crop, at: 0, args: { crop_name: crop, topic: 'planting_window' } });
  }

  // 9) Why this crop / crop trial (incl. elliptical follow-ups).
  const whyAt = at(/ليه|لماذا|سبب اختيار|why/);
  if (whyAt >= 0 && crop && !CONCEPT_ASK_RE.test(q)) {
    push({ kind: 'explain_crop', tool: 'explain_crop_decision_xai', crop, at: whyAt, args: { crop_name: crop } });
  }
  const trialAt = at(/لو زرعت|ينفع|تجربة|محاكاة|simulate/);
  const salinityFollowUp = parseSalinity(q) !== null && !cropNow && !!crop && q.length <= 60;
  if ((trialAt >= 0 && crop) || salinityFollowUp) {
    const pct = parsePercentNear(q);
    const cut = /نقص|قلل|خفض|عجز|deficit|cut/.test(q);
    const salinity = parseSalinity(q);
    push({
      kind: 'crop_trial', tool: 'simulate_crop_scenario', crop, at: trialAt >= 0 ? trialAt : 0,
      args: {
        crop_name: crop,
        ...(salinity ? { salinity_level: salinity } : {}),
        water_availability_percent: pct === null ? 100 : cut ? 100 - pct : pct,
      },
    });
  } else if (trialAt >= 0 && !crop) {
    push({ kind: 'clarify', topic: 'crop_trial', at: trialAt });
  }

  // 10) Field score / history / weather / telemetry / status / soil.
  const scoreAt = at(/درجة (صحة )?الحقل|مؤشر صحة|field (health )?score/);
  if (scoreAt >= 0) push({ kind: 'field_score', tool: 'compute_field_intelligence_score', args: {}, at: scoreAt });
  const historyAt = at(/تاريخ الحقل|السنوات الماضية|field history/);
  if (historyAt >= 0) push({ kind: 'field_history', tool: 'fetch_5year_field_history', args: {}, at: historyAt });
  const weatherAt = at(/طقس|weather|مطر|rain/);
  if (weatherAt >= 0) push({ kind: 'weather', at: weatherAt });
  const telemetryAt = at(/عطش|حرارة الغطاء|قمر|بيانات الحقل الحالية|telemetry|drought|thirst/);
  const moistureAt = at(/رطوبة/);
  if ((telemetryAt >= 0 || (moistureAt >= 0 && !CONCEPT_ASK_RE.test(q))) && !intents.some((i) => i.kind === 'irrigation')) {
    push({ kind: 'telemetry', tool: 'fetch_nasa_drought_telemetry', args: { include_14day_forecast: false }, at: telemetryAt >= 0 ? telemetryAt : moistureAt });
  }
  const statusAt = at(/حالة الحقل|حالة حقل|الحقل عامل|أخبار الحقل|اخبار الحقل|بيانات الحقل|بيانات حقل|ملخص الحقل|ملخص حقل|field status|field data|how is my field|how's my field|my field doing|summary/);
  if (statusAt >= 0) push({ kind: 'field_status', at: statusAt });
  const soilAt = at(/تربة|ملوحة|صماء|انضغاط|soil|salinity|hardpan/);
  if (soilAt >= 0 && !CONCEPT_ASK_RE.test(q) && !intents.some((i) => i.kind === 'crop_trial' || i.kind === 'update_confirm_request')) {
    push({ kind: 'soil', at: soilAt });
  }

  if (intents.length) {
    return intents.sort((a, b) => a.at - b.at).slice(0, MAX_INTENTS);
  }

  // 11) Nothing matched: greeting/help only when they stand alone; a bare
  //     crop or bare «امتى؟» clarifies (no excess guidance_all tool call);
  //     anything else is an honest unknown.
  if (/^\s*(السلام عليكم|سلام|أهلا|اهلا|مرحبا|صباح الخير|مساء الخير|hi|hello|hey)(?=\s|$|[!،.؟?])/.test(q) && q.length <= 40) {
    return [{ kind: 'greeting', at: 0 }];
  }
  if (/تقدر تعمل|بتعمل ايه|بتعمل إيه|مساعدة|help|what can you do/.test(q)) {
    return [{ kind: 'help', at: 0 }];
  }
  if (cropNow || followUpWhen || /امتى|إمتى|متى/.test(q)) {
    return [{ kind: 'clarify', crop: cropNow, topic: followUpWhen ? 'when' : undefined, at: 0 }];
  }
  return [{ kind: 'unknown', at: 0 }];
}

const TOPIC_LABEL: Record<string, [string, string]> = {
  planting_window: ['ميعاد الزراعة', 'planting window'],
  fertilization_schedule: ['التسميد', 'fertilization'],
  pests_and_diseases: ['الآفات والأمراض', 'pests & diseases'],
  economic_roi: ['التكلفة والعائد التقديري', 'estimated cost & return'],
};

export async function deterministicReply(opts: {
  message: string;
  lang: ChatLang;
  context: Record<string, any>;
  executeTool: ExecuteToolFn;
  disclosure: DeterministicDisclosure;
  history?: unknown;
}): Promise<DeterministicReply> {
  const { lang, context: ctx, executeTool, disclosure } = opts;
  const ar = lang === 'ar';
  const unit = contextAreaUnit(ctx);
  const history = normalizeHistory(opts.history);
  const plan = classifyIntents(opts.message || '', history, ctx);
  const invokedTools: ToolResultLike[] = [];
  const seenToolCalls = new Set<string>();
  const sections: string[] = [];

  const runTool = async (intent: PlannedIntent): Promise<string> => {
    const key = `${intent.tool}:${JSON.stringify(intent.args || {})}`;
    if (seenToolCalls.has(key)) {
      return ar ? 'نفس الطلب اتنفذ في الرد ده، مش هكرره.' : 'Same request already run in this reply; not repeating it.';
    }
    seenToolCalls.add(key);
    const tool = await executeTool(intent.tool!, intent.args || {}, ctx);
    invokedTools.push(tool);
    return formatToolResult(tool, lang, unit);
  };

  for (const intent of plan) {
    switch (intent.kind) {
      case 'greeting':
        sections.push(ar ? `أهلاً\n${CAPABILITIES_AR}` : `Hello\n${CAPABILITIES_EN}`);
        break;
      case 'help':
        sections.push(ar ? CAPABILITIES_AR : CAPABILITIES_EN);
        break;
      case 'cancel':
        sections.push(ar
          ? 'تمام، لغيت. ما نفذتش حاجة وما اتحفظش حاجة.'
          : 'Cancelled. Nothing was executed and nothing was saved.');
        break;
      case 'confirm_none':
        sections.push(ar
          ? 'مفيش حاجة مستنية تأكيد دلوقتي. قولي عايز تغير ايه بالظبط وأنا أعرضه عليك قبل أي تنفيذ.'
          : 'Nothing is awaiting confirmation. Tell me exactly what to change and I will show it before anything runs.');
        break;
      case 'update_confirm_request': {
        const args = intent.args || {};
        if (!Object.keys(args).length) {
          const example = formatArea(20, unit, ar);
          sections.push(ar
            ? `غير متاح: مش واضح ايه اللي يتغير وقيمته كام. مثال: «غير المساحة إلى ${example}».`
            : `Unavailable: what changes, and to what value, is unclear. E.g. "change area to ${example}".`);
        } else {
          sections.push(ar
            ? `قبل ما أنفذ: المقترح ${describeUpdate(args, lang, unit)}. لسه ما اتحفظش حاجة.\nللتأكيد اكتب «أكد» — المقترح: ${describeUpdate(args, lang, unit)}\nللإلغاء اكتب «بلاش».`
            : `Before anything runs: proposed ${describeUpdate(args, lang, unit)}. Nothing is saved yet.\nReply "confirm" — proposed: ${describeUpdate(args, lang, unit)}\nReply "cancel" to drop it.`);
        }
        break;
      }
      case 'concept': {
        const concept = CONCEPTS.find(([id]) => id === intent.concept);
        sections.push(concept ? (ar ? concept[2] : concept[3]) : ar ? 'غير متاح.' : 'Unavailable.');
        break;
      }
      case 'what_if_clarify':
        sections.push(ar
          ? 'حدّد السيناريو: نقص مياه بالنسبة (مثال 20%)، أو حرارة أعلى بدرجات، أو محصول بديل.'
          : 'Name the scenario: water cut % (e.g. 20%), +degrees of heat, or an alternate crop.');
        break;
      case 'guidance_clarify': {
        const label = TOPIC_LABEL[intent.topic || '']?.[ar ? 0 : 1] || (ar ? 'الإرشادات' : 'guidance');
        sections.push(ar
          ? `${label}: غير متاح بلا محصول. اذكره بالاسم — مثال: «تسميد القمح؟» (إرشادات داخلية تقديرية، ليست رسمية).`
          : `${label}: unavailable without a crop. Name it — e.g. "wheat fertilization?" (internal estimate, not official).`);
        break;
      }
      case 'clarify':
        if (intent.crop) {
          sections.push(ar
            ? `تقصد ايه عن ${intent.crop}: ميعاد الزراعة، ولا الري، ولا التسميد، ولا تجربة زراعته؟ حدّد وأنا أجاوب من الأدوات.`
            : `What about ${intent.crop}: planting window, irrigation, fertilization, or a planting trial? Name one and I will answer from the tools.`);
        } else if (intent.topic === 'crop_trial') {
          sections.push(ar
            ? 'ينفع ايه بالظبط؟ اذكر المحصول — مثال: «ينفع أزرع قمح في ملوحة متوسطة؟»'
            : 'Plant what exactly? Name the crop — e.g. "can I plant wheat in moderate salinity?"');
        } else {
          sections.push(ar
            ? 'امتى ايه بالظبط: الزراعة، ولا الري، ولا التسميد؟ والمحصول ايه؟'
            : 'When for what exactly: planting, irrigation, or fertilization? And which crop?');
        }
        break;
      case 'weather': {
        const summary = str(ctx.weatherSummary);
        sections.push(summary
          ? ar
            ? `${cleanVisible(summary, lang)}\nالمصدر: بيانات التطبيق · التاريخ: غير متاح`
            : `${cleanVisible(summary, lang)}\nSource: app data · date: unavailable`
          : ar
            ? 'طقس اليوم غير متاح في الشات دلوقتي. شوف [بطاقة الطقس والرش في الرادار](/dashboard) — قرار الرش بيتوقف على الرياح والمطر المتوقع، ودول غير متاحين هنا فمش هخمن.'
            : 'Today\'s weather is unavailable in chat right now. See the [weather & spray card on the Radar](/dashboard) — spraying depends on wind and expected rain, which are unavailable here, so I will not guess.');
        break;
      }
      case 'field_status': {
        const { available, unavailableByGroup } = fieldFacts(ctx, lang);
        const parts = [ar ? 'بيانات الحقل:' : 'Field data:'];
        parts.push(available.length ? available.join('\n') : ar ? '- لا بيانات بعد.' : '- No data yet.');
        if (unavailableByGroup.length) {
          parts.push(
            [ar ? 'غير متاح:' : 'Unavailable:', ...unavailableByGroup].join('\n')
          );
        }
        sections.push(parts.join('\n\n'));
        break;
      }
      case 'soil': {
        const soilType = str(ctx.soilType);
        const salinity = str(ctx.salinityRiskLevel);
        const ec = num(ctx.ecSalinity);
        sections.push([
          ar ? `• التربة: ${soilType ? `**${enumLabel(soilType, lang)}**` : 'غير متاح'}` : `• Soil: ${soilType ? `**${enumLabel(soilType, lang)}**` : 'unavailable'}`,
          ar
            ? `• الملوحة: ${salinity ? `**${enumLabel(salinity, lang)}**` : 'غير متاح'} · EC: ${ec !== null ? `**${fmtDisplayNum(ec)} dS/m**` : 'غير متاح (محتاج قياس عينة)'}`
            : `• Salinity: ${salinity ? `**${enumLabel(salinity, lang)}**` : 'unavailable'} · EC: ${ec !== null ? `**${fmtDisplayNum(ec)} dS/m**` : 'unavailable (needs a sample measurement)'}`,
          ar
            ? `• الطبقة الصماء: ${typeof ctx.hardpanDetected === 'boolean' ? (ctx.hardpanDetected ? 'مشتبه بها (إجاباتك) — بلا عمق مقاس' : 'غير مشتبه بها (إجاباتك)') : 'غير متاح'}`
            : `• Hardpan: ${typeof ctx.hardpanDetected === 'boolean' ? (ctx.hardpanDetected ? 'suspected (your answers) — no measured depth' : 'not suspected (your answers)') : 'unavailable'}`,
        ].join('\n'));
        break;
      }
      case 'market':
        sections.push(ar
          ? 'أسعار السوق غير متصلة هنا، فالسعر غير متاح ومش هخمنه. أقدر أحسب ربحك من سعرك وتكلفتك ومحصولك لو دخلتهم في [الدورة الزراعية](/rotation).'
          : 'Market prices are not connected here, so the price is unavailable and I will not guess it. I can compute profit from your own price, cost, and yield in [Crop rotation](/rotation).');
        break;
      case 'unknown':
        sections.push(ar
          ? `مش فاهم السؤال ده كفاية عشان أجاوب من غير تخمين.\n${CAPABILITIES_AR}`
          : `I do not understand that well enough to answer without guessing.\n${CAPABILITIES_EN}`);
        break;
      default:
        // Tool-backed intents: what_if, rotation, irrigation, guidance,
        // explain_crop, crop_trial, field_score, field_history, telemetry,
        // update_field (confirmed only — classifyIntents guarantees it).
        sections.push(await runTool(intent));
        if (intent.kind === 'irrigation') {
          // One-line clarification when crop/planting date were never
          // entered: the dose cannot be crop-aware without them.
          const missing: string[] = [];
          if (!str(ctx.currentCropId)) missing.push(ar ? 'المحصول الحالي' : 'current crop');
          if (!str(ctx.plantingDate)) missing.push(ar ? 'تاريخ الزراعة' : 'planting date');
          if (missing.length) {
            sections.push(ar
              ? `ناقص من حقلّك: ${missing.join(' · ')} — أكمله من «حقولي» عشان الحساب يبقى على محصولك.`
              : `Missing for your field: ${missing.join(' · ')} — add it in My fields so this is computed for your crop.`);
          }
        }
        break;
    }
  }

  return {
    reply: cleanVisible(sections.join('\n\n'), lang) + disclosureFooter(lang, disclosure),
    intent: plan[0]?.kind || 'unknown',
    intents: plan.map((p) => p.kind),
    invokedTools,
  };
}

/**
 * Human rows for the tool badge details (r12): label/value pairs in the
 * reply language. Raw JSON, English reason codes, meta/generatedAt and
 * duplicated error objects never reach the farmer. Unknown keys are
 * skipped rather than dumped; nested objects flatten one level.
 */
export function humanizeToolDetails(
  tool: ToolResultLike,
  lang: ChatLang
): Array<{ label: string; value: string }> {
  const ar = lang === 'ar';
  const rows: Array<{ label: string; value: string }> = [];
  const seen = new Set<string>();
  const pushRow = (key: string, value: unknown) => {
    if (rows.length >= 8 || seen.has(key)) return;
    const label = FIELD_LABEL[key]?.[ar ? 0 : 1];
    if (!label) return; // unknown key: skip, never dump raw codes
    if (value === null || value === undefined) {
      if (UNAVAILABLE_SKIP.has(key)) return;
      seen.add(key);
      rows.push({ label, value: ar ? 'غير متاح' : 'unavailable' });
      return;
    }
    seen.add(key);
    if (typeof value === 'number' && Number.isFinite(value)) {
      rows.push({ label, value: `${fmtDisplayNum(value)}${/Percent$/.test(key) ? '%' : ''}` });
    } else if (typeof value === 'boolean') {
      rows.push({ label, value: value ? (ar ? 'نعم' : 'yes') : ar ? 'لا' : 'no' });
    } else if (typeof value === 'string' && value.trim()) {
      const enumText = ENUM_VALUE_LABEL[value.trim()]?.[ar ? 0 : 1];
      rows.push({ label, value: cleanVisible(enumText ?? enumLabel(value, lang), lang) });
    }
  };
  const out = tool.output && typeof tool.output === 'object' ? tool.output : {};
  const keys = Object.keys(out).sort((a, b) => {
    const rank = (k: string) => {
      const i = ROW_PRIORITY.indexOf(k);
      return i === -1 ? ROW_PRIORITY.length : i;
    };
    return rank(a) - rank(b);
  });
  for (const k of keys) {
    if (SKIP_KEYS.has(k)) continue;
    const v = (out as Record<string, unknown>)[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [nk, nv] of Object.entries(v as Record<string, unknown>)) pushRow(nk, nv);
    } else {
      pushRow(k, v);
    }
  }
  return rows;
}
