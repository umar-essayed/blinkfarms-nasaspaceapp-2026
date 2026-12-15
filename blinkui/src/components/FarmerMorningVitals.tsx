'use client';

// Round 6: fluid, icon-first. No cards, no paragraphs. One decision
// (icon + a word or two + one big number), one row of icon stats, and
// everything else — provenance, secondary numbers, explanations —
// behind a details expansion. Honest data only: model estimates are
// labelled in two words, sources get descriptive names, unavailable
// is an icon and one word.

import React from 'react';
import {
  DataAvailabilityStatus,
  FlashDroughtTelemetry,
  Language,
  UnifiedFarmVitals,
} from '@/lib/types';
import { fmtNum, t } from '@/lib/i18n';
import { conceptShort, conceptTooltip } from '@/lib/gis';
import { formatPerAreaValue, perAreaLabel } from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';
import { DiagnosticTargetMetric } from './NasaScienceLabModal';
import {
  AlertTriangleIcon,
  DropletsIcon,
  GaugeIcon,
  InfoIcon,
  LeafIcon,
  RefreshIcon,
  ShieldCheckIcon,
  ThermometerIcon,
  WindIcon,
} from './Icons';

interface FarmerMorningVitalsProps {
  telemetry: FlashDroughtTelemetry | null;
  vitals?: UnifiedFarmVitals | null;
  status: DataAvailabilityStatus;
  areaFeddan: number;
  lang: Language;
  /** Kept for caller compatibility; the fluid layout is a single flow. */
  mode?: 'all' | 'side_decisions' | 'bottom_gauges';
  /** Today's decision headline from the dashboard (derived from vitals). */
  headline?: string;
  /** Engine flagged the depth as likely cross-model disagreement (>100mm). */
  depthWarning?: boolean;
  /** Depth is net only (application efficiency not included). */
  netOnly?: boolean;
  /** Assumed root depth (m) behind the numbers, shown in details. */
  rootDepthM?: number | null;
  /** ET0 (mm/day) from the engine, shown in details when present. */
  et0MmDay?: number | null;
  /** ETc (mm/day); null until crop + planting date are entered. */
  etcMmDay?: number | null;
  kc?: number | null;
  /** Why no irrigation depth: one honest line under the headline. */
  depthUnavailable?: 'no_crop' | 'soil_source' | 'conflict' | 'other' | null;
  /** Crop behind the numbers, e.g. user-entered or sample assumption. */
  cropNote?: string | null;
  /** Satellite NDVI behind ESI: basis/age/coverage for the details row. */
  ndviMeta?: {
    value: number;
    basis: 'polygon_mean' | 'point' | 'point_fallback' | 'caller_supplied';
    ageDays: number | null;
    coveragePct: number | null;
    samplesValid: number | null;
  } | null;
  /** Why ESI is unavailable (one honest line, never a silent swap). */
  esiUnavailable?: 'night' | 'stale_ndvi' | 'no_ndvi' | 'other' | null;
  /** Severe ESI escalated urgency one step (declared uncalibrated rule). */
  urgencyEscalatedByEsi?: boolean;
  /** Declared sensitivity range for the depth (mm), not a CI. */
  depthRangeMm?: {
    low: number;
    high: number;
    refillLow: number | null;
    refillHigh: number | null;
    cappedByBound: boolean;
  } | null;
  volumeRangePerFeddanM3?: { low: number; high: number } | null;
  splitRemainderMm?: number | null;
  saturationWarning?: boolean;
  calibration?:
    | 'uncalibrated_model'
    | 'field_measurement_applied'
    | 'field_measurement_stale';
  measurementAgeDays?: number | null;
  onOpenScienceModal?: (
    tab?: 'diagnostic' | 'satellites' | 'equations' | 'topsis',
    eqId?: number,
    targetMetric?: DiagnosticTargetMetric
  ) => void;
  onRetry?: () => void;
}

/** Number isolated LTR so RTL text never reorders it. */
function N({ children }: { children: React.ReactNode }) {
  return (
    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
      {children}
    </span>
  );
}

