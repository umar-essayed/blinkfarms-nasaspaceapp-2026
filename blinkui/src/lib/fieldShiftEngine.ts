// ==============================================================================
// BlinkFarms — FieldShift rotation bridge + labelled local fallback simulation
//
// Primary path: the Python engine (fetchSimulationFromPython). If it is
// unavailable, simulateRotationStrategies runs a small deterministic local
// simulation in the browser over the same catalog. That fallback is clearly
// labelled (simulationSource: 'local_fallback_simulation') and must never be
// presented as Python / FAO / AquaCrop output or as field-validated results.
// All numbers in the fallback are computed from catalog fields and the user's
// priorities; there are no hard-coded strategy totals.
// ==============================================================================

import {
  Crop,
  RotationStrategy,
  RotationSeason,
  RotationYear,
  FieldMemoryState,
  UserPriorities,
  LivingSoilState,
  Evaluated6SeasonSequence,
} from './types';
import { CROP_DATABASE } from './cropDatabase';
import { DEFAULT_PRIORITIES } from './fieldPresets';
import { fetchSimulationFromPython } from './pythonBridgeClient';

export type { UserPriorities, LivingSoilState, Evaluated6SeasonSequence };
export { DEFAULT_PRIORITIES };

export const LOCAL_FALLBACK_SOURCE = 'local_fallback_simulation' as const;

export interface PriorityWeights {
  profit: number;
  water: number;
  soil: number;
  risk: number;
}

export type RotationStrategyWithProvenance = RotationStrategy & {
  simulationSource?: string;
  isSimulation?: boolean;
  verdictAr?: string;
  verdictEn?: string;
  topsisRank?: number;
  alternativesEvaluated?: number;
  baselineLabelAr?: string;
  baselineLabelEn?: string;
  warnings?: Array<{ code: string; messageAr: string; messageEn: string }>;
  assumptions?: Array<{ code: string; messageAr: string; messageEn: string }>;
  isLoss?: boolean | null;
};

// Every common key spelling for the four priorities (mirrors the Python
// engine). Previously only *Weight keys were read anywhere, so callers
// sending {profit, water, soil, risk} silently got defaults.
const PRIORITY_ALIASES: Record<keyof PriorityWeights, string[]> = {
  profit: ['profitWeight', 'profit', 'profit_weight', 'economicWeight', 'economics', 'economic', 'margin', 'revenue', 'income', 'الربح', 'ربح'],
  water: ['waterWeight', 'water', 'water_weight', 'waterSaving', 'water_saving', 'irrigation', 'المياه', 'مياه'],
  soil: ['soilHealthWeight', 'soil', 'soilHealth', 'soil_health', 'soil_health_weight', 'fertility', 'التربة', 'تربة'],
  risk: ['climateRiskWeight', 'risk', 'climateRisk', 'climate_risk', 'riskWeight', 'climate', 'resilience', 'المخاطر', 'مخاطر'],
};

export const PROFIT_EXCLUSION_REASON =
  'catalog_profit_unverified_estimate_source_unknown_as_of_null_excluded_from_generation_and_ranking';

/**
 * Effective ranking weights: profit is always 0 (unverified catalog prices,
 * no source/date) and water/soil/risk are renormalised. A profit-only
 * request falls back to the declared non-financial defaults. The requested
 * weights are returned alongside so the exclusion is disclosed, not hidden.
 */
export function normalizePriorities(
  priorities?: Partial<UserPriorities> | Record<string, unknown> | null
): {
  weights: PriorityWeights;
  requestedWeights: PriorityWeights;
  profitExcluded: true;
  profitExclusionReason: string;
  source: 'user' | 'defaults' | 'user_profit_only_unverified_fell_back_to_non_financial_defaults';
} {
  const raw: Partial<PriorityWeights> = {};
  if (priorities && typeof priorities === 'object') {
    const lowered = new Map<string, unknown>();
    for (const [k, v] of Object.entries(priorities)) {
      lowered.set(k.trim().toLowerCase(), v);
    }
    (Object.keys(PRIORITY_ALIASES) as Array<keyof PriorityWeights>).forEach((criterion) => {
      for (const alias of PRIORITY_ALIASES[criterion]) {
        const value = lowered.get(alias.trim().toLowerCase());
        const num = typeof value === 'number' ? value : Number(value);
        if (value !== undefined && Number.isFinite(num) && num >= 0) {
          raw[criterion] = num;
          break;
        }
      }
    });
  }
  const total = Object.values(raw).reduce((a, b) => a + (b || 0), 0);
  const requestedWeights: PriorityWeights = (!total || total <= 0)
    ? { profit: 0.25, water: 0.35, soil: 0.25, risk: 0.15 }
    : {
        profit: (raw.profit || 0) / total,
        water: (raw.water || 0) / total,
        soil: (raw.soil || 0) / total,
        risk: (raw.risk || 0) / total,
      };
  const nonProfitTotal = requestedWeights.water + requestedWeights.soil + requestedWeights.risk;
  const fellBack = nonProfitTotal <= 0;
  const weights: PriorityWeights = fellBack
    ? {
        profit: 0,
        water: DEFAULT_PRIORITIES.waterWeight,
        soil: DEFAULT_PRIORITIES.soilHealthWeight,
        risk: DEFAULT_PRIORITIES.climateRiskWeight,
      }
    : {
        profit: 0,
        water: requestedWeights.water / nonProfitTotal,
        soil: requestedWeights.soil / nonProfitTotal,
        risk: requestedWeights.risk / nonProfitTotal,
      };
  return {
    weights,
    requestedWeights,
    profitExcluded: true,
    profitExclusionReason: PROFIT_EXCLUSION_REASON,
    source: (!total || total <= 0)
      ? 'defaults'
      : fellBack
        ? 'user_profit_only_unverified_fell_back_to_non_financial_defaults'
        : 'user',
  };
}

