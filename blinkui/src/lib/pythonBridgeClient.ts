// ==============================================================================
// BlinkFarms — Python Scientific Core High-Performance Bridge Client
// Ultra-fast HTTP client connecting Next.js with FastAPI Engine (Port 8000)
// Conforming strictly to NASA Earth Observation biophysical data models
// ==============================================================================

import {
  FlashDroughtTelemetry,
  UnifiedFarmVitals,
  RotationStrategy,
  FieldMemoryState,
  UserPriorities,
  SoilDiagnostic,
  DailyTrajectoryPoint,
  Language,
} from './types';
import { DEFAULT_PRIORITIES } from './fieldPresets';
import {
  DECISION_CACHE_TTL_SEC,
  DECISION_STALE_SERVE_MAX_SEC,
  DECISION_UNAVAILABLE_CACHE_TTL_SEC,
  TtlDedupeCache,
  decisionCacheKey,
  type DecisionCacheMeta,
} from './decisionCache';

export type { DecisionCacheMeta };
import {
  measurementFingerprint,
  measurementForEngine,
  type FieldMeasurement,
} from './fieldMeasurement';
export type { FieldMeasurement };

export {
  resolveEngineBaseUrl,
  EngineBridgeError,
  type EngineBridgeErrorCode,
} from './engineContract';
import { resolveEngineBaseUrl, EngineBridgeError, bridgeFailure } from './engineContract';

// ---------------------------------------------------------------------------
// Engine call contract (r9 boundaries + tools): one base-URL rule
// (resolveEngineBaseUrl), server-side API key, bounded timeout, allowlisted
// path, capped response, coded errors. Engine URL comes only from server
// environment configuration — never from caller/model input — and must be
// http(s). No silent retries: engine POSTs are not idempotent.
// ---------------------------------------------------------------------------
export class EngineCallError extends Error {
  code: string;
  retryable: boolean;
  status?: number;
  constructor(code: string, message: string, opts: { retryable?: boolean; status?: number } = {}) {
    super(message);
    this.code = code;
    this.retryable = opts.retryable ?? false;
    this.status = opts.status;
  }
}

const MAX_ENGINE_RESPONSE_BYTES = 2 * 1024 * 1024;
const SAFE_ENGINE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function assertSafeEngineId(value: string, kind: string): string {
  if (typeof value !== 'string' || !SAFE_ENGINE_ID.test(value)) {
    throw new EngineCallError('invalid_id', `Invalid ${kind}: must be a simple identifier.`);
  }
  return value;
}

export function engineBaseUrl(): string {
  const raw = resolveEngineBaseUrl(process.env, typeof window !== 'undefined');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new EngineCallError('engine_not_configured', 'Python engine URL is not a valid URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new EngineCallError('engine_not_configured', 'Python engine URL must be http(s).');
  }
  return raw.replace(/\/+$/, '');
}

/** Load-time snapshot kept for compatibility; new code calls engineBaseUrl(). */
export const PYTHON_ENGINE_URL = resolveEngineBaseUrl(process.env, typeof window !== 'undefined');

/**
 * Engine auth header, server-side only. ENGINE_API_KEY has no NEXT_PUBLIC_
 * prefix, so it is never inlined into the browser bundle; in the browser
 * this returns {} and calls go through the Next API routes instead.
 */
export function engineHeaders(): Record<string, string> {
  if (typeof window !== 'undefined') return {};
  const key = process.env.ENGINE_API_KEY;
  return key ? { 'X-API-Key': key } : {};
}

