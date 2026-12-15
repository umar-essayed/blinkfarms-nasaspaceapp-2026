// Maps the engine's live-decision response (/api/v1/telemetry/live) into the
// dashboard's telemetry/vitals shapes. Nulls stay null: NDVI, ESI and canopy
// temperature have no connected source, so they are unavailable — never
// filled from REW or any other proxy. Every number shown comes from the
// engine response; the only arithmetic here is unit conversion of engine
// values (theta x declared root depth -> mm, m/s -> km/h, REW -> %).

import type { FlashDroughtTelemetry, UnifiedFarmVitals } from './types';
import type { LiveDecisionResponse, LiveUrgency } from './pythonBridgeClient';

export interface LiveDecision {
  telemetry: FlashDroughtTelemetry;
  vitals: UnifiedFarmVitals;
  urgency: LiveUrgency | null;
  /** Engine flagged depth >100mm as likely cross-model disagreement. */
  depthWarning: boolean;
  /** Irrigation estimate exists but rests on degraded/model inputs. */
  estimateDegraded: boolean;
  /** When the engine generated this decision (ISO), for the age line. */
  generatedAtUtc: string | null;
  /** Declared cache state: hit + age/TTL, so old data never reads as live. */
  cacheHit: boolean;
  cacheAgeSec: number;
  cacheTtlSec: number | null;
  /** A source copy was served stale past its fresh TTL (engine-declared). */
  anySourceStale: boolean;
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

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

  const depthMm = num(irr.value);
  const thetaRoot = num(rew.theta_root_m3m3);
  const zrAssumption = irr.assumptions?.find((a) => a.name === 'z_r_m');
  const zr = num(zrAssumption?.value);
  const rootMoistureMm =
    thetaRoot !== null && zr !== null ? Math.round(thetaRoot * zr * 1000) : null;
  const rewValue = num(rew.value);
  const windMs = input('wind_speed_10m_ms');
  const sprayValue = typeof recs.spray.value === 'boolean' ? recs.spray.value : null;
  const obsTime = inputs['t_air_c']?.observation_time ?? res.generated_at_utc ?? null;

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
    airTempC: input('t_air_c'),
    canopyTempAnomalyC: null,
    currentESI: num(recs.esi.value),
    deltaESI7d: null,
    currentNDVI: null,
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
      ambientAirC: input('t_air_c'),
      ambientMaxC: input('t_max_today_c'),
      ambientMinC: input('t_min_today_c'),
      canopyTempC: null,
      deltaTC: null,
      thermodynamicState: 'unavailable',
      summaryAr: '',
      summaryEn: '',
    },
    hydrology: {
      evaporativeStressIndex: num(recs.esi.value),
      deltaESI7d: null,
      rootZoneMoistureMm: rootMoistureMm,
      rootZoneMoisturePercent: rewValue !== null ? Math.round(rewValue * 100) : null,
      subsoilStatus: 'unavailable',
      summaryAr: '',
      summaryEn: '',
    },
    irrigationPrescription: {
      depthMm,
      volumePerFeddanM3: num(irr.volume_per_feddan_m3),
      volumeTotalFieldM3: num(irr.volume_total_m3),
      urgencyLevel: irr.urgency ?? 'unavailable',
      optimalWindowAr: 'غير محسوب — يحتاج تنبؤًا ساعيًا غير متاح حاليًا',
      optimalWindowEn: 'Not computed — needs an hourly forecast',
      summaryAr: '',
      summaryEn: '',
    },
    sprayWindow: {
      isSafeToSpray: sprayValue,
      windSpeedKmH: windMs !== null ? Math.round(windMs * 3.6 * 10) / 10 : null,
      relativeHumidityPct: input('rh_pct'),
      rainMm: input('precip_forecast_next_24h_mm'),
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
      currentNDVI: null,
      warningNarrativeAr: '',
      warningNarrativeEn: '',
    },
  } as unknown as UnifiedFarmVitals;

  return {
    telemetry,
    vitals,
    urgency: irr.urgency ?? null,
    depthWarning: (irr.limitations ?? []).some((l) => l.includes('>100')),
    estimateDegraded: irr.status !== 'ok',
    generatedAtUtc: res.generated_at_utc ?? null,
    cacheHit: Boolean(res.cache?.hit),
    cacheAgeSec: res.cache?.age_sec ?? 0,
    cacheTtlSec: res.cache?.ttl_sec ?? null,
    anySourceStale: Object.values(res.source_status ?? {}).some((s) => s.stale),
  };
}