/** Soil EC used identically for selection and evaluation, with provenance. */
export function resolveSoilEcDsM(memory: FieldMemoryState): {
  ecDsM: number;
  isAssumption: boolean;
  source: string;
} {
  const mem = memory as unknown as Record<string, unknown>;
  for (const key of ['ecSalinityDsM', 'soilEcDsM', 'ecDsM', 'current_ec_dsm', 'ec']) {
    const value = Number(mem[key]);
    if (mem[key] !== undefined && mem[key] !== null && Number.isFinite(value) && value >= 0 && value <= 40) {
      return { ecDsM: value, isAssumption: false, source: `provided:${key}` };
    }
  }
  const level = memory.salinityRiskLevel || 'normal';
  const assumed = level === 'severe' ? 6.8 : level === 'moderate' ? 4.2 : 1.8;
  return { ecDsM: assumed, isAssumption: true, source: `assumed_from_salinity_risk_level:${level}` };
}

function resolveSandySoil(memory: FieldMemoryState): { isSandy: boolean; known: boolean } {
  const mem = memory as unknown as Record<string, unknown>;
  const sandPct = Number(mem.sandPct ?? mem.sand_pct);
  if ((mem.sandPct !== undefined || mem.sand_pct !== undefined) && Number.isFinite(sandPct)) {
    return { isSandy: (sandPct <= 1 ? sandPct * 100 : sandPct) >= 50, known: true };
  }
  const soilType = String(mem.soilType ?? mem.soil_type ?? '').toLowerCase();
  if (soilType) return { isSandy: soilType.includes('sand') || soilType.includes('رمل'), known: true };
  // Unknown texture: nematode rule stays off; never guess from coordinates.
  return { isSandy: false, known: false };
}

/**
 * Dynamic TOPSIS vector normalisation. Ranks only the alternatives passed
 * in; it does not prove a Pareto front or a global optimum.
 */
export function computeDynamicTopsis(
  matrix: number[][],
  weights: number[],
  isBenefit: boolean[]
): number[] {
  const m = matrix.length;
  const n = matrix[0]?.length ?? 0;
  if (m === 0 || n === 0) return [];
  if (m === 1) return [1];

  const rss = new Array<number>(n).fill(0);
  for (let j = 0; j < n; j++) {
    let sumSq = 0;
    for (let i = 0; i < m; i++) sumSq += matrix[i][j] * matrix[i][j];
    rss[j] = Math.sqrt(sumSq) || 1.0;
  }
  const wSum = weights.reduce((a, b) => a + b, 0) || 1.0;
  const normWeights = weights.map((w) => w / wSum);
  const normMatrix = matrix.map((row) => row.map((v, j) => (v / rss[j]) * normWeights[j]));

  const aPlus = new Array<number>(n).fill(0);
  const aMinus = new Array<number>(n).fill(0);
  for (let j = 0; j < n; j++) {
    const col = normMatrix.map((r) => r[j]);
    aPlus[j] = isBenefit[j] ? Math.max(...col) : Math.min(...col);
    aMinus[j] = isBenefit[j] ? Math.min(...col) : Math.max(...col);
  }
  return normMatrix.map((row) => {
    let dPlusSq = 0;
    let dMinusSq = 0;
    for (let j = 0; j < n; j++) {
      dPlusSq += Math.pow(row[j] - aPlus[j], 2);
      dMinusSq += Math.pow(row[j] - aMinus[j], 2);
    }
    const denom = Math.sqrt(dPlusSq) + Math.sqrt(dMinusSq);
    return denom > 0 ? Number((Math.sqrt(dMinusSq) / denom).toFixed(3)) : 0.5;
  });
}

/**
 * Biological N (kg/ha) to 50kg urea bags (46% N = 23kg N) per feddan.
 * 1 feddan = 0.42 ha.
 */
export function convertNkgHaToUreaBagsFeddan(nKgHa: number, effectiveCreditRatio: number = 1.0): number {
  if (nKgHa <= 0) return 0;
  return Number(((nKgHa * 0.42 * effectiveCreditRatio) / 23.0).toFixed(2));
}

/**
 * Single-crop economics from caller-supplied revenue/cost. Prices are
 * whatever the caller passes (catalog estimates); the market-suitability
 * adjustment is a declared heuristic, not a measured risk model.
 */
export function calcSingleCropEconomics(params: {
  grossRevenueEgp: number;
  baselineInputCostEgp: number;
  marketSuitabilityIndex: number;
  ureaBagsSavedPerFeddan?: number;
  waterSavedM3PerFeddan?: number;
  ureaBagPriceEgp?: number;
  waterPumpingCostPerM3Egp?: number;
}) {
  const {
    grossRevenueEgp,
    baselineInputCostEgp,
    marketSuitabilityIndex,
    ureaBagsSavedPerFeddan = 0,
    waterSavedM3PerFeddan = 0,
    ureaBagPriceEgp = 950.0,
    waterPumpingCostPerM3Egp = 2.5,
  } = params;
  const nSavingsEgp = Math.max(0, ureaBagsSavedPerFeddan * ureaBagPriceEgp);
  const waterSavingsEgp = Math.max(0, waterSavedM3PerFeddan * waterPumpingCostPerM3Egp);
  const netProfitFeddanEgp = grossRevenueEgp - baselineInputCostEgp + nSavingsEgp + waterSavingsEgp;
  const mSuit = Math.min(1.0, Math.max(0.4, marketSuitabilityIndex));
  const profitAdjFeddanEgp = netProfitFeddanEgp >= 0
    ? netProfitFeddanEgp * mSuit
    : netProfitFeddanEgp / mSuit;
  return {
    grossRevenueEgp,
    baselineInputCostEgp,
    nSavingsEgp,
    waterSavingsEgp,
    netProfitFeddanEgp: Math.round(netProfitFeddanEgp),
    profitAdjFeddanEgp: Math.round(profitAdjFeddanEgp),
  };
}

