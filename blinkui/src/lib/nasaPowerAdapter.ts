/**
 * NASA POWER daily weather adapter (delayed data, not live).
 *
 * NASA POWER daily point values are modelled/assimilated grid-cell data
 * published with multi-day latency. This adapter therefore:
 * - labels clean values DELAYED / modeled_derived (never LIVE/measured_high),
 * - flags every substituted fill/missing field as DEGRADED / provisional,
 * - reports observation date, retrieval time and observation age,
 * - rejects impossible coordinates instead of clipping them,
 * - falls back to a clearly-labelled LOCAL estimate (not NASA, not
 *   climatology) when the endpoint cannot provide a valid observation.
 *
 * No API key is hardcoded. NASA POWER works without a key; an optional
 * server-side NASA_API_KEY env var is used when present. A NEXT_PUBLIC_ key
 * is deliberately not read, because it would ship the key to browsers.
 */

import {
  DailyWeatherObservation,
  ProvenanceRecord,
  UnifiedProvenance,
} from './provenanceTypes';

interface PowerApiResponse {
  properties?: {
    parameter?: {
      T2M?: Record<string, number>;
      T2M_MAX?: Record<string, number>;
      T2M_MIN?: Record<string, number>;
      RH2M?: Record<string, number>;
      ALLSKY_SFC_SW_DWN?: Record<string, number>;
      WS2M?: Record<string, number>;
      PRECTOTCORR?: Record<string, number>;
    };
  };
}

const POWER_SOURCE_NAME = 'NASA POWER';
const POWER_SOURCE_PRODUCT = 'NASA POWER daily point (MERRA-2/GEOS assimilation)';
const POWER_SOURCE_URL = 'https://power.larc.nasa.gov/';
const POWER_LIMITATIONS =
  'Delayed daily gridded assimilation (~50 km cell), not a live feed and not an in-field sensor; does not resolve field microclimate.';
/** Requested window ends this many days before the as-of date. */
const REQUEST_LAG_DAYS = 2;
const WINDOW_DAYS = 10;

// In-memory cache to respect NASA rate limits and speed up client updates.
const memoryCache = new Map<string, { timestamp: number; data: DailyWeatherObservation }>();
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

/** Reject impossible coordinates; never clip them to a different place. */
export function validateCoordinates(lat: number, lon: number): { lat: number; lon: number } {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new TypeError(`Invalid coordinates: lat=${String(lat)}, lon=${String(lon)}`);
  }
  if (lat < -90 || lat > 90) {
    throw new RangeError(`Latitude out of range [-90, 90]: ${lat}`);
  }
  if (lon < -180 || lon > 180) {
    throw new RangeError(`Longitude out of range [-180, 180]: ${lon}`);
  }
  return { lat, lon };
}

function formatUtcDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

interface FieldResult {
  value: number;
  substituted: boolean;
  reason?: string;
}

/** Source value if present, finite, non-fill and plausible; else substitute. */
function extractField(
  raw: number | undefined | null,
  minVal: number,
  maxVal: number,
  substitute: number,
  substituteMethod: string
): FieldResult {
  if (
    raw !== undefined &&
    raw !== null &&
    Number.isFinite(raw) &&
    raw > -900 && // NASA fill value is -999
    raw >= minVal &&
    raw <= maxVal
  ) {
    return { value: raw, substituted: false };
  }
  return {
    value: substitute,
    substituted: true,
    reason: `missing, fill (-999), or implausible source value; substituted via ${substituteMethod}`,
  };
}

