# ==============================================================================
# BlinkFarms — Crop catalog (single source of truth, estimates only)
#
# Canonical source: blinkengine/fao_categorized_crops.json
# blinkui/src/lib/fao_categorized_crops.json is a generated copy that must stay
# byte-identical; edit only the canonical file and regenerate the copy.
#
# Every agronomic/economic value in the catalog is an editable, unverified
# estimate (provenance: source=unknown, quality=unverified_estimate,
# as_of=null, official=False). Nothing here is certified, official, or
# attributed to any ministry, research center, bulletin, or registry.
# ==============================================================================

import copy
import json
import os
from typing import Any, Dict, List, Optional

_JSON_PATH = os.path.join(os.path.dirname(__file__), "fao_categorized_crops.json")

with open(_JSON_PATH, "r", encoding="utf-8") as f:
    _RAW_DB = json.load(f)

CATALOG_METADATA: Dict[str, Any] = _RAW_DB.get("catalog_metadata", {})
CATEGORIES: List[Dict[str, Any]] = _RAW_DB.get("categories", [])
CATEGORIES_BY_ID: Dict[str, Dict[str, Any]] = {c["id"]: c for c in CATEGORIES}
ALL_CROPS_RAW: List[Dict[str, Any]] = _RAW_DB.get("crops", [])
CROPS_BY_ID: Dict[str, Dict[str, Any]] = _RAW_DB.get("crops_by_id", {})

# Only true synonyms alias to a catalog crop. durum_wheat / winter_wheat /
# spring_wheat / paddy_rice deliberately have NO alias: they have no catalog
# entry and must fail explicitly instead of silently taking wheat/rice.
CROP_ALIASES: Dict[str, str] = {
    "corn": "maize",
    "groundnut": "peanut",
    "faba": "faba_bean",
    "potatoes": "potato",
    "beet": "sugar_beet",
    "berseem": "clover_berseem",
    "berseem_clover": "clover_berseem",
    "lucerne": "alfalfa",
}


class UnknownCropError(KeyError):
    """Raised when a crop id has no catalog entry (never falls back)."""


def validate_catalog_consistency() -> None:
    """Reject internal contradictions instead of silently serving them."""
    ids = [c["id"] for c in ALL_CROPS_RAW]
    if len(ids) != len(set(ids)):
        raise ValueError("Catalog contains duplicate crop ids")
    if set(ids) != set(CROPS_BY_ID):
        raise ValueError("Catalog crops and crops_by_id disagree on crop ids")
    for crop in ALL_CROPS_RAW:
        if CROPS_BY_ID[crop["id"]] != crop:
            raise ValueError(f"Catalog crops/crops_by_id mismatch for {crop['id']}")
        prov = crop.get("provenance") or {}
        if prov.get("quality") != "unverified_estimate" or prov.get("as_of") is not None:
            raise ValueError(f"Crop {crop['id']} is missing estimate provenance")
        if "certified_variety_ar" in crop or "price_usd_ton" in crop:
            raise ValueError(f"Crop {crop['id']} carries a removed unverified field")
        # Agronomic plausibility gates (FAO-56 Table 12/22 ranges, widened):
        # a catalog edit outside these is a data error, not a new estimate.
        ranges = {"kc_ini": (0.1, 1.2), "kc_mid": (0.5, 1.4), "kc_end": (0.2, 1.2),
                  "water_need_mm": (200.0, 1600.0), "root_depth_m": (0.3, 3.0),
                  "depletion_p": (0.2, 0.7), "ky": (0.5, 1.5),
                  "salinity_threshold_dsm": (0.0, 12.0),
                  "salinity_slope_pct": (0.0, 25.0), "hi_base": (0.2, 0.85),
                  "wp_star": (10.0, 40.0)}
        for key, (lo, hi) in ranges.items():
            v = crop.get(key)
            if v is None or not (lo <= float(v) <= hi):
                raise ValueError(f"Crop {crop['id']} {key}={v} outside [{lo}, {hi}]")
        if len(crop["stage_days"]) != 4 or any(d <= 0 for d in crop["stage_days"]):
            raise ValueError(f"Crop {crop['id']} stage_days must be 4 positive lengths")
        if crop["potential_yield_ton_feddan"] <= 0 or crop["price_egp_ton"] <= 0:
            raise ValueError(f"Crop {crop['id']} yield/price estimates must be > 0")