/**
 * Dual soil-erosion proxy (RUSLE-style water + wind threshold). Inputs are
 * caller-supplied or assumed defaults; output is an uncalibrated index,
 * not a measured soil loss.
 */
export function calcDualSoilErosionIndex(params: {
  precipAnnualMm: number;
  i30BurstMmHr: number;
  uWindMs?: number;
  fcVegetativeCover?: number;
  residueBiomassTonHa?: number;
  soilType?: string;
  slopePct?: number;
  slopeLengthM?: number;
  cropCoverCFactor?: number;
  supportPFactor?: number;
  uThresholdMs?: number;
}) {
  const {
    precipAnnualMm,
    i30BurstMmHr,
    uWindMs = 3.8,
    fcVegetativeCover = 0.65,
    residueBiomassTonHa = 3.5,
    soilType = 'alluvial_clay',
    slopePct = 1.5,
    slopeLengthM = 50.0,
    cropCoverCFactor = 0.12,
    supportPFactor = 0.75,
    uThresholdMs = 4.5,
  } = params;

  const pEff = Math.max(10.0, precipAnnualMm);
  const i30Ratio = Math.min(3.5, Math.max(0.4, i30BurstMmHr / 25.0));
  const rFactor = 0.0483 * Math.pow(pEff, 1.25) * i30Ratio;

  const st = soilType.toLowerCase();
  let kWater = 0.030;
  let kWind = 0.80;
  if (st.includes('sand')) { kWater = 0.045; kWind = 1.40; }
  else if (st.includes('loam')) { kWater = 0.038; kWind = 0.90; }
  else if (st.includes('clay')) { kWater = 0.024; kWind = 0.50; }

  const thetaRad = Math.atan(Math.max(0.1, slopePct) / 100.0);
  const sinTheta = Math.sin(thetaRad);
  const mExp = slopePct >= 5.0 ? 0.5 : slopePct >= 3.0 ? 0.4 : 0.3;
  let lsFactor = Math.pow(slopeLengthM / 22.13, mExp)
    * (65.41 * Math.pow(sinTheta, 2) + 4.56 * sinTheta + 0.065);
  lsFactor = Math.min(10.0, Math.max(0.1, lsFactor));

  const aWater = Math.min(120.0, Math.max(0.001, rFactor * kWater * lsFactor * cropCoverCFactor * supportPFactor));
  const aWaterBare = rFactor * kWater * lsFactor;
  const waterReductionPct = Math.min(99.0, Math.max(0.0, ((aWaterBare - aWater) / Math.max(0.001, aWaterBare)) * 100.0));

  const frictionExcess = Math.pow(Math.max(0.0, (uWindMs - uThresholdMs) / uThresholdMs), 3.0);
  const bareWindExposure = 1.0 - Math.min(1.0, Math.max(0.0, fcVegetativeCover));
  const residueSuppression = Math.exp(-0.25 * Math.max(0.0, residueBiomassTonHa));
  const aWind = Math.min(80.0, Math.max(0.0, frictionExcess * bareWindExposure * residueSuppression * kWind * 2.5));
  const aWindBare = frictionExcess * kWind * 2.5;
  const windReductionPct = aWindBare > 0
    ? Math.min(99.0, Math.max(0.0, ((aWindBare - aWind) / aWindBare) * 100.0)) : 99.0;

  const totalSoilLoss = aWater + aWind;
  const totalBareLoss = aWaterBare + aWindBare;
  const totalReductionPct = Math.min(99.0, Math.max(0.0,
    ((totalBareLoss - totalSoilLoss) / Math.max(0.001, totalBareLoss)) * 100.0));

  return {
    annualSoilLossTonHa: Number(totalSoilLoss.toFixed(3)),
    annualWaterLossTonHa: Number(aWater.toFixed(3)),
    annualWindLossTonHa: Number(aWind.toFixed(3)),
    baselineBareLossTonHa: Number(totalBareLoss.toFixed(3)),
    erosionReductionVsBarePct: Number(totalReductionPct.toFixed(1)),
    waterErosionReductionPct: Number(waterReductionPct.toFixed(1)),
    windErosionReductionPct: Number(windReductionPct.toFixed(1)),
    windFrictionExcess: Number(frictionExcess.toFixed(4)),
    isProxy: true,
  };
}

const SEASON_SLOT_DAYS = { winter: 182, summer: 183 } as const;
// Catalog duration approximation: gddRequired was built as stage_days * 12.
export function cropDurationDaysApprox(crop: { gddRequired?: number | null }): number | null {
  return crop.gddRequired ? crop.gddRequired / 12 : null;
}