export async function fetchNasaPowerDaily(
  lat: number,
  lon: number,
  targetDate?: Date
): Promise<DailyWeatherObservation> {
  const { lat: validLat, lon: validLon } = validateCoordinates(lat, lon);

  const asOf = targetDate || new Date();
  if (Number.isNaN(asOf.getTime())) {
    throw new TypeError(`Invalid targetDate: ${String(targetDate)}`);
  }
  const endDate = new Date(asOf.getTime() - REQUEST_LAG_DAYS * 24 * 60 * 60 * 1000);
  const startDate = new Date(endDate.getTime() - (WINDOW_DAYS - 1) * 24 * 60 * 60 * 1000);
  const startStr = formatUtcDate(startDate);
  const endStr = formatUtcDate(endDate);
  const cacheKey = `${validLat.toFixed(3)}_${validLon.toFixed(3)}_${startStr}_${endStr}`;

  const cached = memoryCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.data;
  }

  const params = new URLSearchParams({
    parameters: 'T2M,T2M_MAX,T2M_MIN,RH2M,ALLSKY_SFC_SW_DWN,WS2M,PRECTOTCORR',
    community: 'AG',
    longitude: validLon.toFixed(4),
    latitude: validLat.toFixed(4),
    start: startStr,
    end: endStr,
    format: 'JSON',
  });
  // Optional server-side key only; absent in the browser, where no key is sent.
  const apiKey =
    typeof process !== 'undefined' ? process.env?.NASA_API_KEY : undefined;
  if (apiKey) {
    params.set('api_key', apiKey);
  }
  const url = `https://power.larc.nasa.gov/api/temporal/daily/point?${params.toString()}`;

  let fallbackReason = 'NASA POWER endpoint unreachable or timed out';
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4500);
    let res: Response;
    try {
      res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'BlinkFarms-NASA-SpaceApps/2.1' },
        next: { revalidate: 21600 },
      } as RequestInit);
    } finally {
      clearTimeout(timeout);
    }

    if (!res.ok) {
      fallbackReason = `NASA POWER endpoint returned HTTP ${res.status}`;
    } else {
      const data: PowerApiResponse = await res.json();
      const parameters = data.properties?.parameter;
      const t2mSeries = parameters?.T2M;
      if (parameters && t2mSeries) {
        const dates = Object.keys(t2mSeries).sort();
        // Most recent day with a valid (non-fill, plausible) mean temperature.
        for (let i = dates.length - 1; i >= 0; i--) {
          const d = dates[i];
          const t2m = extractField(t2mSeries[d], -60, 60, NaN, 'none');
          if (t2m.substituted) continue;

          let tMax = extractField(parameters.T2M_MAX?.[d], -50, 65, t2m.value + 5, 't_air + 5 C local estimate');
          let tMin = extractField(parameters.T2M_MIN?.[d], -60, 55, t2m.value - 5, 't_air - 5 C local estimate');
          if (tMax.value < t2m.value) {
            tMax = {
              value: t2m.value + 3,
              substituted: true,
              reason: 'T2M_MAX below T2M mean (inconsistent); substituted via t_air + 3 C local estimate',
            };
          }
          if (tMin.value > t2m.value) {
            tMin = {
              value: t2m.value - 3,
              substituted: true,
              reason: 'T2M_MIN above T2M mean (inconsistent); substituted via t_air - 3 C local estimate',
            };
          }
          const rh = extractField(parameters.RH2M?.[d], 0, 100, 45, 'fixed 45% local estimate');
          // Solar must come from the same observation day; a value from a
          // different day is not silently mixed in.
          const swMj = extractField(
            parameters.ALLSKY_SFC_SW_DWN?.[d],
            0,
            45,
            19.0 + Math.max(0, 32.0 - validLat) * 0.7,
            'latitude-based local estimate'
          );
          const solar: FieldResult = {
            value: (swMj.value * 1000000) / 86400, // MJ/m2/day -> mean W/m2
            substituted: swMj.substituted,
            reason: swMj.reason,
          };
          const ws = extractField(parameters.WS2M?.[d], 0, 60, 2.5, 'fixed 2.5 m/s local estimate');
          const rain = extractField(parameters.PRECTOTCORR?.[d], 0, 500, 0, 'assumed 0 mm; real precipitation unknown');

          const isoDate = `${d.substring(0, 4)}-${d.substring(4, 6)}-${d.substring(6, 8)}`;
          const retrievedAtDate = new Date();
          const retrievedAt = retrievedAtDate.toISOString();
          const obsUtc = Date.UTC(
            Number(d.substring(0, 4)),
            Number(d.substring(4, 6)) - 1,
            Number(d.substring(6, 8))
          );
          const observationAgeDays = Math.max(
            0,
            Math.floor((retrievedAtDate.getTime() - obsUtc) / (24 * 60 * 60 * 1000))
          );

          const fields: Array<[string, FieldResult, string, string]> = [
            ['t_air_mean_c', t2m, '°C', 'Air Temperature at 2m (Mean)'],
            ['t_air_max_c', tMax, '°C', 'Air Temperature at 2m (Max)'],
            ['t_air_min_c', tMin, '°C', 'Air Temperature at 2m (Min)'],
            ['rh_pct', rh, '%', 'Relative Humidity at 2m'],
            ['solar_rad_wm2', solar, 'W/m²', 'All-Sky Solar Insolation (Mean)'],
            ['wind_speed_ms', ws, 'm/s', 'Wind Speed at 2m'],
            ['precipitation_mm', rain, 'mm/day', 'Precipitation Corrected'],
          ];
          const degradedFields = fields.filter(([, f]) => f.substituted).map(([name]) => name);
          const degradedReasons = fields
            .filter(([, f]) => f.substituted)
            .map(([name, f]) => `${name}: ${f.reason}`);
          const isDegraded = degradedFields.length > 0;

          const createRecord = (field: FieldResult, unit: string, variable: string): ProvenanceRecord<number> => ({
            value: Number(field.value.toFixed(2)),
            unit,
            variable,
            data_state: field.substituted ? 'DEGRADED' : 'DELAYED',
            source_name: POWER_SOURCE_NAME,
            source_product: POWER_SOURCE_PRODUCT,
            source_url: POWER_SOURCE_URL,
            retrieved_at: retrievedAt,
            observation_time: isoDate,
            observation_age_days: observationAgeDays,
            latency_days: observationAgeDays,
            spatial_resolution: '0.5° × 0.625° grid cell (~50km)',
            temporal_resolution: 'Daily, published with multi-day latency',
            quality_status: field.substituted ? 'provisional' : 'modeled_derived',
            processing_method: field.substituted
              ? `Substituted value: ${field.reason}`
              : 'NASA POWER daily assimilation value as published',
            limitations: POWER_LIMITATIONS,
            substituted: field.substituted,
            substitution_reason: field.reason,
            is_degraded: field.substituted,
          });

          const provenance: UnifiedProvenance = {
            source_name: POWER_SOURCE_NAME,
            source_product: POWER_SOURCE_PRODUCT,
            source_url: POWER_SOURCE_URL,
            data_state: isDegraded ? 'DEGRADED' : 'DELAYED',
            quality_status: isDegraded ? 'provisional' : 'modeled_derived',
            observation_time: isoDate,
            retrieved_at: retrievedAt,
            observation_age_days: observationAgeDays,
            latency_days: observationAgeDays,
            is_degraded: isDegraded,
            degraded_reasons: degradedReasons,
            spatial_resolution: '0.5° × 0.625° grid cell (~50km)',
            temporal_resolution: 'Daily, published with multi-day latency',
            processing_method:
              'NASA POWER daily point assimilation values as published; substituted fields are flagged per-variable.',
            limitations: POWER_LIMITATIONS,
          };

          const observation: DailyWeatherObservation = {
            date: isoDate,
            t_air_mean_c: createRecord(t2m, '°C', 'Air Temperature at 2m (Mean)'),
            t_air_max_c: createRecord(tMax, '°C', 'Air Temperature at 2m (Max)'),
            t_air_min_c: createRecord(tMin, '°C', 'Air Temperature at 2m (Min)'),
            rh_pct: createRecord(rh, '%', 'Relative Humidity at 2m'),
            solar_rad_wm2: createRecord(solar, 'W/m²', 'All-Sky Solar Insolation (Mean)'),
            wind_speed_ms: createRecord(ws, 'm/s', 'Wind Speed at 2m'),
            precipitation_mm: createRecord(rain, 'mm/day', 'Precipitation Corrected'),
            provenance,
            latitude: validLat,
            longitude: validLon,
            observation_date: isoDate,
            retrieved_at: retrievedAt,
            observation_age_days: observationAgeDays,
            is_degraded: isDegraded,
            degraded_fields: degradedFields,
            data_state: provenance.data_state,
            quality_status: provenance.quality_status,
          };

          memoryCache.set(cacheKey, { timestamp: Date.now(), data: observation });
          return observation;
        }
        fallbackReason = 'NASA POWER response contained no valid non-fill observation day';
      } else {
        fallbackReason = 'NASA POWER response had an unexpected payload structure';
      }
    }
  } catch (_e) {
    // Fall through to the labelled local estimate below.
  }

  return generateLocalEstimateFallback(validLat, validLon, fallbackReason);
}

