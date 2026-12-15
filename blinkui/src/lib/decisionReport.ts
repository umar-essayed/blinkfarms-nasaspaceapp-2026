// ==============================================================================
// BlinkFarms printable decision report (r14) — model builder.
//
// The report is a print view of the SAME decision the dashboard shows:
// every number is copied from the mapped live decision (depth, declared
// sensitivity range, per-feddan + whole-field volume, ET0/ETc, NDVI age,
// calibration state, named sources with their dates/status). Nothing is
// recomputed here except the whole-field volume multiplication the
// dashboard itself displays (volumePerFeddan × area), and a missing
// number stays «غير متاح» — the report never fills a gap.
// Rendering is print CSS + the browser's own print/save-as-PDF: no PDF
// library (heavy, and Arabic shaping in client PDF libs is broken), so
// the printed page is exactly what the farmer sees on screen.
// ==============================================================================

export interface ReportSource {
  /** Internal engine id; rendered through sourceNames, never raw. */
  id: string;
  status: string;
  stale: boolean;
  fromCache: boolean;
}

export interface DecisionReportInput {
  fieldName: string;
  areaFeddan: number;
  cropLabel: string | null;
  plantingDate: string | null;
  /** ISO timestamp the report was generated (print time). */
  reportDateIso: string;
  /** ISO timestamp the engine generated the decision, if declared. */
  decisionGeneratedAtIso: string | null;
  /** Weather observation time behind the decision, if declared. */
  weatherObservedAtIso: string | null;
  depthMm: number | null;
  depthRangeMm: { low: number; high: number } | null;
  volumePerFeddanM3: number | null;
  /** Engine whole-field volume; falls back to the dashboard's own
      per-feddan × area multiplication only when the engine omitted it. */
  volumeTotalM3: number | null;
  volumeRangePerFeddanM3: { low: number; high: number } | null;
  urgency: string | null;
  depthWarning: boolean;
  estimateDegraded: boolean;
  netOnly: boolean;
  splitRemainderMm: number | null;
  saturationWarning: boolean;
  calibration:
    | 'uncalibrated_model'
    | 'field_measurement_applied'
    | 'field_measurement_stale';
  measurementAgeDays: number | null;
  et0MmDay: number | null;
  etcMmDay: number | null;
  kc: number | null;
  ndvi: { value: number; basis: string; ageDays: number | null } | null;
  depthUnavailable: 'no_crop' | 'soil_source' | 'conflict' | 'other' | null;
  sources: ReportSource[];
  anySourceStale: boolean;
  cacheStale: boolean;
}

export interface DecisionReport extends DecisionReportInput {
  /** Whole-field volume actually printed (engine value preferred). */
  volumeTotalPrintedM3: number | null;
  volumeRangeTotalM3: { low: number; high: number } | null;
  /** True when a depth exists to act on. */
  hasDecision: boolean;
}

const finite = (v: number | null): v is number =>
  typeof v === 'number' && Number.isFinite(v);

export function buildDecisionReport(input: DecisionReportInput): DecisionReport {
  const area = finite(input.areaFeddan) && input.areaFeddan > 0 ? input.areaFeddan : null;
  const volumeTotalPrintedM3 = finite(input.volumeTotalM3)
    ? input.volumeTotalM3
    : finite(input.volumePerFeddanM3) && area !== null
      ? input.volumePerFeddanM3 * area
      : null;
  const volumeRangeTotalM3 =
    input.volumeRangePerFeddanM3 && area !== null
      ? {
          low: input.volumeRangePerFeddanM3.low * area,
          high: input.volumeRangePerFeddanM3.high * area,
        }
      : null;
  return {
    ...input,
    volumeTotalPrintedM3,
    volumeRangeTotalM3,
    hasDecision: finite(input.depthMm),
  };
}

/** Why there is no depth, one honest line (mirrors the dashboard). */
export function depthUnavailableText(
  reason: DecisionReportInput['depthUnavailable'],
  ar: boolean
): string {
  switch (reason) {
    case 'no_crop':
      return ar
        ? 'غير متاح — المحصول وتاريخ الزراعة مش مُدخلين، فعمق الجذور مجهول.'
        : 'Unavailable — crop and planting date are not entered, so root depth is unknown.';
    case 'soil_source':
      return ar
        ? 'غير متاح — بيانات رطوبة/تربة المصدر ناقصة دلوقتي.'
        : 'Unavailable — soil/moisture source data is missing right now.';
    case 'conflict':
      return ar
        ? 'غير متاح — المصادر متعارضة بشدة، فمفيش رقم يُعتمد عليه.'
        : 'Unavailable — sources disagree severely, so no number is trustworthy.';
    default:
      return ar
        ? 'غير متاح دلوقتي — المصادر ما ردتش برقم يعتمد عليه.'
        : 'Unavailable right now — sources returned no trustworthy number.';
  }
}

/** Calibration honesty line, printed on every report. */
export function calibrationText(
  calibration: DecisionReportInput['calibration'],
  measurementAgeDays: number | null,
  ar: boolean
): string {
  if (calibration === 'field_measurement_applied') {
    const age = finite(measurementAgeDays) ? Math.round(measurementAgeDays) : null;
    return ar
      ? `مصحح بقياس ميداني مُدخل${age !== null ? ` (منذ ${age} يوم)` : ''} — لسه تقدير، راجع الأرض قبل التنفيذ.`
      : `Corrected by an entered field measurement${age !== null ? ` (${age} days old)` : ''} — still an estimate; check the field before acting.`;
  }
  if (calibration === 'field_measurement_stale') {
    return ar
      ? 'قياس ميداني قديم ما اتطبقش — القرار نموذج غير معاير ميدانيًا.'
      : 'Stale field measurement not applied — uncalibrated model decision.';
  }
  return ar
    ? 'نموذج غير معاير ميدانيًا — مفيش قياس من أرضك دخل الحساب. راجع رطوبة التربة بعينك قبل الري.'
    : 'Uncalibrated model — no measurement from your field entered the calculation. Check soil moisture yourself before irrigating.';
}

/** Source status wording for the printed source list. */
export function reportSourceStatusText(source: ReportSource, ar: boolean): string {
  if (source.stale) return ar ? 'نسخة قديمة — المصدر واقع' : 'Older copy — source down';
  if (source.status === 'ok') return source.fromCache
    ? ar ? 'رد — نسخة محفوظة معلنة' : 'Answered — declared cached copy'
    : ar ? 'رد' : 'Answered';
  if (source.status === 'not_configured') return ar ? 'غير موصولة' : 'Not connected';
  if (source.status === 'no_data') return ar ? 'لا بيانات لهذا المكان' : 'No data for this place';
  if (source.status === 'degraded') return ar ? 'بيانات ناقصة' : 'Incomplete data';
  return ar ? 'غير متاح' : 'Unavailable';
}