export async function engineFetchJson(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number; signal?: AbortSignal; label?: string } = {}
): Promise<any> {
  if (typeof window !== 'undefined') {
    // These endpoints need the server-side engine key; browser calls must go
    // through the Next API proxy routes, never directly to the engine.
    throw new EngineCallError('engine_server_only', 'Engine call attempted from the browser.');
  }
  if (!/^\/api\/v1\/[A-Za-z0-9_\/-]+(\?[A-Za-z0-9_=&.%-]+)?$/.test(path)) {
    throw new EngineCallError('invalid_engine_path', 'Refusing non-allowlisted engine path.');
  }
  const timeoutMs = init.timeoutMs ?? 10_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (init.signal) {
    if (init.signal.aborted) controller.abort();
    else init.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  try {
    const res = await fetch(`${engineBaseUrl()}${path}`, {
      method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...engineHeaders(),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: controller.signal,
      cache: 'no-store',
    });
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > MAX_ENGINE_RESPONSE_BYTES) {
      throw new EngineCallError('engine_response_too_large', 'Engine response exceeds size cap.');
    }
    const text = await res.text();
    if (text.length > MAX_ENGINE_RESPONSE_BYTES) {
      throw new EngineCallError('engine_response_too_large', 'Engine response exceeds size cap.');
    }
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* handled below */ }
    if (!res.ok) {
      const code =
        res.status === 401 || res.status === 403 ? 'engine_unauthorized'
        : res.status === 404 ? 'engine_not_found'
        : res.status === 422 || res.status === 400 ? 'engine_rejected_input'
        : res.status === 429 ? 'engine_rate_limited'
        : res.status === 503 ? 'engine_unavailable'
        : 'engine_error';
      throw new EngineCallError(code, `Python engine returned HTTP ${res.status}.`, {
        status: res.status,
        retryable: res.status >= 500 || res.status === 429,
      });
    }
    if (data === null) {
      throw new EngineCallError('engine_bad_response', 'Python engine returned a non-JSON response.', { retryable: true });
    }
    return data;
  } catch (err: any) {
    if (err instanceof EngineCallError) throw err;
    if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      throw new EngineCallError('tool_timeout', `Python engine timed out after ${timeoutMs}ms.`, { retryable: true });
    }
    throw new EngineCallError('engine_unreachable', 'Python engine unreachable.', { retryable: true });
  } finally {
    clearTimeout(timer);
  }
}

export interface PythonTelemetryParams {
  lat: number;
  lon: number;
  cropId?: string;
  soilType?: string;
  fieldId?: string;
  fieldNameAr?: string;
  fieldNameEn?: string;
  areaFeddan?: number;
  areaHa?: number;
  polygonBoundary?: [number, number][];
  subParcels?: any[];
  lang?: Language;
  simulateShock?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface PythonTelemetryResponse {
  success: boolean;
  coordinates: [number, number];
  crop_id: string;
  soil_type: string;
  metrics: {
    ndvi: number;
    savi: number;
    canopy_temp_c: number;
    ambient_air_c: number;
    canopy_fever_c: number;
    eta_mm_day: number;
    pet_mm_day: number;
    esi: number;
    delta_esi_7d: number;
    is_flash_drought_alert: boolean;
    alert_status: string;
    theta_root_30m: number;
    theta_fc: number;
    theta_wp: number;
    prescribed_irrigation_mm: number;
    prescribed_volume_m3_ha: number;
  };
  soil_diagnostic: SoilDiagnostic;
  dailyTrajectory45d: DailyTrajectoryPoint[];
  historyDays: DailyTrajectoryPoint[];
  telemetry: FlashDroughtTelemetry;
  unifiedVitals: UnifiedFarmVitals;
  provenance?: {
    data_source: string;
    nasa_observation_date: string | null;
    nasa_parameters: string[];
    derived_biophysical_fluxes: string[];
    earthdata_collection: string;
    api_authenticated: boolean;
  };
  error?: string;
}

export interface PythonSimulationParams {
  lat: number;
  lon: number;
  priorities?: UserPriorities;
  fieldMemory?: FieldMemoryState;
  whatIfWaterCutPercent?: number;
  whatIfHeatwaveC?: number;
  areaFeddan?: number;
  polygonBoundary?: [number, number][];
  subParcels?: any[];
  lang?: Language;
  allowedCategories?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface PythonSimulationResponse {
  success: boolean;
  region: string;
  strategies: RotationStrategy[];
  error?: string;
}

export interface PythonHealthResponse {
  healthy: boolean;
  status?: string;
  engine?: string;
  version?: string;
  nasa_sensors?: string[];
  live_nasa_ingestion?: boolean;
  error?: string;
}

/**
 * Checks connectivity and health of the Python FastAPI Microservice
 */
export async function checkPythonEngineHealth(timeoutMs: number = 2000): Promise<PythonHealthResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    // Browser: go through the UI server proxy (engine CORS does not allow
    // the UI origin, so a direct call reports a healthy engine as down).
    const endpoint =
      typeof window !== 'undefined'
        ? '/api/engine-health'
        : `${engineBaseUrl()}/api/v1/health`;
    const res = await fetch(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      return { healthy: false, error: `HTTP ${res.status}: ${res.statusText}` };
    }

