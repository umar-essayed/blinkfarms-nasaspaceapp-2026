// ==============================================================================
// BlinkFarms — Crop catalog compatibility layer (single source, estimates only)
//
// Canonical source: blinkengine/fao_categorized_crops.json. The JSON imported
// here (./fao_categorized_crops.json) is a generated copy that must stay
// byte-identical to it; edit only the canonical file and regenerate the copy.
//
// Every value is an editable, unverified estimate (source: 'unknown',
// quality: 'unverified_estimate', as_of: null, official: false). Nothing is
// certified/official or attributed to any ministry/bulletin/registry.
// Unknowns stay unknown: gdd/tOpt/tMax/nDemand are null, marketLiquidity is
// 'unknown', and unknown crop ids (incl. durum_wheat) do not take wheat.
// ==============================================================================

import { Crop, AgronomicCategory, AgronomicCategoryId, EgyptianCropProfile } from './types';
import {
  EGYPTIAN_CROP_PROFILES,
  EgyptianProfileWithProvenance,
} from './egyptianCropProfiles';
import rawData from './fao_categorized_crops.json';

export interface EstimateProvenance {
  source: 'unknown';
  quality: 'unverified_estimate';
  as_of: null;
  editable: true;
  official: false;
  region: 'unknown';
  irrigation_system: 'unknown';
  notes_ar: string;
  notes_en: string;
}

export interface RawCropData {
  id: string;
  name_ar: string;
  name_en: string;
  category: AgronomicCategoryId;
  botanical_family: string;
  growth_habit: 'annual' | 'perennial_forage' | 'permanent_orchard';
  season: 'winter' | 'summer' | 'perennial';
  example_variety_names_ar: string;
  example_variety_names_status: 'unverified_names_only_not_certified';
  kc_ini: number;
  kc_mid: number;
  kc_end: number;
  stage_days: [number, number, number, number];
  water_need_mm: number;
  root_depth_m: number;
  depletion_p: number;
  ky: number;
  wp_star: number;
  hi_base: number;
  t_base: number;
  t_max_optimal: number;
  t_crit_flowering: number;
  salinity_threshold_dsm: number;
  salinity_slope_pct: number;
  n_fixation_kg_ha: number;
  nematode_susceptibility: 'low' | 'medium' | 'high';
  residue_ton_ha: number;
  potential_yield_ton_feddan: number;
  price_egp_ton: number;
  baseline_cost_egp_feddan: number;
  market_suitability: number;
  market_suitability_quality: 'unverified_subjective_estimate_not_market_data';
  estimate_fields: string[];
  provenance: EstimateProvenance;
}

/**
 * Catalog crop view. Fields that used to be invented by fixed offsets or
 * derived from water are explicitly null/'unknown'; consumers must handle
 * that instead of treating estimates as facts.
 */
export interface CatalogCrop
  extends Omit<
    Crop,
    | 'gddRequired'
    | 'gddMaturity'
    | 'tOpt'
    | 'tMax'
    | 'nDemandKgHa'
    | 'marketLiquidity'
    | 'residueOrganicMatterScore'
    | 'waterloggingTolerance'
    | 'egyptianProfile'
  > {
  gddRequired: null;
  gddMaturity: null;
  gddQuality: 'unknown_without_declared_mean_temperature_assumption';
  tOpt: null;
  tMax: null;
  tOptQuality: 'unknown_not_derived_by_fixed_offset';
  tMaxQuality: 'unknown_not_derived_by_fixed_offset';
  tMaxOptimalC: number;
  nDemandKgHa: null;
  nDemandQuality: 'unknown_not_derived_from_water';
  marketLiquidity: 'unknown';
  marketSuitabilityEstimate: number;
  marketSuitabilityQuality: 'unverified_subjective_estimate_not_market_data';
  residueOrganicMatterScore: null;
  residueUsage: 'catalog_estimate_only_not_used_by_economics_or_soil_health_in_this_layer';
  kcUsage: 'used_only_by_estimateSeasonalEtcMm_with_caller_supplied_et0';
  salinitySlopePct: number;
  stageDays: [number, number, number, number];
  waterloggingTolerance: 'unknown';
  avgCostEgpPerFeddan: number;
  avgRevenueEgpPerFeddanAtPotentialYield: number;
  avgCostRevenueQuality: 'unverified_estimate_usd_via_declared_fx_assumption';
  exampleVarietyNamesAr: string;
  exampleVarietyNamesStatus: 'unverified_names_only_not_certified';
  provenance: EstimateProvenance;
  egyptianProfile?: EgyptianProfileWithProvenance;
}