/** Descriptive source name — raw engine source ids never reach the UI. */
export function descriptiveSource(raw: string | undefined, ar: boolean): string {
  const s = (raw ?? '').toUpperCase();
  if (s.includes('OPEN_METEO') || s.includes('SOILGRIDS'))
    return ar ? 'طقس وتربة (نموذج)' : 'Weather & soil (model)';
  if (s.includes('POWER')) return ar ? 'طقس تاريخي' : 'Historical weather';
  if (s.includes('OPEN') && s.includes('METEO')) return ar ? 'الطقس' : 'Weather';
  if (s.includes('SOIL')) return ar ? 'التربة' : 'Soil';
  return ar ? 'محرك الحساب' : 'Calculation engine';
}

/** Short age for an observation date: «النهاردة» / «منذ ٤ أيام» (digits LTR). */
export function ageLabel(iso: string | null | undefined, ar: boolean): React.ReactNode {
  if (!iso) return ar ? 'بدون تاريخ' : 'No date';
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return ar ? 'بدون تاريخ' : 'No date';
  const days = Math.floor((Date.now() - then.getTime()) / 86_400_000);
  // A future-dated observation is not "today"; its age is not trustworthy.
  if (days < -1) return ar ? 'تاريخ مستقبلي — غير موثوق' : 'Future date — untrusted';
  if (days <= 0) return ar ? 'النهاردة' : 'Today';
  if (days === 1) return ar ? 'منذ يوم' : '1 day ago';
  return ar ? (
    <>
      منذ <N>{days}</N> يوم
    </>
  ) : (
    <>
      <N>{days}</N> days ago
    </>
  );
}