    const data = await res.json();
    return {
      healthy: data.status === 'healthy',
      status: data.status,
      engine: data.engine,
      version: data.version,
      nasa_sensors: data.nasa_sensors,
      live_nasa_ingestion: data.live_nasa_ingestion,
    };
  } catch (err: any) {
    clearTimeout(timer);
    return {
      healthy: false,
      error: err.name === 'AbortError' ? 'Timeout reaching Python engine' : err.message,
    };
  }
}

/**
 * Fetches real-time biophysical telemetry and 45-day trajectory from Python core
 */
export async function fetchTelemetryFromPython(
  params: PythonTelemetryParams
): Promise<PythonTelemetryResponse> {
  const timeoutMs = params.timeoutMs ?? 5000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  // Combine external abort signal if supplied
  if (params.signal) {
    params.signal.addEventListener('abort', () => controller.abort());
  }

  const payload = {
    lat: params.lat,
    lon: params.lon,
    crop_id: params.cropId || undefined,
    soil_type: params.soilType || 'alluvial_clay',
    field_id: params.fieldId,
    field_name_ar: params.fieldNameAr,
    field_name_en: params.fieldNameEn,
    area_feddan: params.areaFeddan,
    area_ha: params.areaHa || (params.areaFeddan ? params.areaFeddan / 2.38095 : undefined),
    polygon_boundary: params.polygonBoundary,
    sub_parcels: params.subParcels,
    lang: params.lang || 'ar',
    simulate_shock: Boolean(params.simulateShock),
  };

  try {
    const endpoint = typeof window !== 'undefined' ? '/api/telemetry' : `${engineBaseUrl()}/api/v1/telemetry`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...engineHeaders(),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      throw new EngineBridgeError(
        'engine_http_error',
        `[PythonBridge] Failed to fetch telemetry: Python Engine returned status ${res.status} (${res.statusText})`,
        res.status,
      );
    }

    const data: PythonTelemetryResponse = await res.json();
    return data;
  } catch (err: any) {
    clearTimeout(timer);
    throw bridgeFailure('telemetry', err, timeoutMs);
  }
}

/**
 * Fetches full multi-criteria crop rotation simulation and TOPSIS sequence from Python core
 */
export async function fetchSimulationFromPython(
  params: PythonSimulationParams
): Promise<PythonSimulationResponse> {
  const timeoutMs = params.timeoutMs ?? 6000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  if (params.signal) {
    params.signal.addEventListener('abort', () => controller.abort());
  }

  const payload = {
    lat: params.lat,
    lon: params.lon,
    priorities: params.priorities || DEFAULT_PRIORITIES,
    field_memory: params.fieldMemory,
    what_if_water_cut_percent: params.whatIfWaterCutPercent ?? 0.0,
    what_if_heatwave_c: params.whatIfHeatwaveC ?? 0.0,
    area_feddan: params.areaFeddan,
    polygon_boundary: params.polygonBoundary,
    sub_parcels: params.subParcels,
    lang: params.lang || 'ar',
    allowed_categories: params.allowedCategories,
  };

  try {
    const endpoint =
      typeof window !== 'undefined' ? '/api/simulate' : `${engineBaseUrl()}/api/v1/simulate`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...engineHeaders(),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      throw new EngineBridgeError(
        'engine_http_error',
        `[PythonBridge] Failed to fetch simulation: Python Engine returned status ${res.status} (${res.statusText})`,
        res.status,
      );
    }

    const data: PythonSimulationResponse = await res.json();
    return data;
  } catch (err: any) {
    clearTimeout(timer);
    throw bridgeFailure('simulation', err, timeoutMs);
  }
}

