// ==============================================================================
// BlinkFarms — Core Types & Interfaces
// A numeric field means "a value was actually returned/computed".
// Anything unknown is `null` and the UI renders it as unavailable —
// never as a plausible-looking default.
// ==============================================================================

export type Language = 'ar' | 'en';

/**
 * Availability of a data slice, as the UI must present it.
 * - ready: real values returned by the engine/source
 * - degraded: source responded with synthetic/fallback data (withhold numbers)
 * - not_configured: source needs a key/account that is not set up yet
 * - error: request failed; empty: nothing loaded for this field yet
 */
export type DataAvailabilityStatus =
  | 'loading'
  | 'ready'
  | 'degraded'
  | 'not_configured'
  | 'error'
  | 'empty';

/** Provenance as returned by the calculation engine (fields optional:
 *  older/other responses may omit them, and the UI must say so). */
export interface TelemetryProvenanceInfo {
  data_source?: string;
  is_degraded?: boolean;
  warning?: string | null;
  nasa_observation_date?: string | null;
  generated_at_utc?: string;
  nasa_parameters?: string[];
  derived_biophysical_fluxes?: string[];
}

export type AgronomicCategoryId =
  | 'cereals'
  | 'legumes'
  | 'vegetables'
  | 'roots_tubers'
  | 'oilseeds_fiber'
  | 'forages'
  | 'fruits_orchards'
  | 'sugar_specialty';

export interface AgronomicCategory {
  id: AgronomicCategoryId;
  nameAr: string;
  nameEn: string;
  descriptionAr: string;
  descriptionEn: string;
}

export interface BotanicalFamily {
  familyKey:
    | 'poaceae'
    | 'fabaceae'
    | 'solanaceae'
    | 'asteraceae'
    | 'brassicaceae'
    | 'malvaceae'
    | 'cucurbitaceae'
    | 'alliaceae'
    | 'chenopodiaceae'
    | 'convolvulaceae'
    | 'pedaliaceae'
    | 'linaceae'
    | 'rutaceae'
    | 'oleaceae'
    | 'arecaceae'
    | 'vitaceae'
    | 'anacardiaceae'
    | 'lythraceae'
    | 'musaceae'
    | 'amaranthaceae'
    | 'lamiaceae'
    | string;
  nameAr: string;
  nameEn: string;
}

export interface EgyptianCultivar {
  nameAr: string;
  nameEn: string;
  registrationCode: string;
  suitableRegions: ('delta' | 'middle_egypt' | 'upper_egypt' | 'reclaimed_desert')[];
  maturityDays: number;
  salinityToleranceDsM: number | null;
  featuresAr: string;
  featuresEn: string;
}

export interface FertilizerDoseStage {
  stageNameAr: string;
  stageNameEn: string;
  daysAfterSowing: string;
  ureaBagsPerFeddan: number;
  nitrateBagsPerFeddan?: number;
  superphosphateBagsPerFeddan: number;
  potassiumSulfateKgPerFeddan: number;
  applicationMethodAr: string;
  applicationMethodEn: string;
  notesAr: string;
  notesEn: string;
}

export interface EgyptianCropProfile {
  cropId: string;
  traditionalUnitAr: 'إردب' | 'قنطار' | 'طن';
  traditionalUnitEn: 'Ardab' | 'Qintar' | 'Metric Ton';
  unitWeightKg: number;
  expectedYieldPerFeddan: {
    min: number;
    max: number;
    average: number;
    traditionalUnitAr: string;
    traditionalUnitEn: string;
    metricTonsAverage: number;
  };
  certifiedCultivars: EgyptianCultivar[];
  sowingWindows: {
    deltaAr: string;
    upperEgyptAr: string;
    desertAr: string;
    optimalRangeEn: string;
  };
  seedRatePerFeddan: {
    amount: string;
    methodAr: string;
    methodEn: string;
  };
  phasedFertilizerSchedule: FertilizerDoseStage[];
  // Always null (r11): catalog prices/costs are unverified and never
  // produce a revenue/profit figure. Economics exists only from
  // user-entered price/cost/yield via the engine what-if.
  economicsEgp: null;
  soilSynergyNoteAr: string;
  soilSynergyNoteEn: string;
  optimalSowingWindowAr?: string;
  irrigationRequirementM3Feddan?: number;
}

export interface Crop {
  id: string;
  nameAr: string;
  nameEn: string;
  family: BotanicalFamily['familyKey'];
  familyNameAr: string;
  familyNameEn: string;
  season: 'summer' | 'winter' | 'perennial' | 'dual';
  
  // Egyptian Agronomic Extension
  egyptianProfile?: EgyptianCropProfile;
  