const catalog = rawData as unknown as {
  catalog_metadata: Record<string, unknown>;
  categories: AgronomicCategory[];
  crops: RawCropData[];
  crops_by_id: Record<string, RawCropData>;
};

export const CATALOG_METADATA = catalog.catalog_metadata;
export const AGRONOMIC_CATEGORIES: AgronomicCategory[] = catalog.categories;
export const AGRONOMIC_CATEGORIES_BY_ID: Record<string, AgronomicCategory> =
  Object.fromEntries(AGRONOMIC_CATEGORIES.map((cat) => [cat.id, cat]));

// Reject internal contradictions instead of silently serving them.
(function validateCatalogConsistency() {
  const ids = catalog.crops.map((c) => c.id);
  if (new Set(ids).size !== ids.length) throw new Error('Catalog contains duplicate crop ids');
  for (const crop of catalog.crops) {
    const byId = catalog.crops_by_id[crop.id];
    if (!byId || JSON.stringify(byId) !== JSON.stringify(crop)) {
      throw new Error(`Catalog crops/crops_by_id mismatch for ${crop.id}`);
    }
    if (crop.provenance?.quality !== 'unverified_estimate' || crop.provenance?.as_of !== null) {
      throw new Error(`Crop ${crop.id} is missing estimate provenance`);
    }
  }
  if (Object.keys(catalog.crops_by_id).length !== ids.length) {
    throw new Error('Catalog crops and crops_by_id disagree on crop ids');
  }
})();

const familyNameMap: Record<string, { ar: string; en: string }> = {
  poaceae: { ar: 'نجيليات (حبوب وأعلاف)', en: 'Poaceae (Grasses & Grains)' },
  fabaceae: { ar: 'بقوليات (تثبيت نيتروجين)', en: 'Fabaceae (Legumes)' },
  solanaceae: { ar: 'باذنجانيات', en: 'Solanaceae (Nightshades)' },
  cucurbitaceae: { ar: 'قرعيات', en: 'Cucurbitaceae (Gourds & Melons)' },
  brassicaceae: { ar: 'صليبيات', en: 'Brassicaceae (Mustards & Crucifers)' },
  alliaceae: { ar: 'ثوميات وبصليات', en: 'Alliaceae (Alliums)' },
  chenopodiaceae: { ar: 'رمرامية (بنجريات)', en: 'Chenopodiaceae' },
  convolvulaceae: { ar: 'محموديات (بطاطا)', en: 'Convolvulaceae' },
  pedaliaceae: { ar: 'سمسميات', en: 'Pedaliaceae (Sesame)' },
  malvaceae: { ar: 'خبازيات (ألياف)', en: 'Malvaceae (Mallows & Cotton)' },
  linaceae: { ar: 'كتانيات', en: 'Linaceae (Flax)' },
  rutaceae: { ar: 'سذابية (موالح)', en: 'Rutaceae (Citrus)' },
  oleaceae: { ar: 'زيتونية', en: 'Oleaceae (Olives)' },
  arecaceae: { ar: 'نخيلية', en: 'Arecaceae (Palms)' },
  vitaceae: { ar: 'كرمية (عنب)', en: 'Vitaceae (Grapes)' },
  anacardiaceae: { ar: 'بطمية (مانجو)', en: 'Anacardiaceae (Mangoes)' },
  lythraceae: { ar: 'خثرية (رمان)', en: 'Lythraceae (Pomegranate)' },
  musaceae: { ar: 'موزية', en: 'Musaceae (Bananas)' },
  amaranthaceae: { ar: 'قطيفية (كينوا)', en: 'Amaranthaceae' },
  asteraceae: { ar: 'نجمية (مركبة)', en: 'Asteraceae (Composites)' },
  lamiaceae: { ar: 'شفوية (نعناعيات)', en: 'Lamiaceae (Mints)' },
};

// Declared editable FX assumption for legacy USD/ha fields only.
export const LEGACY_EGP_PER_USD_ASSUMPTION = 48.0;
export const FEDDAN_TO_HA = 0.42;

/**
 * Attach supplementary notes only on exact catalog-id match, with economics,
 * expected yield and cultivar salinity re-derived from the catalog so the
 * notes can never contradict the single source.
 */