/**
 * Executes fast What-If scenario simulation on Python Engine.
 * No planted defaults: base crop and area must come from the caller/field;
 * absent area means per-feddan results only (engine declares the basis).
 */
export async function fetchWhatIfSimulationFromPython(params: {
  lat?: number;
  lon?: number;
  baseCropId: string;
  alternateCropId?: string;
  waterCutPercent?: number;
  heatwaveC?: number;
  areaFeddan?: number;
  soilType?: string;
  timeoutMs?: number;
  /** User-entered economics; absent => profit unavailable, never catalog. */
  userPriceEgpTon?: number;
  userCostEgpFeddan?: number;
  userExpectedYieldTonFeddan?: number;
  baseUserPriceEgpTon?: number;
  baseUserCostEgpFeddan?: number;
  baseUserExpectedYieldTonFeddan?: number;
}): Promise<any> {
  assertSafeEngineId(params.baseCropId, 'base_crop_id');
  if (params.alternateCropId) assertSafeEngineId(params.alternateCropId, 'alternate_crop_id');
  return engineFetchJson('/api/v1/simulate/what-if', {
    timeoutMs: params.timeoutMs ?? 8_000,
    body: {
      lat: params.lat,
      lon: params.lon,
      base_crop_id: params.baseCropId,
      alternate_crop_id: params.alternateCropId,
      water_cut_percent: params.waterCutPercent ?? 0.0,
      heatwave_c: params.heatwaveC ?? 0.0,
      area_feddan: params.areaFeddan,
      soil_type: params.soilType,
      user_price_egp_ton: params.userPriceEgpTon,
      user_cost_egp_feddan: params.userCostEgpFeddan,
      user_expected_yield_ton_feddan: params.userExpectedYieldTonFeddan,
      base_user_price_egp_ton: params.baseUserPriceEgpTon,
      base_user_cost_egp_feddan: params.baseUserCostEgpFeddan,
      base_user_expected_yield_ton_feddan: params.baseUserExpectedYieldTonFeddan,
    },
  });
}

/**
 * Computes prescriptive smart irrigation vs traditional flood comparison.
 * Irrigation system is not defaulted: efficiency assumptions differ per
 * system, so the caller must state it (engine rejects unknown systems).
 */
export async function fetchSmartIrrigationFromPython(params: {
  thetaFc: number;
  thetaCurrent: number;
  thetaWp: number;
  zrM: number;
  areaFeddan: number;
  irrigationSystem?: string;
  pumpingCostEgpM3?: number;
  timeoutMs?: number;
}): Promise<any> {
  return engineFetchJson('/api/v1/irrigation/optimize', {
    timeoutMs: params.timeoutMs ?? 8_000,
    body: {
      theta_fc: params.thetaFc,
      theta_current: params.thetaCurrent,
      theta_wp: params.thetaWp,
      z_r_m: params.zrM,
      area_feddan: params.areaFeddan,
      irrigation_system: params.irrigationSystem,
      pumping_cost_egp_m3: params.pumpingCostEgpM3,
    },
  });
}

/**
 * Fetches transparent 4-pillar Field Intelligence Score.
 * Missing inputs stay missing: the engine returns unavailable, no score.
 */
export async function fetchFieldIntelligenceFromPython(params: {
  ndvi?: number;
  savi?: number;
  fc?: number;
  esi?: number;
  canopyFeverC?: number;
  thetaRoot?: number;
  thetaFc?: number;
  thetaWp?: number;
  ecSalinity?: number;
  hardpanDetected?: boolean;
  socGKg?: number;
  flashDroughtCount?: number;
  tempAnomaly?: number;
  timeoutMs?: number;
} = {}): Promise<any> {
  return engineFetchJson('/api/v1/field-intelligence', {
    timeoutMs: params.timeoutMs ?? 8_000,
    body: {
      ndvi: params.ndvi,
      savi: params.savi,
      fc: params.fc,
      esi: params.esi,
      canopy_fever_c: params.canopyFeverC,
      theta_root_m3_m3: params.thetaRoot,
      theta_fc: params.thetaFc,
      theta_wp: params.thetaWp,
      ec_salinity_dsm: params.ecSalinity,
      hardpan_detected: params.hardpanDetected,
      soc_g_kg: params.socGKg,
      flash_drought_count_3yr: params.flashDroughtCount,
      mean_temp_anomaly_c: params.tempAnomaly,
    },
  });
}