  // FAO AquaCrop & Photosynthetic Pathway
  c3_c4pathway: 'C3' | 'C4';
  wpNormalizedGm2: number;       // Normalized Water Productivity WP* (g/m^2)
  harvestIndexBase: number;      // Reference Harvest Index HI_0 [0.15 - 0.70]
  tBaseC: number;                // Base temperature for GDD (°C)
  tCritFloweringC: number;       // Critical anthesis temperature threshold (°C)
  gddRequired: number | null;           // Total Growing Degree Days to physiological maturity
  nFixationKgHa: number;         // Biological N fixation credit left for next crop (kg N/ha)
  nDemandKgHa: number | null;           // Total required seasonal N fertilizer input (kg N/ha)
  residueOrganicMatterScore: number | null; // Crop residue score (1 to 10)

  // FAO-56 Water & Biophysical Parameters
  kcIni: number;
  kcMid: number;
  kcEnd: number;
  ky: number;                    // Stewart yield response factor to water stress
  depletionP: number;            // Fraction of TAW that can be depleted before stress
  rootDepthMaxM: number;         // Max root zone depth Zr,max in meters
  
  // EcoCrop & Climate Envelope
  tBase: number;
  tOpt: number | null;
  tMax: number | null;
  tMaxOptimalC?: number;
  gddMaturity: number | null;           // Growing degree days needed to mature
  waterRequirementMm: number;    // Seasonal water requirement (mm)
  
  // Soil & Resilience Characteristics
  salinityToleranceDsM: number;  // EC threshold (dS/m)
  nitrogenFixationKgHa: number;  // Biological N fixation (positive for legumes)
  residueBiomassTonHa: number;   // Crop residue left on field
  waterloggingTolerance: 'low' | 'medium' | 'high' | 'unknown';
  nematodeSusceptibility?: 'low' | 'medium' | 'high';
  
  marketLiquidity: 'high' | 'medium' | 'low' | 'unknown';

  // Agro-Ecological Region Envelope
  suitableRegions?: ('mena_arid' | 'mediterranean' | 'temperate_us')[];

  // 8 Standard Agronomic Categories & Growth Habit (v3.6)
  category?: AgronomicCategoryId;
  growthHabit?: 'annual' | 'perennial_forage' | 'permanent_orchard';
  isPerennial?: boolean;
}

export interface FieldMemoryState {
  carryoverWaterFraction: number; // Phi_carryover (0.0 to 1.0)
  stressFrequency36m: number;      // S_freq (fraction of days with ESI < 0.40)
  accumulatedHeatLoad: number;    // H_accum in degree-days
  soilErrorIndex: number;         // Xi_soil_error (Closed-loop probing after 48h)
  previousCropId: string;         // Last harvested crop
  hardpanDetected: boolean;       // Extracted from Xi_soil_error < 0.70
  salinityRiskLevel: 'normal' | 'moderate' | 'severe';
  /** User-stated soil texture id only; absent = not stated, never assumed here. */
  soilType?: string;
}

export interface RotationSeason {
  seasonIndex: 1 | 2 | 3 | 4 | 5 | 6; // 1-6 across the 3 years
  seasonType: 'winter' | 'summer';
  seasonNameAr: string;
  seasonNameEn: string;
  yearNumber: 1 | 2 | 3;
  crop: Crop;
  seasonalWaterNeedM3Ha: number;
  waterSavedVsBaselinePercent: number;
  soilNitrogenDeltaKgHa: number;
  nitrogenDeltaKgHa?: number;
  nitrogenCreditReceivedKgHa: number;
  ureaBagsSavedPerFeddan: number;
  yieldBiomassTonHa: number;
  harvestIndexAdj: number;
  yieldActualTonHa: number;
  failureRiskPercent: number;
  /** Always null: catalog profit is unverified and unavailable. */
  netIncomeUsdHa: number | null;
  transitionReasonAr: string;
  transitionReasonEn: string;
  rationaleAr?: string;
  rationaleEn?: string;
  selectedCultivar?: EgyptianCultivar;
  egyptianProfile?: EgyptianCropProfile;
}

export interface RotationYear {
  year: 1 | 2 | 3;
  crop: Crop; // Primary / winter crop (backwards-compatible)
  winterCrop?: Crop;
  summerCrop?: Crop;
  seasons?: [RotationSeason, RotationSeason];
  seasonalWaterNeedM3Ha: number;
  waterSavedVsBaselinePercent: number;
  soilNitrogenDeltaKgHa: number;
  yieldRatioPredicted: number; // Ya / Ym (0.0 to 1.0)
  failureRiskPercent: number;  // P(Yield < 70%)
  netIncomeUsdHa: number | null;
  ureaBagsSavedPerFeddan?: number;
}

