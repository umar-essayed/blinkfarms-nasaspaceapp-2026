// Maps the engine's live-decision response (/api/v1/telemetry/live) into the
// dashboard's telemetry/vitals shapes. NDVI is the engine's satellite value
// (polygon sample mean or labelled point pixel, basis/age/coverage carried
// through); ESI is its PT-JPL estimate. Nulls stay null — never filled
// from REW or any other proxy. Every number shown comes from the
// engine response; the only arithmetic here is unit conversion of engine
// values (theta x declared root depth -> mm, m/s -> km/h, REW -> %).

import type { FlashDroughtTelemetry, UnifiedFarmVitals } from './types';
import type { LiveDecisionResponse, LiveUrgency } from './pythonBridgeClient';

export interface LiveDecision {
  telemetry: FlashDroughtTelemetry;
  vitals: UnifiedFarmVitals;
  urgency: LiveUrgency | null;
  /**
   * Depth >100mm: likely cross-model disagreement. Computed here from the
   * value itself, not only from the engine's limitation string, so the UI
   * gate holds even if the engine stops flagging it.
   */
  depthWarning: boolean;
  /** Irrigation estimate exists but rests on degraded/model inputs. */
  estimateDegraded: boolean;
  /** Depth is net (no application efficiency supplied), not gross applied. */
  netOnly: boolean;
  /** Assumed root depth (m) behind the depth/moisture numbers, if declared. */
  rootDepthM: number | null;
  /** When the engine generated this decision (ISO), for the age line. */
  generatedAtUtc: string | null;
  /** Declared cache state: hit + age/TTL, so old data never reads as live. */
  cacheHit: boolean;
  cacheAgeSec: number;
  cacheTtlSec: number | null;
  /** Past fresh TTL, served declared-stale while a refresh runs (r13). */
  cacheStale: boolean;
  cacheRefreshing: boolean;
  /** Fast weather-only bundle: no depth/ESI inside, by declaration. */
  partial: boolean;
  /** A source copy was served stale past its fresh TTL (engine-declared). */
  anySourceStale: boolean;
  /** Reference evapotranspiration ET0 (mm/day), when a weather source gave it. */
  et0MmDay: number | null;
  /** Crop evapotranspiration ETc = Kc x ET0; null until crop+planting date. */
  etcMmDay: number | null;
  kc: number | null;
  growthStage: string | null;
  /**
   * Why there is no irrigation depth, classified for one honest UI line.
   * 'no_crop' = root depth unknown because no crop was entered;
   * 'soil_source' = moisture/soil-map inputs missing;
   * 'conflict' = sources disagree severely, urgency only.
   */
  depthUnavailable: 'no_crop' | 'soil_source' | 'conflict' | 'other' | null;
  /** Satellite NDVI behind ESI: value + basis/age/coverage, or null. */
  ndvi: {
    value: number;
    basis: 'polygon_mean' | 'point' | 'point_fallback' | 'caller_supplied';
    ageDays: number | null;
    coveragePct: number | null;
    samplesValid: number | null;
  } | null;
  /** Why ESI is unavailable, classified for one honest UI line. */
  esiUnavailable: 'night' | 'stale_ndvi' | 'no_ndvi' | 'other' | null;
  /** ESI escalated urgency one step (declared uncalibrated rule). */
  urgencyEscalatedByEsi: boolean;
  /** At least one honest metric exists to show even without a depth. */
  hasAnyMetric: boolean;
  /** Declared sensitivity range for the shown depth (mm), not a CI. */
  depthRangeMm: {
    low: number;
    high: number;
    refillLow: number | null;
    refillHigh: number | null;
    cappedByBound: boolean;
  } | null;
  /** Volume range per feddan (m3) matching the depth range. */
  volumeRangePerFeddanM3: { low: number; high: number } | null;
  /** Remainder above the single-dose bound: split only after re-check. */
  splitRemainderMm: number | null;
  saturationWarning: boolean;
  /**
   * Calibration state of the decision. 'uncalibrated_model' must be
   * labelled where the decision shows; a stale measurement was NOT
   * applied and says so.
   */
  calibration:
    | 'uncalibrated_model'
    | 'field_measurement_applied'
    | 'field_measurement_stale';
  /** Age (days) of the applied/stale measurement's newest part. */
  measurementAgeDays: number | null;
  /** Named sources behind this decision + status (print report, r14).
      Ids are internal; UI renders descriptive names via sourceNames. */
  sources: { id: string; status: string; stale: boolean; fromCache: boolean }[];
  /** Weather observation time behind the decision (ISO), if declared. */
  weatherObservedAt: string | null;
}

