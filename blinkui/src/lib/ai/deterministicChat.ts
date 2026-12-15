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
  waterDemandM3Feddan: ['الاحتياج المائي التقديري (م³/فدان)', 'estimated water demand (m³/feddan)'],
  salinityThresholdDsM: ['عتبة تحمل الملوحة (dS/m)', 'salinity threshold (dS/m)'],
  isSalinityCompatible: ['متوافق مع الملوحة المفترضة', 'compatible with assumed salinity'],
  totalWaterSavedPercent: ['توفير مياه تقديري', 'estimated water saved'],
  totalWaterSavedM3Feddan: ['توفير مياه تقديري (م³/فدان)', 'estimated water saved (m³/feddan)'],
  ureaBagsSavedPerFeddan: ['يوريا موفرة تقديريًا (شيكارة/فدان)', 'estimated urea saved (bags/feddan)'],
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
  salinityLevel: ['مستوى الملوحة المفترض', 'assumed salinity level'],
  assumedEcDsM: ['EC مفترضة (dS/m) — ليست قياسًا', 'assumed EC (dS/m) — not measured'],
  waterAvailabilityPercent: ['الماء المتاح المفترض', 'assumed water availability'],
  evaporativeStressIndex: ['مؤشر إجهاد العطش ESI (أقل = عطشان أكثر)', 'evaporative stress index ESI (lower = thirstier)'],
  currentNDVI: ['مؤشر خضرة النبات NDVI', 'vegetation greenness index NDVI'],
  plantingWindowAr: ['ميعاد الزراعة', 'planting window'],
  fertilizationScheduleAr: ['التسميد', 'fertilization'],
  pestsAndDiseasesAr: ['الآفات والأمراض', 'pests & diseases'],
  avgCostPerFeddanEgp: ['تكلفة تقديرية (جنيه/فدان)', 'estimated cost (EGP/feddan)'],
  expectedYieldPerFeddan: ['عائد متوقع تقديري', 'estimated expected yield'],
  expectedRevenuePerFeddanEgp: ['إيراد تقديري (جنيه/فدان)', 'estimated revenue (EGP/feddan)'],
  netProfitPerFeddanEgp: ['صافي ربح تقديري (جنيه/فدان)', 'estimated net profit (EGP/feddan)'],
  overall_score: ['الدرجة الكلية (من 100)', 'overall score (of 100)'],
  disclaimerAr: ['تنبيه المصدر', 'source note'],
  disclaimerEn: ['تنبيه المصدر', 'source note'],
};

const SKIP_KEYS = new Set(['provenance', 'status', 'reason', 'error', 'saved', 'topicRequested', 'cropName', 'cropNameAr', 'note']);
// Disclaimer is shown once, in the reply language (both keys exist in output).
const DISCLAIMER_KEYS = new Set(['disclaimerAr', 'disclaimerEn']);