validate_catalog_consistency()


def resolve_crop_id(crop_id: str) -> Optional[str]:
    if not isinstance(crop_id, str):
        return None
    cid = crop_id.strip().lower()
    if cid in CROPS_BY_ID:
        return cid
    return CROP_ALIASES.get(cid)


def get_crop(crop_id: str) -> Optional[Dict[str, Any]]:
    """Lookup by id or true-synonym alias. Unknown ids return None.

    Returns a deep copy so callers cannot mutate the shared catalog and
    create contradictions for other consumers.
    """
    resolved = resolve_crop_id(crop_id)
    if resolved is None:
        return None
    return copy.deepcopy(CROPS_BY_ID[resolved])


def get_crop_or_raise(crop_id: str) -> Dict[str, Any]:
    crop = get_crop(crop_id)
    if crop is None:
        raise UnknownCropError(
            f"Unknown crop id {crop_id!r}: no catalog entry and no synonym alias. "
            "Refusing to substitute another crop (e.g. wheat)."
        )
    return crop


def get_all_master_crops() -> Dict[str, Dict[str, Any]]:
    return copy.deepcopy(CROPS_BY_ID)


def get_master_crop_by_id(crop_id: str) -> Optional[Dict[str, Any]]:
    return get_crop(crop_id)


def get_agronomic_categories() -> List[Dict[str, Any]]:
    return copy.deepcopy(CATEGORIES)


def get_crops_by_category(category_id: str) -> List[Dict[str, Any]]:
    return [copy.deepcopy(c) for c in ALL_CROPS_RAW if c.get("category") == category_id]


def filter_crops(
    category: Optional[str] = None,
    season: Optional[str] = None,
    max_salinity_ec: Optional[float] = None,
    nematode_safe_only: bool = False,
    annual_only: bool = False,
) -> List[Dict[str, Any]]:
    """Filter by catalog estimates.

    Salinity gate: a crop passes when soil EC <= its (unverified) threshold
    estimate. Yield decline beyond the threshold is estimated separately by
    salinity_yield_factor() using the catalog slope — the same threshold and
    slope everywhere, no second salinity model in this layer.
    """
    results = []
    for c in ALL_CROPS_RAW:
        if category and c.get("category") != category:
            continue
        if season and c.get("season") != season and c.get("season") != "perennial":
            continue
        if max_salinity_ec is not None and c.get("salinity_threshold_dsm", 0.0) < max_salinity_ec:
            continue
        if nematode_safe_only and c.get("nematode_susceptibility") == "high":
            continue
        if annual_only and c.get("growth_habit") != "annual":
            continue
        results.append(copy.deepcopy(c))
    return results


def filter_crops_by_soil_and_climate(
    category: Optional[str] = None,
    season: Optional[str] = None,
    max_salinity_ec: Optional[float] = None,
    nematode_safe_only: bool = False,
    annual_only: bool = False,
) -> List[Dict[str, Any]]:
    return filter_crops(
        category=category,
        season=season,
        max_salinity_ec=max_salinity_ec,
        nematode_safe_only=nematode_safe_only,
        annual_only=annual_only,
    )


# ------------------------------------------------------------------------------
# Declared-assumption helpers (no invented facts)
# ------------------------------------------------------------------------------
def estimate_gdd(crop: Dict[str, Any], assumed_mean_temp_c: Optional[float] = None) -> Optional[float]:
    """GDD estimate only under a caller-declared mean-temperature assumption.

    gdd = sum(stage_days) * max(0, assumed_mean_temp_c - t_base).
    Without an explicit assumption this returns None — there is no stored
    GDD requirement and no days*constant shortcut.
    """
    if assumed_mean_temp_c is None:
        return None
    return float(sum(crop["stage_days"]) * max(0.0, assumed_mean_temp_c - crop["t_base"]))


