# ==============================================================================
# BlinkFarms — Crop Rotation Planner (honest simulation, not field-validated)
#
# What this module actually does:
#   * Generates candidate 6-season (3-year) crop sequences with a deterministic
#     beam search over the local crop catalog, scored by the user's
#     NON-FINANCIAL priorities only (water / soil / risk).
#   * Catalog profit is an unverified estimate (source=unknown, as_of=null):
#     it never enters beam scoring or TOPSIS ranking and is reported as
#     unavailable, with its declared assumptions, never as a number.
#   * Ranks the evaluated candidates with TOPSIS. TOPSIS here only ranks the
#     alternatives that were generated and evaluated; it does NOT prove a
#     Pareto front or a global optimum, and no such claim is made.
#
# What it does NOT do:
#   * It does not run FAO AquaCrop / DSSAT, does not ingest satellite data,
#     and is not calibrated against field trials. Catalog prices, yields,
#     tolerances and durations are uncalibrated estimates (see assumptions
#     returned with every simulation).
#   * Invented money bonuses (biodrilling EGP, salinity-remediation EGP) were
#     removed. Deep roots / salinity headroom now contribute only labelled
#     dimensionless score points inside the soil component.
# ==============================================================================

import math
import time
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from models import (
    calc_dual_soil_erosion_index,
    calc_harvest_index_heat_adjusted,
    calc_stewart_yield,
    solve_dynamic_topsis,
)
from economic_engine import (
    DEFAULT_ECONOMIC_ASSUMPTIONS,
    EXCLUDED_COSTS,
    calc_single_crop_economics,
    convert_n_kg_ha_to_urea_bags_feddan,
)
from master_crop_database import (
    ROTATION_CROPS_48,
    CATEGORIES,
    CATEGORIES_BY_ID,
    get_crop,
    get_crops_by_category,
    filter_crops,
)

ROTATION_CROPS: Dict[str, Dict[str, Any]] = ROTATION_CROPS_48

# ------------------------------------------------------------------------------
# Declared modelling assumptions (surfaced to the user, never hidden constants)
# ------------------------------------------------------------------------------
SEASON_SLOT_DAYS = {"winter": 182, "summer": 183}  # half-year planning slots
N_CREDIT_FRACTION = 0.5        # share of legume N fixation assumed available to
                               # the next crop (uncalibrated; the old 0.75
                               # ignored harvest/leaching/volatilisation losses)
SALINITY_GATE_MARGIN_DSM = 0.3  # generation rejects crops whose catalog
                                # tolerance is more than this below soil EC
ASSUMED_MEAN_TEMP_C = {"winter": 18.0, "summer": 33.0}  # only when the caller
                                # provides no seasonal mean temperature
WATER_REFERENCE_MM = 1300.0            # normalisation scale for beam scoring
FEDDAN_TO_HA = 0.420083  # 1 feddan = 4200.83 m2

# Requested-priority defaults. The profit share is recorded as requested but
# is ALWAYS excluded from ranking (unverified catalog prices); the remaining
# weights are renormalised. See normalize_priorities.
DEFAULT_PRIORITIES = {
    "profit": 0.25,
    "water": 0.35,
    "soil": 0.25,
    "risk": 0.15,
}

PROFIT_EXCLUSION_REASON = (
    "catalog_profit_unverified_estimate_source_unknown_as_of_null_"
    "excluded_from_generation_and_ranking"
)


def economics_unavailable() -> Dict[str, Any]:
    """Profit is unavailable, not estimated: no sourced, dated prices exist.

    The declared (unverified) assumptions are surfaced so the user can see
    exactly what would have to be verified before any profit figure could
    be shown or ranked on. No numeric profit/revenue/cost is included.
    """
    return {
        "status": "unavailable_unverified",
        "quality": "unverified_estimate",
        "source": "unknown",
        "as_of": None,
        "official": False,
        "profitIncludedInRanking": False,
        "assumptions": {
            name: dict(spec) for name, spec in DEFAULT_ECONOMIC_ASSUMPTIONS.items()
        },
        "excludedCosts": list(EXCLUDED_COSTS),
        "messageAr": "الربح غير متاح: أسعار وتكاليف الكتالوج تقديرات غير موثقة بلا مصدر أو تاريخ، فلا تُعرض كرقم ولا تدخل ترتيب الدورة.",
        "messageEn": "Profit unavailable: catalog prices/costs are unverified estimates with no source or date, so no profit figure is shown and none enters the rotation ranking.",
    }


def _effective_ranking_weights(requested: Dict[str, float]) -> Dict[str, float]:
    """Ranking weights with profit forced to 0 and the rest renormalised.

    A profit-only request cannot rank on unverified money, so it falls back
    to the declared non-financial defaults (renormalised) — disclosed via
    normalize_priorities' source/reason, never silently honoured.
    """
    non_profit = {k: max(0.0, float(requested.get(k, 0.0)))
                  for k in ("water", "soil", "risk")}
    total = sum(non_profit.values())
    if total <= 0:
        non_profit = {k: DEFAULT_PRIORITIES[k] for k in non_profit}
        total = sum(non_profit.values())
    return {"profit": 0.0,
            **{k: v / total for k, v in non_profit.items()}}

# Every common key spelling callers use for the four priorities. Previously
# only profitWeight/waterWeight/soilHealthWeight/climateRiskWeight were read,
# so {"profit": .., "water": .., "soil": .., "risk": ..} silently fell back
# to defaults and user priorities did not affect selection at all.
_PRIORITY_ALIASES: Dict[str, Tuple[str, ...]] = {
    "profit": (
        "profitWeight", "profit", "profit_weight", "profitweight",
        "economicWeight", "economics", "economic", "margin", "revenue",
        "income", "money", "الربح", "ربح", "العائد", "عائد",
    ),
    "water": (
        "waterWeight", "water", "water_weight", "waterweight",
        "waterSaving", "water_saving", "waterSavingWeight", "irrigation",
        "المياه", "مياه", "توفير المياه", "الري",
    ),
    "soil": (
        "soilHealthWeight", "soil", "soilHealth", "soil_health",
        "soil_health_weight", "soilweight", "fertility", "soilFertility",
        "التربة", "تربة", "صحة التربة", "الخصوبة",
    ),
    "risk": (
        "climateRiskWeight", "risk", "climateRisk", "climate_risk",
        "riskWeight", "risk_weight", "climate", "resilience",
        "climateWeight", "المخاطر", "مخاطر", "المناخ", "الصمود",
    ),
}