export interface RotationStrategy {
  id: 'current' | 'balanced' | 'water_saving';
  titleAr: string;
  titleEn: string;
  subtitleAr: string;
  subtitleEn: string;
  descriptionAr: string;
  descriptionEn: string;
  years: [RotationYear, RotationYear, RotationYear];
  seasons: RotationSeason[]; // Full 6-season sequence (3 Years × 2 Seasons)
  
  // Aggregated 3-Year Metrics
  totalWaterUseM3Ha: number;
  totalWaterSavedPercent: number;
  totalWaterSavedM3Feddan: number;
  totalNitrogenAddedKgHa: number;
  totalUreaBagsSavedPerFeddan: number;
  /** Null: urea price is an unverified estimate; bags are reported instead. */
  totalFertilizerSavingsEgp: number | null;
  avgFailureRiskPercent: number;
  /** Always null: unverified catalog profit is unavailable, never ranked on. */
  totalNetProfitUsdHa: number | null;
  soilHealthIndexScore: number; // 0 - 100
  topsisCloseness: number;      // Ci in [0, 1]
  biodrillingRemediated: boolean;
  
  // Explainability & NASA Considerations
  evidenceSummaryAr: string;
  evidenceSummaryEn: string;
  risksAndGapsAr: string;
  risksAndGapsEn: string;
  economics?: {
    status?: string;
    quality?: string;
    source?: string;
    as_of?: string | null;
    profitIncludedInRanking?: boolean;
    assumptions?: Record<string, {
      value: number; quality: string; as_of: string | null;
      editable: boolean; source: string;
    }>;
    excludedCosts?: string[];
    messageAr?: string;
    messageEn?: string;
    seasons_evaluated?: number;
    seasonal_economics?: Array<Record<string, unknown>>;
    cumulative_net_profit_egp_feddan?: number | null;
    cumulative_net_profit_usd_ha?: number | null;
    total_farm_net_profit_egp?: number | null;
  };
}

export interface DailyTrajectoryPoint {
  doy: number;
  date: string;
  esi: number;
  ndvi: number;
  canopyTemp: number;
  isShockWindow: boolean;
}

export interface FlashDroughtTelemetry {
  fieldId: string;
  fieldNameAr: string;
  fieldNameEn: string;
  coordinates: [number, number]; // [lat, lon]
  currentDate: string;
  
  // Engine-returned values. Plant indicators are model outputs unless
  // `provenance` documents a real observation behind them.
  canopyTempC: number;           // Modelled canopy temperature
  airTempC: number;              // Air temperature input used by the engine
  canopyTempAnomalyC: number;    // Canopy minus reference, as computed
  currentESI: number;            // Modelled evaporative stress index (0..1)
  deltaESI7d: number;            // 7-day ESI change, as computed
  currentNDVI: number;           // NDVI value returned by the engine
  rootZoneMoistureMm: number;    // Modelled root-zone moisture
  prescribedIrrigationMm: number;// Engine irrigation depth recommendation
  prescribedVolumeM3Ha: number;  // Volume per hectare (unit conversion)
  
  // Alert Signals
  isFlashDroughtAlert: boolean;
  alertHeadlineAr: string;
  alertHeadlineEn: string;
  alertDetailAr: string;
  alertDetailEn: string;
  
  historyDays: DailyTrajectoryPoint[];
  dailyTrajectory45d?: DailyTrajectoryPoint[];

  /** Attached by the UI from the engine response, when present. */
  provenance?: TelemetryProvenanceInfo;
  dataStatus?: DataAvailabilityStatus;
}

export interface ToolInvocation {
  id?: string;
  name: string;
  labelAr: string;
  labelEn: string;
  status: 'running' | 'success' | 'error';
  input?: any;
  output?: any;
  summaryAr?: string;
  summaryEn?: string;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  timestamp: string;
  text?: string;
  content?: string;
  toolsUsed?: ToolInvocation[];
  learnedMemory?: string[];
  suggestedAction?: {
    actionType: 'show_alert' | 'view_rotations' | 'change_preferences' | 'irrigate_now';
    labelAr: string;
    labelEn: string;
  };
}

export interface UnifiedFarmVitals {
  fieldId: string;
  fieldNameAr: string;
  fieldNameEn: string;
  coordinates: [number, number];
  areaFeddan: number;
  /** Observation date of the underlying inputs (not "now"). */
  lastUpdatedIso: string;
  provenance?: TelemetryProvenanceInfo;
  dataStatus?: DataAvailabilityStatus;