/**
 * Fetches Explainable AI decision rationale for a crop.
 * cropId is allowlist-validated and URL-encoded: it can never traverse to
 * another engine path.
 */
export async function fetchCropRationaleFromPython(
  cropId: string,
  soil?: string,
  ec?: number,
  timeoutMs: number = 8_000
): Promise<any> {
  assertSafeEngineId(cropId, 'crop_id');
  if (soil !== undefined) assertSafeEngineId(soil, 'soil');
  const q = new URLSearchParams();
  if (soil) q.set('soil', soil);
  if (ec != null) {
    if (!Number.isFinite(ec) || ec < 0 || ec > 30) {
      throw new EngineCallError('invalid_input', 'ec must be within [0, 30] dS/m.');
    }
    q.set('ec', String(ec));
  }
  const qs = q.toString();
  // Query string is built only from validated values above.
  return engineFetchJson(
    `/api/v1/xai/rationale/${encodeURIComponent(cropId)}${qs ? `?${qs}` : ''}`,
    { method: 'GET', timeoutMs }
  );
}

/**
 * Requests field-history ingestion; engine reports unavailable unless a real
 * sourced provider is configured. No default soil/irrigation/preferences are
 * invented here: absent stays absent.
 */
export async function ingest5YearFieldHistoryFromPython(params: {
  fieldId: string;
  lat: number;
  lon: number;
  polygonBoundary?: [number, number][];
  areaFeddan: number;
  soilType?: string;
  irrigationSystem?: string;
  cropCategoryPreference?: string;
  primaryPriority?: string;
  timeoutMs?: number;
}): Promise<any> {
  assertSafeEngineId(params.fieldId, 'field_id');
  return engineFetchJson('/api/v1/field-memory/ingest-5yr-history', {
    timeoutMs: params.timeoutMs ?? 12_000,
    body: {
      field_id: params.fieldId,
      lat: params.lat,
      lon: params.lon,
      polygon_boundary: params.polygonBoundary,
      area_feddan: params.areaFeddan,
      soil_type: params.soilType,
      irrigation_system: params.irrigationSystem,
      crop_category_preference: params.cropCategoryPreference,
      primary_priority: params.primaryPriority,
    },
  });
}

// ---------------------------------------------------------------------------
// Live irrigation decision: engine /api/v1/telemetry/live over keyless live
// inputs (Open-Meteo + SoilGrids + delayed historical weather). This is what
// feeds the dashboard decision; /api/v1/telemetry alone needs caller-supplied
// NDVI/soil moisture, so from the dashboard it always returned nulls.
// ---------------------------------------------------------------------------

export type LiveUrgency = 'irrigate_soon' | 'plan_irrigation' | 'on_schedule';

export interface LiveRecommendation {
  value: number | boolean | null;
  unit: string;
  status: 'ok' | 'degraded' | 'unavailable';
  limitations: string[];
  missing_reason: string | null;
  [key: string]: unknown;
}

export interface LiveDecisionSourceStatus {
  status: string;
  from_cache?: boolean;
  cache_age_sec?: number | null;
  cache_ttl_sec?: number | null;
  stale?: boolean;
  elapsed_ms?: number;
  error?: string | null;
}

