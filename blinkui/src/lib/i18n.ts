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
  tagline: 'بيانات الحقل بمصدرها ووقتها، أو «غير متاح»',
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
  statusDegraded: 'بيانات متدهورة — الأرقام محجوبة',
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
  degradedNote:
    'المحرك رجّع بيانات تركيبية احتياطية، فحجبنا الأرقام بدل عرضها كأنها قياس. جرّب تاني أو راجع تهيئة المحرك.',
  errorNote:
    'مفيش رد صالح من محرك الحساب. الخريطة والحقل لسه ظاهرين، لكن قرارات الري والرش مش هتتعرض من غير بيانات.',
  notConfiguredNote:
    'مصدر البيانات ده مش مهيأ بمفتاح/حساب لسه، فمفيش أرقام تتعرض منه.',
  emptyNote: 'لسه مفيش بيانات للحقل ده.',
  modelEstimateNote:
    'مؤشرات النبات دي مخرجات نموذج حسابي، مش قياس ميداني معاير. اعتبرها إشارة للمراجعة، مش حكم نهائي.',
  weatherDelayedNote:
    'بيانات الطقس اليومية بتوصل متأخرة عن يومها؛ التاريخ المعروض هو تاريخ الرصد الفعلي، مش النهاردة بالضرورة.',

  // Dashboard decisions
  decisionsTitle: 'قرارات الحقل',
  irrigationToday: 'ري اليوم (من المحرك)',
  irrigationDepth: 'عمق المياه',
  perFeddan: 'م³/فدان',
  totalForField: 'إجمالي الحقل',
  sprayWindow: 'نافذة الرش',
  spraySafe: 'الظروف المقاسة تسمح',
  sprayUnsafe: 'الظروف المقاسة لا تسمح',
  sprayUnknown: 'مش محسوبة — بيانات طقس غير كافية',
  wind: 'الرياح',
  humidity: 'الرطوبة النسبية',
  rain: 'المطر',
  canopyTemp: 'حرارة المجموع الخضري (نموذج)',
  airTemp: 'حرارة الهواء',
  tempDiff: 'الفرق عن الهواء',
  esi: 'مؤشر الإجهاد التبخري ESI (نموذج)',
  deltaEsi: 'تغير ESI في ٧ أيام',
  ndvi: 'NDVI (مرجع من المحرك)',
  rootMoisture: 'رطوبة منطقة الجذور (نموذج)',
  alertActive: 'المحرك رافع تنبيه إجهاد',
  alertNone: 'المحرك مش رافع تنبيه إجهاد حاليًا',
  indicatorsTitle: 'مؤشرات المحرك',
  details: 'التفاصيل والمصادر',
  equations: 'المعادلات',

  // Weather card
  weatherTitle: 'طقس الحقل اليومي',
  weatherLoading: 'جاري جلب طقس الحقل…',
  weatherError: 'تعذر جلب الطقس',
  weatherEstimated: 'تقدير مناخي — المصدر المباشر لم يرد',
  tempMean: 'متوسط الحرارة',
  tempHighLow: 'العظمى / الصغرى',
  solar: 'الإشعاع الشمسي',
  showProvenance: 'المصدر والحالة',
  hideProvenance: 'إخفاء المصدر',

  // Rotation banner
  rotationLocalSim:
    'محرك الحساب لم يرد، فالمعروض محاكاة محلية تقديرية داخل المتصفح — مش نتيجة خادم ولا أرقام معتمدة.',
  rotationLoading: 'جاري حساب استراتيجيات الدورة…',

  disclaimer:
    'أداة دعم قرار استرشادية. أي رقم بلا مصدر وحالة وتاريخ لا يُعرض، والقرار النهائي للمزارع والمرشد المحلي.',
};

export type Dictionary = typeof ar;

const en: Dictionary = {
  appName: 'BlinkFarms',
  tagline: 'Field data with its source and time, or “unavailable”',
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
  statusDegraded: 'Degraded data — numbers withheld',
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
  degradedNote:
    'The engine returned synthetic fallback data, so numbers are withheld instead of shown as measurements. Retry or check the engine configuration.',
  errorNote:
    'No valid response from the calculation engine. The map and field still show, but irrigation/spray decisions need real data.',
  notConfiguredNote:
    'This data source is not configured with a key/account yet, so it has no numbers to show.',
  emptyNote: 'No data for this field yet.',
  modelEstimateNote:
    'Plant indicators are model outputs, not calibrated field measurements. Treat them as a prompt to check, not a final verdict.',
  weatherDelayedNote:
    'Daily weather arrives with a delay; the date shown is the actual observation date, not necessarily today.',

  decisionsTitle: 'Field decisions',
  irrigationToday: 'Irrigation today (from engine)',
  irrigationDepth: 'Water depth',
  perFeddan: 'm³/feddan',
  totalForField: 'Field total',
  sprayWindow: 'Spray window',
  spraySafe: 'Measured conditions allow it',
  sprayUnsafe: 'Measured conditions do not allow it',
  sprayUnknown: 'Not computed — insufficient weather data',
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
  alertActive: 'Engine is raising a stress alert',
  alertNone: 'Engine is not raising a stress alert right now',
  indicatorsTitle: 'Engine indicators',
  details: 'Details & sources',
  equations: 'Equations',

  weatherTitle: 'Daily field weather',
  weatherLoading: 'Loading field weather…',
  weatherError: 'Could not load weather',
  weatherEstimated: 'Climatology estimate — live source did not respond',
  tempMean: 'Mean temperature',
  tempHighLow: 'High / low',
  solar: 'Solar radiation',
  showProvenance: 'Source & state',
  hideProvenance: 'Hide source',

  rotationLocalSim:
    'The calculation engine did not respond, so this is a local in-browser simulation estimate — not a server result or certified figures.',
  rotationLoading: 'Computing rotation strategies…',

  disclaimer:
    'Decision-support guidance only. Any number without a source, state, and date is not shown; the final call is the farmer’s and local advisor’s.',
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
  return value.toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