/** Format a tool result: summary first, then its actual numbers/fields + source. */
export function formatToolResult(tool: ToolResultLike, lang: ChatLang): string {
  const ar = lang === 'ar';
  const lines: string[] = [cleanVisible(ar ? tool.summaryAr : tool.summaryEn, lang)];
  const out = tool.output && typeof tool.output === 'object' ? tool.output : {};
  const unavailableKeys: string[] = [];
  const rows: string[] = [];

  const walk = (obj: Record<string, any>, depth: number) => {
    for (const [k, v] of Object.entries(obj)) {
      if (rows.length >= 14 || SKIP_KEYS.has(k)) continue;
      if (DISCLAIMER_KEYS.has(k) && k !== (ar ? 'disclaimerAr' : 'disclaimerEn')) continue;
      if (v === null || v === undefined) {
        if (depth === 0) unavailableKeys.push(FIELD_LABEL[k]?.[ar ? 0 : 1] || k);
        continue;
      }
      if (typeof v === 'number' && !Number.isFinite(v)) {
        if (depth === 0) unavailableKeys.push(FIELD_LABEL[k]?.[ar ? 0 : 1] || k);
      } else if (typeof v === 'number') {
        const shown =
          k === 'expectedYieldRatio'
            ? `${fmtDisplayNum(Math.round(v * 100))}%`
            : `${fmtDisplayNum(v)}${/Percent$/.test(k) ? '%' : ''}`;
        rows.push(`• ${FIELD_LABEL[k]?.[ar ? 0 : 1] || k}: **${shown}**`);
      } else if (typeof v === 'boolean') {
        rows.push(`• ${FIELD_LABEL[k]?.[ar ? 0 : 1] || k}: **${v ? (ar ? 'نعم' : 'yes') : ar ? 'لا' : 'no'}**`);
      } else if (typeof v === 'string' && v.trim() && v.length <= 600) {
        rows.push(`• ${FIELD_LABEL[k]?.[ar ? 0 : 1] || k}: ${cleanVisible(v.trim(), lang)}`);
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
  else if (typeof out.provenance === 'string') lines.push(ar ? `المصدر: ${cleanVisible(out.provenance, lang)}.` : `Source: ${cleanVisible(out.provenance, lang)}.`);
  return cleanVisible(lines.join('\n'), lang);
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
  add('المساحة (فدان)', 'Area (feddans)',
    num(ctx.areaFeddan) !== null && ctx.areaFeddan > 0 ? fmtDisplayNum(ctx.areaFeddan) : null);
  add('إحداثيات الحقل', 'Field coordinates',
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
  add('المحصول الحالي', 'Current crop',
    cropId ? (CROP_LABEL[cropId]?.[ar ? 0 : 1] ?? cropId) : null);
  const plantingDate = str(ctx.plantingDate);
  const dap = plantingDate && /^\d{4}-\d{2}-\d{2}$/.test(plantingDate)
    ? Math.floor((Date.now() - new Date(`${plantingDate}T00:00:00Z`).getTime()) / 86_400_000)
    : null;
  add('تاريخ الزراعة', 'Planting date',
    plantingDate && dap !== null && dap >= 0
      ? ar ? `${plantingDate} (منذ ${dap} يوم)` : `${plantingDate} (${dap} days ago)`
      : null);
  add('المحصول السابق', 'Previous crop', str(ctx.previousCrop));
  add('نوع التربة', 'Soil type', str(ctx.soilType));
  add('مستوى الملوحة المسجل', 'Recorded salinity level', str(ctx.salinityRiskLevel));
  add('الملوحة المقاسة EC (dS/m)', 'Measured salinity EC (dS/m)',
    num(ctx.ecSalinity) !== null && ctx.ecSalinity >= 0 && ctx.ecSalinity <= 30
      ? fmtDisplayNum(ctx.ecSalinity) : null);
  add('نظام الري', 'Irrigation system', str(ctx.irrigationType));
  add('طبقة صماء (من إجاباتك)', 'Hardpan (your answers)',
    typeof ctx.hardpanDetected === 'boolean'
      ? ctx.hardpanDetected ? (ar ? 'مشتبه بها' : 'suspected') : ar ? 'غير مشتبه بها' : 'not suspected'
      : null);
  add('ملخص الطقس', 'Weather summary', str(ctx.weatherSummary) ? cleanVisible(str(ctx.weatherSummary)!, lang) : null);
  add('رطوبة التربة الحالية (θ)', 'Current soil moisture (θ)',
    num(ctx.thetaCurrent) !== null && ctx.thetaCurrent >= 0 && ctx.thetaCurrent <= 0.8
      ? fmtDisplayNum(ctx.thetaCurrent) : null);
  add('مؤشر خضرة النبات NDVI (أعلى = أخضر أكثر)', 'Greenness index NDVI (higher = greener)',
    num(ctx.currentNDVI) !== null && ctx.currentNDVI >= -1 && ctx.currentNDVI <= 1
      ? fmtDisplayNum(ctx.currentNDVI) : null);
  add('مؤشر إجهاد العطش ESI (أقل = عطشان أكثر)', 'Stress index ESI (lower = thirstier)',
    num(ctx.currentESI) !== null && ctx.currentESI >= 0 && ctx.currentESI <= 1
      ? fmtDisplayNum(ctx.currentESI) : null);
  add('فرق حرارة الغطاء (°C)', 'Canopy temp anomaly (°C)', num(ctx.canopyTempAnomalyC) !== null ? fmtDisplayNum(ctx.canopyTempAnomalyC) : null);
  return { available, unavailable };
}

function disclosureFooter(lang: ChatLang, disclosure: DeterministicDisclosure): string {
  if (lang === 'ar') {
    const why =
      disclosure === 'not_configured'
        ? 'النموذج غير مهيأ'
        : disclosure === 'groq_unreachable'
          ? 'تعذر الوصول لنموذج المحادثة'
          : 'رُفض رد بلا مصدر';
    return `\n\n— وضع حتمي (${why}). الأرقام من الأدوات فقط.`;
  }
  const why =
    disclosure === 'not_configured'
      ? 'model not configured'
      : disclosure === 'groq_unreachable'
        ? 'model unreachable'
        : 'unsourced reply rejected';
  return `\n\n— Deterministic mode (${why}). Numbers from tools only.`;
}

const CAPABILITIES_AR =
  'اسألني عن:\nالري · العطش والرطوبة · الدورة الزراعية · تجربة محصول · المواعيد والتسميد والآفات · درجة الحقل · تاريخ الحقل\nالناقص = «غير متاح»، من غير تخمين.';
const CAPABILITIES_EN =
  'Ask me:\nirrigation · thirst/moisture · rotation · crop trial · planting/fertilizer/pests · field score · field history\nMissing = "unavailable", never guessed.';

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
    reply: cleanVisible(text, lang) + disclosureFooter(lang, disclosure),
    intent,
    invokedTools,
  });

  // Greeting / help — short, no field recitation.
  if (/^\s*(السلام عليكم|سلام|أهلا|اهلا|مرحبا|صباح الخير|مساء الخير|hi|hello|hey)(?=\s|$|[!،.؟?])/.test(q) && q.length <= 40) {
    return plain('greeting', ar ? `أهلاً\n${CAPABILITIES_AR}` : `Hello\n${CAPABILITIES_EN}`);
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
        ? 'حدّد السيناريو: نقص مياه بالنسبة (مثال 20%)، أو حرارة أعلى بدرجات، أو محصول بديل.'
        : 'Name the scenario: water cut % (e.g. 20%), +degrees of heat, or an alternate crop.');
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
        ? 'غير متاح بلا محصول. اذكره بالاسم — مثال: «تسميد القمح؟» (إرشادات داخلية تقديرية، ليست رسمية).'
        : 'Unavailable without a crop. Name it — e.g. "wheat fertilization?" (internal estimate, not official).');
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
    const tool = await executeTool('get_smart_irrigation_prescription', {
      ...(str(ctx.irrigationType) ? { irrigation_type: ctx.irrigationType } : {}),
    }, ctx);
    invokedTools.push(tool);
    // One-line clarification when the field's crop/date were never entered:
    // the dose cannot be crop-aware without them, and we do not guess them.
    const missing: string[] = [];
    if (!str(ctx.currentCropId)) missing.push(ar ? 'المحصول الحالي' : 'current crop');
    if (!str(ctx.plantingDate)) missing.push(ar ? 'تاريخ الزراعة' : 'planting date');
    const clarify = missing.length
      ? ar
        ? `\nناقص من حقلّك: ${missing.join(' · ')} — أكمله من «حقولي» عشان الحساب يبقى على محصولك.`
        : `\nMissing for your field: ${missing.join(' · ')} — add it in My fields so this is computed for your crop.`
      : '';
    return {
      reply: formatToolResult(tool, lang) + cleanVisible(clarify, lang) + disclosureFooter(lang, disclosure),
      intent: 'irrigation',
      invokedTools,
    };
  }

  // Weather: only the summary actually provided, with its limits stated.
  if (/طقس|weather|مطر|rain/.test(q)) {
    const summary = str(ctx.weatherSummary);
    if (summary) {
      return plain('weather_provided', ar
        ? `${cleanVisible(summary, lang)}\nالمصدر: بيانات التطبيق · التاريخ: غير متاح`
        : `${cleanVisible(summary, lang)}\nSource: app data · date: unavailable`);
    }
    return plain('weather_unavailable', ar
      ? 'الطقس غير متاح هنا — افتح بطاقة الطقس في التطبيق.'
      : 'Weather unavailable here — open the weather card in the app.');
  }

  // Telemetry / thirst / vegetation.
  if (/عطش|رطوبة|حرارة الغطاء|ndvi|esi|قمر|بيانات الحقل الحالية|telemetry|drought|thirst|moisture/.test(q)) {
    return runTool('telemetry', 'fetch_nasa_drought_telemetry', { include_14day_forecast: false });
  }

  // Field status summary.
  if (/حالة الحقل|بيانات الحقل|ملخص الحقل|field status|field data|summary/.test(q)) {
    const { available, unavailable } = fieldFacts(ctx, lang);
    const parts: string[] = [];
    parts.push(ar ? 'بيانات الحقل:' : 'Field data:');
    parts.push(available.length ? available.join('\n') : ar ? '• لا بيانات بعد.' : '• No data yet.');
    if (unavailable.length) {
      parts.push(ar ? `غير متاح: ${unavailable.join('، ')}.` : `Unavailable: ${unavailable.join(', ')}.`);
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
      ? `• التربة: ${soilType ? `**${soilType}**` : 'غير متاح'}`
      : `• Soil: ${soilType ? `**${soilType}**` : 'unavailable'}`);
    lines.push(ar
      ? `• الملوحة: ${salinity ? `**${salinity}**` : 'غير متاح'} · EC: ${ec !== null ? `**${fmtDisplayNum(ec)} dS/m**` : 'غير متاح'}`
      : `• Salinity: ${salinity ? `**${salinity}**` : 'unavailable'} · EC: ${ec !== null ? `**${fmtDisplayNum(ec)} dS/m**` : 'unavailable'}`);
    lines.push(ar
      ? `• الطبقة الصماء: ${typeof ctx.hardpanDetected === 'boolean'
          ? ctx.hardpanDetected
            ? 'مشتبه بها (إجاباتك) — بلا عمق مقاس'
            : 'غير مشتبه بها (إجاباتك)'
          : 'غير متاح'}`
      : `• Hardpan: ${typeof ctx.hardpanDetected === 'boolean'
          ? ctx.hardpanDetected
            ? 'suspected (your answers) — no measured depth'
            : 'not suspected (your answers)'
          : 'unavailable'}`);
    return plain('soil', lines.join('\n'));
  }

  // A named crop with no other intent: full internal guidance via tool.
  if (crop) {
    return runTool('guidance_all', 'query_ithmar_knowledge_base', { crop_name: crop, topic: 'all' });
  }

  // Unknown: honest scope, no invented answer.
  const { unavailable } = fieldFacts(ctx, lang);
  return plain('unknown', ar
    ? `غير متاح — لن أخمن.\n${CAPABILITIES_AR}${unavailable.length ? `\nناقص: ${unavailable.join('، ')}.` : ''}`
    : `Unavailable — no guessing.\n${CAPABILITIES_EN}${unavailable.length ? `\nMissing: ${unavailable.join(', ')}.` : ''}`);
}