export function isAgronomicallyValidTransition(
  crop: { id: string; family: string; season: string; salinityToleranceDsM: number; isPerennial?: boolean; nematodeSusceptibility?: string; gddRequired?: number | null },
  prevCrop: { id: string; family: string; season: string; salinityToleranceDsM: number; isPerennial?: boolean; nematodeSusceptibility?: string } | null,
  seasonType: 'winter' | 'summer',
  soilEcE: number,
  isSandySoil: boolean
): boolean {
  const isCurrPerennial = Boolean(crop.isPerennial || crop.season === 'perennial');
  // Annual duration must fit the half-year slot; multi-season perennials
  // are handled by occupation locking in the local beam search.
  const duration = cropDurationDaysApprox(crop);
  if (!isCurrPerennial && duration !== null && duration > SEASON_SLOT_DAYS[seasonType]) {
    return false;
  }
  if (!isCurrPerennial && crop.season !== seasonType) return false;
  if (soilEcE > crop.salinityToleranceDsM + 0.3) return false;

  if (prevCrop) {
    const isPrevPerennial = Boolean(prevCrop.isPerennial || prevCrop.season === 'perennial');
    if (crop.id === prevCrop.id) return isPrevPerennial && isCurrPerennial;
    if (crop.family === prevCrop.family && !(isPrevPerennial && isCurrPerennial)) return false;
    if (isSandySoil) {
      const prevNem = prevCrop.nematodeSusceptibility || 'low';
      const currNem = crop.nematodeSusceptibility || 'low';
      if ((prevNem === 'high' || prevNem === 'medium') && currNem === 'high') return false;
      if (prevNem === 'high' && (currNem === 'high' || currNem === 'medium')) return false;
    }
  }
  return true;
}

/**
 * Primary entrypoint: Python engine only. Throws on failure so the caller
 * can explicitly fall back to the labelled local simulation instead of
 * silently presenting local numbers as engine output.
 */
export async function getLiveRotationSimulation(
  memory: FieldMemoryState,
  priorities: UserPriorities = DEFAULT_PRIORITIES,
  lat: number = 30.85,
  lon: number = 31.05,
  whatIfWaterCutPercent: number = 0,
  whatIfHeatwaveC: number = 0,
  areaFeddan: number = 15
): Promise<RotationStrategy[]> {
  const res = await fetchSimulationFromPython({
    lat,
    lon,
    priorities,
    fieldMemory: memory,
    whatIfWaterCutPercent,
    whatIfHeatwaveC,
    areaFeddan,
  });
  if (!res || res.success === false || !Array.isArray(res.strategies) || res.strategies.length === 0) {
    throw new Error('Python rotation engine unavailable or returned no strategies');
  }
  return res.strategies.map((s) => {
    const withSource = s as RotationStrategyWithProvenance;
    if (!withSource.simulationSource) withSource.simulationSource = 'python_engine';
    return withSource;
  });
}

// ------------------------------------------------------------------------------
// Local fallback simulation (labelled, computed, priority-driven)
// ------------------------------------------------------------------------------
const N_CREDIT_FRACTION = 0.5; // assumed share of legume N available next crop

function uniqueCrops(): Crop[] {
  const seen = new Map<string, Crop>();
  for (const crop of Object.values(CROP_DATABASE)) {
    if (!seen.has(crop.id)) seen.set(crop.id, crop);
  }
  return Array.from(seen.values());
}

function perennialSlotsNeeded(crop: Crop): number {
  if (!crop.isPerennial && crop.season !== 'perennial') return 1;
  const duration = cropDurationDaysApprox(crop);
  return duration ? Math.max(1, Math.ceil(duration / 183)) : 1;
}

function salinityFactor(crop: Crop, ecDsM: number): number {
  const excess = ecDsM - crop.salinityToleranceDsM;
  // Catalog slope is not exposed on the Crop type; declared 8%/dS/m proxy.
  return excess <= 0 ? 1 : Math.max(0, 1 - 0.08 * excess);
}

interface LocalEval {
  crops: Crop[];
  seasons: RotationSeason[];
  years: [RotationYear, RotationYear, RotationYear];
  totalWaterUseM3Ha: number;
  totalWaterSavedPercent: number;
  totalWaterSavedM3Feddan: number;
  totalNitrogenAddedKgHa: number;
  totalUreaBagsSavedPerFeddan: number;
  avgFailureRiskPercent: number;
  totalNetProfitUsdHa: null;
  soilHealthIndexScore: number;
  biodrillingRemediated: boolean;
  warnings: Array<{ code: string; messageAr: string; messageEn: string }>;
}

