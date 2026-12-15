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
  DECISION_UNAVAILABLE_CACHE_TTL_SEC,
  TtlDedupeCache,
  decisionCacheKey,
  type DecisionCacheMeta,
} from './decisionCache';

export type { DecisionCacheMeta };

export {
  resolveEngineBaseUrl,
  EngineBridgeError,
  type EngineBridgeErrorCode,
} from './engineContract';
import { resolveEngineBaseUrl, EngineBridgeError, bridgeFailure } from './engineContract';

export function engineBaseUrl(): string {
  return resolveEngineBaseUrl(process.env, typeof window !== 'undefined');
}

/** Load-time snapshot kept for compatibility; new code calls engineBaseUrl(). */
export const PYTHON_ENGINE_URL = engineBaseUrl();

/**
 * Server-side engine call with the full contract every bridge function must
 * honour: engine base URL from resolveEngineBaseUrl, X-API-Key header (the
 * engine is locked by default — omitting it made the secondary tools fail
 * 401/503 against any correctly configured engine), and a bounded timeout
 * (omitting it let a hung engine hang the caller forever).
 */
export async function engineFetchJson(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number; label: string },
): Promise<any> {
  const timeoutMs = init.timeoutMs ?? 10_000;
  let res: Response;
  try {
    res = await fetch(`${engineBaseUrl()}${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...engineHeaders(),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw bridgeFailure(init.label, err, timeoutMs);
  }
  if (!res.ok) {
    throw new EngineBridgeError(
      'engine_http_error',
      `[PythonBridge] Failed to fetch ${init.label}: Engine returned status ${res.status}`,
      res.status,
    );
  }
  return res.json();
}

/**
 * Engine auth header, server-side only. ENGINE_API_KEY has no NEXT_PUBLIC_
 * prefix, so it is never inlined into the browser bundle; in the browser
 * this returns {} and calls go through the Next API routes instead. Without
 * this header a locked engine (the default) answers 503/401 and every
 * decision silently reads "unavailable".
 */
export function engineHeaders(): Record<string, string> {
  if (typeof window !== 'undefined') return {};
  const key = process.env.ENGINE_API_KEY;
  return key ? { 'X-API-Key': key } : {};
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
 * Executes fast What-If scenario simulation on Python Engine
 */
export async function fetchWhatIfSimulationFromPython(params: {
  lat?: number;
  lon?: number;
  baseCropId?: string;
  alternateCropId?: string;
  waterCutPercent?: number;
  heatwaveC?: number;
  areaFeddan?: number;
  soilType?: string;
}): Promise<any> {
  return engineFetchJson('/api/v1/simulate/what-if', {
    label: 'what-if simulation',
    body: {
      lat: params.lat,
      lon: params.lon,
      base_crop_id: params.baseCropId || 'wheat',
      alternate_crop_id: params.alternateCropId,
      water_cut_percent: params.waterCutPercent ?? 0.0,
      heatwave_c: params.heatwaveC ?? 0.0,
      area_feddan: params.areaFeddan,
      soil_type: params.soilType || 'alluvial_clay',
    },
  });
}

/**
 * Computes prescriptive smart irrigation vs traditional flood comparison
 */
export async function fetchSmartIrrigationFromPython(params: {
  thetaFc?: number;
  thetaCurrent?: number;
  thetaWp?: number;
  zrM?: number;
  areaFeddan?: number;
  irrigationSystem?: string;
  pumpingCostEgpM3?: number;
}): Promise<any> {
  return engineFetchJson('/api/v1/irrigation/optimize', {
    label: 'irrigation optimization',
    body: {
      theta_fc: params.thetaFc,
      theta_current: params.thetaCurrent,
      theta_wp: params.thetaWp,
      z_r_m: params.zrM,
      area_feddan: params.areaFeddan,
      irrigation_system: params.irrigationSystem || 'drip',
      pumping_cost_egp_m3: params.pumpingCostEgpM3,
    },
  });
}

/**
 * Fetches transparent 4-pillar Field Intelligence Score
 */
export async function fetchFieldIntelligenceFromPython(params?: any): Promise<any> {
  const p = params || {};
  return engineFetchJson('/api/v1/field-intelligence', {
    label: 'field intelligence score',
    body: {
      ndvi: p.ndvi,
      savi: p.savi,
      fc: p.fc,
      esi: p.esi,
      canopy_fever_c: p.canopyFeverC,
      theta_root_m3_m3: p.thetaRoot,
      theta_fc: p.thetaFc,
      theta_wp: p.thetaWp,
      ec_salinity_dsm: p.ecSalinity,
      hardpan_detected: p.hardpanDetected,
      soc_g_kg: p.socGKg,
      flash_drought_count_3yr: p.flashDroughtCount,
      mean_temp_anomaly_c: p.tempAnomaly,
    },
  });
}

/**
 * Fetches Explainable AI decision rationale for a crop
 */
export async function fetchCropRationaleFromPython(cropId: string, soil?: string, ec?: number): Promise<any> {
  const q = new URLSearchParams();
  if (soil) q.set('soil', soil);
  if (ec != null) q.set('ec', String(ec));
  return engineFetchJson(`/api/v1/xai/rationale/${encodeURIComponent(cropId)}?${q}`, {
    label: 'crop rationale',
  });
}

/**
 * Requests field-history ingestion; engine reports unavailable unless a real sourced provider is configured
 */
export async function ingest5YearFieldHistoryFromPython(params: {
  fieldId: string;
  lat: number;
  lon: number;
  polygonBoundary?: [number, number][];
  areaFeddan?: number;
  soilType?: string;
  irrigationSystem?: string;
  cropCategoryPreference?: string;
  primaryPriority?: string;
}): Promise<any> {
  return engineFetchJson('/api/v1/field-memory/ingest-5yr-history', {
    label: '5-year field history ingestion',
    // History-provider path; slower than a pure computation, still bounded.
    timeoutMs: 20_000,
    body: {
      field_id: params.fieldId,
      lat: params.lat,
      lon: params.lon,
      polygon_boundary: params.polygonBoundary,
      area_feddan: params.areaFeddan,
      soil_type: params.soilType || 'clay_loam',
      irrigation_system: params.irrigationSystem || 'drip',
      crop_category_preference: params.cropCategoryPreference || 'all',
      primary_priority: params.primaryPriority || 'water',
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
    };
    esi: LiveRecommendation & { eta_mm_day: number | null };
    spray: LiveRecommendation & { windows_next_48h: unknown[] };
    [key: string]: LiveRecommendation;
  };
  unavailable?: { item: string; reason: string }[];
  error?: string;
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

export async function fetchLiveDecisionFromPython(params: {
  lat: number;
  lon: number;
  /** User-entered current crop (engine catalog id); absent = not entered. */
  cropId?: string;
  /** User-entered planting date (ISO); enables Kc stage + ETc. */
  plantingDate?: string;
  areaFeddan?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  forceRefresh?: boolean;
}): Promise<LiveDecisionResponse> {
  // Cold call waits on the engine's parallel upstream fetches; the slowest
  // declared source timeout is 12 s (SoilGrids), so 20 s bounds the whole
  // call with headroom instead of the old 25 s UI timeout that fired
  // while a sequential engine (52 s worst case) was still working.
  const timeoutMs = params.timeoutMs ?? 20_000;
  const key = decisionCacheKey(params);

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
  const fetchPromise = liveDecisionCache.getOrFetch(
    key,
    producer,
    (value) =>
      value.success && value.recommendations?.irrigation?.value != null
        ? DECISION_CACHE_TTL_SEC
        : DECISION_UNAVAILABLE_CACHE_TTL_SEC,
    { forceRefresh: params.forceRefresh }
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