export interface LiveDecisionResponse {
  success: boolean;
  generated_at_utc?: string;
  coordinates?: [number, number];
  /** Declared cache state of this copy (age + TTL); hit=false when fresh. */
  cache?: DecisionCacheMeta;
  source_status?: Record<string, LiveDecisionSourceStatus>;
  inputs?: Record<string, { value: number | null; observation_time?: string | null }>;
  recommendations?: {
    et0: LiveRecommendation;
    etc: LiveRecommendation & {
      kc: number | null;
      growth_stage: string | null;
      days_after_planting: number | null;
    };
    soil_water_status_rew: LiveRecommendation & {
      theta_root_m3m3: number | null;
      theta_fc_m3m3: number | null;
      theta_wp_m3m3: number | null;
    };
    irrigation: LiveRecommendation & {
      net_depth_mm: number | null;
      gross_depth_mm: number | null;
      volume_per_feddan_m3: number | null;
      volume_total_m3: number | null;
      urgency: LiveUrgency | null;
      urgency_basis_rew: number | null;
      precip_forecast_next_24h_mm: number | null;
      assumptions: { name: string; value: unknown; source: string }[];
      /** Declared sensitivity range (not a confidence interval). */
      depth_range_mm?: {
        low_mm: number;
        high_mm: number;
        refill_low_mm?: number;
        refill_high_mm?: number;
        dose_range_capped_by_bound?: boolean;
        drivers?: string[];
      } | null;
      volume_range_per_feddan_m3?: { low_m3: number; high_m3: number } | null;
      volume_range_total_m3?: { low_m3: number; high_m3: number } | null;
      split_application?: {
        first_dose_mm: number;
        remainder_mm: number;
      } | null;
      saturation_warning?: boolean;
      calibration?:
        | 'uncalibrated_model'
        | 'field_measurement_applied'
        | 'field_measurement_stale';
      field_measurement?: {
        theta_age_days?: number | null;
        irrigation_age_days?: number | null;
        theta_weight?: number;
        stale?: boolean;
        applied?: boolean;
      } | null;
    };
    esi: LiveRecommendation & {
      eta_mm_day: number | null;
      ndvi_used?: number | null;
      ndvi_basis?: string | null;
      ndvi_scene_datetime?: string | null;
      ndvi_age_days?: number | null;
      ndvi_coverage_pct?: number | null;
      ndvi_samples_valid?: number | null;
      interpretation?: string | null;
      decision_effect?: string | null;
    };
    spray: LiveRecommendation & { windows_next_48h: unknown[] };
    [key: string]: LiveRecommendation;
  };
  unavailable?: { item: string; reason: string }[];
  error?: string;
  /** r13 fast weather-only bundle; depth/ESI unavailable inside it. */
  partial?: boolean;
  /** Declared engine timing breakdown (ms), when the engine sent it. */
  timings_ms?: { sources_bundle: number; ndvi_wait: number; total: number };
}

// One cache per realm: in the browser it survives dashboard remounts and
// field switches back to a seen field; on the server it is shared by
// /api/decision requests. The payload is point model/map data with no
// user identity (see decisionCache.ts), and the key carries the
// coordinates/crop/area, so a field change can never serve the previous
// field's decision.
const liveDecisionCache = new TtlDedupeCache<LiveDecisionResponse>();

/** Drop cached decisions (explicit user retry must really refetch). */
export function clearLiveDecisionCache(): void {
  liveDecisionCache.clear();
}

export interface LiveDecisionParams {
  lat: number;
  lon: number;
  cropId?: string;
  plantingDate?: string;
  areaFeddan?: number;
  polygonBoundary?: [number, number][];
  fieldMeasurement?: FieldMeasurement | null;
  /** r13 weather-only partial bundle for progressive first numbers. */
  fast?: boolean;
}

function liveDecisionKey(params: LiveDecisionParams): string {
  return decisionCacheKey({
    ...params,
    measurementFingerprint: measurementFingerprint(params.fieldMeasurement),
  });
}

/**
 * Instant declared-age copy for first paint (r13), or null. The caller
 * still fetches the fresh decision; this only removes the blank wait
 * when a recent copy of THIS field's decision already exists.
 */
export function peekLiveDecision(
  params: LiveDecisionParams
): LiveDecisionResponse | null {
  const found = liveDecisionCache.peek(
    liveDecisionKey(params),
    DECISION_STALE_SERVE_MAX_SEC
  );
  if (!found) return null;
  const effectiveMeta =
    !found.meta.stale && found.value.cache?.hit ? found.value.cache : found.meta;
  return { ...found.value, cache: effectiveMeta };
}