  temperature: {
    ambientAirC: number;
    ambientMaxC: number | null;    // null when no weather record supplied it
    ambientMinC: number | null;
    canopyTempC: number;           // Modelled canopy temperature
    deltaTC: number;               // Canopy minus air/reference, as computed
    thermodynamicState: 'cooling_efficiently' | 'mild_warming' | 'fever_shutdown';
    summaryAr: string;
    summaryEn: string;
  };

  // Plant Hydrology & Stomatal Dynamics
  hydrology: {
    evaporativeStressIndex: number;// Modelled ESI (0..1)
    deltaESI7d: number;
    rootZoneMoistureMm: number;    // Modelled root-zone moisture
    rootZoneMoisturePercent: number | null; // null: denominator not in contract
    subsoilStatus: 'abundant' | 'adequate' | 'deficit_deep_irrigation_needed';
    summaryAr: string;
    summaryEn: string;
  };

  // Unified Irrigation Prescription (FAO-56 Dual Kc)
  irrigationPrescription: {
    depthMm: number;               // Calculated evaporative replacement depth
    volumePerFeddanM3: number;     // depthMm * 4.20083
    volumeTotalFieldM3: number;    // volumePerFeddanM3 * areaFeddan
    urgencyLevel: 'routine_maintenance' | 'early_deficit_replenish' | 'emergency_quenching';
    optimalWindowAr: string;       // Only set from an hourly forecast; else says so
    optimalWindowEn: string;
    summaryAr: string;
    summaryEn: string;
  };

  // Unified Agrochemical Spray Window (Single Source of Truth)
  sprayWindow: {
    isSafeToSpray: boolean | null; // null = not computed (no real weather record)
    windSpeedKmH: number | null;
    relativeHumidityPct: number | null;
    rainMm: number | null;
    fungalSporeRisk: 'low' | 'moderate' | 'high' | 'unknown';
    verdictAr: string;
    verdictEn: string;
    recommendedTimeSlotAr: string;
    recommendedTimeSlotEn: string;
  };

  // Early Flash Drought Threat Detection
  flashDroughtThreat: {
    level: 1 | 2 | 3;
    isAlert: boolean;
    daysToIrreversibleBrowning: number | null; // null: no validated lead time
    currentNDVI: number;
    warningNarrativeAr: string;
    warningNarrativeEn: string;
  };
}

export interface SubParcel {
  id: string;
  nameAr: string;
  nameEn: string;
  cropAr: string;
  cropEn: string;
  areaFeddan: number;
  type: 'pivot' | 'basin' | 'strip';
  boundary: [number, number][];
}

export interface FieldPreset {
  id: string;
  nameAr: string;
  nameEn: string;
  locationAr: string;
  locationEn: string;
  coordinates: [number, number];
  cropNameAr: string;
  cropNameEn: string;
  /** First declared sample crop as an engine catalog id (sample assumption). */
  assumedCropId: string;
  soilTypeAr: string;
  soilTypeEn: string;
  areaHa: number;
  isShockByDefault: boolean;
  fieldMemory: FieldMemoryState;
  polygonBoundary?: [number, number][];
  internalSubParcels?: SubParcel[];
}

export interface UserPriorities {
  profitWeight: number;
  waterWeight: number;
  soilHealthWeight: number;
  climateRiskWeight: number;
}

export interface LivingSoilState {
  availWaterFraction: number;
  mineralNitrogenKgHa: number;
  ecSalinityDsM: number;
  hardpanSeverity: number;
  prevFamily: string;
  prevCropId: string;
  prevWasLegume: boolean;
  prevNFixationKgHa: number;
  biodrillingRemediated: boolean;
}

export interface Evaluated6SeasonSequence {
  crops: [Crop, Crop, Crop, Crop, Crop, Crop];
  seasons: RotationSeason[];
  years: [RotationYear, RotationYear, RotationYear];
  totalWaterUseM3Ha: number;
  totalWaterSavedPercent: number;
  totalWaterSavedM3Feddan: number;
  totalNitrogenAddedKgHa: number;
  totalUreaBagsSavedPerFeddan: number;
  totalFertilizerSavingsEgp: number | null;
  avgFailureRiskPercent: number;
  totalNetProfitUsdHa: number | null;
  soilHealthIndexScore: number;
  biodrillingRemediated: boolean;
  isMonoculture: boolean;
}

export interface SoilDiagnostic {
  p_hardpan: number;
  p_salinity: number;
  p_uniformity: number;
  recommended_action: string;
  remediation_crop: string;
  leaching_fraction_req: number;
  xi_soil_error: number;
}


