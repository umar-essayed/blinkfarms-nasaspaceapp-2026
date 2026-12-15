// Descriptive analytics-source names + degraded-reason wording (r11).
//
// Rules:
// - Real descriptive names that tell sources apart by what they actually
//   are (resolution / cadence / kind) — never numbered placeholder names.
// - No agency or mission names reach the user (zero NASA/Space Apps
//   wording): the engine ids stay internal, names here are descriptive.
// - Every row carries observation date + age and, when degraded, a plain
//   reason — a stale or partial copy never reads as fresh.

export interface SourceName {
  ar: string;
  en: string;
}

export const SOURCE_NAMES: Record<string, SourceName> = {
  // Weather-model forecast (hourly, modelled soil moisture).
  open_meteo: { ar: 'طقس تنبؤي', en: 'Forecast weather' },
  // Delayed gridded daily weather assimilation (~50 km, days late).
  nasa_power: { ar: 'طقس تاريخي متأخر', en: 'Delayed historical weather' },
  // Optical satellite greenness at three real resolutions/cadences.
  sentinel2: { ar: 'خضرة المحصول — قمر بصري عالي الدقة (10م)', en: 'Crop greenness — high-res optical satellite (10 m)' },
  landsat: { ar: 'خضرة المحصول — قمر بصري (30م)', en: 'Crop greenness — optical satellite (30 m)' },
  modis_ndvi: { ar: 'خضرة المحصول — مركّب 16 يوم (250م)', en: 'Crop greenness — 16-day composite (250 m)' },
  // Static modelled soil-property map.
  soilgrids: { ar: 'خريطة تربة نموذجية (250م)', en: 'Modelled soil map (250 m)' },
  // Token-gated soil-moisture products; not connected without a token.
  earthdata: { ar: 'رطوبة تربة بالأقمار — غير موصولة', en: 'Satellite soil moisture — not connected' },
};

export function sourceName(source: string, ar: boolean): string {
  const name = SOURCE_NAMES[source];
  if (name) return ar ? name.ar : name.en;
  return ar ? 'مصدر بيانات آخر' : 'Other data source';
}

/**
 * Plain-language degraded reason from the engine's technical strings.
 * Keyword-mapped; anything unrecognised stays a generic honest
 * «بيانات ناقصة» instead of leaking raw engine text to the user.
 */
export function degradedReasonText(
  reasons: string[] | undefined,
  status: string,
  ar: boolean
): string | null {
  if (status === 'ok') return null;
  if (status === 'not_configured')
    return ar ? 'غير موصولة — لا بيانات منها' : 'Not connected — no data from it';
  const blob = (reasons ?? []).join(' ').toLowerCase();
  if (/stale|cached copy|serving cached/.test(blob))
    return ar ? 'نسخة قديمة — المصدر واقع' : 'Older copy — source is down';
  if (/cloud/.test(blob))
    return ar ? 'غيوم فوق الحقل' : 'Cloud over the field';
  if (/no scene|no_data|no data|null pixel|urban|water pixel/.test(blob))
    return ar ? 'لا مشهد صالح لهذا المكان' : 'No valid scene for this place';
  if (/timeout|timed out|failed|unavailable|429|5\d\d|error/.test(blob) || status === 'unavailable')
    return ar ? 'المصدر واقع دلوقتي' : 'Source is down right now';
  if (status === 'no_data')
    return ar ? 'لا بيانات لهذا المكان' : 'No data for this place';
  return ar ? 'بيانات ناقصة' : 'Incomplete data';
}

/** Observation date as YYYY-MM-DD, or null when unknown/invalid. */
export function observationDateText(observationTime: string | null | undefined): string | null {
  if (!observationTime) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(observationTime);
  return m ? m[1] : null;
}

/** Age wording from observation_age_days; null age stays explicit. */
export function ageText(
  source: string,
  ageDays: number | null | undefined,
  ar: boolean
): string {
  if (source === 'soilgrids') return ar ? 'خريطة ثابتة' : 'Static map';
  if (ageDays === null || ageDays === undefined || !Number.isFinite(ageDays))
    return ar ? 'بدون تاريخ رصد' : 'No observation date';
  if (ageDays < -1) return ar ? 'تاريخ مستقبلي — غير موثوق' : 'Future date — untrusted';
  const age = Math.floor(ageDays);
  if (age <= 0) return ar ? 'النهاردة' : 'Today';
  if (!ar) return age === 1 ? '1 day ago' : `${age} days ago`;
  if (age === 1) return 'منذ يوم';
  if (age === 2) return 'منذ يومين';
  // Arabic counted-noun grammar: 3-10 أيام, 11+ يومًا.
  return `منذ ${age} ${age <= 10 ? 'أيام' : 'يومًا'}`;
}

/** Cache age wording when the engine served a cached copy. */
export function cacheAgeText(
  cacheHit: boolean | undefined,
  cacheAgeSec: number | null | undefined,
  ar: boolean
): string | null {
  if (!cacheHit || cacheAgeSec === null || cacheAgeSec === undefined || !Number.isFinite(cacheAgeSec))
    return null;
  const sec = Math.max(0, Math.round(cacheAgeSec));
  if (sec < 90) return ar ? `نسخة محفوظة منذ ${sec} ث` : `Cached copy, ${sec}s old`;
  const min = Math.round(sec / 60);
  if (min < 90) return ar ? `نسخة محفوظة منذ ${min} د` : `Cached copy, ${min} min old`;
  const hrs = Math.round(min / 60);
  return ar ? `نسخة محفوظة منذ ${hrs} س` : `Cached copy, ${hrs} h old`;
}