export async function fetchLiveDecisionFromPython(
  params: LiveDecisionParams & {
    timeoutMs?: number;
    signal?: AbortSignal;
    forceRefresh?: boolean;
  }
): Promise<LiveDecisionResponse> {
  // r13 budgets (measured cold 2026-12-15): engine sources are hard-
  // capped (weather 7 s, soil 3.5 s, delayed history 4 s, NDVI grace
  // +2 s), so a full cold decision lands in ~4-8 s and 12 s bounds it
  // with headroom; the fast weather-only bundle is bounded by 9 s.
  const timeoutMs = params.timeoutMs ?? (params.fast ? 9_000 : 12_000);
  const key = liveDecisionKey(params);

  const producer = async (): Promise<LiveDecisionResponse> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const endpoint =
        typeof window !== 'undefined'
          ? '/api/decision'
          : `${engineBaseUrl()}/api/v1/telemetry/live`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...engineHeaders(),
        },
        // No invented crop: without a user-entered crop the engine gets
        // none, root depth/ETc stay unavailable, and the UI says why.
        // (The old 'wheat_giza171' default is not a catalog id, so the
        // engine silently returned no root depth and no irrigation
        // depth for every field.)
        body: JSON.stringify({
          lat: params.lat,
          lon: params.lon,
          crop_id: params.cropId || undefined,
          planting_date: params.plantingDate || undefined,
          area_feddan: params.areaFeddan,
          polygon_boundary:
            params.polygonBoundary && params.polygonBoundary.length >= 3
              ? params.polygonBoundary
              : undefined,
          field_measurement: measurementForEngine(params.fieldMeasurement),
          fast: params.fast || undefined,
          // force_refresh is a Next-route cache instruction, NOT an engine
          // field: LiveTelemetryRequest is StrictModel (extra=forbid), so
          // sending it to the engine 422s every forced refresh (the
          // dashboard auto-retry included). Browser -> /api/decision only;
          // server-side the cache bypass already happened via the
          // forceRefresh option on liveDecisionCache.getOrFetch below.
          force_refresh:
            typeof window !== 'undefined' ? params.forceRefresh || undefined : undefined,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new EngineBridgeError(
          'engine_http_error',
          `[PythonBridge] Failed to fetch live decision: Engine returned status ${res.status}`,
          res.status,
        );
      }
      return (await res.json()) as LiveDecisionResponse;
    } catch (err: any) {
      throw bridgeFailure('live decision', err, timeoutMs);
    } finally {
      clearTimeout(timer);
    }
  };

  // A caller aborting (field switch) must not kill the shared fetch other
  // callers joined; it only stops this caller from waiting on it.
  const hasDepth = (value: LiveDecisionResponse) =>
    value.success && value.recommendations?.irrigation?.value != null;
  const fetchPromise = liveDecisionCache.getOrFetch(
    key,
    producer,
    (value) =>
      hasDepth(value)
        ? DECISION_CACHE_TTL_SEC
        : DECISION_UNAVAILABLE_CACHE_TTL_SEC,
    {
      forceRefresh: params.forceRefresh,
      // Complete decisions may be served declared-stale while refreshing;
      // unavailable ones never are (recovery must not be masked).
      staleServeMaxSec: (value) =>
        hasDepth(value) ? DECISION_STALE_SERVE_MAX_SEC : 0,
    }
  );
  const { value, meta } = params.signal
    ? await Promise.race([
        fetchPromise,
        new Promise<never>((_resolve, reject) => {
          if (params.signal!.aborted) reject(new Error('Aborted'));
          else
            params.signal!.addEventListener(
              'abort',
              () => reject(new Error('Aborted')),
              { once: true }
            );
        }),
      ])
    : await fetchPromise;
  // Shallow copy so attaching this call's cache meta never mutates the
  // stored copy other callers will read. If the inner layer (server route)
  // served its own cached copy, keep that older age: a fresh trip to a
  // cached copy must not reset the declared age to zero.
  const effectiveMeta =
    !meta.hit && value.cache?.hit ? value.cache : meta;
  return { ...value, cache: effectiveMeta };
}
