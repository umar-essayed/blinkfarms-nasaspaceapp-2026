// ==============================================================================
// BlinkFarms — bilingual UI dictionary (Arabic first, English mirror).
// Every string here must be literally true of the current product:
// no lead-time, savings, memory-span, or live-satellite claims.
// Numbers are never baked into copy; components interpolate real values
// together with their source/state, or render `unavailable`.
// ==============================================================================

import type { Language } from './types';

const ar = {
  appName: 'BlinkFarms',
  tagline: 'بيانات بمصدرها ووقتها — أو غير متاح',
  tabRadar: 'الحقل',
  tabRotation: 'الدورة',
  tabChat: 'المساعد',
  profile: 'حسابي',
  changeField: 'تحديد حقل آخر…',
  fieldLabel: 'الحقل الحالي',
  gpsLocate: 'موقعي بالـGPS',
  skipToContent: 'تخطَّ إلى المحتوى',
  mainNav: 'التنقل الرئيسي',
  languageToggle: 'English',

  // Data availability states
  statusLoading: 'جاري جلب بيانات الحقل…',
  statusReady: 'بيانات مرجعة من المحرك',
  statusDegraded: 'بيانات ناقصة — الأرقام محجوبة',
  statusError: 'تعذر جلب البيانات',
  statusNotConfigured: 'المصدر غير مهيأ',
  statusUnavailable: 'غير متاح',
  retry: 'حاول تاني',
  unavailable: 'غير متاح',
  notComputed: 'غير محسوب',
  source: 'المصدر',
  observationDate: 'تاريخ الرصد',
  retrievedAt: 'وقت الجلب',
  estimate: 'تقدير',
  simulation: 'محاكاة',
  userInput: 'مدخلاتك',
  historical: 'أرشيف',
  live: 'رصد حديث',
  degradedNote: 'بيانات احتياطية — الأرقام محجوبة. جرّب تاني.',
  errorNote: 'المحرك لا يرد — القرارات محجوبة.',
  notConfiguredNote: 'المصدر غير مهيأ — لا أرقام.',
  emptyNote: 'لسه مفيش بيانات للحقل ده.',
  modelEstimateNote: 'مؤشرات نموذج — ليست قياسًا ميدانيًا.',
  weatherDelayedNote: 'طقس تاريخي متأخر — التاريخ المعروض تاريخ الرصد.',

  // Dashboard decisions
  decisionsTitle: 'قرارات الحقل',
  irrigationToday: 'ري اليوم',
  irrigationDepth: 'عمق المياه',
  totalForField: 'إجمالي الحقل',
  sprayWindow: 'نافذة الرش',
  spraySafe: 'الظروف المقاسة تسمح',
  sprayUnsafe: 'الظروف المقاسة لا تسمح',
  sprayUnknown: 'غير محسوبة',
  wind: 'الرياح',
  humidity: 'الرطوبة النسبية',
  rain: 'المطر',
  canopyTemp: 'حرارة المجموع الخضري (نموذج)',
  airTemp: 'حرارة الهواء',
  tempDiff: 'الفرق عن الهواء',
  esi: 'مؤشر الإجهاد التبخري ESI (نموذج)',
  deltaEsi: 'تغير ESI في 7 أيام',
  ndvi: 'مؤشر الخضرة NDVI (مرجع من المحرك)',
  rootMoisture: 'رطوبة منطقة الجذور (نموذج)',
  alertActive: 'تنبيه إجهاد',
  alertNone: 'لا تنبيه إجهاد',
  indicatorsTitle: 'مؤشرات المحرك',
  details: 'المصادر',
  equations: 'المعادلات',

  // Weather card
  weatherTitle: 'طقس الحقل',
  weatherLoading: 'جاري جلب طقس الحقل…',
  weatherError: 'تعذر جلب الطقس',
  weatherEstimated: 'تقدير مناخي',
  tempMean: 'متوسط الحرارة',
  tempHighLow: 'العظمى / الصغرى',
  solar: 'الإشعاع الشمسي',
  showProvenance: 'المصدر والحالة',
  hideProvenance: 'إخفاء المصدر',

  // Rotation banner
  rotationLocalSim: 'محاكاة محلية تقديرية — المحرك لا يرد.',
  rotationLoading: 'جاري حساب استراتيجيات الدورة…',

  disclaimer: 'إرشادي فقط — القرار النهائي للمزارع.',
};

export type Dictionary = typeof ar;