def salinity_yield_factor(crop: Dict[str, Any], soil_ec_ds_m: float) -> float:
    """Maas-Hoffman style relative-yield estimate using threshold AND slope.

    factor = max(0, 1 - (slope_pct/100) * max(0, EC - threshold)).
    Both parameters are unverified catalog estimates.
    """
    if soil_ec_ds_m < 0:
        raise ValueError("soil_ec_ds_m must be >= 0")
    excess = max(0.0, soil_ec_ds_m - crop["salinity_threshold_dsm"])
    return float(max(0.0, 1.0 - (crop["salinity_slope_pct"] / 100.0) * excess))


def estimate_seasonal_etc_mm(
    crop: Dict[str, Any], et0_mm_day_by_stage: List[float]
) -> float:
    """Stage-Kc ETc estimate; Kc is used only here, with caller-supplied ET0.

    et0_mm_day_by_stage must have one mean ET0 (mm/day) per growth stage.
    This is not a daily water balance and is not used by the economic engine.
    """
    kc = [crop["kc_ini"], crop["kc_mid"], crop["kc_mid"], crop["kc_end"]]
    if len(et0_mm_day_by_stage) != len(crop["stage_days"]):
        raise ValueError("et0_mm_day_by_stage must have one value per growth stage")
    return float(
        sum(days * k * et0 for days, k, et0 in zip(crop["stage_days"], kc, et0_mm_day_by_stage))
    )


FEDDAN_TO_HA = 0.420083  # 1 feddan = 4200.83 m2

# Catalog money fields (unverified estimates, source=unknown, as_of=null).
# They exist in the raw catalog file only; no surface may present them or
# anything derived from them (revenue/cost/profit) as a number. Every
# outbound crop copy goes through strip_catalog_money().
CATALOG_MONEY_FIELDS = (
    "price_egp_ton", "baseline_cost_egp_feddan", "market_suitability",
    "market_suitability_quality",
    "avgCostPerHa", "avgRevenuePerHa", "avgCostEgpPerFeddan",
    "avgRevenueEgpPerFeddanAtPotentialYield", "avgCostRevenueQuality",
    "marketSuitabilityEstimate", "marketSuitabilityQuality",
)


def strip_catalog_money(crop):
    """Copy of a crop dict with every catalog money field removed."""
    out = {k: v for k, v in crop.items() if k not in CATALOG_MONEY_FIELDS}
    if isinstance(out.get("estimate_fields"), list):
        out["estimate_fields"] = [
            f for f in out["estimate_fields"] if f not in CATALOG_MONEY_FIELDS]
    out["economicsQuality"] = "unavailable_no_user_inputs"
    return out