/**
 * Local latitude/season estimate used only when NASA POWER cannot provide a
 * valid observation. This is NOT NASA data and NOT climatology data: no
 * external observation was fetched. It is labelled ESTIMATED /
 * estimated_local everywhere so it can never pass as a measurement.
 */
function generateLocalEstimateFallback(
  lat: number,
  lon: number,
  reason: string
): DailyWeatherObservation {
  const isNorthern = lat >= 0;
  const month = new Date().getUTCMonth();
  const isSummer = isNorthern ? month >= 4 && month <= 8 : month <= 1 || month >= 10;

  const absLat = Math.abs(lat);
  let baseTemp = 24.0;
  if (absLat < 15) baseTemp = 28.0;
  else if (absLat < 32) baseTemp = isSummer ? 34.0 : 20.0;
  else baseTemp = isSummer ? 26.0 : 8.0;

  const retrievedAt = new Date().toISOString();
  const todayStr = retrievedAt.split('T')[0];
  const limitations =
    `Local latitude/season formula estimate because ${reason}. ` +
    'No external observation was fetched; this is not NASA data, not climatology data, and not a measurement. Uncertainty is not quantified.';

  const createEstRecord = (val: number, unit: string, variable: string): ProvenanceRecord<number> => ({
    value: Number(val.toFixed(2)),
    unit,
    variable,
    data_state: 'ESTIMATED',
    source_name: 'BlinkFarms local estimate',
    source_product: 'Local latitude/season estimate (no observation fetched)',
    retrieved_at: retrievedAt,
    observation_time: `${todayStr} (estimate date; no observation)`,
    observation_age_days: null,
    latency_days: null,
    spatial_resolution: 'Latitude band only',
    temporal_resolution: 'Seasonal local estimate',
    quality_status: 'estimated_local',
    processing_method: 'Latitude/season formula in nasaPowerAdapter.ts',
    uncertainty_description: 'Not quantified',
    limitations,
    substituted: true,
    substitution_reason: reason,
    is_degraded: true,
  });

  const provenance: UnifiedProvenance = {
    source_name: 'BlinkFarms local estimate',
    source_product: 'Local latitude/season estimate (no observation fetched)',
    data_state: 'ESTIMATED',
    quality_status: 'estimated_local',
    observation_time: null,
    retrieved_at: retrievedAt,
    observation_age_days: null,
    latency_days: null,
    is_degraded: true,
    degraded_reasons: [reason],
    spatial_resolution: 'Latitude band only',
    temporal_resolution: 'Seasonal local estimate',
    processing_method: 'Latitude/season formula in nasaPowerAdapter.ts',
    uncertainty_description: 'Not quantified',
    limitations,
  };

  return {
    date: todayStr,
    t_air_mean_c: createEstRecord(baseTemp, '°C', 'Air Temperature at 2m (Local Estimate)'),
    t_air_max_c: createEstRecord(baseTemp + 5.5, '°C', 'Air Temperature at 2m (Max, Local Estimate)'),
    t_air_min_c: createEstRecord(baseTemp - 5.0, '°C', 'Air Temperature at 2m (Min, Local Estimate)'),
    rh_pct: createEstRecord(absLat < 30 ? 35 : 55, '%', 'Relative Humidity (Local Estimate)'),
    solar_rad_wm2: createEstRecord(isSummer ? 480 : 320, 'W/m²', 'Solar Radiation (Local Estimate)'),
    wind_speed_ms: createEstRecord(2.8, 'm/s', 'Wind Speed (Local Estimate)'),
    precipitation_mm: createEstRecord(0.0, 'mm/day', 'Precipitation (Local Estimate; assumed 0, real value unknown)'),
    provenance,
    latitude: lat,
    longitude: lon,
    observation_date: todayStr,
    retrieved_at: retrievedAt,
    observation_age_days: null,
    is_degraded: true,
    degraded_fields: [
      't_air_mean_c',
      't_air_max_c',
      't_air_min_c',
      'rh_pct',
      'solar_rad_wm2',
      'wind_speed_ms',
      'precipitation_mm',
    ],
    data_state: 'ESTIMATED',
    quality_status: 'estimated_local',
  };
}