const en: Dictionary = {
  appName: 'BlinkFarms',
  tagline: 'Data with source & time — or unavailable',
  tabRadar: 'Field',
  tabRotation: 'Rotation',
  tabChat: 'Assistant',
  profile: 'Profile',
  changeField: 'Choose another field…',
  fieldLabel: 'Current field',
  gpsLocate: 'My GPS location',
  skipToContent: 'Skip to content',
  mainNav: 'Main navigation',
  languageToggle: 'عربي',

  statusLoading: 'Loading field data…',
  statusReady: 'Data returned by the engine',
  statusDegraded: 'Incomplete data — numbers withheld',
  statusError: 'Could not load data',
  statusNotConfigured: 'Source not configured',
  statusUnavailable: 'Unavailable',
  retry: 'Retry',
  unavailable: 'Unavailable',
  notComputed: 'Not computed',
  source: 'Source',
  observationDate: 'Observation date',
  retrievedAt: 'Retrieved at',
  estimate: 'Estimate',
  simulation: 'Simulation',
  userInput: 'Your input',
  historical: 'Historical',
  live: 'Recent observation',
  degradedNote: 'Fallback data — numbers withheld. Retry.',
  errorNote: 'Engine not responding — decisions withheld.',
  notConfiguredNote: 'Source not configured — no numbers.',
  emptyNote: 'No data for this field yet.',
  modelEstimateNote: 'Model indicators — not field measurements.',
  weatherDelayedNote: 'Delayed historical weather — date shown is observation date.',

  decisionsTitle: 'Field decisions',
  irrigationToday: 'Irrigation today',
  irrigationDepth: 'Water depth',
  totalForField: 'Field total',
  sprayWindow: 'Spray window',
  spraySafe: 'Measured conditions allow it',
  sprayUnsafe: 'Measured conditions do not allow it',
  sprayUnknown: 'Not computed',
  wind: 'Wind',
  humidity: 'Relative humidity',
  rain: 'Rain',
  canopyTemp: 'Canopy temperature (model)',
  airTemp: 'Air temperature',
  tempDiff: 'Difference vs air',
  esi: 'Evaporative stress index ESI (model)',
  deltaEsi: '7-day ESI change',
  ndvi: 'NDVI (returned by engine)',
  rootMoisture: 'Root-zone moisture (model)',
  alertActive: 'Stress alert',
  alertNone: 'No stress alert',
  indicatorsTitle: 'Engine indicators',
  details: 'Sources',
  equations: 'Equations',

  weatherTitle: 'Field weather',
  weatherLoading: 'Loading field weather…',
  weatherError: 'Could not load weather',
  weatherEstimated: 'Climate estimate',
  tempMean: 'Mean temperature',
  tempHighLow: 'High / low',
  solar: 'Solar radiation',
  showProvenance: 'Source & state',
  hideProvenance: 'Hide source',

  rotationLocalSim: 'Local simulation estimate — engine not responding.',
  rotationLoading: 'Computing rotation strategies…',

  disclaimer: 'Guidance only — final call is the farmer’s.',
};

export const I18N: Record<Language, Dictionary> = { ar, en };

export function t(lang: Language): Dictionary {
  return I18N[lang] ?? I18N.ar;
}

export function dirFor(lang: Language): 'rtl' | 'ltr' {
  return lang === 'ar' ? 'rtl' : 'ltr';
}

/** Format a real number, or the honest unavailable label. Never invents. */
export function fmtNum(
  value: number | null | undefined,
  lang: Language,
  digits = 1
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return t(lang).unavailable;
  }
  // One numeral system across the UI: Western digits (123) in both
  // languages; ar-EG alone would render Arabic-Indic digits (١٢٣).
  return value.toLocaleString(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/**
 * Display date in the UI language (r13): Arabic month name in the Arabic
 * UI («3 نوفمبر 2026», Western digits like every other number), short
 * English month otherwise («3 Nov 2026»). A bare YYYY-MM-DD is a calendar
 * date (planting date), parsed as UTC so no timezone shifts the day;
 * full timestamps keep their instant. Invalid input returns null —
 * callers show their honest missing-date copy, never a guessed date.
 */
export function fmtDisplayDate(
  iso: string | null | undefined,
  lang: Language
): string | null {
  if (!iso) return null;
  const bare = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  const d = bare
    ? new Date(Date.UTC(Number(bare[1]), Number(bare[2]) - 1, Number(bare[3])))
    : new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  // Reject overflowed bare dates (2026-02-31 rolling into March).
  if (
    bare &&
    (d.getUTCFullYear() !== Number(bare[1]) ||
      d.getUTCMonth() !== Number(bare[2]) - 1 ||
      d.getUTCDate() !== Number(bare[3]))
  ) {
    return null;
  }
  return d.toLocaleDateString(lang === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
    day: 'numeric',
    month: lang === 'ar' ? 'long' : 'short',
    year: 'numeric',
    ...(bare ? { timeZone: 'UTC' as const } : {}),
  });
}