/** Single-irrigation depth above this (mm) is not shown as a primary number. */
export const DEPTH_WARNING_MM = 100;

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/** Finite number inside a physically plausible range, else unavailable. */
const ranged = (v: unknown, min: number, max: number): number | null => {
  const n = num(v);
  return n !== null && n >= min && n <= max ? n : null;
};

export function mapLiveDecision(
  res: LiveDecisionResponse,
  opts: { lat: number; lon: number; areaFeddan: number; fieldName: string }
): LiveDecision | null {
  const recs = res.recommendations;
  if (!res.success || !recs) return null;
  const irr = recs.irrigation;
  const rew = recs.soil_water_status_rew;
  const inputs = res.inputs ?? {};
  const input = (name: string) => num(inputs[name]?.value);

  // A negative depth is not a dose: unavailable, never displayed as one.
  const rawDepth = num(irr.value);
  const depthMm = rawDepth !== null && rawDepth >= 0 ? rawDepth : null;
  const thetaRoot = ranged(rew.theta_root_m3m3, 0, 0.8);
  const zrAssumption = irr.assumptions?.find((a) => a.name === 'z_r_m');
  const zr = ranged(zrAssumption?.value, 0.05, 3);
  const rootMoistureMm =
    thetaRoot !== null && zr !== null ? Math.round(thetaRoot * zr * 1000) : null;
  // REW is a 0-1 fraction; outside that it is cross-model disagreement,
  // not a percent above 100 or below 0.
  const rewValue = ranged(rew.value, 0, 1);
  const windMs = ranged(input('wind_speed_10m_ms'), 0, 60);
  const sprayValue = typeof recs.spray.value === 'boolean' ? recs.spray.value : null;
  // Observation age comes from the observation time only. Falling back to
  // generated_at would label old data "today".
  const obsTime = inputs['t_air_c']?.observation_time ?? null;
  const airTempC = ranged(input('t_air_c'), -30, 60);
  const esiValue = ranged(recs.esi.value, 0, 1);
  const ndviValue = ranged(recs.esi.ndvi_used, -1, 1);
  const ndviBasis = recs.esi.ndvi_basis;
  const ndviMeta: LiveDecision['ndvi'] =
    ndviValue !== null &&
    (ndviBasis === 'polygon_mean' || ndviBasis === 'point' ||
      ndviBasis === 'point_fallback' || ndviBasis === 'caller_supplied')
      ? {
          value: ndviValue,
          basis: ndviBasis,
          ageDays: ranged(recs.esi.ndvi_age_days, 0, 3650),
          coveragePct: ranged(recs.esi.ndvi_coverage_pct, 0, 100),
          samplesValid: ranged(recs.esi.ndvi_samples_valid, 0, 10000),
        }
      : null;
  const esiReason = recs.esi.missing_reason ?? '';
  const esiUnavailable =
    esiValue !== null
      ? null
      : esiReason.includes('shortwave') || esiReason.includes('night')
        ? ('night' as const)
        : esiReason.includes('age') || esiReason.includes('exceeds')
          ? ('stale_ndvi' as const)
          : esiReason.includes('ndvi') || esiReason.includes('NDVI')
            ? ('no_ndvi' as const)
            : ('other' as const);
  const volumePerFeddan = ranged(irr.volume_per_feddan_m3, 0, Number.MAX_SAFE_INTEGER);
  const volumeTotal = ranged(irr.volume_total_m3, 0, Number.MAX_SAFE_INTEGER);
  // Depth, per-feddan volume and field total must multiply out; if the
  // engine's three numbers disagree, the estimate is degraded.
  const volumeConsistent =
    depthMm === null ||
    volumePerFeddan === null ||
    Math.abs(volumePerFeddan - depthMm * 4.20083) <=
      Math.max(2, depthMm * 4.20083 * 0.02);
  const totalConsistent =
    volumePerFeddan === null ||
    volumeTotal === null ||
    !(opts.areaFeddan > 0) ||
    Math.abs(volumeTotal - volumePerFeddan * opts.areaFeddan) <=
      Math.max(2, volumePerFeddan * opts.areaFeddan * 0.02);

  const provenance = {
    data_source: 'OPEN_METEO_SOILGRIDS_MODEL',
    is_degraded: irr.status !== 'ok',
    nasa_observation_date: obsTime,
    generated_at_utc: res.generated_at_utc,
  };

  const telemetry = {
    fieldId: '',
    fieldNameAr: opts.fieldName,
    fieldNameEn: opts.fieldName,
    coordinates: [opts.lat, opts.lon],
    currentDate: obsTime,
    canopyTempC: null,
    airTempC,
    canopyTempAnomalyC: null,
    currentESI: esiValue,
    deltaESI7d: null,
    currentNDVI: ndviMeta?.value ?? null,
    rootZoneMoistureMm: rootMoistureMm,
    prescribedIrrigationMm: depthMm,
    prescribedVolumeM3Ha: depthMm !== null ? Math.round(depthMm * 10) : null,
    isFlashDroughtAlert: null,
    alertHeadlineAr: '',
    alertHeadlineEn: '',
    alertDetailAr: '',
    alertDetailEn: '',
    historyDays: [],
    dailyTrajectory45d: [],
    provenance,
    dataStatus: 'ready',
  } as unknown as FlashDroughtTelemetry;

  const vitals = {
    fieldId: '',
    fieldNameAr: opts.fieldName,
    fieldNameEn: opts.fieldName,
    coordinates: [opts.lat, opts.lon],
    areaFeddan: opts.areaFeddan,
    lastUpdatedIso: res.generated_at_utc ?? '',
    provenance,
    dataStatus: 'ready',
    temperature: {
      ambientAirC: airTempC,
      ambientMaxC: ranged(input('t_max_today_c'), -30, 65),
      ambientMinC: ranged(input('t_min_today_c'), -35, 60),
      canopyTempC: null,
      deltaTC: null,
      thermodynamicState: 'unavailable',
      summaryAr: '',
      summaryEn: '',
    },
    hydrology: {
      evaporativeStressIndex: esiValue,
      deltaESI7d: null,
      rootZoneMoistureMm: rootMoistureMm,
      rootZoneMoisturePercent: rewValue !== null ? Math.round(rewValue * 100) : null,
      subsoilStatus: 'unavailable',
      summaryAr: '',
      summaryEn: '',
    },
    irrigationPrescription: {
      depthMm,
      volumePerFeddanM3: volumePerFeddan,
      volumeTotalFieldM3: volumeTotal,
      urgencyLevel: irr.urgency ?? 'unavailable',
      optimalWindowAr: 'غير محسوب — يحتاج تنبؤًا ساعيًا غير متاح حاليًا',
      optimalWindowEn: 'Not computed — needs an hourly forecast',
      summaryAr: '',
      summaryEn: '',
    },
    sprayWindow: {
      isSafeToSpray: sprayValue,
      windSpeedKmH: windMs !== null ? Math.round(windMs * 3.6 * 10) / 10 : null,
      relativeHumidityPct: ranged(input('rh_pct'), 0, 100),
      rainMm: ranged(input('precip_forecast_next_24h_mm'), 0, 500),
      fungalSporeRisk: 'unknown',
      verdictAr: '',
      verdictEn: '',
      recommendedTimeSlotAr: 'غير محسوب — يحتاج تنبؤًا ساعيًا',
      recommendedTimeSlotEn: 'Not computed — needs an hourly forecast',
    },
    flashDroughtThreat: {
      level: null,
      isAlert: null,
      daysToIrreversibleBrowning: null,
      currentNDVI: ndviMeta?.value ?? null,
      warningNarrativeAr: '',
      warningNarrativeEn: '',
    },
  } as unknown as UnifiedFarmVitals;

  const et0MmDay = ranged(recs.et0?.value, 0, 20);
  const etcMmDay = ranged(recs.etc?.value, 0, 25);
  const missingReason = irr.missing_reason ?? '';
  const depthUnavailable =
    depthMm !== null
      ? null
      : missingReason.includes('z_r_m')
        ? ('no_crop' as const)
        : missingReason.includes('severe')
          ? ('conflict' as const)
          : missingReason.includes('theta')
            ? ('soil_source' as const)
            : ('other' as const);
  const hasAnyMetric =
    airTempC !== null ||
    et0MmDay !== null ||
    rewValue !== null ||
    rootMoistureMm !== null ||
    sprayValue !== null ||
    ranged(input('rh_pct'), 0, 100) !== null;

  // Sensitivity range: only when it brackets the shown depth sanely.
  // A malformed/inverted range is dropped (unavailable), never displayed.
  const rangeLow = ranged(irr.depth_range_mm?.low_mm, 0, 500);
  const rangeHigh = ranged(irr.depth_range_mm?.high_mm, 0, 500);
  const depthRangeMm =
    depthMm !== null &&
    rangeLow !== null &&
    rangeHigh !== null &&
    rangeLow <= rangeHigh &&
    rangeLow <= depthMm + 0.2 &&
    depthMm <= rangeHigh + 0.2
      ? {
          low: rangeLow,
          high: rangeHigh,
          refillLow: ranged(irr.depth_range_mm?.refill_low_mm, 0, 1000),
          refillHigh: ranged(irr.depth_range_mm?.refill_high_mm, 0, 1000),
          cappedByBound: Boolean(irr.depth_range_mm?.dose_range_capped_by_bound),
        }
      : null;
  const volLow = ranged(irr.volume_range_per_feddan_m3?.low_m3, 0, Number.MAX_SAFE_INTEGER);
  const volHigh = ranged(irr.volume_range_per_feddan_m3?.high_m3, 0, Number.MAX_SAFE_INTEGER);
  const volumeRangePerFeddanM3 =
    depthRangeMm !== null && volLow !== null && volHigh !== null && volLow <= volHigh
      ? { low: volLow, high: volHigh }
      : depthRangeMm !== null
        ? {
            low: Math.round(depthRangeMm.low * 4.20083),
            high: Math.round(depthRangeMm.high * 4.20083),
          }
        : null;
  const calibration =
    irr.calibration === 'field_measurement_applied' ||
    irr.calibration === 'field_measurement_stale'
      ? irr.calibration
      : 'uncalibrated_model';
  const measAges = [
    ranged(irr.field_measurement?.theta_age_days, 0, 3650),
    ranged(irr.field_measurement?.irrigation_age_days, 0, 3650),
  ].filter((v): v is number => v !== null);

  return {
    telemetry,
    vitals,
    depthRangeMm,
    volumeRangePerFeddanM3,
    splitRemainderMm: ranged(irr.split_application?.remainder_mm, 0, 1000),
    saturationWarning: Boolean(irr.saturation_warning),
    calibration,
    measurementAgeDays: measAges.length ? Math.min(...measAges) : null,
    urgency: irr.urgency ?? null,
    et0MmDay,
    etcMmDay,
    kc: ranged(recs.etc?.kc, 0, 2),
    growthStage: recs.etc?.growth_stage ?? null,
    depthUnavailable,
    ndvi: ndviMeta,
    esiUnavailable,
    urgencyEscalatedByEsi: Boolean(
      (irr as { urgency_escalated_by_esi?: unknown }).urgency_escalated_by_esi
    ),
    hasAnyMetric,
    depthWarning:
      (depthMm !== null && depthMm > DEPTH_WARNING_MM) ||
      (irr.limitations ?? []).some((l) => l.includes('>100')),
    estimateDegraded:
      irr.status !== 'ok' || !volumeConsistent || !totalConsistent,
    netOnly: num(irr.gross_depth_mm) === null && depthMm !== null,
    rootDepthM: zr,
    generatedAtUtc: res.generated_at_utc ?? null,
    cacheHit: Boolean(res.cache?.hit),
    cacheAgeSec: res.cache?.age_sec ?? 0,
    cacheTtlSec: res.cache?.ttl_sec ?? null,
    cacheStale: Boolean(res.cache?.stale),
    cacheRefreshing: Boolean(res.cache?.refreshing),
    partial: Boolean(res.partial),
    anySourceStale: Object.values(res.source_status ?? {}).some((s) => s.stale),
    sources: Object.entries(res.source_status ?? {}).map(([id, s]) => ({
      id,
      status: typeof s?.status === 'string' ? s.status : 'unavailable',
      stale: Boolean(s?.stale),
      fromCache: Boolean(s?.from_cache),
    })),
    weatherObservedAt: obsTime,
  };
}