function syncedProfile(raw: RawCropData): EgyptianProfileWithProvenance | undefined {
  const profile = EGYPTIAN_CROP_PROFILES[raw.id];
  if (!profile || profile.catalogCropId !== raw.id) return undefined;
  const avgUnits = (raw.potential_yield_ton_feddan * 1000) / profile.unitWeightKg;
  const gross = raw.potential_yield_ton_feddan * raw.price_egp_ton;
  return {
    ...profile,
    expectedYieldPerFeddan: {
      ...profile.expectedYieldPerFeddan,
      // Declared scenario range, not a measured min/max.
      min: Math.round(avgUnits * 0.8 * 100) / 100,
      max: Math.round(avgUnits * 1.2 * 100) / 100,
      average: Math.round(avgUnits * 100) / 100,
      metricTonsAverage: raw.potential_yield_ton_feddan,
    },
    economicsEgp: {
      productionCostPerFeddan: raw.baseline_cost_egp_feddan,
      marketPricePerUnit: Math.round(((raw.price_egp_ton * profile.unitWeightKg) / 1000) * 100) / 100,
      grossRevenuePerFeddan: Math.round(gross * 100) / 100,
      netProfitPerFeddan: Math.round((gross - raw.baseline_cost_egp_feddan) * 100) / 100,
    } satisfies EgyptianCropProfile['economicsEgp'],
    certifiedCultivars: profile.certifiedCultivars.map((c) => ({
      ...c,
      registrationCode: 'unknown' as const,
      certificationStatus: 'unverified' as const,
      suitableRegions: [],
      salinityToleranceDsM: raw.salinity_threshold_dsm,
    })),
  };
}

export const CROP_DATABASE: Record<string, CatalogCrop> = {};

for (const raw of catalog.crops) {
  const famInfo = familyNameMap[raw.botanical_family] || {
    ar: raw.botanical_family,
    en: raw.botanical_family,
  };
  CROP_DATABASE[raw.id] = {
    id: raw.id,
    nameAr: raw.name_ar,
    nameEn: raw.name_en,
    family: raw.botanical_family,
    familyNameAr: famInfo.ar,
    familyNameEn: famInfo.en,
    season: raw.season,
    category: raw.category,
    growthHabit: raw.growth_habit,
    isPerennial: raw.growth_habit !== 'annual',
    c3_c4pathway: ['maize', 'sorghum', 'panicum', 'silage_corn', 'sudangrass', 'sugarcane'].includes(raw.id)
      ? 'C4'
      : 'C3',
    wpNormalizedGm2: raw.wp_star,
    harvestIndexBase: raw.hi_base,
    tBaseC: raw.t_base,
    tCritFloweringC: raw.t_crit_flowering,
    gddRequired: null,
    gddMaturity: null,
    gddQuality: 'unknown_without_declared_mean_temperature_assumption',
    nFixationKgHa: raw.n_fixation_kg_ha,
    nDemandKgHa: null,
    nDemandQuality: 'unknown_not_derived_from_water',
    residueOrganicMatterScore: null,
    residueUsage: 'catalog_estimate_only_not_used_by_economics_or_soil_health_in_this_layer',
    kcIni: raw.kc_ini,
    kcMid: raw.kc_mid,
    kcEnd: raw.kc_end,
    kcUsage: 'used_only_by_estimateSeasonalEtcMm_with_caller_supplied_et0',
    ky: raw.ky,
    depletionP: raw.depletion_p,
    rootDepthMaxM: raw.root_depth_m,
    tBase: raw.t_base,
    tOpt: null,
    tMax: null,
    tOptQuality: 'unknown_not_derived_by_fixed_offset',
    tMaxQuality: 'unknown_not_derived_by_fixed_offset',
    tMaxOptimalC: raw.t_max_optimal,
    stageDays: raw.stage_days,
    waterRequirementMm: raw.water_need_mm,
    salinityToleranceDsM: raw.salinity_threshold_dsm,
    salinitySlopePct: raw.salinity_slope_pct,
    nitrogenFixationKgHa: raw.n_fixation_kg_ha,
    residueBiomassTonHa: raw.residue_ton_ha,
    waterloggingTolerance: 'unknown',
    nematodeSusceptibility: raw.nematode_susceptibility,
    avgCostEgpPerFeddan: raw.baseline_cost_egp_feddan,
    avgRevenueEgpPerFeddanAtPotentialYield: raw.potential_yield_ton_feddan * raw.price_egp_ton,
    avgCostPerHa: raw.baseline_cost_egp_feddan / FEDDAN_TO_HA / LEGACY_EGP_PER_USD_ASSUMPTION,
    avgRevenuePerHa:
      (raw.potential_yield_ton_feddan * raw.price_egp_ton) / FEDDAN_TO_HA / LEGACY_EGP_PER_USD_ASSUMPTION,
    avgCostRevenueQuality: 'unverified_estimate_usd_via_declared_fx_assumption',
    marketLiquidity: 'unknown',
    marketSuitabilityEstimate: raw.market_suitability,
    marketSuitabilityQuality: 'unverified_subjective_estimate_not_market_data',
    exampleVarietyNamesAr: raw.example_variety_names_ar,
    exampleVarietyNamesStatus: 'unverified_names_only_not_certified',
    provenance: raw.provenance,
    egyptianProfile: syncedProfile(raw),
  };
}