export default function FarmerMorningVitals({
  telemetry,
  vitals,
  status,
  areaFeddan,
  lang,
  headline,
  depthWarning,
  netOnly,
  rootDepthM,
  et0MmDay,
  etcMmDay,
  kc,
  depthUnavailable,
  cropNote,
  ndviMeta,
  esiUnavailable,
  urgencyEscalatedByEsi,
  depthRangeMm,
  volumeRangePerFeddanM3,
  splitRemainderMm,
  saturationWarning,
  calibration,
  measurementAgeDays,
  onOpenScienceModal,
  onRetry,
}: FarmerMorningVitalsProps) {
  const d = t(lang);
  const ar = lang === 'ar';
  const areaUnit = useAreaUnit();
  const perUnit = perAreaLabel('م³', 'm³', areaUnit, ar);
  const ready = status === 'ready' && telemetry !== null && vitals != null;

  const retryButton = onRetry ? (
    <button
      type="button"
      onClick={onRetry}
      aria-label={d.retry}
      title={d.retry}
      className="flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-[#384536] px-4 text-sm font-black text-[#FAF7F2] shadow-sm transition active:scale-95"
    >
      <RefreshIcon className="h-5 w-5" />
      {ar ? 'حاول تاني' : 'Retry'}
    </button>
  ) : null;

  if (!ready) {
    const loading = status === 'loading';
    const word = loading
      ? ar
        ? 'بنقرأ…'
        : 'Reading…'
      : ar
        ? 'غير متاح'
        : 'Unavailable';
    const reason =
      status === 'degraded'
        ? d.degradedNote
        : status === 'not_configured'
          ? d.notConfiguredNote
          : status === 'empty'
            ? ar
              ? 'المحرك رد، بس رطوبة التربة الحية ناقصة فمفيش تقدير ري. جرّب تاني بعد شوية.'
              : 'Engine answered, but live soil moisture is missing, so no irrigation estimate. Retry shortly.'
            : d.errorNote;
    return (
      <section aria-label={d.decisionsTitle} className="w-full font-sans select-none">
        <div className="flex items-center gap-3 py-2" role="status" aria-busy={loading}>
          <span
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${
              loading
                ? 'bg-[#EDE6D9] text-[#576855]'
                : 'bg-[#B87314]/10 text-[#B87314]'
            }`}
          >
            {loading ? (
              <RefreshIcon className="h-6 w-6 animate-spin" />
            ) : (
              <AlertTriangleIcon className="h-6 w-6" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xl font-black text-[#243023]">{headline || word}</p>
            <p className="text-xs font-bold text-[#7E907C]">
              {loading
                ? ar
                  ? 'بنقرأ الطقس والتربة وصورة القمر — أول مرة ممكن تاخد لحد 15 ثانية'
                  : 'Reading weather, soil and satellite — first load can take up to 15s'
                : reason}
            </p>
          </div>
          {!loading && retryButton}
        </div>
        {loading && (
          <div aria-hidden="true" className="space-y-2 py-2">
            <div className="h-4 w-2/3 animate-pulse rounded-full bg-[#EDE6D9]" />
            <div className="h-4 w-1/2 animate-pulse rounded-full bg-[#EDE6D9]" />
          </div>
        )}
        {!loading && (
          <p className="pb-1 text-xs font-bold leading-relaxed text-[#576855]">
            {ar
              ? 'الأرقام محجوبة بدل ما تتخترع. دوس «حاول تاني»، ولو فضلت كده شوف المصادر تحت عشان تعرف إيه الواقع.'
              : 'Numbers are withheld rather than invented. Tap Retry; if it persists, check Sources below to see what is down.'}
          </p>
        )}
      </section>
    );
  }

  const irr = vitals.irrigationPrescription;
  const spray = vitals.sprayWindow;
  const temp = vitals.temperature;
  const hydro = vitals.hydrology;
  const isAlert = telemetry.isFlashDroughtAlert;
  const obsDate = telemetry.provenance?.nasa_observation_date || telemetry.currentDate;
  const source = descriptiveSource(telemetry.provenance?.data_source, ar);

  const esi = hydro.evaporativeStressIndex;
  const esiPct =
    esi === null || esi === undefined || !Number.isFinite(esi)
      ? null
      : Math.max(0, Math.min(100, Math.round(esi * 100)));
  const esiColor =
    esiPct === null
      ? 'text-[#7E907C]'
      : esiPct >= 60
        ? 'text-[#2F6E3E]'
        : esiPct >= 40
          ? 'text-[#B87314]'
          : 'text-[#A8382B]';

  // Defensive gate, independent of the engine's own flag: a depth above
  // 100mm (or a negative/absent one) is never the primary number. Urgency
  // + warning lead; the figures live in details as a degraded estimate.
  const depthMm =
    typeof irr.depthMm === 'number' && Number.isFinite(irr.depthMm) && irr.depthMm >= 0
      ? irr.depthMm
      : null;
  const depthDegraded = Boolean(depthWarning) || (depthMm !== null && depthMm > 100);

  const open = (metric: DiagnosticTargetMetric) =>
    onOpenScienceModal?.('diagnostic', undefined, metric);

  const stat = (
    icon: React.ReactNode,
    value: React.ReactNode,
    label: string,
    metric: DiagnosticTargetMetric,
    valueClass = 'text-[#243023]',
    title?: string
  ) => (
    <button
      type="button"
      onClick={() => open(metric)}
      aria-label={label}
      title={title}
      className="flex min-h-[76px] flex-col items-center justify-center gap-0.5 px-1 py-2 text-center transition active:scale-95"
    >
      <span className="text-[#576855]">{icon}</span>
      <span className={`text-lg font-black leading-tight ${valueClass}`}>{value}</span>
      <span className="text-[11px] font-bold leading-tight text-[#7E907C]">{label}</span>
    </button>
  );

  const detailRow = (
    label: string,
    value: React.ReactNode,
    title?: string,
    hint?: string
  ) => (
    <div className="flex items-baseline justify-between gap-3 py-1.5" title={title}>
      <span className="min-w-0">
        <span className="block text-xs font-bold text-[#576855]">{label}</span>
        {hint && (
          <span className="block text-[11px] font-semibold leading-snug text-[#576855]">
            {hint}
          </span>
        )}
      </span>
      <span className="shrink-0 text-sm font-black text-[#243023]">{value}</span>
    </div>
  );

  return (
    <section aria-label={d.decisionsTitle} className="w-full font-sans select-none">
      {/* The decision: icon, a word or two, one big number. */}
      <div className="flex items-center gap-3 sm:gap-4">
        <span
          className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-full sm:h-16 sm:w-16 ${
            isAlert ? 'bg-[#A8382B]/10 text-[#A8382B]' : 'bg-[#2F6E3E]/10 text-[#2F6E3E]'
          }`}
        >
          <DropletsIcon className="h-8 w-8" />
        </span>
        <div className="min-w-0 flex-1">
          <h2
            className={`text-2xl font-black leading-tight sm:text-3xl ${
              isAlert ? 'text-[#A8382B]' : 'text-[#243023]'
            }`}
          >
            {headline || (isAlert ? (ar ? 'تنبيه إجهاد' : 'Stress alert') : ar ? 'الري على معاده' : 'On schedule')}
          </h2>
          {depthDegraded || depthMm === null ? (
            <p className="mt-0.5 flex items-center gap-1.5 text-xs font-black text-[#B87314]">
              <AlertTriangleIcon className="h-4 w-4 shrink-0" />
              {depthMm === null
                ? depthUnavailable === 'no_crop'
                  ? ar
                    ? 'محصول الحقل مش مُدخل — عمق الجذور والري مش محسوبين'
                    : 'Field crop not entered — root depth and irrigation not computed'
                  : depthUnavailable === 'soil_source'
                    ? ar
                      ? 'مصدر التربة/الرطوبة واقع دلوقتي — الري مش محسوب'
                      : 'Soil/moisture source is down — irrigation not computed'
                    : depthUnavailable === 'conflict'
                      ? ar
                        ? 'المصادر مختلفة جامد — اتأكد من رطوبة الأرض بنفسك'
                        : 'Sources disagree severely — check soil moisture yourself'
                      : ar ? 'مفيش تقدير عمق موثوق' : 'No reliable depth estimate'
                : ar
                  ? 'التقدير متدهور — اتأكد من رطوبة الأرض قبل الري'
                  : 'Degraded estimate — check soil moisture before irrigating'}
              {calibration !== 'field_measurement_applied' && (
                <span className="font-bold text-[#7E907C]">
                  · {ar ? 'نموذج غير معاير ميدانيًا' : 'Uncalibrated model'}
                </span>
              )}
            </p>
          ) : (
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs font-bold text-[#7E907C]">
              <span>
                <N>{fmtNum(depthMm, lang, 1)}</N> {ar ? 'مم' : 'mm'}
                {netOnly ? (ar ? ' صافي' : ' net') : ''}
              </span>
              {depthRangeMm && depthRangeMm.high - depthRangeMm.low >= 0.5 && (
                <span>
                  · {ar ? 'المجال' : 'range'}{' '}
                  <N>
                    {fmtNum(depthRangeMm.low, lang, 0)}–{fmtNum(depthRangeMm.high, lang, 0)}
                  </N>{' '}
                  {ar ? 'مم' : 'mm'}
                </span>
              )}
              {volumeRangePerFeddanM3 &&
                volumeRangePerFeddanM3.high - volumeRangePerFeddanM3.low >= 1 && (
                  <span>
                    ·{' '}
                    <N>
                      {fmtNum(volumeRangePerFeddanM3.low, lang, 0)}–
                      {fmtNum(volumeRangePerFeddanM3.high, lang, 0)}
                    </N>{' '}
                    {ar ? 'م³/فدان' : 'm³/feddan'}
                  </span>
                )}
              <span>
                ·{' '}
                {calibration === 'field_measurement_applied'
                  ? ar
                    ? `مصحح بقياس ميداني${measurementAgeDays !== null && measurementAgeDays !== undefined ? ` (${measurementAgeDays < 1 ? 'النهاردة' : `من ${Math.round(measurementAgeDays)} يوم`})` : ''}`
                    : `Field-measurement corrected${measurementAgeDays !== null && measurementAgeDays !== undefined ? ` (${measurementAgeDays < 1 ? 'today' : `${Math.round(measurementAgeDays)}d old`})` : ''}`
                  : calibration === 'field_measurement_stale'
                    ? ar
                      ? 'قياس قديم مش مستخدم — نموذج غير معاير ميدانيًا'
                      : 'Stale measurement not used — uncalibrated model'
                    : ar
                      ? 'نموذج غير معاير ميدانيًا'
                      : 'Uncalibrated model — no field measurement'}
              </span>
            </p>
          )}
        </div>
        {depthDegraded || depthMm === null ? (
          <div className="shrink-0 text-end text-[#B87314]" aria-hidden="true">
            <AlertTriangleIcon className="h-9 w-9" />
          </div>
        ) : (
          <div className="shrink-0 text-end">
            <div className="text-3xl font-black leading-none text-[#243023] sm:text-4xl">
              <N>{formatPerAreaValue(irr.volumePerFeddanM3, areaUnit) ?? '—'}</N>
            </div>
            <div className="mt-1 text-[11px] font-bold text-[#7E907C]">{perUnit}</div>
          </div>
        )}
      </div>

      {/* Plain action sentence: what to do, for the whole field. */}
      {!depthDegraded && depthMm !== null && irr.volumePerFeddanM3 !== null && (
        <p className="mt-2 text-sm font-bold leading-relaxed text-[#243023]">
          {ar ? (
            <>
              الحقل كله محتاج حوالي{' '}
              <N>{fmtNum(irr.volumePerFeddanM3 * areaFeddan, lang, 0)}</N> م³
              {volumeRangePerFeddanM3
                ? <> (المجال يعني الاحتياج غالبًا بين <N>{fmtNum(volumeRangePerFeddanM3.low * areaFeddan, lang, 0)}</N> و<N>{fmtNum(volumeRangePerFeddanM3.high * areaFeddan, lang, 0)}</N> م³ حسب دقة البيانات)</>
                : null}
              .
            </>
          ) : (
            <>
              The whole field needs about{' '}
              <N>{fmtNum(irr.volumePerFeddanM3 * areaFeddan, lang, 0)}</N> m³
              {volumeRangePerFeddanM3
                ? <> (the range means the need is likely between <N>{fmtNum(volumeRangePerFeddanM3.low * areaFeddan, lang, 0)}</N> and <N>{fmtNum(volumeRangePerFeddanM3.high * areaFeddan, lang, 0)}</N> m³ given data accuracy)</>
                : null}
              .
            </>
          )}{' '}
          {calibration !== 'field_measurement_applied' && (
            <button
              type="button"
              className="inline-flex min-h-11 items-center px-1 font-black text-[#2F6E3E] underline underline-offset-4"
              onClick={() => {
                const el = document.getElementById('field-measurement');
                if (el instanceof HTMLDetailsElement) el.open = true;
                el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }}
            >
              {ar
                ? 'ده تقدير من بيانات، مش قياس من أرضك — قيس رطوبة التربة عشان يدقّ'
                : 'This is a data estimate, not a reading from your soil — measure moisture to sharpen it'}
            </button>
          )}
        </p>
      )}

      {/* Icon stats row — tap any for its details. */}
      <div className="mt-4 grid grid-cols-4 divide-x divide-[#384536]/10 border-y border-[#384536]/10 rtl:divide-x-reverse">
        {esiPct !== null
          ? stat(
              <GaugeIcon className="h-5 w-5" />,
              <N>{esiPct}%</N>,
              ar ? 'راحة النبات' : 'Crop comfort',
              'drought',
              esiColor,
              conceptTooltip('esi', ar)
            )
          : stat(
              <GaugeIcon className="h-5 w-5" />,
              hydro.rootZoneMoisturePercent === null ? (
                '—'
              ) : (
                <N>{fmtNum(hydro.rootZoneMoisturePercent, lang, 0)}%</N>
              ),
              ar ? 'ماء متاح' : 'Available water',
              'irrigation',
              'text-[#243023]',
              conceptTooltip('availableWater', ar)
            )}
        {stat(
          <DropletsIcon className="h-5 w-5" />,
          hydro.rootZoneMoistureMm === null ? (
            '—'
          ) : (
            <>
              <N>{fmtNum(hydro.rootZoneMoistureMm, lang, 0)}</N>{' '}
              <span className="text-[11px] font-bold text-[#7E907C]">{ar ? 'مم' : 'mm'}</span>
            </>
          ),
          ar ? 'رطوبة الجذور' : 'Root moisture',
          'irrigation',
          'text-[#243023]',
          conceptTooltip('soilMoisture', ar)
        )}
        {stat(
          <ThermometerIcon className="h-5 w-5" />,
          (temp.canopyTempC ?? temp.ambientAirC) === null ? (
            '—'
          ) : (
            <N>{fmtNum(temp.canopyTempC ?? temp.ambientAirC, lang, 1)}°</N>
          ),
          temp.canopyTempC === null || temp.canopyTempC === undefined
            ? ar ? 'حرارة الهواء' : 'Air temp'
            : ar ? 'حرارة الورق' : 'Canopy temp',
          'temp'
        )}
        {stat(
          <WindIcon className="h-5 w-5" />,
          spray.isSafeToSpray === null ? (
            <span className="text-sm">{ar ? 'غير محسوب' : 'Unknown'}</span>
          ) : spray.isSafeToSpray ? (
            <span className="flex items-center gap-1 text-sm text-[#2F6E3E]">
              <ShieldCheckIcon className="h-4 w-4" />
              {ar ? 'ينفع' : 'OK'}
            </span>
          ) : (
            <span className="text-sm text-[#A8382B]">{ar ? 'لأ' : 'No'}</span>
          ),
          ar ? 'نافذة الرش' : 'Spray window',
          'spray',
          'text-[#243023]',
          conceptTooltip('sprayWindow', ar)
        )}
      </div>

      {/* Everything else lives behind one expansion. */}
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-bold text-[#576855] [&::-webkit-details-marker]:hidden">
          <InfoIcon className="h-4 w-4 shrink-0" />
          {ar ? 'التفاصيل والمصدر' : 'Details & source'}
          <span className="ms-auto font-medium text-[#7E907C]">
            {source} · {ageLabel(obsDate, ar)}
          </span>
        </summary>
        <div className="divide-y divide-[#384536]/8 pb-2">
          {depthDegraded &&
            depthMm !== null &&
            detailRow(
              ar ? 'عمق الري — تقدير متدهور' : 'Irrigation depth — degraded estimate',
              <>
                <N>{fmtNum(depthMm, lang, 1)}</N> {ar ? 'مم' : 'mm'}
                {netOnly ? (ar ? ' صافي' : ' net') : ''}
              </>
            )}
          {depthDegraded &&
            irr.volumePerFeddanM3 !== null &&
            detailRow(
              ar ? 'حجم الري — تقدير متدهور' : 'Irrigation volume — degraded estimate',
              <>
                <N>{formatPerAreaValue(irr.volumePerFeddanM3, areaUnit) ?? '—'}</N> {perUnit}
                {areaFeddan > 0 && irr.volumeTotalFieldM3 !== null && (
                  <>
                    {' · '}
                    <N>{fmtNum(irr.volumeTotalFieldM3, lang, 0)}</N>{' '}
                    {ar ? 'م³ للحقل' : 'm³ total'}
                  </>
                )}
              </>
            )}
          {depthRangeMm &&
            detailRow(
              ar ? 'مجال العمق (حساسية معلنة)' : 'Depth range (declared sensitivity)',
              depthRangeMm.cappedByBound &&
                depthRangeMm.refillLow !== null &&
                depthRangeMm.refillHigh !== null ? (
                <>
                  {ar ? 'الجرعة عند الحد؛ الاحتياج الكلي' : 'Dose at bound; total need'}{' '}
                  <N>
                    {fmtNum(depthRangeMm.refillLow, lang, 0)}–
                    {fmtNum(depthRangeMm.refillHigh, lang, 0)}
                  </N>{' '}
                  {ar ? 'مم' : 'mm'}
                </>
              ) : (
                <>
                  <N>
                    {fmtNum(depthRangeMm.low, lang, 0)}–{fmtNum(depthRangeMm.high, lang, 0)}
                  </N>{' '}
                  {ar ? 'مم' : 'mm'}
                </>
              ),
              ar
                ? 'مجال حساسية معلن (رطوبة النموذج ومصدر حدود التربة)، مش فترة ثقة إحصائية'
                : 'Declared sensitivity range (model moisture + soil-limit source), not a statistical confidence interval'
            )}
          {splitRemainderMm !== null &&
            splitRemainderMm !== undefined &&
            splitRemainderMm > 0 &&
            detailRow(
              ar ? 'باقي الاحتياج' : 'Remaining need',
              <>
                <N>{fmtNum(splitRemainderMm, lang, 0)}</N> {ar ? 'مم' : 'mm'} ·{' '}
                {ar ? 'بعد إعادة قياس الرطوبة بس' : 'only after re-measuring moisture'}
              </>
            )}
          {saturationWarning &&
            detailRow(
              ar ? 'تشبع' : 'Saturation',
              ar
                ? 'التربة عند/فوق السعة الحقلية — الري دلوقتي يتصرف أو يغرّق'
                : 'Soil at/above field capacity — irrigating now drains or waterlogs'
            )}
          {cropNote && detailRow(ar ? 'المحصول' : 'Crop', cropNote)}
          {et0MmDay !== null &&
            et0MmDay !== undefined &&
            detailRow(
              ar ? 'بخر مرجعي ET0' : 'Reference ET0',
              <>
                <N>{fmtNum(et0MmDay, lang, 1)}</N> {ar ? 'مم/يوم' : 'mm/day'}
              </>,
              conceptTooltip('et0', ar),
              conceptShort('et0', ar)
            )}
          {etcMmDay !== null && etcMmDay !== undefined ? (
            detailRow(
              ar ? 'احتياج المحصول ETc' : 'Crop demand ETc',
              <>
                <N>{fmtNum(etcMmDay, lang, 1)}</N> {ar ? 'مم/يوم' : 'mm/day'}
                {kc !== null && kc !== undefined && (
                  <>
                    {' · Kc '}
                    <N>{fmtNum(kc, lang, 2)}</N>
                  </>
                )}
              </>,
              conceptTooltip('etc', ar),
              conceptShort(kc !== null && kc !== undefined ? 'kc' : 'etc', ar)
            )
          ) : (
            detailRow(
              ar ? 'احتياج المحصول ETc' : 'Crop demand ETc',
              ar ? 'غير متاح — محتاج المحصول وتاريخ الزراعة' : 'Unavailable — needs crop + planting date',
              conceptTooltip('etc', ar),
              conceptShort('etc', ar)
            )
          )}
          {netOnly &&
            detailRow(
              ar ? 'كفاءة التطبيق' : 'Application efficiency',
              ar ? 'غير محسوبة — العمق صافي' : 'Not included — depth is net'
            )}
          {rootDepthM !== null &&
            rootDepthM !== undefined &&
            detailRow(
              ar ? 'عمق جذور مفترض' : 'Assumed root depth',
              <>
                <N>{fmtNum(rootDepthM, lang, 2)}</N> {ar ? 'م' : 'm'}
              </>
            )}
          {vitals.flashDroughtThreat.currentNDVI !== null &&
            vitals.flashDroughtThreat.currentNDVI !== undefined &&
            detailRow(
              ar ? 'خضرة النبات NDVI' : 'Greenness NDVI',
              <span className="text-end">
                <N>{fmtNum(vitals.flashDroughtThreat.currentNDVI, lang, 2)}</N>
                {ndviMeta && (
                  <span className="block text-[11px] font-bold text-[#7E907C]">
                    {ndviMeta.basis === 'polygon_mean'
                      ? ar
                        ? `متوسط الحقل${
                            ndviMeta.samplesValid !== null
                              ? ` · ${fmtNum(ndviMeta.samplesValid, lang, 0)} عينة`
                              : ''
                          }${
                            ndviMeta.coveragePct !== null
                              ? ` · تغطية ${fmtNum(ndviMeta.coveragePct, lang, 0)}%`
                              : ''
                          }`
                        : `field mean${
                            ndviMeta.samplesValid !== null
                              ? ` · ${fmtNum(ndviMeta.samplesValid, lang, 0)} samples`
                              : ''
                          }${
                            ndviMeta.coveragePct !== null
                              ? ` · ${fmtNum(ndviMeta.coveragePct, lang, 0)}% coverage`
                              : ''
                          }`
                      : ndviMeta.basis === 'point_fallback'
                        ? ar
                          ? 'نقطة المركز فقط — عينات الحقل غير كافية'
                          : 'centre point only — field samples insufficient'
                        : ar
                          ? 'نقطة المركز'
                          : 'centre point'}
                    {ndviMeta.ageDays !== null &&
                      (ar
                        ? ` · صورة منذ ${fmtNum(ndviMeta.ageDays, lang, 0)} يوم`
                        : ` · image ${fmtNum(ndviMeta.ageDays, lang, 0)}d old`)}
                  </span>
                )}
              </span>,
              conceptTooltip('ndvi', ar),
              conceptShort('ndvi', ar)
            )}
          {esiPct !== null &&
            detailRow(
              ar ? 'راحة النبات ESI' : 'Crop comfort ESI',
              <N>{esiPct}%</N>,
              conceptTooltip('esi', ar),
              conceptShort('esi', ar)
            )}
          {esiPct === null &&
            esiUnavailable &&
            detailRow(
              ar ? 'راحة النبات ESI' : 'Crop comfort ESI',
              <span className="text-end text-xs font-bold text-[#B87314]">
                {ar ? 'غير متاح' : 'Unavailable'}
                <span className="block text-[11px] font-bold text-[#7E907C]">
                  {esiUnavailable === 'night'
                    ? ar
                      ? 'ليل — بيتحسب بالنهار بس'
                      : 'night — daytime only'
                    : esiUnavailable === 'stale_ndvi'
                      ? ar
                        ? 'آخر صورة خضرة قديمة'
                        : 'latest greenness image too old'
                      : esiUnavailable === 'no_ndvi'
                        ? ar
                          ? 'مفيش صورة خضرة صالحة للحقل'
                          : 'no usable greenness image for the field'
                        : ar
                          ? 'مدخلات ناقصة'
                          : 'inputs missing'}
                </span>
              </span>,
              conceptTooltip('esi', ar),
              conceptShort('esi', ar)
            )}
          {urgencyEscalatedByEsi &&
            detailRow(
              ar ? 'تنبيه العطش' : 'Thirst alert',
              <span className="text-xs font-bold text-[#B87314]">
                {ar
                  ? 'مؤشر العطش رفع الأولوية درجة (قاعدة معلنة غير معايرة)'
                  : 'thirst index raised urgency one step (declared, uncalibrated)'}
              </span>,
              conceptTooltip('esi', ar)
            )}
          {hydro.deltaESI7d !== null &&
            hydro.deltaESI7d !== undefined &&
            detailRow(
              ar ? 'تغير مؤشر العطش ESI — أسبوع' : 'ESI change — week',
              <N>{fmtNum(hydro.deltaESI7d, lang, 2)}</N>,
              conceptTooltip('esi', ar),
              esiPct === null && !esiUnavailable ? conceptShort('esi', ar) : undefined
            )}
          {hydro.rootZoneMoisturePercent !== null &&
            detailRow(
              ar ? 'ماء متاح للجذور' : 'Available water for roots',
              <N>{fmtNum(hydro.rootZoneMoisturePercent, lang, 0)}%</N>
            )}
          {temp.ambientAirC !== null &&
            detailRow(
              ar ? 'حرارة الهواء' : 'Air temp',
              <N>{fmtNum(temp.ambientAirC, lang, 1)}°</N>
            )}
          {spray.windSpeedKmH !== null &&
            detailRow(
              ar ? 'الرياح' : 'Wind',
              <>
                <N>{fmtNum(spray.windSpeedKmH, lang, 0)}</N> {ar ? 'كم/س' : 'km/h'}
              </>
            )}
          {spray.relativeHumidityPct !== null &&
            detailRow(ar ? 'الرطوبة' : 'Humidity', <N>{fmtNum(spray.relativeHumidityPct, lang, 0)}%</N>)}
          {spray.rainMm !== null &&
            detailRow(
              ar ? 'مطر متوقع 24 ساعة' : 'Rain forecast 24h',
              <>
                <N>{fmtNum(spray.rainMm, lang, 1)}</N> {ar ? 'مم' : 'mm'}
              </>
            )}
          {detailRow(ar ? 'المصدر' : 'Source', source)}
          {detailRow(ar ? 'عمر البيانات' : 'Data age', ageLabel(obsDate, ar))}
          <p className="flex items-start gap-1.5 pt-2 text-[11px] leading-relaxed text-[#7E907C]">
            <LeafIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {d.modelEstimateNote}
          </p>
        </div>
      </details>
    </section>
  );
}