function evaluateLocalSequence(
  crops: Crop[],
  ecDsM: number,
  hardpanDetected: boolean,
  baselineWaterM3Ha: number,
  whatIfWaterCutPercent: number,
  whatIfHeatwaveC: number,
  prevCrop: Crop | null
): LocalEval {
  const warnings: LocalEval['warnings'] = [];
  const seasons: RotationSeason[] = [];
  let prevWasLegume = Boolean(prevCrop && prevCrop.family === 'fabaceae');
  let prevNFix = prevCrop ? prevCrop.nitrogenFixationKgHa : 0;
  let prevFamily = prevCrop ? prevCrop.family : '';
  let hardpanSeverity = hardpanDetected ? 0.85 : 0;

  crops.forEach((crop, i) => {
    const seasonType: 'winter' | 'summer' = i % 2 === 0 ? 'winter' : 'summer';
    const yearNum = (Math.floor(i / 2) + 1) as 1 | 2 | 3;
    const duration = cropDurationDaysApprox(crop);
    const slot = SEASON_SLOT_DAYS[seasonType];
    const prorate = duration && duration > slot ? slot / duration : 1;
    const waterNeed = Math.round(crop.waterRequirementMm * 10 * prorate);
    const baselineSeasonal = baselineWaterM3Ha / 6;
    const fWater = Math.max(0, 1 - crop.ky * (whatIfWaterCutPercent / 100));
    const meanTemp = (seasonType === 'winter' ? 18 : 33) + whatIfHeatwaveC;
    const fTemp = crop.c3_c4pathway === 'C4'
      ? (meanTemp >= 22 ? 1 : Math.max(0, 1 - (22 - meanTemp) * 0.05))
      : (crop.tMaxOptimalC != null && meanTemp > crop.tMaxOptimalC + 4 ? Math.max(0, 1 - (meanTemp - (crop.tMaxOptimalC + 4)) * 0.04) : 1);
    const fSal = salinityFactor(crop, ecDsM);
    const sameFamily = Boolean(prevFamily) && crop.family === prevFamily && !crop.isPerennial;
    const stress = Math.min(1, fWater * fTemp * fSal * (sameFamily ? 0.82 : 1) * prorate);
    const nitrogenCredit = prevWasLegume ? Math.round(N_CREDIT_FRACTION * prevNFix) : 0;
    const ureaBags = convertNkgHaToUreaBagsFeddan(nitrogenCredit);
    const biomass = Number(((crop.wpNormalizedGm2 / 20) * (waterNeed / 380)
      * fWater * fTemp * fSal).toFixed(2));
    const failureRisk = Math.min(95, Math.max(0, Math.round(
      (1 - stress) * 70 + (sameFamily ? 10 : 0) + (fSal < 0.8 ? 10 : 0))));
    // Profit unavailable: catalog revenue/cost are unverified estimates.
    const netIncome = null;

    if (ecDsM > crop.salinityToleranceDsM) {
      warnings.push({
        code: 'salinity_above_tolerance',
        messageAr: `${crop.nameAr}: ملوحة التربة ${ecDsM.toFixed(1)} أعلى من تحمل الكتالوج ${crop.salinityToleranceDsM.toFixed(1)} dS/m.`,
        messageEn: `${crop.nameEn}: soil EC ${ecDsM.toFixed(1)} exceeds catalog tolerance ${crop.salinityToleranceDsM.toFixed(1)} dS/m.`,
      });
    }
    if (duration && duration > slot && !crop.isPerennial) {
      warnings.push({
        code: 'duration_exceeds_season_slot',
        messageAr: `${crop.nameAr}: مدته التقريبية ${Math.round(duration)} يومًا أطول من خانة الموسم (${slot}).`,
        messageEn: `${crop.nameEn}: approximate duration ${Math.round(duration)}d exceeds the season slot (${slot}d).`,
      });
    }

    const season = {
      seasonIndex: (i + 1) as RotationSeason['seasonIndex'],
      seasonType,
      seasonNameAr: seasonType === 'winter' ? `عروة شتوية (سنة ${yearNum})` : `عروة صيفية (سنة ${yearNum})`,
      seasonNameEn: seasonType === 'winter' ? `Winter Season (Year ${yearNum})` : `Summer Season (Year ${yearNum})`,
      yearNumber: yearNum,
      crop,
      seasonalWaterNeedM3Ha: waterNeed,
      waterSavedVsBaselinePercent: Math.round(((baselineSeasonal - waterNeed) / Math.max(1, baselineSeasonal)) * 100),
      soilNitrogenDeltaKgHa: Math.round(crop.nitrogenFixationKgHa * prorate),
      nitrogenCreditReceivedKgHa: nitrogenCredit,
      ureaBagsSavedPerFeddan: ureaBags,
      yieldBiomassTonHa: biomass,
      harvestIndexAdj: Number((crop.harvestIndexBase * fWater * fTemp).toFixed(3)),
      yieldActualTonHa: Number((biomass * crop.harvestIndexBase).toFixed(2)),
      failureRiskPercent: failureRisk,
      netIncomeUsdHa: netIncome,
      transitionReasonAr: nitrogenCredit > 0
        ? `رصيد نيتروجين تقديري ${nitrogenCredit} كجم/هكتار من البقوليات السابقة (افتراض ${N_CREDIT_FRACTION * 100}%).`
        : 'تعاقب ضمن قيود الموسم والملوحة والمدة في محاكاة محلية تقريبية.',
      transitionReasonEn: nitrogenCredit > 0
        ? `Estimated ${nitrogenCredit} kg/ha N credit from the previous legume (${N_CREDIT_FRACTION * 100}% assumed).`
        : 'Succession within season/salinity/duration constraints in a local approximate simulation.',
      selectedCultivar: crop.egyptianProfile?.certifiedCultivars?.[0],
      egyptianProfile: crop.egyptianProfile,
      fertilizerGuidance: {
        advisoryOnly: true,
        requiresSoilAnalysis: true,
        ureaBagsEquivalentOfCreditPerFeddan: ureaBags,
        phosphorusRecommendation: null,
        potassiumRecommendation: null,
        noteAr: 'إرشاد أولي فقط: لا جرعة أسمدة نهائية دون تحليل تربة وهدف إنتاجية.',
        noteEn: 'Advisory only: no final fertilizer dose without a soil analysis and target yield.',
      },
    } as RotationSeason;
    seasons.push(season);

    if (hardpanSeverity > 0) {
      if (crop.rootDepthMaxM >= 1.6) hardpanSeverity = Math.max(0, hardpanSeverity - 0.15);
      else if (crop.rootDepthMaxM >= 1.4) hardpanSeverity = Math.max(0, hardpanSeverity - 0.08);
    }
    prevWasLegume = crop.family === 'fabaceae';
    prevNFix = Math.round(crop.nitrogenFixationKgHa * prorate);
    prevFamily = crop.family;
  });

  const years = [0, 1, 2].map((y) => {
    const pair = seasons.slice(y * 2, y * 2 + 2);
    const yearWater = pair.reduce((a, s) => a + s.seasonalWaterNeedM3Ha, 0);
    return {
      year: (y + 1) as 1 | 2 | 3,
      crop: pair[0].crop,
      winterCrop: pair[0].crop,
      summerCrop: pair[1].crop,
      seasons: pair as [RotationSeason, RotationSeason],
      seasonalWaterNeedM3Ha: yearWater,
      waterSavedVsBaselinePercent: Math.round(((baselineWaterM3Ha / 3 - yearWater) / Math.max(1, baselineWaterM3Ha / 3)) * 100),
      soilNitrogenDeltaKgHa: pair.reduce((a, s) => a + s.soilNitrogenDeltaKgHa, 0),
      yieldRatioPredicted: 0,
      failureRiskPercent: Math.round(pair.reduce((a, s) => a + s.failureRiskPercent, 0) / 2),
      netIncomeUsdHa: null,
      ureaBagsSavedPerFeddan: Number(pair.reduce((a, s) => a + s.ureaBagsSavedPerFeddan, 0).toFixed(2)),
    } as RotationYear;
  }) as [RotationYear, RotationYear, RotationYear];

  const totalWater = seasons.reduce((a, s) => a + s.seasonalWaterNeedM3Ha, 0);
  const totalN = seasons.reduce((a, s) => a + s.soilNitrogenDeltaKgHa, 0);
  const uniqueFamilies = new Set(crops.map((c) => c.family)).size;
  const avgResidue = crops.reduce((a, c) => a + c.residueBiomassTonHa, 0) / crops.length;
  const maxRoot = Math.max(...crops.map((c) => c.rootDepthMaxM));
  const scoreRaw = 0.35 * Math.min(totalN, 300) / 300
    + 0.25 * Math.min(avgResidue, 5) / 5
    + 0.20 * Math.min(maxRoot, 2) / 2
    + 0.20 * Math.min(uniqueFamilies, 5) / 5;
  const soilHealth = Math.round(Math.min(100, Math.max(0,
    100 / (1 + Math.exp(-3 * (scoreRaw - 0.5))))));

  return {
    crops,
    seasons,
    years,
    totalWaterUseM3Ha: totalWater,
    totalWaterSavedPercent: Math.round(((baselineWaterM3Ha - totalWater) / Math.max(1, baselineWaterM3Ha)) * 100),
    totalWaterSavedM3Feddan: Math.round((baselineWaterM3Ha - totalWater) * 0.42),
    totalNitrogenAddedKgHa: totalN,
    totalUreaBagsSavedPerFeddan: Number(seasons.reduce((a, s) => a + s.ureaBagsSavedPerFeddan, 0).toFixed(2)),
    avgFailureRiskPercent: Math.round(seasons.reduce((a, s) => a + s.failureRiskPercent, 0) / 6),
    totalNetProfitUsdHa: null,
    soilHealthIndexScore: soilHealth,
    biodrillingRemediated: hardpanDetected && hardpanSeverity <= 0.2,
    warnings,
  };
}

