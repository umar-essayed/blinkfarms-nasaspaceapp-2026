/**
 * BlinkFarms Provenance & Data State Contract
 *
 * One vocabulary for where a number came from, when it was observed, when it
 * was retrieved, how degraded it is, and what it must not be used to claim.
 *
 * Honesty rules encoded here:
 * - 'LIVE' is retained only for backward compatibility with existing badges.
 *   Delayed daily products (e.g. NASA POWER) must use 'DELAYED', never 'LIVE'.
 * - 'measured_high' is retained for compatibility; modelled/assimilated grid
 *   products must not use it. Use 'modeled_derived' (clean assimilation),
 *   'provisional' (fill/substituted fields), or 'estimated_local' (local
 *   fallback estimate with no external observation behind it).
 * - A substituted value is always flagged (is_degraded / substituted /
 *   substitution_reason) instead of silently inheriting the source's label.
 */

export type DataState =
  | 'LIVE' // legacy only; do not emit for delayed daily data
  | 'DELAYED' // real external observation, published with latency
  | 'FORECAST' // gridded weather-model output (e.g. Open-Meteo); not a measurement
  | 'DEGRADED' // real source, but this value was substituted/fill-replaced
  | 'HISTORICAL'
  | 'ESTIMATED'
  | 'SIMULATED'
  | 'USER_INPUT'
  | 'NOT_CONFIGURED' // source exists but no key/token/configuration yet
  | 'UNAVAILABLE';

export type QualityStatus =
  | 'measured_high' // legacy; reserved for genuine in-situ measurement
  | 'modeled_derived' // assimilation/model output, no substitution
  | 'provisional' // usable but degraded (fill, substitution, stale)
  | 'regional_proxy'
  | 'estimated_local' // local formula estimate, no observation fetched
  | 'synthetic_fixture'
  | 'not_configured'
  | 'unavailable';

/** Unified provenance block shared by Python and TypeScript data layers. */
export interface UnifiedProvenance {
  source_name: string;
  source_product: string;
  source_url?: string;
  data_state: DataState;
  quality_status: QualityStatus;
  /** ISO date/datetime the observation describes; null when none exists. */
  observation_time: string | null;
  /** ISO datetime the value was retrieved or produced. */
  retrieved_at: string;
  /** Whole days between observation_time and retrieved_at, when known. */
  observation_age_days: number | null;
  /** Declared publication latency of the source, in days, when known. */
  latency_days: number | null;
  is_degraded: boolean;
  degraded_reasons: string[];
  spatial_resolution: string;
  temporal_resolution: string;
  processing_method: string;
  uncertainty_description?: string;
  limitations: string;
}

export interface ProvenanceRecord<T = number> {
  value: T;
  unit: string;
  variable: string;
  data_state: DataState;
  source_name: string;
  source_product: string;
  source_url?: string;
  retrieved_at: string;
  observation_time: string;
  spatial_resolution: string;
  temporal_resolution: string;
  quality_status: QualityStatus;
  processing_method: string;
  uncertainty_description?: string;
  limitations: string;
  missing_reason?: string;
  /** True when this value was substituted for a missing/fill source value. */
  substituted?: boolean;
  substitution_reason?: string;
  is_degraded?: boolean;
  observation_age_days?: number | null;
  latency_days?: number | null;
}

export interface DailyWeatherObservation {
  /** Observation date (ISO yyyy-mm-dd); for estimates, the estimate date. */
  date: string;
  t_air_mean_c: ProvenanceRecord<number>;
  t_air_max_c: ProvenanceRecord<number>;
  t_air_min_c: ProvenanceRecord<number>;
  rh_pct: ProvenanceRecord<number>;
  solar_rad_wm2: ProvenanceRecord<number>;
  wind_speed_ms: ProvenanceRecord<number>;
  precipitation_mm: ProvenanceRecord<number>;
  /** Unified provenance for the whole observation (additive, optional for
   *  legacy constructors that only build the per-variable records). */
  provenance?: UnifiedProvenance;
  latitude?: number;
  longitude?: number;
  observation_date?: string;
  retrieved_at?: string;
  observation_age_days?: number | null;
  is_degraded?: boolean;
  degraded_fields?: string[];
  data_state?: DataState;
  quality_status?: QualityStatus;
}

export interface FieldBiophysicalState {
  fieldId: string;
  fieldName: string;
  coordinates: [number, number];
  areaFeddan: number;
  lastObservationDate: string;
  weather: DailyWeatherObservation;
  canopyTempC: ProvenanceRecord<number>;
  canopyFeverAnomalyC: ProvenanceRecord<number>;
  evaporativeRatio: ProvenanceRecord<number>; // r_ET = ET_a / PET (0 to 1)
  waterStressIndex: ProvenanceRecord<number>; // WSI = 1 - r_ET (0 to 1)
  prescribedIrrigationMm: ProvenanceRecord<number>;
  prescribedIrrigationM3Feddan: ProvenanceRecord<number>;
  subsoilCondition: {
    hardpanRisk: 'low' | 'moderate' | 'high_suspected' | 'unknown';
    subsoilMoistureState: 'optimal' | 'moderate' | 'depleted';
    salinityRisk: 'safe' | 'elevated' | 'severe' | 'untested';
    basis: 'farmer_reported' | 'regional_soil_survey_proxy' | 'in_situ_test';
    limitations: string;
  };
  flashDroughtAlert: {
    active: boolean;
    severity: 'none' | 'watch' | 'warning' | 'emergency';
    velocity7d: number; // rate of change in WSI
    leadTimeDaysEstimated: number;
    explanationAr: string;
    explanationEn: string;
    basis: string;
  };
}