// Only true synonyms alias. durum_wheat/winter_wheat/spring_wheat/paddy_rice
// have no catalog entry and must fail explicitly instead of taking wheat/rice.
export const CROP_ALIASES: Record<string, string> = {
  corn: 'maize',
  groundnut: 'peanut',
  faba: 'faba_bean',
  potatoes: 'potato',
  beet: 'sugar_beet',
  berseem: 'clover_berseem',
  berseem_clover: 'clover_berseem',
  lucerne: 'alfalfa',
};
for (const [alias, target] of Object.entries(CROP_ALIASES)) {
  CROP_DATABASE[alias] = CROP_DATABASE[target];
}

/** Unique catalog crops only (aliases excluded). */
export const CROP_LIST: CatalogCrop[] = catalog.crops.map((c) => CROP_DATABASE[c.id]);

export function getCrop(id: string): CatalogCrop | undefined {
  if (typeof id !== 'string') return undefined;
  const cid = id.trim().toLowerCase();
  return CROP_DATABASE[cid];
}

export function getCropOrThrow(id: string): CatalogCrop {
  const crop = getCrop(id);
  if (!crop) {
    throw new Error(
      `Unknown crop id ${JSON.stringify(id)}: no catalog entry and no synonym alias. Refusing to substitute another crop (e.g. wheat).`
    );
  }
  return crop;
}

export function getCropsByCategory(categoryId: AgronomicCategoryId): CatalogCrop[] {
  return CROP_LIST.filter((c) => c.category === categoryId);
}

export function filterCrops(params: {
  category?: AgronomicCategoryId;
  season?: 'winter' | 'summer' | 'perennial';
  maxSalinityEc?: number;
  nematodeSafeOnly?: boolean;
}): CatalogCrop[] {
  return CROP_LIST.filter((c) => {
    if (params.category && c.category !== params.category) return false;
    if (params.season && c.season !== params.season && c.season !== 'perennial') return false;
    // Same salinity gate as Python: soil EC <= unverified threshold estimate.
    if (params.maxSalinityEc !== undefined && c.salinityToleranceDsM < params.maxSalinityEc) return false;
    if (params.nematodeSafeOnly && c.nematodeSusceptibility === 'high') return false;
    return true;
  });
}

/**
 * GDD estimate only under a caller-declared mean-temperature assumption:
 * sum(stageDays) * max(0, assumedMeanTempC - tBase). Otherwise null.
 */
export function estimateGdd(crop: CatalogCrop, assumedMeanTempC?: number | null): number | null {
  if (assumedMeanTempC === undefined || assumedMeanTempC === null) return null;
  const days = crop.stageDays.reduce((a, b) => a + b, 0);
  return days * Math.max(0, assumedMeanTempC - crop.tBase);
}

/** Maas-Hoffman style relative-yield estimate using threshold AND slope. */
export function salinityYieldFactor(crop: CatalogCrop, soilEcDsM: number): number {
  if (soilEcDsM < 0) throw new Error('soilEcDsM must be >= 0');
  const excess = Math.max(0, soilEcDsM - crop.salinityToleranceDsM);
  return Math.max(0, 1 - (crop.salinitySlopePct / 100) * excess);
}

/**
 * Stage-Kc ETc estimate; Kc is used only here, with caller-supplied stage ET0
 * (mm/day, one per growth stage). Not a daily water balance.
 */
export function estimateSeasonalEtcMm(crop: CatalogCrop, et0MmDayByStage: number[]): number {
  const kc = [crop.kcIni, crop.kcMid, crop.kcMid, crop.kcEnd];
  if (et0MmDayByStage.length !== crop.stageDays.length) {
    throw new Error('et0MmDayByStage must have one value per growth stage');
  }
  return crop.stageDays.reduce((sum, days, i) => sum + days * kc[i] * et0MmDayByStage[i], 0);
}