def _build_legacy_compatible_crop(raw: Dict[str, Any]) -> Dict[str, Any]:
    """Compatibility view generated from the single catalog source.

    Unknowns stay unknown: tOpt/tMax/gdd/nDemand/marketLiquidity are
    None/'unknown' rather than fixed-offset or water-derived inventions.
    Consumers must handle the nulls instead of treating estimates as facts.
    """
    c = copy.deepcopy(raw)
    c["c3_c4pathway"] = (
        "C4"
        if raw["id"] in ["maize", "sorghum", "panicum", "silage_corn", "sudangrass", "sugarcane"]
        else "C3"
    )
    c["nameAr"] = raw["name_ar"]
    c["nameEn"] = raw["name_en"]
    c["family"] = raw["botanical_family"]
    c["isPerennial"] = raw["growth_habit"] in ["perennial_forage", "permanent_orchard"]
    c["growthHabit"] = raw["growth_habit"]
    c["nematodeSusceptibility"] = raw["nematode_susceptibility"]
    c["salinityToleranceDsM"] = raw["salinity_threshold_dsm"]
    c["salinitySlopePct"] = raw["salinity_slope_pct"]
    c["rootDepthMaxM"] = raw["root_depth_m"]
    c["waterRequirementMm"] = raw["water_need_mm"]
    c["nitrogenFixationKgHa"] = raw["n_fixation_kg_ha"]
    c["nFixationKgHa"] = raw["n_fixation_kg_ha"]
    # Nitrogen demand is NOT derived from water need; unknown until a sourced,
    # soil-test based recommendation exists.
    c["nDemandKgHa"] = None
    c["nDemandQuality"] = "unknown_not_derived_from_water"
    c["residueBiomassTonHa"] = raw["residue_ton_ha"]
    c["residueUsage"] = "catalog_estimate_only_not_used_by_economics_or_soil_health_in_this_layer"
    c["residueOrganicMatterScore"] = None
    # AquaCrop WP* (g/m2) and harvest index: previously unmapped, so the
    # rotation engine read missing keys and reported 0 t/ha yield/biomass
    # for every crop while economics reported a real yield.
    c["wpStar"] = raw["wp_star"]
    c["harvestIndexBase"] = raw["hi_base"]
    c["kcIni"] = raw["kc_ini"]
    c["kcMid"] = raw["kc_mid"]
    c["kcEnd"] = raw["kc_end"]
    c["kcUsage"] = "used_only_by_estimate_seasonal_etc_mm_with_caller_supplied_et0"
    c["ky"] = raw["ky"]
    c["depletionP"] = raw["depletion_p"]
    c["tBaseC"] = raw["t_base"]
    c["tBase"] = raw["t_base"]
    # No fixed-offset tOpt/tMax inventions.
    c["tOpt"] = None
    c["tMax"] = None
    c["tOptQuality"] = "unknown_not_derived_by_fixed_offset"
    c["tMaxQuality"] = "unknown_not_derived_by_fixed_offset"
    c["tMaxOptimalC"] = raw["t_max_optimal"]
    c["tCritFloweringC"] = raw["t_crit_flowering"]
    # GDD only via estimate_gdd() with a declared mean-temperature assumption.
    c["gddRequired"] = None
    c["gddMaturity"] = None
    c["gddQuality"] = "unknown_without_declared_mean_temperature_assumption"
    c["waterloggingTolerance"] = "unknown"
    # No revenue/cost/profit fields are derived from catalog prices (r11):
    # economics exists only from user-entered price/cost/yield.
    c["marketLiquidity"] = "unknown"
    c["egyptianProfile"] = {
        "cropId": raw["id"],
        "catalogCropId": raw["id"],
        "provenance": copy.deepcopy(raw["provenance"]),
        "traditionalUnitAr": "طن",
        "traditionalUnitEn": "Metric Ton",
        "unitWeightKg": 1000.0,
        "expectedYieldPerFeddan": {
            # Declared scenario range around the unverified potential-yield
            # estimate, not a measured min/max.
            "min": float(round(raw["potential_yield_ton_feddan"] * 0.8, 2)),
            "max": float(round(raw["potential_yield_ton_feddan"] * 1.2, 2)),
            "average": float(raw["potential_yield_ton_feddan"]),
            "rangeBasis": "declared_scenario_80_to_120_percent_of_unverified_potential_yield_estimate",
            "traditionalUnitAr": "طن/فدان",
            "traditionalUnitEn": "Ton/Feddan",
            "metricTonsAverage": float(raw["potential_yield_ton_feddan"]),
        },
        # Names only: no registration codes, no certification, no regions.
        "exampleVarietyNamesAr": raw["example_variety_names_ar"],
        "exampleVarietyNamesStatus": "unverified_names_only_not_certified",
        "certifiedCultivars": [],
    }
    return c


ROTATION_CROPS_48: Dict[str, Dict[str, Any]] = {
    c_id: _build_legacy_compatible_crop(c_data)
    for c_id, c_data in CROPS_BY_ID.items()
}
# No durum_wheat/wheat_giza171 aliases: unknown ids must fail explicitly.