/**
 * Local fallback: deterministic beam search over the catalog scored by the
 * user's priorities, every candidate evaluated, TOPSIS-ranked. Labelled as
 * a local simulation in every strategy it returns.
 */
export function simulateRotationStrategies(
  memory: FieldMemoryState,
  priorities: UserPriorities | Record<string, unknown> = DEFAULT_PRIORITIES,
  _lat: number = 30.85,
  _lon: number = 31.05,
  whatIfWaterCutPercent: number = 0,
  whatIfHeatwaveC: number = 0
): RotationStrategy[] {
  const { weights } = normalizePriorities(priorities as Record<string, unknown>);
  const ec = resolveSoilEcDsM(memory);
  const sandy = resolveSandySoil(memory);
  const crops = uniqueCrops().filter((c) => c.growthHabit !== 'permanent_orchard');
  const prevCrop = CROP_DATABASE[String(memory.previousCropId || '').toLowerCase()] || null;
  const maize = CROP_DATABASE.maize;
  const baselineSeq = [maize, maize, maize, maize, maize, maize];
  const baselineWater = evaluateLocalSequence(
    baselineSeq, ec.ecDsM, memory.hardpanDetected, 1,
    whatIfWaterCutPercent, whatIfHeatwaveC, prevCrop).totalWaterUseM3Ha;

  interface BeamEntry { score: number; path: Crop[]; lockId: string | null; lockLeft: number }
  let beam: BeamEntry[] = [{ score: 0, path: [], lockId: null, lockLeft: 0 }];
  for (let s = 0; s < 6; s++) {
    const seasonType: 'winter' | 'summer' = s % 2 === 0 ? 'winter' : 'summer';
    const candidates: BeamEntry[] = [];
    for (const entry of beam) {
      const last = entry.path[entry.path.length - 1] || prevCrop;
      for (const crop of crops) {
        if (entry.lockLeft > 0 && crop.id !== entry.lockId) continue;
        if (!isAgronomicallyValidTransition(crop, last, seasonType, ec.ecDsM, sandy.isSandy)) continue;
        const duration = cropDurationDaysApprox(crop);
        const slot = SEASON_SLOT_DAYS[seasonType];
        const prorate = duration && duration > slot ? slot / duration : 1;
        const fWater = Math.max(0, 1 - crop.ky * (whatIfWaterCutPercent / 100));
        // No profit component: unverified catalog prices must not steer
        // generation. fWater still feeds the risk component below.
        const waterComp = 1 - Math.min(crop.waterRequirementMm * prorate, 1300) / 1300;
        let soilComp = 0.45 * Math.min(crop.nitrogenFixationKgHa * prorate, 150) / 150
          + 0.25 * Math.min(crop.residueBiomassTonHa, 5) / 5
          + 0.30 * Math.min(crop.rootDepthMaxM, 2) / 2;
        // Labelled score points only — no invented money bonuses.
        if (memory.hardpanDetected && crop.rootDepthMaxM >= 1.4) soilComp += 0.25;
        if (ec.ecDsM >= 3) soilComp += 0.15 * Math.min(Math.max(crop.salinityToleranceDsM - ec.ecDsM, 0), 4) / 4;
        let riskComp = 0.45 * Math.min(crop.ky, 1.3) / 1.3 * (0.2 + whatIfWaterCutPercent / 100)
          + 0.35 * (1 - salinityFactor(crop, ec.ecDsM));
        if (sandy.isSandy) {
          riskComp += crop.nematodeSusceptibility === 'high' ? 0.25
            : crop.nematodeSusceptibility === 'medium' ? 0.12 : 0;
        }
        const step = weights.water * waterComp
          + weights.soil * soilComp - weights.risk * riskComp;
        const lockLeft = entry.lockLeft > 0 ? entry.lockLeft - 1 : perennialSlotsNeeded(crop) - 1;
        candidates.push({
          score: entry.score + step,
          path: [...entry.path, crop],
          lockId: lockLeft > 0 ? crop.id : null,
          lockLeft,
        });
      }
    }
    candidates.sort((a, b) => b.score - a.score
      || a.path.map((c) => c.id).join().localeCompare(b.path.map((c) => c.id).join()));
    const pruned: BeamEntry[] = [];
    const prefixCounts = new Map<string, number>();
    for (const cand of candidates) {
      const prefix = cand.path.slice(0, 2).map((c) => c.id).join('|');
      if ((prefixCounts.get(prefix) || 0) >= 6) continue;
      prefixCounts.set(prefix, (prefixCounts.get(prefix) || 0) + 1);
      pruned.push(cand);
      if (pruned.length >= 16) break;
    }
    beam = pruned;
    if (beam.length === 0) break;
  }

  const seen = new Set<string>();
  const candidateSeqs: Crop[][] = [];
  for (const entry of beam) {
    if (entry.path.length !== 6) continue;
    const key = entry.path.map((c) => c.id).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    candidateSeqs.push(entry.path);
  }
  const generationWarnings: LocalEval['warnings'] = [];
  if (candidateSeqs.length === 0) {
    generationWarnings.push({
      code: 'no_legal_sequence_generated',
      messageAr: 'لم توجد دورة قانونية تحت القيود الحالية في المحاكاة المحلية؛ المعروض تسلسل احتياطي موسوم.',
      messageEn: 'No legal rotation under current constraints in the local simulation; showing a labelled fallback sequence.',
    });
    candidateSeqs.push(['barley', 'sorghum', 'faba_bean', 'sunflower', 'wheat', 'sorghum']
      .map((id) => CROP_DATABASE[id]));
  }

  const evaluated = candidateSeqs.slice(0, 10).map((seq) => ({
    seq,
    ev: evaluateLocalSequence(seq, ec.ecDsM, memory.hardpanDetected, baselineWater,
      whatIfWaterCutPercent, whatIfHeatwaveC, prevCrop),
    isBaseline: false,
  }));
  evaluated.push({
    seq: baselineSeq,
    ev: evaluateLocalSequence(baselineSeq, ec.ecDsM, memory.hardpanDetected, baselineWater,
      whatIfWaterCutPercent, whatIfHeatwaveC, prevCrop),
    isBaseline: true,
  });

  // Non-financial criteria only: changing catalog prices cannot change
  // the ranking, because profit never enters it.
  const matrix = evaluated.map(({ ev }) => [
    ev.totalWaterSavedPercent,
    ev.soilHealthIndexScore, ev.avgFailureRiskPercent,
  ]);
  const scores = computeDynamicTopsis(matrix,
    [weights.water, weights.soil, weights.risk],
    [true, true, false]);
  const order = evaluated.map((_, i) => i).sort((a, b) => scores[b] - scores[a]);
  const ranks = new Map(order.map((idx, r) => [idx, r + 1]));
  const rotationIdx = evaluated.map((e, i) => (e.isBaseline ? -1 : i)).filter((i) => i >= 0);
  const balancedIdx = rotationIdx.reduce((best, i) => ((ranks.get(i) || 99) < (ranks.get(best) || 99) ? i : best), rotationIdx[0]);
  const waterIdx = rotationIdx.reduce((best, i) =>
    (evaluated[i].ev.totalWaterUseM3Ha < evaluated[best].ev.totalWaterUseM3Ha ? i : best), rotationIdx[0]);
  const baselineIdx = evaluated.length - 1;

  const assumptions = [
    {
      code: 'economics_unavailable_unverified',
      messageAr: 'الربح غير متاح وغير داخل في الترتيب: أسعار/تكاليف الكتالوج تقديرات غير موثقة بلا مصدر أو تاريخ؛ الترتيب بمياه/تربة/مخاطر فقط.',
      messageEn: 'Profit is unavailable and excluded from ranking: catalog prices/costs are unverified estimates with no source or date; ranking uses water/soil/risk only.',
    },
    {
      code: 'local_fallback',
      messageAr: 'محاكاة محلية تقريبية في المتصفح لعدم توفر محرك Python؛ ليست نتائج Python ولا نموذجًا معايرًا ميدانيًا.',
      messageEn: 'Approximate local browser simulation because the Python engine is unavailable; not Python output and not field-calibrated.',
    },
    {
      code: 'catalog_uncalibrated',
      messageAr: 'قيم الكتالوج (مياه/أسعار/تحمل) تقديرات غير موثقة؛ الأسمدة إرشادية وتحتاج تحليل تربة.',
      messageEn: 'Catalog values (water/prices/tolerance) are unverified estimates; fertilizer guidance is advisory and needs a soil analysis.',
    },
    ...(ec.isAssumption ? [{
      code: 'soil_ec_assumed',
      messageAr: `ملوحة التربة ${ec.ecDsM.toFixed(1)} dS/m مفترضة من فئة الخطر، ليست قياسًا.`,
      messageEn: `Soil EC ${ec.ecDsM.toFixed(1)} dS/m is assumed from the risk class, not measured.`,
    }] : []),
    ...(!sandy.known ? [{
      code: 'soil_texture_unknown',
      messageAr: 'قوام التربة غير معروف؛ قاعدة النيماتودا للتربة الرملية غير مفعلة.',
      messageEn: 'Soil texture unknown; sandy-soil nematode rule is inactive.',
    }] : []),
  ];

  const build = (
    id: RotationStrategy['id'],
    idx: number,
    titleAr: string,
    titleEn: string,
    subtitleAr: string,
    subtitleEn: string
  ): RotationStrategy => {
    const { seq, ev } = evaluated[idx];
    const verdictAr = 'الربح غير متاح (أسعار كتالوج غير موثقة بلا مصدر أو تاريخ) وغير داخل في الترتيب؛ '
      + `${ev.totalWaterSavedPercent > 0 ? `توفير مياه ${ev.totalWaterSavedPercent}%` : ev.totalWaterSavedPercent < 0 ? `مياه أعلى من خط الأساس ${Math.abs(ev.totalWaterSavedPercent)}%` : 'مياه مساوية لخط الأساس'} مقابل ذرة أحادية؛ `
      + `مخاطر فشل نموذجية ${ev.avgFailureRiskPercent}%. محاكاة محلية تقريبية.`;
    const verdictEn = 'Profit unavailable (unverified catalog prices, no source or date) and excluded from ranking; '
      + `${ev.totalWaterSavedPercent > 0 ? `${ev.totalWaterSavedPercent}% water saving` : ev.totalWaterSavedPercent < 0 ? `${Math.abs(ev.totalWaterSavedPercent)}% more water than baseline` : 'water equal to baseline'} vs maize monoculture; `
      + `model failure risk ${ev.avgFailureRiskPercent}%. Approximate local simulation.`;
    const strategy = {
      id,
      titleAr,
      titleEn,
      subtitleAr,
      subtitleEn,
      descriptionAr: verdictAr,
      descriptionEn: verdictEn,
      years: ev.years,
      seasons: ev.seasons,
      totalWaterUseM3Ha: ev.totalWaterUseM3Ha,
      totalWaterSavedPercent: ev.totalWaterSavedPercent,
      totalWaterSavedM3Feddan: ev.totalWaterSavedM3Feddan,
      totalNitrogenAddedKgHa: ev.totalNitrogenAddedKgHa,
      totalUreaBagsSavedPerFeddan: ev.totalUreaBagsSavedPerFeddan,
      // Urea price is unverified: bags only, no money figure.
      totalFertilizerSavingsEgp: null,
      avgFailureRiskPercent: ev.avgFailureRiskPercent,
      totalNetProfitUsdHa: ev.totalNetProfitUsdHa,
      soilHealthIndexScore: ev.soilHealthIndexScore,
      topsisCloseness: scores[idx],
      biodrillingRemediated: ev.biodrillingRemediated,
      evidenceSummaryAr: 'محاكاة محلية تقريبية في المتصفح (محرك Python غير متاح) بمدخلات كتالوج غير معايرة؛ ليست تحققًا ميدانيًا.',
      evidenceSummaryEn: 'Approximate local browser simulation (Python engine unavailable) from uncalibrated catalog inputs; not field validation.',
      risksAndGapsAr: [...generationWarnings, ...ev.warnings].map((w) => w.messageAr).join(' ')
        || 'لا تحذيرات جدوى؛ تبقى محاكاة محلية غير معايرة.',
      risksAndGapsEn: [...generationWarnings, ...ev.warnings].map((w) => w.messageEn).join(' ')
        || 'No feasibility warnings; still an uncalibrated local simulation.',
      simulationSource: LOCAL_FALLBACK_SOURCE,
      isSimulation: true,
      verdictAr,
      verdictEn,
      topsisRank: ranks.get(idx),
      alternativesEvaluated: evaluated.length,
      baselineLabelAr: 'ذرة أحادية مستمرة 6 مواسم (بديل المقارنة المعروض)',
      baselineLabelEn: 'Continuous maize monoculture, 6 seasons (displayed comparison)',
      warnings: [...generationWarnings, ...ev.warnings],
      assumptions,
      isLoss: null,
    } as RotationStrategyWithProvenance;
    void seq;
    return strategy;
  };

  const chain = (idx: number, ar: boolean) => evaluated[idx].seq.slice(0, 4)
    .map((c) => (ar ? c.nameAr : c.nameEn).split(' ')[0]).join(' ➔ ');

  return [
    build('balanced', balancedIdx,
      `الدورة الأعلى ترتيبًا بمعايير غير مالية — محاكاة محلية (${chain(balancedIdx, true)})`,
      `Top rotation by non-financial criteria — local simulation (${chain(balancedIdx, false)})`,
      'أعلى TOPSIS بمياه/تربة/مخاطر بين بدائل مولدة ومقيمة محليًا — الربح غير متاح وغير داخل في الترتيب',
      'Highest water/soil/risk TOPSIS among locally generated, evaluated alternatives — profit unavailable and excluded'),
    build('water_saving', waterIdx,
      `دورة أقل مياه بين البدائل — محاكاة محلية (${chain(waterIdx, true)})`,
      `Lowest-water rotation among alternatives — local simulation (${chain(waterIdx, false)})`,
      waterIdx === balancedIdx
        ? 'نفس الدورة الأعلى ترتيبًا بمعايير غير مالية؛ هي أيضًا الأقل مياه'
        : 'أقل استهلاك مياه بين البدائل المولدة محليًا',
      waterIdx === balancedIdx
        ? 'Same as the top non-financial rotation; also the lowest-water one'
        : 'Lowest water use among locally generated alternatives'),
    build('current', baselineIdx,
      'الزراعة الأحادية المستمرة (ذرة دون تعاقب) — محاكاة محلية',
      'Continuous maize monoculture — local simulation',
      'بديل المقارنة وخط أساس المياه',
      'Comparison alternative and water baseline'),
  ];
}