/**
 * Derived FAO-56 atmospheric quantities (VPD, Delta, Rn, ET0) computed from
 * caller-supplied weather values. Outputs are modelled/derived estimates
 * whose accuracy is bounded by the input observation's provenance and age.
 * Impossible inputs are rejected instead of silently clamped.
 */
export function calculateAtmosphericVitals(
  tMean: number,
  tMax: number,
  tMin: number,
  rhPct: number,
  solarRadWm2: number,
  windSpeedMs: number,
  lat: number = 30.0
) {
  const inputs: Array<[string, number]> = [
    ['tMean', tMean],
    ['tMax', tMax],
    ['tMin', tMin],
    ['rhPct', rhPct],
    ['solarRadWm2', solarRadWm2],
    ['windSpeedMs', windSpeedMs],
    ['lat', lat],
  ];
  for (const [name, value] of inputs) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new TypeError(`Invalid ${name}: ${String(value)}`);
    }
  }
  if (rhPct < 0 || rhPct > 100) throw new RangeError(`rhPct out of range [0, 100]: ${rhPct}`);
  if (solarRadWm2 < 0) throw new RangeError(`solarRadWm2 must be >= 0: ${solarRadWm2}`);
  if (windSpeedMs < 0) throw new RangeError(`windSpeedMs must be >= 0: ${windSpeedMs}`);
  validateCoordinates(lat, 0);

  const esMax = 0.6108 * Math.exp((17.27 * tMax) / (tMax + 237.3));
  const esMin = 0.6108 * Math.exp((17.27 * tMin) / (tMin + 237.3));
  const es = (esMax + esMin) / 2.0;
  const ea = es * (rhPct / 100.0);
  const vpdKpa = Math.max(0.01, es - ea);
  const deltaSlope =
    (4098.0 * (0.6108 * Math.exp((17.27 * tMean) / (tMean + 237.3)))) /
    Math.pow(tMean + 237.3, 2);
  const gammaPsy = 0.0665;
  const netSolarWm2 = solarRadWm2 * (1.0 - 0.23);
  const rNetWm2 = Math.max(10.0, netSolarWm2 * 0.72);
  const rNetMjM2Day = (rNetWm2 * 86400) / 1000000;
  const numRad = 0.408 * deltaSlope * rNetMjM2Day;
  const numAero = gammaPsy * (900.0 / (tMean + 273.16)) * windSpeedMs * (es - ea);
  const den = deltaSlope + gammaPsy * (1.0 + 0.34 * windSpeedMs);
  const et0MmDay = Math.max(0.5, (numRad + numAero) / den);

  return {
    esKpa: Number(es.toFixed(3)),
    eaKpa: Number(ea.toFixed(3)),
    vpdKpa: Number(vpdKpa.toFixed(3)),
    deltaKpaC: Number(deltaSlope.toFixed(4)),
    gammaKpaC: Number(gammaPsy.toFixed(4)),
    rNetWm2: Number(rNetWm2.toFixed(1)),
    et0MmDay: Number(et0MmDay.toFixed(2)),
    data_state: 'ESTIMATED' as const,
    quality_status: 'modeled_derived' as const,
    limitations:
      'FAO-56 derived estimate from caller-supplied weather; accuracy is bounded by that input\u2019s provenance and age.',
  };
}