def normalize_priorities(priorities: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Normalise user priorities from any common key spelling.

    Returns {"weights": effective ranking weights (profit always 0, the
             non-financial weights renormalised to sum to 1),
             "requested_weights": what the user/defaults asked for,
             "profit_excluded": True, "profit_exclusion_reason": str,
             "keys_used": {criterion: original key}, "source": str}.
    Catalog profit is unverified (source=unknown, as_of=null), so a profit
    priority is recorded but never honoured in generation or ranking.
    Values may be fractions (0.35) or percents (35); negatives, NaN and
    non-numeric values are ignored. If nothing usable is supplied the
    declared defaults are used and source says so.
    """
    raw: Dict[str, float] = {}
    keys_used: Dict[str, str] = {}
    if isinstance(priorities, dict):
        lowered = {str(k).strip().lower(): (k, v) for k, v in priorities.items()}
        for criterion, aliases in _PRIORITY_ALIASES.items():
            for alias in aliases:
                hit = lowered.get(alias.strip().lower())
                if hit is None:
                    continue
                original_key, value = hit
                try:
                    number = float(value)
                except (TypeError, ValueError):
                    continue
                if not math.isfinite(number) or number < 0:
                    continue
                raw[criterion] = number
                keys_used[criterion] = str(original_key)
                break

    if not raw or sum(raw.values()) <= 0:
        requested = dict(DEFAULT_PRIORITIES)
        return {
            "weights": _effective_ranking_weights(requested),
            "requested_weights": requested,
            "profit_excluded": True,
            "profit_exclusion_reason": PROFIT_EXCLUSION_REASON,
            "keys_used": {},
            "source": "defaults_no_usable_priorities_provided",
        }

    # Criteria the user did not mention get 0, not a silent default. Profit
    # is the one exception to honouring the request: it is unverified, so
    # even profit=1 ranks on the declared non-financial defaults instead.
    total = sum(raw.values())
    requested = {criterion: raw.get(criterion, 0.0) / total
                 for criterion in DEFAULT_PRIORITIES}
    source = "user"
    if requested["water"] + requested["soil"] + requested["risk"] <= 0:
        source = "user_profit_only_unverified_fell_back_to_non_financial_defaults"
    return {
        "weights": _effective_ranking_weights(requested),
        "requested_weights": requested,
        "profit_excluded": True,
        "profit_exclusion_reason": PROFIT_EXCLUSION_REASON,
        "keys_used": keys_used,
        "source": source,
    }


# ------------------------------------------------------------------------------
# Single source of truth for soil EC / sandy soil / area
# (selection and evaluation MUST read the same EC; previously beam search
#  read ecSalinityDsM defaulting to 1.8 while evaluation converted the risk
#  level to 4.2/6.8, so severe-salinity fields got garlic/tomato picks.)
# ------------------------------------------------------------------------------
_EC_KEYS = (
    "ecSalinityDsM", "ec_salinity_dsm", "soilEcDsM", "soil_ec_dsm",
    "ecDsM", "ec_dsm", "current_ec_dsm", "currentEcDsM", "salinityEcDsM",
    "soilEC", "ec_e", "ece", "ec",
)
_SALINITY_LEVEL_EC = {"normal": 1.8, "moderate": 4.2, "severe": 6.8}


def resolve_soil_ec(field_memory: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Resolve soil EC_e (dS/m) once, with provenance.

    Explicit numeric EC wins. Otherwise the salinity risk *class* is mapped
    to a declared assumed value and labelled as an assumption, never as a
    measurement.
    """
    mem = field_memory or {}
    for key in _EC_KEYS:
        if key in mem and mem[key] is not None:
            try:
                value = float(mem[key])
            except (TypeError, ValueError):
                continue
            if math.isfinite(value) and 0.0 <= value <= 40.0:
                return {"ec_ds_m": value, "source": "provided",
                        "provided_key": key, "is_assumption": False}
    level = str(mem.get("salinityRiskLevel") or mem.get("salinity_risk_level")
                or "normal").strip().lower()
    if level not in _SALINITY_LEVEL_EC:
        level = "normal"
    return {
        "ec_ds_m": _SALINITY_LEVEL_EC[level],
        "source": f"assumed_from_salinity_risk_level:{level}",
        "provided_key": None,
        "is_assumption": True,
    }


def resolve_sandy_soil(field_memory: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Sandy-soil flag from provided soil data only.

    Previously inferred from coordinates (lat<28 or lon<30.8), which labelled
    most of Egypt "sandy" and switched the nematode rule on/off by geography.
    Unknown soil => rule off + explicit warning, not a guess.
    """
    mem = field_memory or {}
    for key in ("sandPct", "sand_pct", "sandPercent", "sand_fraction"):
        if mem.get(key) is not None:
            try:
                value = float(mem[key])
            except (TypeError, ValueError):
                continue
            pct = value * 100.0 if value <= 1.0 else value
            return {"is_sandy": pct >= 50.0, "source": f"provided:{key}",
                    "known": True}
    soil_type = str(mem.get("soilType") or mem.get("soil_type") or "").lower()
    if soil_type:
        return {"is_sandy": "sand" in soil_type or "رمل" in soil_type,
                "source": "provided:soilType", "known": True}
    if isinstance(mem.get("isSandySoil"), bool):
        return {"is_sandy": mem["isSandySoil"], "source": "provided:isSandySoil",
                "known": True}
    return {"is_sandy": False, "source": "unknown_not_provided", "known": False}


def resolve_area_feddan(area_feddan: Optional[float]) -> Dict[str, Any]:
    try:
        value = float(area_feddan) if area_feddan is not None else None
    except (TypeError, ValueError):
        value = None
    if value is not None and math.isfinite(value) and value > 0:
        return {"area_feddan": value, "source": "provided", "is_assumption": False}
    return {"area_feddan": 15.0, "source": "assumed_default_15_feddan",
            "is_assumption": True}


# ------------------------------------------------------------------------------
# Crop duration / season-slot feasibility
# ------------------------------------------------------------------------------
def crop_duration_days(crop: Dict[str, Any]) -> Optional[float]:
    stage_days = crop.get("stage_days") or crop.get("stageDays")
    if isinstance(stage_days, (list, tuple)) and stage_days:
        try:
            return float(sum(float(d) for d in stage_days))
        except (TypeError, ValueError):
            pass
    for key in ("durationDays", "maturityDays", "cycleDays"):
        if crop.get(key) is not None:
            try:
                return float(crop[key])
            except (TypeError, ValueError):
                pass
    return None


def is_perennial(crop: Dict[str, Any]) -> bool:
    return bool(crop.get("isPerennial")
                or crop.get("season") == "perennial"
                or crop.get("growthHabit") in ("perennial_forage", "permanent_orchard")
                or crop.get("growth_habit") in ("perennial_forage", "permanent_orchard"))


def perennial_slots_needed(crop: Dict[str, Any]) -> int:
    """Half-year slots a perennial stand occupies (alfalfa 260d -> 2,
    sugarcane 365d -> 2). Annuals always occupy their single slot."""
    if not is_perennial(crop):
        return 1
    duration = crop_duration_days(crop)
    if not duration:
        return 1
    return max(1, math.ceil(duration / 183.0))


def check_sequence_feasibility(
    crop_list: List[Dict[str, Any]],
    soil_ec_ds_m: Optional[float] = None,
) -> List[Dict[str, str]]:
    """Explicit overlap / season / family / salinity warnings for a sequence.

    Generation rejects infeasible steps; evaluation of a user/current
    sequence still runs but must carry these warnings instead of silently
    pretending a 365-day crop fits a half-year slot.
    """
    warnings: List[Dict[str, str]] = []
    for idx, crop in enumerate(crop_list):
        season_type = "winter" if idx % 2 == 0 else "summer"
        slot = SEASON_SLOT_DAYS[season_type]
        duration = crop_duration_days(crop)
        name_ar = crop.get("nameAr") or crop.get("name_ar") or crop["id"]
        name_en = crop.get("nameEn") or crop.get("name_en") or crop["id"]
        if duration is not None and duration > slot and not is_perennial(crop):
            warnings.append({
                "code": "duration_exceeds_season_slot",
                "seasonIndex": idx + 1,
                "cropId": crop["id"],
                "messageAr": (f"{name_ar}: مدته في الكتالوج {duration:.0f} يومًا، "
                              f"أطول من خانة الموسم ({slot} يومًا)؛ سيتداخل مع الموسم التالي."),
                "messageEn": (f"{name_en}: catalog duration {duration:.0f}d exceeds the "
                              f"{season_type} slot ({slot}d); it overlaps the next season."),
            })
        is_stand_start = idx == 0 or crop_list[idx - 1]["id"] != crop["id"]
        if is_stand_start and is_perennial(crop) and perennial_slots_needed(crop) > 1:
            needed = perennial_slots_needed(crop)
            continued = 1
            for nxt in crop_list[idx + 1:]:
                if nxt["id"] == crop["id"]:
                    continued += 1
                else:
                    break
            if continued < needed and idx + continued < len(crop_list):
                warnings.append({
                    "code": "perennial_terminated_early",
                    "seasonIndex": idx + 1,
                    "cropId": crop["id"],
                    "messageAr": (f"{name_ar}: معمر مدته {duration:.0f} يومًا يحتاج إشغال "
                                  f"{needed} خانات موسمية، لكنه استُبدل بعد {continued}؛ "
                                  "تداخل/إنهاء مبكر غير مخطط."),
                    "messageEn": (f"{name_en}: perennial ({duration:.0f}d) needs {needed} "
                                  f"season slots but is replaced after {continued}; "
                                  "unplanned overlap/early termination."),
                })
        if not is_perennial(crop) and crop.get("season") not in (season_type, None):
            warnings.append({
                "code": "season_mismatch",
                "seasonIndex": idx + 1,
                "cropId": crop["id"],
                "messageAr": f"{name_ar}: محصول {crop.get('season')} موضوع في خانة {season_type}.",
                "messageEn": f"{name_en}: {crop.get('season')} crop placed in a {season_type} slot.",
            })
        if soil_ec_ds_m is not None:
            tolerance = float(crop.get("salinityToleranceDsM",
                                       crop.get("salinity_threshold_dsm", 99.0)))
            if soil_ec_ds_m > tolerance:
                warnings.append({
                    "code": "salinity_above_tolerance",
                    "seasonIndex": idx + 1,
                    "cropId": crop["id"],
                    "messageAr": (f"{name_ar}: ملوحة التربة {soil_ec_ds_m:.1f} dS/m أعلى من "
                                  f"تحمل الكتالوج {tolerance:.1f} dS/m؛ متوقع خصم إنتاجية."),
                    "messageEn": (f"{name_en}: soil EC {soil_ec_ds_m:.1f} dS/m exceeds catalog "
                                  f"tolerance {tolerance:.1f} dS/m; yield penalty expected."),
                })
        if idx > 0:
            prev = crop_list[idx - 1]
            if (crop.get("family") == prev.get("family")
                    and not (is_perennial(crop) and is_perennial(prev))):
                warnings.append({
                    "code": "same_family_consecutive",
                    "seasonIndex": idx + 1,
                    "cropId": crop["id"],
                    "messageAr": f"{name_ar}: نفس عائلة المحصول السابق ({crop.get('family')}) دون كسر دورة آفات.",
                    "messageEn": f"{name_en}: same family as previous crop ({crop.get('family')}); no pest-cycle break.",
                })
    # Year-level overlap: winter + summer durations must fit a calendar year.
    for year in range(len(crop_list) // 2):
        pair = crop_list[year * 2: year * 2 + 2]
        durations = [crop_duration_days(c) for c in pair]
        if (all(d is not None for d in durations) and sum(durations) > 365
                and not any(is_perennial(c) for c in pair)):
            warnings.append({
                "code": "year_duration_overlap",
                "seasonIndex": year * 2 + 1,
                "cropId": pair[0]["id"],
                "messageAr": (f"السنة {year + 1}: مجموع مدد المحصولين {sum(durations):.0f} يومًا "
                              "يتجاوز السنة (365)؛ يوجد تداخل زمني."),
                "messageEn": (f"Year {year + 1}: combined durations {sum(durations):.0f}d "
                              "exceed 365d; calendar overlap."),
            })
    return warnings


def salinity_yield_factor(crop: Dict[str, Any], soil_ec_ds_m: float) -> float:
    """Maas-Hoffman style factor using the catalog slope when available."""
    tolerance = float(crop.get("salinityToleranceDsM",
                               crop.get("salinity_threshold_dsm", 99.0)))
    excess = soil_ec_ds_m - tolerance
    if excess <= 0:
        return 1.0
    slope_pct = crop.get("salinity_slope_pct", crop.get("salinitySlopePct"))
    slope = float(slope_pct) / 100.0 if slope_pct is not None else 0.08
    return max(0.0, 1.0 - slope * excess)


def _mean_temps(field_memory: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    mem = field_memory or {}
    temps = dict(ASSUMED_MEAN_TEMP_C)
    provided = False
    for season, keys in (("winter", ("meanTempWinterC", "winterMeanTempC")),
                         ("summer", ("meanTempSummerC", "summerMeanTempC"))):
        for key in keys:
            if mem.get(key) is not None:
                try:
                    temps[season] = float(mem[key])
                    provided = True
                except (TypeError, ValueError):
                    pass
    return {"temps": temps,
            "source": "provided" if provided else "assumed_seasonal_means"}


def _temp_factor(crop: Dict[str, Any], mean_temp_c: float) -> float:
    if crop.get("c3_c4pathway") == "C4":
        return 1.0 if mean_temp_c >= 22.0 else max(0.0, 1.0 - (22.0 - mean_temp_c) * 0.05)
    # tOpt is unknown in the unified catalog (null); use the catalogued
    # maximum-optimal temperature when present, else no invented penalty.
    t_opt = crop.get("tMaxOptimalC") or crop.get("tOpt")
    if t_opt is None:
        return 1.0
    t_opt = float(t_opt)
    if mean_temp_c > t_opt + 4.0:
        return max(0.0, 1.0 - (mean_temp_c - (t_opt + 4.0)) * 0.04)
    return 1.0


# ------------------------------------------------------------------------------
# Agronomic transition rules (generation-time pruning)
# ------------------------------------------------------------------------------
def is_agronomically_valid_transition(
    crop: Dict[str, Any],
    prev_crop: Optional[Dict[str, Any]],
    season_type: str,
    soil_ec_e: float,
    is_sandy_soil: bool,
) -> bool:
    """Hard rules for generated sequences.

    1. Seasonality: annual crops must match the slot season.
    2. Duration: an annual crop must fit the half-year slot. Multi-season
       perennials (alfalfa 260d, sugarcane 365d) are allowed only with
       occupation locking in the beam search: choosing one commits the
       following slot(s) to the same stand, with water/profit prorated.
    3. Salinity gate: soil EC must not exceed catalog tolerance + margin.
    4. Family break: no consecutive same botanical family (perennial
       continuation excepted).
    5. Nematode break in known sandy soils: no consecutive high/medium
       susceptibility hosts. Susceptibility is a catalog class only — no
       species, population count or infestation history is known.
    """
    slot = SEASON_SLOT_DAYS[season_type]
    duration = crop_duration_days(crop)
    if duration is not None and duration > slot and not is_perennial(crop):
        return False
    if not is_perennial(crop) and crop.get("season") != season_type:
        return False
    tolerance = float(crop.get("salinityToleranceDsM",
                               crop.get("salinity_threshold_dsm", 99.0)))
    if soil_ec_e > tolerance + SALINITY_GATE_MARGIN_DSM:
        return False

    if prev_crop is not None:
        both_perennial = is_perennial(crop) and is_perennial(prev_crop)
        if crop["id"] == prev_crop["id"]:
            return both_perennial
        if crop.get("family") == prev_crop.get("family") and not both_perennial:
            return False
        if is_sandy_soil:
            prev_nem = prev_crop.get("nematodeSusceptibility", "low")
            curr_nem = crop.get("nematodeSusceptibility", "low")
            if prev_nem in ("high", "medium") and curr_nem == "high":
                return False
            if prev_nem == "high" and curr_nem in ("high", "medium"):
                return False
    return True


def _beam_step_components(
    crop: Dict[str, Any],
    season_type: str,
    soil_ec_ds_m: float,
    hardpan_detected: bool,
    is_sandy_soil: bool,
    prev_was_legume: bool,
    prev_n_fixation_kg_ha: float,
    what_if_water_cut_pct: float,
    what_if_heatwave_c: float,
    mean_temps: Dict[str, float],
) -> Dict[str, float]:
    """Dimensionless per-step components in roughly [-1, 1.25].

    No EGP bonuses: biodrilling/salinity contribute labelled score points
    inside the soil component only.
    """
    mean_temp = mean_temps[season_type] + what_if_heatwave_c
    duration = crop_duration_days(crop)
    slot = SEASON_SLOT_DAYS[season_type]
    prorate = (slot / duration) if (duration and duration > slot) else 1.0
    f_water = max(0.0, 1.0 - float(crop.get("ky", 1.0)) * (what_if_water_cut_pct / 100.0))
    f_temp = _temp_factor(crop, mean_temp)
    f_salinity = salinity_yield_factor(crop, soil_ec_ds_m)
    yield_ratio = min(1.0, f_water * f_temp * f_salinity * prorate)

    # No profit component: catalog prices/costs are unverified estimates
    # (source=unknown, as_of=null) and must not steer generation. The
    # legume N credit still counts agronomically via future_n_score_points.
    _ = (prev_was_legume, prev_n_fixation_kg_ha, yield_ratio)

    water_mm = float(crop.get("waterRequirementMm", crop.get("water_need_mm", 500.0))) * prorate
    water_component = 1.0 - min(water_mm, WATER_REFERENCE_MM) / WATER_REFERENCE_MM

    n_fix = float(crop.get("nitrogenFixationKgHa", crop.get("n_fixation_kg_ha", 0.0))) * prorate
    residue = float(crop.get("residueBiomassTonHa", crop.get("residue_ton_ha", 0.0)))
    root_m = float(crop.get("rootDepthMaxM", crop.get("root_depth_m", 0.0)))
    soil_component = (
        0.45 * min(n_fix, 150.0) / 150.0
        + 0.25 * min(residue, 5.0) / 5.0
        + 0.30 * min(root_m, 2.0) / 2.0
    )
    # Labelled score points (NOT money, NOT a measured remediation):
    biodrilling_score_points = 0.25 if (hardpan_detected and root_m >= 1.4) else 0.0
    tolerance = float(crop.get("salinityToleranceDsM",
                               crop.get("salinity_threshold_dsm", 0.0)))
    salinity_headroom_points = 0.15 * min(max(tolerance - soil_ec_ds_m, 0.0), 4.0) / 4.0 \
        if soil_ec_ds_m >= 3.0 else 0.0
    soil_component += biodrilling_score_points + salinity_headroom_points

    ky = float(crop.get("ky", 1.0))
    risk_component = 0.45 * min(ky, 1.3) / 1.3 * (0.2 + what_if_water_cut_pct / 100.0)
    risk_component += 0.35 * (1.0 - f_salinity)
    t_crit = float(crop.get("tCritFloweringC", crop.get("t_crit_flowering", 35.0)))
    risk_component += 0.20 * min(max(mean_temp - t_crit, 0.0), 8.0) / 8.0
    if is_sandy_soil:
        nem = crop.get("nematodeSusceptibility", "low")
        risk_component += {"high": 0.25, "medium": 0.12}.get(nem, 0.0)

    future_n_score_points = 0.20 * min(n_fix, 150.0) / 150.0 \
        if crop.get("family") == "fabaceae" else 0.0

    return {
        "water": water_component,
        "soil": soil_component,
        "risk": risk_component,
        "future_n_score_points": future_n_score_points,
        "biodrilling_score_points": biodrilling_score_points,
        "salinity_headroom_score_points": salinity_headroom_points,
    }


def _unique_crops() -> List[Dict[str, Any]]:
    """Catalog contains alias keys (durum_wheat -> wheat); iterate each crop once."""
    seen: Dict[str, Dict[str, Any]] = {}
    for crop in ROTATION_CROPS.values():
        seen.setdefault(crop["id"], crop)
    return list(seen.values())


def run_agronomic_beam_search(
    initial_memory: Dict[str, Any],
    what_if_water_cut_pct: float = 0.0,
    what_if_heatwave_c: float = 0.0,
    is_sandy_soil: bool = False,
    beam_width: int = 15,
    allowed_categories: Optional[List[str]] = None,
    priorities: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Beam search over legal 6-season sequences, scored by user priorities.

    Returns the surviving candidate paths (distinct crop sequences) so the
    caller can evaluate and TOPSIS-rank real alternatives, plus the
    balanced / water-saving picks for backward compatibility.
    """
    start_time = time.perf_counter()
    mem = initial_memory or {}
    weights = normalize_priorities(priorities)["weights"]
    ec_info = resolve_soil_ec(mem)
    soil_ec = ec_info["ec_ds_m"]
    hardpan_detected = bool(mem.get("hardpanDetected", False))
    mean_temps = _mean_temps(mem)["temps"]

    prev_crop_id = str(mem.get("previousCropId", "")).lower()
    prev_crop = ROTATION_CROPS.get(prev_crop_id)
    warnings: List[Dict[str, str]] = []
    if prev_crop is None:
        warnings.append({
            "code": "previous_crop_unknown",
            "messageAr": "المحصول السابق غير معروف؛ لم تُطبق قاعدة كسر العائلة على أول موسم ولم يُفترض رصيد نيتروجين.",
            "messageEn": "Previous crop unknown; family-break vs. first season and N credit were not assumed.",
        })

    initial_state = {
        "prevWasLegume": bool(prev_crop and prev_crop.get("family") == "fabaceae"),
        "prevNFixationKgHa": float(prev_crop.get("nitrogenFixationKgHa", 0.0)) if prev_crop else 0.0,
        "lockCropId": None,
        "lockRemaining": 0,
    }
    # Path entry: (score, crop_list, state)
    beam: List[Tuple[float, List[Dict[str, Any]], Dict[str, Any]]] = [(0.0, [], initial_state)]
    transitions_screened = 0

    for s_idx in range(6):
        season_type = "winter" if s_idx % 2 == 0 else "summer"
        candidates: List[Tuple[float, List[Dict[str, Any]], Dict[str, Any]]] = []
        for acc_score, path, state in beam:
            last_crop = path[-1] if path else prev_crop
            for crop in _unique_crops():
                if crop.get("growthHabit") == "permanent_orchard":
                    continue
                if state.get("lockRemaining", 0) > 0 and crop["id"] != state.get("lockCropId"):
                    continue  # perennial stand still occupies this slot
                if allowed_categories and crop.get("category") not in allowed_categories:
                    continue
                transitions_screened += 1
                if not is_agronomically_valid_transition(
                        crop, last_crop, season_type, soil_ec, is_sandy_soil):
                    continue
                comp = _beam_step_components(
                    crop, season_type, soil_ec, hardpan_detected, is_sandy_soil,
                    state["prevWasLegume"], state["prevNFixationKgHa"],
                    what_if_water_cut_pct, what_if_heatwave_c, mean_temps,
                )
                step_score = (
                    weights["water"] * comp["water"]
                    + weights["soil"] * comp["soil"]
                    - weights["risk"] * comp["risk"]
                    + weights["soil"] * comp["future_n_score_points"]
                )
                if state.get("lockRemaining", 0) > 0:
                    lock_remaining = state["lockRemaining"] - 1
                else:
                    lock_remaining = perennial_slots_needed(crop) - 1
                next_state = {
                    "prevWasLegume": crop.get("family") == "fabaceae",
                    "prevNFixationKgHa": float(crop.get("nitrogenFixationKgHa", 0.0)),
                    "lockCropId": crop["id"] if lock_remaining > 0 else None,
                    "lockRemaining": lock_remaining,
                }
                candidates.append((acc_score + step_score, path + [crop], next_state))
        # Deterministic ordering: score desc, then crop-id tuple asc.
        candidates.sort(key=lambda x: (-x[0], tuple(c["id"] for c in x[1])))
        # Keep path diversity: cap identical prefixes so alternatives differ.
        pruned: List[Tuple[float, List[Dict[str, Any]], Dict[str, Any]]] = []
        prefix_counts: Dict[Tuple[str, ...], int] = {}
        for entry in candidates:
            prefix = tuple(c["id"] for c in entry[1][:2])
            if prefix_counts.get(prefix, 0) >= max(2, beam_width // 3):
                continue
            prefix_counts[prefix] = prefix_counts.get(prefix, 0) + 1
            pruned.append(entry)
            if len(pruned) >= beam_width:
                break
        beam = pruned
        if not beam:
            break

    elapsed_ms = (time.perf_counter() - start_time) * 1000.0

    distinct: List[Dict[str, Any]] = []
    seen = set()
    for score, path, _state in beam:
        if len(path) != 6:
            continue
        key = tuple(c["id"] for c in path)
        if key in seen:
            continue
        seen.add(key)
        distinct.append({
            "crops": path,
            "crop_ids": list(key),
            "beam_score": float(round(score, 4)),
            "total_water_mm": float(sum(
                c["waterRequirementMm"] * (
                    SEASON_SLOT_DAYS["winter" if i % 2 == 0 else "summer"]
                    / crop_duration_days(c)
                    if crop_duration_days(c)
                    and crop_duration_days(c) > SEASON_SLOT_DAYS["winter" if i % 2 == 0 else "summer"]
                    else 1.0)
                for i, c in enumerate(path))),
        })

    balanced = None
    for cand in distinct:
        if any(c["family"] == "fabaceae" for c in cand["crops"]):
            balanced = cand["crops"]
            break
    if balanced is None and distinct:
        balanced = distinct[0]["crops"]
    water_saving = min(distinct, key=lambda c: c["total_water_mm"])["crops"] if distinct else None

    return {
        "execution_latency_ms": float(round(elapsed_ms, 2)),
        "transitions_screened": transitions_screened,
        "legal_paths_screened": transitions_screened,
        "beam_final_paths": len(distinct),
        "candidate_sequences": distinct,
        "balanced_sequence": balanced,
        "water_saving_sequence": water_saving,
        "weights_used": weights,
        "soil_ec": ec_info,
        "warnings": warnings,
        "optimization_method": (
            "Deterministic agronomic pruning + non-financial priority-weighted "
            "beam search (water/soil/risk; unverified catalog profit excluded); "
            "candidates are then fully evaluated and TOPSIS-ranked. "
            "Not a Pareto front and not a proven global optimum."
        ),
    }


# ------------------------------------------------------------------------------
# Fertilizer guidance: advisory only, tied to inputs that actually exist.
# No P/K dose is invented without a soil analysis; no N dose is invented
# without a user-supplied target. The legume N credit is an assumed fraction.
# ------------------------------------------------------------------------------
def build_fertilizer_guidance(
    crop: Dict[str, Any],
    nitrogen_credit_kg_ha: float,
    field_memory: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    mem = field_memory or {}
    soil_test = mem.get("soilTest") or mem.get("soil_test") or {}
    if not isinstance(soil_test, dict):
        soil_test = {}
    has_soil_test = any(soil_test.get(k) is not None
                        for k in ("nKgHa", "pMgKg", "kMgKg", "organicMatterPct"))
    irrigation_ec = mem.get("irrigationWaterEcDsM", mem.get("irrigation_water_ec_dsm"))
    target_n = mem.get("targetNitrogenKgHa", mem.get("target_nitrogen_kg_ha"))

    missing_ar: List[str] = []
    missing_en: List[str] = []
    if not has_soil_test:
        missing_ar.append("تحليل تربة (N/P/K ومادة عضوية وEC)")
        missing_en.append("soil analysis (N/P/K, organic matter, EC)")
    if irrigation_ec is None:
        missing_ar.append("ملوحة مياه الري")
        missing_en.append("irrigation water EC")
    if target_n is None:
        missing_ar.append("هدف إنتاجية/احتياج نيتروجين معتمد للمحصول")
        missing_en.append("target yield / approved crop N requirement")

    remaining_n = None
    if target_n is not None and soil_test.get("nKgHa") is not None:
        try:
            remaining_n = max(0.0, float(target_n) - float(soil_test["nKgHa"])
                              - nitrogen_credit_kg_ha)
        except (TypeError, ValueError):
            remaining_n = None

    urea_equiv = convert_n_kg_ha_to_urea_bags_feddan(nitrogen_credit_kg_ha)
    return {
        "advisoryOnly": True,
        "requiresSoilAnalysis": not has_soil_test,
        "basisInputs": {
            "nitrogenCreditFromPreviousLegumeKgHa": nitrogen_credit_kg_ha,
            "nitrogenCreditFractionAssumed": N_CREDIT_FRACTION,
            "soilTestProvided": has_soil_test,
            "irrigationWaterEcProvided": irrigation_ec is not None,
            "targetNitrogenProvided": target_n is not None,
        },
        "ureaBagsEquivalentOfCreditPerFeddan": urea_equiv,
        "remainingNitrogenKgHa": remaining_n,
        "phosphorusRecommendation": None,
        "potassiumRecommendation": None,
        "missingInputsAr": missing_ar,
        "missingInputsEn": missing_en,
        "noteAr": ("إرشاد أولي فقط وليس برنامج تسميد: لا جرعة فوسفور/بوتاسيوم دون تحليل تربة، "
                   "ولا جرعة نيتروجين نهائية دون هدف إنتاجية وتحليل. رصيد البقوليات تقدير "
                   f"بافتراض {int(N_CREDIT_FRACTION * 100)}% من التثبيت متاحًا للمحصول التالي."),
        "noteEn": ("Advisory only, not a fertilizer program: no P/K dose without a soil "
                   "analysis and no final N dose without a target yield and soil test. "
                   f"Legume credit assumes {int(N_CREDIT_FRACTION * 100)}% of fixation "
                   "is available to the next crop."),
    }


def _sanitized_crop(crop: Dict[str, Any]) -> Dict[str, Any]:
    """Crop copy for output: catalog cultivar names are NOT verified
    certifications, so fabricated registration codes are stripped and the
    entry is labelled unverified. Absence of a cultivar stays absence."""
    out = dict(crop)
    # Catalog money fields are unverified estimates; they never leave the
    # engine as numbers a UI could present as revenue/cost/profit.
    for money_key in ("avgCostPerHa", "avgRevenuePerHa", "avgCostEgpPerFeddan",
                      "avgRevenueEgpPerFeddanAtPotentialYield",
                      "price_egp_ton", "baseline_cost_egp_feddan"):
        out.pop(money_key, None)
    out["economicsQuality"] = "unverified_estimate_unavailable"
    profile = crop.get("egyptianProfile")
    if isinstance(profile, dict):
        clean = dict(profile)
        cultivars = []
        for cultivar in profile.get("certifiedCultivars", []) or []:
            if isinstance(cultivar, dict):
                entry = {k: v for k, v in cultivar.items()
                         if k not in ("registrationCode", "featuresAr", "featuresEn")}
                entry["verificationStatus"] = "unverified_catalog_entry"
                cultivars.append(entry)
        clean["certifiedCultivars"] = cultivars
        clean["verificationStatus"] = "unverified_catalog_entry"
        out["egyptianProfile"] = clean
    return out


# ------------------------------------------------------------------------------
# Single-season proxy simulation (declared assumptions; losses stay losses)
# ------------------------------------------------------------------------------
def simulate_single_season(
    crop: Dict[str, Any],
    season_idx: int,
    season_type: str,
    state: Dict[str, Any],
    baseline_seasonal_water_m3_ha: float,
    what_if_water_cut_pct: float,
    what_if_heatwave_c: float,
    field_memory: Optional[Dict[str, Any]] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    is_winter = season_type == "winter"
    year_num = (season_idx - 1) // 2 + 1
    mem = field_memory or {}
    mean_temp = _mean_temps(mem)["temps"][season_type] + what_if_heatwave_c
    soil_ec = float(state.get("ecSalinityDsM", resolve_soil_ec(mem)["ec_ds_m"]))

    prev_family = state.get("prevFamily", "")
    is_same_family = bool(prev_family) and crop.get("family") == prev_family \
        and not is_perennial(crop)
    pest_penalty = 0.82 if is_same_family else 1.0
    rotational_synergy = 1.08 if (
        state.get("prevWasLegume")
        and (crop.get("family") == "poaceae" or crop.get("c3_c4pathway") == "C4")
    ) else 1.0

    nitrogen_credit = 0
    if state.get("prevWasLegume") and state.get("prevNFixationKgHa", 0) > 0:
        nitrogen_credit = int(round(N_CREDIT_FRACTION * state["prevNFixationKgHa"]))
    urea_bags_saved = convert_n_kg_ha_to_urea_bags_feddan(nitrogen_credit)

    # Water: catalog seasonal need only. No daily balance, no Kc-stage
    # integration, no irrigation-efficiency or leaching fraction is modelled.
    # Multi-season perennials evaluated in a half-year slot are prorated by
    # slot/duration and flagged by the feasibility checker.
    duration = crop_duration_days(crop)
    slot = SEASON_SLOT_DAYS[season_type]
    prorate = (slot / duration) if (duration and duration > slot) else 1.0
    seasonal_water_need = int(round(float(crop["waterRequirementMm"]) * 10.0 * prorate))
    water_saved_pct = int(round(
        (baseline_seasonal_water_m3_ha - seasonal_water_need)
        / max(1.0, baseline_seasonal_water_m3_ha) * 100))
    water_saved_m3_feddan = (baseline_seasonal_water_m3_ha - seasonal_water_need) * FEDDAN_TO_HA

    effective_deficit = min(0.9, (what_if_water_cut_pct / 100.0)
                            * (1.2 if float(crop.get("depletionP", 0.5)) < 0.5 else 0.9))
    f_water = max(0.0, 1.0 - float(crop.get("ky", 1.0)) * effective_deficit)
    f_temp = _temp_factor(crop, mean_temp)
    f_salinity = salinity_yield_factor(crop, soil_ec)
    hardpan_severity = float(state.get("hardpanSeverity", 0.0))
    f_compaction = 0.88 if (hardpan_severity > 0.3
                            and float(crop.get("rootDepthMaxM", 0.0)) < 1.1) else 1.0

    hi_adj, _f_heat, _loss = calc_harvest_index_heat_adjusted(
        hi_base=float(crop["harvestIndexBase"]),
        t_max_flowering=mean_temp + 3.0,
        t_crit_flowering=float(crop.get("tCritFloweringC", 35.0)),
        f_water_stress_flowering=f_water,
    )
    # Yield/biomass are derived below from the SAME economics yield, so the
    # season never reports 0 t/ha here and a real yield in economics (the
    # old wpNormalizedGm2 key did not exist in the catalog mapping).

    sum_eta = seasonal_water_need / 10.0 * f_water
    sum_etc = seasonal_water_need / 10.0
    # Stewart second value is modelled yield-loss %, not a failure probability.
    _stewart_ratio, failure_risk = calc_stewart_yield(
        sum_eta, sum_etc, ky=float(crop.get("ky", 1.0)))
    # Stewart/FAO-33 modelled yield-loss %, NOT a failure probability.
    # The old 1.35x/1.4x multipliers renamed it "failure risk" with no
    # calibrated basis; pest/salinity effects already enter yield factors.
    failure_risk_pct = int(round(min(100.0, max(0.0, failure_risk))))

    soil_n_delta = int(round(float(crop.get("nitrogenFixationKgHa", 0)) * prorate))

    yield_efficiency = float(np.clip(
        f_water * f_temp * f_salinity * pest_penalty * rotational_synergy
        * prorate, 0.0, 1.0))
    econ_season = calc_single_crop_economics(
        crop_id=crop["id"],
        yield_ratio_ya_ym=yield_efficiency,
        area_feddan=1.0,
        urea_bags_saved_per_feddan=urea_bags_saved,
        # Signed: using MORE water than baseline is a pumping cost, not 0.
        water_saved_m3_per_feddan=water_saved_m3_feddan,
        baseline_cost_egp_feddan=float(crop["avgCostEgpPerFeddan"]) * prorate,
    )
    yield_actual_ton_ha = econ_season["actual_yield_ya_ton_ha"]
    biomass_ton_ha = (float(round(yield_actual_ton_ha / hi_adj, 2))
                      if hi_adj > 0 else None)
    # Profit is unavailable (unverified catalog prices): null, never a
    # number. Only the agronomic yield fields survive from the econ calc.
    net_income = None
    season_economics = {
        **economics_unavailable(),
        "actual_yield_ya_ton_ha": econ_season["actual_yield_ya_ton_ha"],
        "actual_yield_ya_ton_feddan": econ_season["actual_yield_ya_ton_feddan"],
        "yield_efficiency_ratio": econ_season["yield_efficiency_ratio"],
        "potential_yield_quality": econ_season["potential_yield_quality"],
    }

    # Hardpan proxy: slow, declared, uncalibrated severity drift. Root depth
    # alone does not prove remediation; no depth/density/penetration data.
    root_m = float(crop.get("rootDepthMaxM", 0.0))
    next_hardpan = hardpan_severity
    if hardpan_severity > 0:
        if root_m >= 1.6:
            next_hardpan = max(0.0, hardpan_severity - 0.15)
        elif root_m >= 1.4:
            next_hardpan = max(0.0, hardpan_severity - 0.08)
    biodrilling_occurred = bool(state.get("biodrillingRemediated", False)) or (
        hardpan_severity > 0.2 and next_hardpan <= 0.2)

    next_state = {
        "ecSalinityDsM": soil_ec,  # EC is not assumed to fall by itself
        "hardpanSeverity": float(round(next_hardpan, 3)),
        "prevFamily": crop.get("family", ""),
        "prevCropId": crop["id"],
        "prevWasLegume": crop.get("family") == "fabaceae",
        "prevNFixationKgHa": max(0, soil_n_delta),
        "biodrillingRemediated": biodrilling_occurred,
    }

    if nitrogen_credit > 0:
        reason_ar = (f"يستفيد من رصيد نيتروجين تقديري {nitrogen_credit} كجم/هكتار من البقوليات "
                     f"السابقة (بافتراض {int(N_CREDIT_FRACTION * 100)}% متاحًا)، يعادل "
                     f"{urea_bags_saved} شيكارة يوريا/فدان.")
        reason_en = (f"Uses an estimated {nitrogen_credit} kg/ha N credit from the previous "
                     f"legume ({int(N_CREDIT_FRACTION * 100)}% availability assumed), "
                     f"equivalent to {urea_bags_saved} urea bags/feddan.")
    elif root_m >= 1.4 and hardpan_severity > 0.2:
        reason_ar = (f"جذور عميقة في الكتالوج ({root_m}م) قد تساعد على اختراق الطبقة الصماء؛ "
                     "هذا مؤشر نموذجي غير مقاس ميدانيًا.")
        reason_en = (f"Deep catalog roots ({root_m}m) may help penetrate a hardpan; "
                     "this is an unmeasured model proxy.")
    elif f_salinity < 1.0:
        reason_ar = "ملوحة التربة أعلى من تحمل المحصول في الكتالوج؛ متوقع خصم إنتاجية."
        reason_en = "Soil EC exceeds catalog tolerance; a yield penalty is expected."
    elif is_same_family:
        reason_ar = "نفس عائلة المحصول السابق؛ خطر آفات أعلى وخصم إنتاجية في النموذج."
        reason_en = "Same family as the previous crop; higher pest risk in the model."
    else:
        reason_ar = "تعاقب يكسر عائلة المحصول السابق ضمن قيود الموسم والملوحة والمدة."
        reason_en = "Succession breaks the previous family within season, salinity and duration constraints."

    clean_crop = _sanitized_crop(crop)
    profile = clean_crop.get("egyptianProfile")
    cultivars = (profile or {}).get("certifiedCultivars") or []
    selected_cultivar = cultivars[0] if cultivars else None

    season = {
        "seasonIndex": season_idx,
        "seasonType": season_type,
        "seasonNameAr": f"عروة شتوية (سنة {year_num})" if is_winter else f"عروة صيفية (سنة {year_num})",
        "seasonNameEn": f"Winter Season (Year {year_num})" if is_winter else f"Summer Season (Year {year_num})",
        "yearNumber": year_num,
        "crop": clean_crop,
        "catalogDurationDays": duration,
        "seasonSlotDays": slot,
        "seasonalWaterNeedM3Ha": seasonal_water_need,
        "waterSavedVsBaselinePercent": water_saved_pct,
        "waterSavedVsBaselineM3Feddan": float(round(water_saved_m3_feddan, 1)),
        "soilNitrogenDeltaKgHa": soil_n_delta,
        "nitrogenCreditReceivedKgHa": nitrogen_credit,
        "ureaBagsSavedPerFeddan": urea_bags_saved,
        "yieldBiomassTonHa": biomass_ton_ha,
        "harvestIndexAdj": float(round(hi_adj, 3)),
        "yieldActualTonHa": yield_actual_ton_ha,
        "yieldEfficiencyRatio": float(round(yield_efficiency, 3)),
        "failureRiskPercent": failure_risk_pct,
        "modelledYieldLossPercent": failure_risk_pct,
        "failureRiskBasis": "stewart_fao33_modelled_yield_loss_not_failure_probability",
        "netIncomeUsdHa": net_income,
        "isLoss": None,
        "transitionReasonAr": reason_ar,
        "transitionReasonEn": reason_en,
        "selectedCultivar": selected_cultivar,
        "cultivarVerificationStatus": (
            "unverified_catalog_entry" if selected_cultivar else "no_cultivar_in_catalog"),
        "egyptianProfile": profile,
        "fertilizerGuidance": build_fertilizer_guidance(crop, nitrogen_credit, mem),
        "economics": season_economics,
    }
    return season, next_state


# ------------------------------------------------------------------------------
# 6-season sequence evaluation
# ------------------------------------------------------------------------------
def evaluate_6season_sequence(
    crop_list: List[Dict[str, Any]],
    initial_memory: Dict[str, Any],
    baseline_water_m3_ha: float,
    what_if_water_cut_pct: float,
    what_if_heatwave_c: float,
    is_monoculture: bool = False,
    area_feddan: Optional[float] = None,
    baseline_label_ar: str = "خط الأساس المعلن",
    baseline_label_en: str = "declared baseline",
) -> Dict[str, Any]:
    mem = initial_memory or {}
    ec_info = resolve_soil_ec(mem)
    area_info = resolve_area_feddan(
        area_feddan if area_feddan is not None else mem.get("areaFeddan"))
    area = area_info["area_feddan"]

    prev_crop = ROTATION_CROPS.get(str(mem.get("previousCropId", "")).lower())
    current_state = {
        "ecSalinityDsM": ec_info["ec_ds_m"],
        "hardpanSeverity": 0.85 if mem.get("hardpanDetected") else 0.0,
        "prevFamily": prev_crop.get("family", "") if prev_crop else "",
        "prevCropId": prev_crop["id"] if prev_crop else "",
        "prevWasLegume": bool(prev_crop and prev_crop.get("family") == "fabaceae"),
        "prevNFixationKgHa": float(prev_crop.get("nitrogenFixationKgHa", 0.0)) if prev_crop else 0.0,
        "biodrillingRemediated": False,
    }

    baseline_seasonal = baseline_water_m3_ha / 6.0
    seasons: List[Dict[str, Any]] = []
    for s in range(6):
        season, current_state = simulate_single_season(
            crop_list[s], s + 1, "winter" if s % 2 == 0 else "summer",
            current_state, baseline_seasonal,
            what_if_water_cut_pct, what_if_heatwave_c, field_memory=mem,
        )
        seasons.append(season)

    years = []
    for y in range(3):
        pair = seasons[y * 2: y * 2 + 2]
        year_water = sum(s["seasonalWaterNeedM3Ha"] for s in pair)
        years.append({
            "year": y + 1,
            "crop": pair[0]["crop"],
            "winterCrop": pair[0]["crop"],
            "summerCrop": pair[1]["crop"],
            "seasons": pair,
            "seasonalWaterNeedM3Ha": year_water,
            "waterSavedVsBaselinePercent": int(round(
                (2 * baseline_seasonal - year_water) / max(1.0, 2 * baseline_seasonal) * 100)),
            "soilNitrogenDeltaKgHa": sum(s["soilNitrogenDeltaKgHa"] for s in pair),
            "yieldRatioPredicted": float(round(
                sum(s["yieldEfficiencyRatio"] for s in pair) / 2.0, 3)),
            "failureRiskPercent": int(round(
                sum(s["failureRiskPercent"] for s in pair) / 2.0)),
            "netIncomeUsdHa": None,  # profit unavailable (unverified prices)
            "ureaBagsSavedPerFeddan": float(round(
                sum(s["ureaBagsSavedPerFeddan"] for s in pair), 2)),
        })

    tot_water_use = sum(s["seasonalWaterNeedM3Ha"] for s in seasons)
    # Computed against the declared baseline; signed. A sequence using more
    # water than the baseline reports negative saving, never a forced zero.
    tot_water_saved_pct = int(round(
        (baseline_water_m3_ha - tot_water_use) / max(1.0, baseline_water_m3_ha) * 100))
    tot_water_saved_m3_fed = int(round((baseline_water_m3_ha - tot_water_use) * FEDDAN_TO_HA))
    tot_n_added = sum(s["soilNitrogenDeltaKgHa"] for s in seasons)
    tot_urea_saved = float(round(sum(s["ureaBagsSavedPerFeddan"] for s in seasons), 2))
    avg_failure_risk = int(round(sum(s["failureRiskPercent"] for s in seasons) / 6.0))

    # Soil-health proxy from actual sequence properties (uncalibrated index).
    unique_families = len({c.get("family") for c in crop_list})
    family_repeats = sum(1 for i in range(1, 6)
                         if crop_list[i].get("family") == crop_list[i - 1].get("family"))
    avg_residue = float(np.mean([float(c.get("residueBiomassTonHa", 0.0))
                                 for c in crop_list])) if crop_list else 0.0
    max_root = max((float(c.get("rootDepthMaxM", 0.0)) for c in crop_list), default=0.0)
    score_raw = (
        0.35 * min(tot_n_added, 300.0) / 300.0
        + 0.25 * min(avg_residue, 5.0) / 5.0
        + 0.20 * min(max_root, 2.0) / 2.0
        + 0.20 * min(unique_families, 5) / 5.0
        - 0.10 * family_repeats
    )
    shi_score = int(round(float(np.clip(
        100.0 / (1.0 + math.exp(-3.0 * (score_raw - 0.50))), 0.0, 100.0))))

    # Economics: unavailable. Catalog prices/costs are unverified estimates
    # (source=unknown, as_of=null); no cumulative profit, revenue, cost or
    # fertilizer-saving money figure is produced or ranked on.
    econ_eval = {
        **economics_unavailable(),
        "seasons_evaluated": 6,
        "seasonal_economics": [s_["economics"] for s_ in seasons],
        "cumulative_net_profit_egp_feddan": None,
        "cumulative_net_profit_usd_ha": None,
        "total_farm_net_profit_egp": None,
        "area_feddan_used": area,
        "area_source": area_info["source"],
    }

    # Erosion proxy with declared inputs; measured inputs win when provided.
    erosion_inputs = {
        "precip_annual_mm": float(mem.get("annualPrecipMm", 120.0)),
        "i30_burst_mm_hr": float(mem.get("i30BurstMmHr", 28.0)),
        "u_wind_ms": float(mem.get("windSpeedMs", 4.2)),
        "soil_type": str(mem.get("soilType") or mem.get("soil_type") or "alluvial_clay"),
    }
    erosion_eval = calc_dual_soil_erosion_index(
        precip_annual_mm=erosion_inputs["precip_annual_mm"],
        i30_burst_mm_hr=erosion_inputs["i30_burst_mm_hr"],
        u_wind_ms=erosion_inputs["u_wind_ms"],
        fc_vegetative_cover=0.40 if is_monoculture else 0.85,
        residue_biomass_ton_ha=avg_residue,
        soil_type=erosion_inputs["soil_type"],
        crop_cover_c_factor=0.35 if is_monoculture else 0.15,
        support_p_factor=0.75,
    )
    erosion_eval = {
        **erosion_eval,
        "isProxy": True,
        "inputSource": ("provided" if any(k in mem for k in
                        ("annualPrecipMm", "i30BurstMmHr", "windSpeedMs", "soilType"))
                        else "assumed_defaults_not_measured"),
        "assumedInputs": erosion_inputs,
    }

    warnings = check_sequence_feasibility(crop_list, ec_info["ec_ds_m"])

    return {
        "crops": [c["id"] for c in crop_list],
        "seasons": seasons,
        "years": years,
        "totalWaterUseM3Ha": tot_water_use,
        "baselineWaterM3Ha": baseline_water_m3_ha,
        "baselineLabelAr": baseline_label_ar,
        "baselineLabelEn": baseline_label_en,
        "totalWaterSavedPercent": tot_water_saved_pct,
        "totalWaterSavedM3Feddan": tot_water_saved_m3_fed,
        "totalNitrogenAddedKgHa": tot_n_added,
        "totalUreaBagsSavedPerFeddan": tot_urea_saved,
        "totalFertilizerSavingsEgp": None,  # urea price unverified; bags only
        "fertilizerSavingsPriceAssumptionEgpPerBag": None,
        "avgFailureRiskPercent": avg_failure_risk,
        "totalNetProfitUsdHa": None,
        "isLoss": None,
        "soilHealthIndexScore": shi_score,
        "soilHealthIndexBasis": "uncalibrated proxy from N fixation, residue, root depth, family diversity",
        "biodrillingRemediated": current_state["biodrillingRemediated"],
        "hardpanSeverityFinal": current_state["hardpanSeverity"],
        "isMonoculture": is_monoculture,
        "economics": econ_eval,
        "soilErosion": erosion_eval,
        "warnings": warnings,
        "soilEc": ec_info,
    }


def _simulation_assumptions(ec_info: Dict[str, Any], sandy_info: Dict[str, Any],
                            area_info: Dict[str, Any],
                            temp_info: Dict[str, Any]) -> List[Dict[str, str]]:
    assumptions = [
        {"code": "economics_unavailable_unverified",
         "messageAr": "الربح غير متاح وغير داخل في الترتيب: أسعار/تكاليف الكتالوج تقديرات غير موثقة بلا مصدر أو تاريخ؛ الترتيب بمياه/تربة/مخاطر فقط.",
         "messageEn": "Profit is unavailable and excluded from ranking: catalog prices/costs are unverified estimates with no source or date; ranking uses water/soil/risk only."},
        {"code": "catalog_uncalibrated",
         "messageAr": "قيم الكتالوج (مياه/تحمل ملوحة/مدة/سعر/تكلفة) تقديرات غير معايرة ميدانيًا وليست أسعارًا أو اعتمادات رسمية.",
         "messageEn": "Catalog values (water, salinity tolerance, duration, price, cost) are uncalibrated estimates, not official prices or certifications."},
        {"code": "no_daily_balance",
         "messageAr": "لا ميزان ماء يومي ولا مراحل Kc ولا كفاءة ري ولا غسيل ملوحة؛ المياه = احتياج الكتالوج الموسمي.",
         "messageEn": "No daily water balance, Kc stages, irrigation efficiency or leaching fraction; water = catalog seasonal need."},
        {"code": "n_credit_fraction",
         "messageAr": f"رصيد نيتروجين البقوليات بافتراض {int(N_CREDIT_FRACTION * 100)}% متاحًا للمحصول التالي (غير معاير).",
         "messageEn": f"Legume N credit assumes {int(N_CREDIT_FRACTION * 100)}% availability to the next crop (uncalibrated)."},
        {"code": "hardpan_nematode_proxy",
         "messageAr": "الطبقة الصماء والنيماتودا مؤشرات نموذجية: لا عمق/كثافة/مقاومة اختراق ولا نوع أو تعداد نيماتودا.",
         "messageEn": "Hardpan/nematode are model proxies: no depth, density, penetration resistance, species or population counts."},
        {"code": "topsis_scope",
         "messageAr": "TOPSIS يرتب البدائل المولدة والمقيمة فعليًا بمعايير غير مالية فقط (مياه/تربة/مخاطر)؛ ليس Pareto-optimal ولا optimum عالميًا مثبتًا.",
         "messageEn": "TOPSIS ranks only the generated, evaluated alternatives on non-financial criteria (water/soil/risk); it is not Pareto-optimal or a proven global optimum."},
    ]
    if ec_info["is_assumption"]:
        assumptions.append({
            "code": "soil_ec_assumed",
            "messageAr": f"ملوحة التربة {ec_info['ec_ds_m']:.1f} dS/m مفترضة من فئة الخطر، ليست قياسًا؛ الاختيار والتقييم يستخدمان نفس القيمة.",
            "messageEn": f"Soil EC {ec_info['ec_ds_m']:.1f} dS/m is assumed from the risk class, not measured; selection and evaluation use the same value.",
        })
    if not sandy_info["known"]:
        assumptions.append({
            "code": "soil_texture_unknown",
            "messageAr": "قوام التربة غير مقدم؛ قاعدة كسر النيماتودا للتربة الرملية غير مفعلة.",
            "messageEn": "Soil texture not provided; the sandy-soil nematode break rule is inactive.",
        })
    if area_info["is_assumption"]:
        assumptions.append({
            "code": "area_assumed",
            "messageAr": "مساحة المزرعة غير مقدمة؛ إجماليات المزرعة محسوبة على 15 فدانًا افتراضيًا.",
            "messageEn": "Farm area not provided; farm totals assume 15 feddans.",
        })
    if temp_info["source"] != "provided":
        assumptions.append({
            "code": "mean_temps_assumed",
            "messageAr": "متوسطات حرارة المواسم مفترضة (شتاء 18° وصيف 33°) لعدم توفر طقس يومي.",
            "messageEn": "Seasonal mean temperatures are assumed (winter 18C, summer 33C); no daily weather is used.",
        })
    return assumptions


def _verdict_from_evaluation(ev: Dict[str, Any], crop_list: List[Dict[str, Any]]) -> Dict[str, str]:
    """Verdict computed from the actual result, never fixed per tab."""
    saved = ev["totalWaterSavedPercent"]
    risk = ev["avgFailureRiskPercent"]
    has_legume = any(c.get("family") == "fabaceae" for c in crop_list)
    deep_root = any(float(c.get("rootDepthMaxM", 0.0)) >= 1.4 for c in crop_list)
    parts_ar: List[str] = []
    parts_en: List[str] = []
    parts_ar.append("الربح غير متاح (أسعار كتالوج غير موثقة بلا مصدر أو تاريخ) وغير داخل في الترتيب")
    parts_en.append("profit unavailable (unverified catalog prices, no source or date) and excluded from ranking")
    if saved > 0:
        parts_ar.append(f"توفير مياه {saved}% مقابل خط الأساس المعلن")
        parts_en.append(f"{saved}% water saving vs the declared baseline")
    elif saved < 0:
        parts_ar.append(f"استهلاك مياه أعلى من خط الأساس بنسبة {abs(saved)}%")
        parts_en.append(f"uses {abs(saved)}% more water than the baseline")
    else:
        parts_ar.append("استهلاك مياه مساوٍ لخط الأساس")
        parts_en.append("water use equal to the baseline")
    parts_ar.append(f"فقد إنتاجية نموذجي (Stewart/FAO-33) {risk}% — ليس احتمال فشل")
    parts_en.append(f"modelled yield loss (Stewart/FAO-33) {risk}% — not a failure probability")
    if has_legume:
        parts_ar.append("تتضمن بقوليات تثبت نيتروجين تقديريًا")
        parts_en.append("includes N-fixing legumes (estimated)")
    if deep_root:
        parts_ar.append("تتضمن جذورًا عميقة في الكتالوج")
        parts_en.append("includes deep-rooted catalog crops")
    if ev["warnings"]:
        parts_ar.append(f"{len(ev['warnings'])} تحذير جدوى/ملوحة")
        parts_en.append(f"{len(ev['warnings'])} feasibility/salinity warnings")
    return {"verdictAr": "؛ ".join(parts_ar) + ".",
            "verdictEn": "; ".join(parts_en) + "."}


def _build_strategy(
    strategy_id: str,
    ev: Dict[str, Any],
    crop_list: List[Dict[str, Any]],
    topsis_score: float,
    topsis_rank: int,
    alternatives_evaluated: int,
    title_ar: str,
    title_en: str,
    subtitle_ar: str,
    subtitle_en: str,
    assumptions: List[Dict[str, str]],
    extra_warnings: Optional[List[Dict[str, str]]] = None,
) -> Dict[str, Any]:
    verdict = _verdict_from_evaluation(ev, crop_list)
    warnings = list(ev["warnings"]) + list(extra_warnings or [])
    def _deduped(lang_key: str) -> str:
        seen_codes: Dict[str, int] = {}
        parts: List[str] = []
        for w in warnings:
            code = w.get("code", "")
            seen_codes[code] = seen_codes.get(code, 0) + 1
            if seen_codes[code] == 1:
                parts.append(w[lang_key])
        suffix = " (يتكرر في مواسم أخرى)" if lang_key == "messageAr" else " (repeats in other seasons)"
        return " ".join(
            p + (suffix if seen_codes.get(warnings[i].get("code", ""), 0) > 1 else "")
            for i, p in enumerate(parts))
    risks_ar = _deduped("messageAr") or \
        "لا تحذيرات جدوى من قواعد الموسم/المدة/الملوحة؛ تبقى النتائج محاكاة غير معايرة."
    risks_en = _deduped("messageEn") or \
        "No feasibility warnings from season/duration/salinity rules; results remain an uncalibrated simulation."
    return {
        "id": strategy_id,
        "titleAr": title_ar, "titleEn": title_en,
        "title_ar": title_ar, "title_en": title_en,
        "subtitleAr": subtitle_ar, "subtitleEn": subtitle_en,
        "subtitle_ar": subtitle_ar, "subtitle_en": subtitle_en,
        "descriptionAr": verdict["verdictAr"],
        "descriptionEn": verdict["verdictEn"],
        "description_ar": verdict["verdictAr"],
        "description_en": verdict["verdictEn"],
        "verdictAr": verdict["verdictAr"],
        "verdictEn": verdict["verdictEn"],
        "crops": ev["crops"],
        "years": ev["years"],
        "seasons": ev["seasons"],
        "totalWaterUseM3Ha": ev["totalWaterUseM3Ha"],
        "baselineWaterM3Ha": ev["baselineWaterM3Ha"],
        "baselineLabelAr": ev["baselineLabelAr"],
        "baselineLabelEn": ev["baselineLabelEn"],
        "totalWaterSavedPercent": ev["totalWaterSavedPercent"],
        "totalWaterSavedM3Feddan": ev["totalWaterSavedM3Feddan"],
        "totalNitrogenAddedKgHa": ev["totalNitrogenAddedKgHa"],
        "totalUreaBagsSavedPerFeddan": ev["totalUreaBagsSavedPerFeddan"],
        "totalFertilizerSavingsEgp": ev["totalFertilizerSavingsEgp"],
        "avgFailureRiskPercent": ev["avgFailureRiskPercent"],
        "totalNetProfitUsdHa": ev["totalNetProfitUsdHa"],
        "isLoss": ev["isLoss"],
        "soilHealthIndexScore": ev["soilHealthIndexScore"],
        "topsisCloseness": float(round(topsis_score, 3)),
        "topsis_score": float(round(topsis_score, 3)),
        "topsisRank": topsis_rank,
        "alternativesEvaluated": alternatives_evaluated,
        "biodrillingRemediated": ev["biodrillingRemediated"],
        "hardpanSeverityFinal": ev["hardpanSeverityFinal"],
        "water_saved_percent": float(ev["totalWaterSavedPercent"]),
        "nitrogen_added_kg_ha": float(ev["totalNitrogenAddedKgHa"]),
        "failure_risk_percent": float(ev["avgFailureRiskPercent"]),
        "net_profit_usd_ha": None,
        "soil_health_index": float(ev["soilHealthIndexScore"]),
        "evidenceSummaryAr": ("محاكاة نموذجية بمدخلات كتالوج غير معايرة ميدانيًا؛ "
                              "ليست نتائج تجارب محطات ولا تحققًا ميدانيًا."),
        "evidenceSummaryEn": ("Model simulation from uncalibrated catalog inputs; "
                              "not research-station trial results or field validation."),
        "risksAndGapsAr": risks_ar,
        "risksAndGapsEn": risks_en,
        "warnings": warnings,
        "assumptions": assumptions,
        "simulationSource": "python_engine",
        "isSimulation": True,
        "economics": ev["economics"],
        "soilErosion": ev["soilErosion"],
    }


# ------------------------------------------------------------------------------
# Full simulation: generate alternatives -> evaluate all -> TOPSIS-rank all
# ------------------------------------------------------------------------------
def run_rotation_simulation(
    lat: float,
    lon: float,
    priorities: Optional[Dict[str, Any]] = None,
    field_memory: Optional[Dict[str, Any]] = None,
    what_if_water_cut_pct: float = 0.0,
    what_if_heatwave_c: float = 0.0,
    area_feddan: Optional[float] = None,
    polygon_boundary: Optional[List[List[float]]] = None,
    sub_parcels: Optional[List[Dict[str, Any]]] = None,
    lang: Optional[str] = "ar",
    allowed_categories: Optional[List[str]] = None,
) -> Dict[str, Any]:
    mem = dict(field_memory or {})
    prio = normalize_priorities(priorities)
    weights = prio["weights"]
    ec_info = resolve_soil_ec(mem)
    sandy_info = resolve_sandy_soil(mem)
    area_info = resolve_area_feddan(
        area_feddan if area_feddan is not None else mem.get("areaFeddan"))
    temp_info = _mean_temps(mem)
    assumptions = _simulation_assumptions(ec_info, sandy_info, area_info, temp_info)

    prev_crop = ROTATION_CROPS.get(str(mem.get("previousCropId", "")).lower())
    is_orchard = bool(prev_crop and (
        prev_crop.get("growthHabit") == "permanent_orchard"
        or prev_crop.get("category") == "fruits_orchards"))

    # Baseline = the comparison alternative actually displayed (continuous
    # maize, or the bare orchard), so savings are computed against it and
    # the baseline's own saving is 0 by arithmetic, not by fiat.
    if is_orchard:
        baseline_crop = prev_crop
        baseline_label_ar = f"بستان {prev_crop['nameAr']} دون تحميل بيني (بديل المقارنة المعروض)"
        baseline_label_en = f"{prev_crop['nameEn']} orchard without intercropping (displayed comparison)"
    else:
        baseline_crop = ROTATION_CROPS["maize"]
        baseline_label_ar = "ذرة أحادية مستمرة 6 مواسم (بديل المقارنة المعروض)"
        baseline_label_en = "Continuous maize monoculture, 6 seasons (displayed comparison)"
    baseline_seq = [baseline_crop] * 6
    baseline_eval_for_water = evaluate_6season_sequence(
        baseline_seq, mem, 1.0, what_if_water_cut_pct, what_if_heatwave_c,
        is_monoculture=True, area_feddan=area_info["area_feddan"],
        baseline_label_ar=baseline_label_ar, baseline_label_en=baseline_label_en)
    baseline_water = float(baseline_eval_for_water["totalWaterUseM3Ha"])

    beam_res = run_agronomic_beam_search(
        initial_memory=mem,
        what_if_water_cut_pct=what_if_water_cut_pct,
        what_if_heatwave_c=what_if_heatwave_c,
        is_sandy_soil=sandy_info["is_sandy"],
        beam_width=24,
        allowed_categories=allowed_categories,
        priorities=weights,
    )

    candidate_seqs: List[List[Dict[str, Any]]] = []
    seen_keys = set()
    for cand in beam_res["candidate_sequences"]:
        key = tuple(cand["crop_ids"])
        if key not in seen_keys:
            seen_keys.add(key)
            candidate_seqs.append(cand["crops"])
    # Ensure the min-water generated path is evaluated even if beam score
    # ranked it low.
    if beam_res.get("water_saving_sequence"):
        key = tuple(c["id"] for c in beam_res["water_saving_sequence"])
        if key not in seen_keys:
            seen_keys.add(key)
            candidate_seqs.append(beam_res["water_saving_sequence"])

    generation_warnings: List[Dict[str, str]] = list(beam_res.get("warnings", []))
    if not candidate_seqs:
        # No legal sequence under current constraints: say so and fall back
        # to a labelled, feasibility-checked sequence instead of pretending.
        generation_warnings.append({
            "code": "no_legal_sequence_generated",
            "messageAr": "لم توجد دورة قانونية تحت القيود الحالية (ملوحة/موسم/مدة/عائلة)؛ المعروض تسلسل احتياطي موسوم مع تحذيراته.",
            "messageEn": "No legal rotation exists under current constraints (salinity/season/duration/family); showing a labelled fallback sequence with its warnings.",
        })
        fallback = [ROTATION_CROPS[k] for k in
                    ("barley", "sorghum", "faba_bean", "sunflower", "wheat", "sorghum")]
        candidate_seqs = [fallback]

    # Evaluate every generated alternative plus the baseline, then TOPSIS.
    evaluated: List[Dict[str, Any]] = []
    for seq in candidate_seqs[:10]:
        evaluated.append({
            "crops": seq,
            "eval": evaluate_6season_sequence(
                seq, mem, baseline_water, what_if_water_cut_pct,
                what_if_heatwave_c, is_monoculture=False,
                area_feddan=area_info["area_feddan"],
                baseline_label_ar=baseline_label_ar,
                baseline_label_en=baseline_label_en),
            "is_baseline": False,
        })
    baseline_eval = evaluate_6season_sequence(
        baseline_seq, mem, baseline_water, what_if_water_cut_pct,
        what_if_heatwave_c, is_monoculture=True,
        area_feddan=area_info["area_feddan"],
        baseline_label_ar=baseline_label_ar, baseline_label_en=baseline_label_en)
    evaluated.append({"crops": baseline_seq, "eval": baseline_eval, "is_baseline": True})

    # Non-financial criteria only: unverified catalog profit is excluded
    # from ranking, so changing catalog prices cannot change the order.
    matrix = np.array([
        [e["eval"]["totalWaterSavedPercent"],
         e["eval"]["soilHealthIndexScore"], e["eval"]["avgFailureRiskPercent"]]
        for e in evaluated
    ], dtype=float)
    weight_vec = np.array([weights["water"], weights["soil"],
                           weights["risk"]], dtype=float)
    if len(evaluated) == 1:
        topsis_scores = np.array([1.0])
    else:
        topsis_scores = solve_dynamic_topsis(
            matrix, weight_vec, [True, True, False])
    order = sorted(range(len(evaluated)),
                   key=lambda i: (-float(topsis_scores[i]),
                                  tuple(c["id"] for c in evaluated[i]["crops"])))
    ranks = {idx: rank + 1 for rank, idx in enumerate(order)}

    rotation_indices = [i for i, e in enumerate(evaluated) if not e["is_baseline"]]
    balanced_idx = min(rotation_indices, key=lambda i: ranks[i])
    water_idx = min(rotation_indices,
                    key=lambda i: (evaluated[i]["eval"]["totalWaterUseM3Ha"], ranks[i]))
    # If the top-ranked rotation is also the lowest-water one, both tabs
    # show it and say so; substituting a higher-water sequence under a
    # "lowest water" label would be dishonest.
    water_is_balanced = water_idx == balanced_idx
    baseline_idx = len(evaluated) - 1

    def chain(idx: int, lang_code: str, n: int = 4) -> str:
        names = [(c["nameAr"] if lang_code == "ar" else c["nameEn"]).split()[0]
                 for c in evaluated[idx]["crops"][:n]]
        return " ➔ ".join(names)

    orchard_note = []
    if is_orchard:
        orchard_note = [{
            "code": "orchard_intercrop_only_economics",
            "messageAr": "اقتصاديات بدائل التحميل تشمل محاصيل التحميل فقط ولا تشمل عائد الأشجار؛ بديل المقارنة تقدير للشجرة فقط.",
            "messageEn": "Intercrop alternatives include intercrop economics only, not tree revenue; the comparison is a tree-only estimate.",
        }]

    if is_orchard:
        titles = {
            "balanced": (
                f"تحميل بيني الأعلى ترتيبًا بمعايير غير مالية ({prev_crop['nameAr']} + {chain(balanced_idx, 'ar', 3)})",
                f"Top intercropping by non-financial criteria ({prev_crop['nameEn']} + {chain(balanced_idx, 'en', 3)})",
                "الأشجار ثابتة؛ الترتيب بمياه/تربة/مخاطر فقط — الربح غير متاح وغير داخل فيه",
                "Trees stay; ranked on water/soil/risk only — profit unavailable and excluded"),
            "water_saving": (
                f"تحميل بيني أقل مياه ({prev_crop['nameAr']} + {chain(water_idx, 'ar', 3)})",
                f"Lowest-water intercropping ({prev_crop['nameEn']} + {chain(water_idx, 'en', 3)})",
                "أقل استهلاك مياه بين بدائل التحميل المولدة",
                "Lowest water use among generated intercrop alternatives"),
            "current": (
                f"بستان {prev_crop['nameAr']} دون تحميل بيني",
                f"{prev_crop['nameEn']} orchard without intercropping",
                "بديل المقارنة وخط أساس المياه",
                "Comparison alternative and water baseline"),
        }
    else:
        titles = {
            "balanced": (
                f"الدورة الأعلى ترتيبًا بمعايير غير مالية ({chain(balanced_idx, 'ar')})",
                f"Top rotation by non-financial criteria ({chain(balanced_idx, 'en')})",
                "أعلى TOPSIS بمياه/تربة/مخاطر بين البدائل المولدة والمقيمة — الربح غير متاح وغير داخل في الترتيب",
                "Highest water/soil/risk TOPSIS among generated, evaluated alternatives — profit unavailable and excluded from ranking"),
            "water_saving": (
                f"دورة أقل مياه بين البدائل ({chain(water_idx, 'ar', 3)})",
                f"Lowest-water rotation among alternatives ({chain(water_idx, 'en', 3)})",
                "أقل استهلاك مياه بين البدائل المولدة والمقيمة",
                "Lowest water use among generated, evaluated alternatives"),
            "current": (
                "الزراعة الأحادية المستمرة (ذرة دون تعاقب)",
                "Continuous maize monoculture",
                "بديل المقارنة وخط أساس المياه؛ توفيره صفر بحساب خط الأساس نفسه",
                "Comparison alternative and water baseline; its saving is zero by construction of the baseline"),
        }

    if water_is_balanced:
        t = titles["water_saving"]
        titles["water_saving"] = (
            t[0], t[1],
            "نفس الدورة الأعلى ترتيبًا؛ هي أيضًا الأقل مياه بين البدائل المولدة",
            "Same as the top-ranked rotation; it is also the lowest-water generated alternative",
        )

    strategies = []
    for strategy_id, idx in (("balanced", balanced_idx),
                             ("water_saving", water_idx),
                             ("current", baseline_idx)):
        title_ar, title_en, sub_ar, sub_en = titles[strategy_id]
        strategies.append(_build_strategy(
            strategy_id, evaluated[idx]["eval"], evaluated[idx]["crops"],
            float(topsis_scores[idx]), ranks[idx], len(evaluated),
            title_ar, title_en, sub_ar, sub_en, assumptions,
            extra_warnings=generation_warnings + orchard_note,
        ))

    ranking = [{
        "rank": ranks[i],
        "crops": [c["id"] for c in evaluated[i]["crops"]],
        "isBaseline": evaluated[i]["is_baseline"],
        "topsisCloseness": float(round(float(topsis_scores[i]), 3)),
        "totalNetProfitUsdHa": None,
        "totalWaterUseM3Ha": evaluated[i]["eval"]["totalWaterUseM3Ha"],
        "totalWaterSavedPercent": evaluated[i]["eval"]["totalWaterSavedPercent"],
        "soilHealthIndexScore": evaluated[i]["eval"]["soilHealthIndexScore"],
        "avgFailureRiskPercent": evaluated[i]["eval"]["avgFailureRiskPercent"],
    } for i in order]

    return {
        "success": True,
        "region": "mena_arid" if (18.0 <= abs(lat) <= 34.0 and -15.0 <= lon <= 55.0)
                  else "temperate_global",
        "is_orchard_mode": is_orchard,
        "orchard_management": {
            "is_orchard": True,
            "orchard_crop_id": prev_crop["id"],
            "orchard_name_ar": prev_crop["nameAr"],
            "orchard_name_en": prev_crop["nameEn"],
            "intercropping_advice_ar": (
                f"الأشجار ({prev_crop['nameAr']}) ثابتة ولا تُقتلع؛ البدائل المعروضة محاصيل "
                "تحميل بين الصفوف مولدة ومقيمة بنفس قواعد الموسم والملوحة والمدة، "
                "واقتصادياتها لا تشمل عائد الأشجار."),
            "intercropping_advice_en": (
                f"Trees ({prev_crop['nameEn']}) stay rooted; alternatives are intercrops "
                "generated and evaluated under the same season/salinity/duration rules, "
                "and their economics exclude tree revenue."),
        } if is_orchard else None,
        "strategies": strategies,
        "prioritiesUsed": {
            "weights": weights,
            "requestedWeights": prio["requested_weights"],
            "profitExcluded": True,
            "profitExclusionReason": prio["profit_exclusion_reason"],
            "keysUsed": prio["keys_used"],
            "source": prio["source"],
        },
        "economics": economics_unavailable(),
        "soilEc": ec_info,
        "sandySoil": sandy_info,
        "areaFeddanUsed": area_info,
        "baseline": {
            "labelAr": baseline_label_ar,
            "labelEn": baseline_label_en,
            "waterM3Ha": baseline_water,
        },
        "assumptions": assumptions,
        "warnings": generation_warnings,
        "simulationSource": "python_engine",
        "isSimulation": True,
        "topsis": {
            "method": "TOPSIS over generated and fully evaluated alternatives on non-financial criteria only (unverified catalog profit excluded); not Pareto-optimal, not a proven global optimum",
            "criteria": ["waterSavedPercent (+)",
                         "soilHealthProxy (+)", "failureRiskPercent (-)"],
            "excludedCriteria": [{
                "criterion": "netProfitUsdHa",
                "reason": PROFIT_EXCLUSION_REASON,
            }],
            "weights": weights,
            "alternativesEvaluated": len(evaluated),
            "ranking": ranking,
        },
        "optimization_engine": {
            "method": beam_res["optimization_method"],
            "execution_latency_ms": beam_res["execution_latency_ms"],
            "transitions_screened": beam_res["transitions_screened"],
            "legal_paths_screened": beam_res["legal_paths_screened"],
            "beam_final_paths": beam_res["beam_final_paths"],
            "alternatives_evaluated": len(evaluated),
        },
    }
