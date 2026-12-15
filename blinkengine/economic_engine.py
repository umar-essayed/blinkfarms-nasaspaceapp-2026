# ==============================================================================
# BlinkFarms — Crop economics from the single catalog source (estimates only)
#
# Price / baseline cost / potential yield come ONLY from the canonical catalog
# (master_crop_database / fao_categorized_crops.json). There is no second
# economic profile table. Every monetary input is an editable, unverified
# estimate (source=unknown, quality=unverified_estimate, as_of=null,
# official=False) — never an official price, bulletin, or ministry figure.
#
# Profit is plain arithmetic and may be a loss. Market suitability is an
# unverified subjective estimate: it is reported for transparency and is NEVER
# multiplied/divided into profit. Unknown crops (including durum_wheat, which
# has no catalog entry) raise UnknownCropError instead of taking wheat.
# ==============================================================================

import math
from typing import Any, Dict, List, Optional

from master_crop_database import UnknownCropError, get_crop_or_raise, salinity_yield_factor

FEDDAN_TO_HA = 0.420083  # 1 feddan = 4200.83 m2 = 0.420083 ha

# Declared editable assumptions (unverified estimates, as_of=null). Callers may
# override every one of them per calculation; defaults are not market facts.
DEFAULT_ECONOMIC_ASSUMPTIONS: Dict[str, Dict[str, Any]] = {
    "egp_per_usd": {"value": 48.0, "quality": "unverified_estimate", "as_of": None, "editable": True, "source": "unknown"},
    "urea_bag_price_egp": {"value": 950.0, "quality": "unverified_estimate", "as_of": None, "editable": True, "source": "unknown"},
    "water_pumping_cost_per_m3_egp": {"value": 2.50, "quality": "unverified_estimate", "as_of": None, "editable": True, "source": "unknown"},
}

# Backwards-compatible names; values are the declared assumptions above.
EGP_PER_USD = DEFAULT_ECONOMIC_ASSUMPTIONS["egp_per_usd"]["value"]
UREA_BAG_PRICE_EGP = DEFAULT_ECONOMIC_ASSUMPTIONS["urea_bag_price_egp"]["value"]
WATER_PUMPING_COST_PER_M3_EGP = DEFAULT_ECONOMIC_ASSUMPTIONS["water_pumping_cost_per_m3_egp"]["value"]

EXCLUDED_COSTS = [
    "land_rent",
    "transport",
    "variable_harvest_cost",
    "storage",
    "interest_and_financing",
    "irrigation_system_depreciation",
    "crop_loss_and_unsold_produce_unless_caller_models_it",
]

RISK_DISCLOSURE = [
    "price_cost_and_potential_yield_are_unverified_editable_estimates_with_unknown_date",
    "actual_price_yield_and_cost_can_differ_and_profit_can_be_a_loss",
    "excluded_costs_are_not_included_unless_passed_as_additional_cost_per_feddan_egp",
    "market_suitability_is_an_unverified_subjective_estimate_not_market_data_and_does_not_adjust_profit",
    "salinity_factor_when_applied_uses_unverified_threshold_and_slope_estimates",
]


def _profile_from_catalog(crop_id: str) -> Dict[str, Any]:
    crop = get_crop_or_raise(crop_id)  # raises UnknownCropError, no fallback
    return {
        "id": crop["id"],
        "nameAr": crop["name_ar"],
        "nameEn": crop["name_en"],
        "producerPricePerTonEgp": float(crop["price_egp_ton"]),
        "standardYieldYmTonPerFeddan": float(crop["potential_yield_ton_feddan"]),
        "baselineInputCostPerFeddanEgp": float(crop["baseline_cost_egp_feddan"]),
        "marketSuitabilityEstimate": float(crop["market_suitability"]),
        "marketSuitabilityQuality": "unverified_subjective_estimate_not_market_data",
        "importSubstitutionScore": None,  # unknown; not invented
        "category": crop["category"],
        "provenance": crop["provenance"],
        "_catalog_crop": crop,
    }


def get_crop_economic_profile(crop_id: str) -> Dict[str, Any]:
    profile = _profile_from_catalog(crop_id)
    profile.pop("_catalog_crop", None)
    return profile


# Generated from the single catalog source (not a second hand-written table).
def _build_profiles() -> Dict[str, Dict[str, Any]]:
    from master_crop_database import CROPS_BY_ID

    return {cid: get_crop_economic_profile(cid) for cid in CROPS_BY_ID}


CROP_ECONOMIC_PROFILES: Dict[str, Dict[str, Any]] = _build_profiles()


def convert_n_kg_ha_to_urea_bags_feddan(
    n_kg_ha: float, effective_credit_ratio: float = 1.0
) -> float:
    """Unit conversion only: kg N/ha -> 50kg urea bags (46% N = 23kg N)/feddan.

    Whether any nitrogen credit is actually effective is the caller's declared
    assumption (effective_credit_ratio), not a fact asserted here.
    """
    if n_kg_ha <= 0.0:
        return 0.0
    return float(round((n_kg_ha * FEDDAN_TO_HA * effective_credit_ratio) / 23.0, 2))


def _finite(name: str, value: float) -> float:
    v = float(value)
    if not math.isfinite(v):
        raise ValueError(f"{name} must be a finite number")
    return v


def calc_single_crop_economics(
    crop_id: str,
    yield_ratio_ya_ym: float,
    area_feddan: float = 1.0,
    urea_bags_saved_per_feddan: float = 0.0,
    water_saved_m3_per_feddan: float = 0.0,
    *,
    price_egp_ton: Optional[float] = None,
    baseline_cost_egp_feddan: Optional[float] = None,
    potential_yield_ton_feddan: Optional[float] = None,
    additional_cost_per_feddan_egp: float = 0.0,
    soil_ec_ds_m: Optional[float] = None,
    egp_per_usd: Optional[float] = None,
    urea_bag_price_egp: Optional[float] = None,
    water_pumping_cost_per_m3_egp: Optional[float] = None,
) -> Dict[str, Any]:
    """Per-feddan economics on the user's actual area; losses stay losses.

    yield_ratio_ya_ym is not floored: 0 means total crop failure and the
    result is a loss of the full cost. Ratios above 1 are allowed but flagged
    as above the unverified potential-yield estimate. Savings inputs are
    signed (negative = extra cost) and apply only to this crop/season; timing
    is the caller's responsibility. area_feddan must be the user's actual
    area (> 0); the 1.0 default is an explicit per-feddan basis.
    """
    profile = _profile_from_catalog(crop_id)
    crop = profile.pop("_catalog_crop")

    ratio = _finite("yield_ratio_ya_ym", yield_ratio_ya_ym)
    if ratio < 0:
        raise ValueError("yield_ratio_ya_ym must be >= 0")
    area = _finite("area_feddan", area_feddan)
    if area <= 0:
        raise ValueError("area_feddan must be > 0 (pass the user's actual area)")

    ym_feddan = _finite(
        "potential_yield_ton_feddan",
        potential_yield_ton_feddan
        if potential_yield_ton_feddan is not None
        else profile["standardYieldYmTonPerFeddan"],
    )
    price_egp = _finite(
        "price_egp_ton",
        price_egp_ton if price_egp_ton is not None else profile["producerPricePerTonEgp"],
    )
    c_baseline = _finite(
        "baseline_cost_egp_feddan",
        baseline_cost_egp_feddan
        if baseline_cost_egp_feddan is not None
        else profile["baselineInputCostPerFeddanEgp"],
    )
    if ym_feddan < 0 or price_egp < 0 or c_baseline < 0:
        raise ValueError("yield, price and baseline cost estimates must be >= 0")
    additional_cost = _finite("additional_cost_per_feddan_egp", additional_cost_per_feddan_egp)

    fx = _finite("egp_per_usd", egp_per_usd if egp_per_usd is not None else EGP_PER_USD)
    urea_price = _finite(
        "urea_bag_price_egp",
        urea_bag_price_egp if urea_bag_price_egp is not None else UREA_BAG_PRICE_EGP,
    )
    pumping = _finite(
        "water_pumping_cost_per_m3_egp",
        water_pumping_cost_per_m3_egp
        if water_pumping_cost_per_m3_egp is not None
        else WATER_PUMPING_COST_PER_M3_EGP,
    )
    if fx <= 0:
        raise ValueError("egp_per_usd assumption must be > 0")

    # Salinity: same threshold+slope model as the catalog layer, applied only
    # when the caller supplies a soil EC. Declared estimate, not hidden.
    sal_factor = 1.0
    if soil_ec_ds_m is not None:
        sal_factor = salinity_yield_factor(crop, _finite("soil_ec_ds_m", soil_ec_ds_m))
    effective_ratio = ratio * sal_factor

    ya_feddan = effective_ratio * ym_feddan
    gross_revenue = ya_feddan * price_egp
    # Signed savings: negative values are extra costs, never clamped away.
    n_savings = _finite("urea_bags_saved_per_feddan", urea_bags_saved_per_feddan) * urea_price
    water_savings = (
        _finite("water_saved_m3_per_feddan", water_saved_m3_per_feddan) * pumping
    )
    total_cost = c_baseline + additional_cost
    net_profit = gross_revenue - total_cost + n_savings + water_savings

    denom = ym_feddan * price_egp
    break_even_ratio = ((total_cost - n_savings - water_savings) / denom) if denom > 0 else None

    return {
        "crop_id": profile["id"],
        "name_ar": profile["nameAr"],
        "name_en": profile["nameEn"],
        "area_feddan": area,
        "producer_price_per_ton_egp": price_egp,
        "producer_price_per_ton_usd": float(round(price_egp / fx, 2)),
        "price_metadata": {
            "source": "unknown",
            "quality": "unverified_estimate",
            "as_of": None,
            "editable": True,
            "official": False,
            "region": "unknown",
            "basis": "canonical_catalog_estimate_or_caller_override",
        },
        "assumptions": {
            "egp_per_usd": fx,
            "urea_bag_price_egp": urea_price,
            "water_pumping_cost_per_m3_egp": pumping,
            "quality": "unverified_estimate",
            "as_of": None,
            "editable": True,
        },
        "standard_yield_ym_ton_feddan": ym_feddan,
        "potential_yield_quality": "unverified_estimate",
        "actual_yield_ya_ton_feddan": float(round(ya_feddan, 4)),
        "actual_yield_ya_ton_ha": float(round(ya_feddan / FEDDAN_TO_HA, 4)),
        "yield_efficiency_ratio": float(round(effective_ratio, 4)),
        "yield_ratio_before_salinity": ratio,
        "salinity_yield_factor": sal_factor,
        "soil_ec_ds_m": soil_ec_ds_m,
        "above_potential_yield_estimate": bool(effective_ratio > 1.0),
        "market_suitability_index": profile["marketSuitabilityEstimate"],
        "market_suitability_quality": profile["marketSuitabilityQuality"],
        "market_risk_adjustment_applied": False,
        "import_substitution_score": None,
        "gross_revenue_per_feddan_egp": float(round(gross_revenue, 2)),
        "baseline_input_cost_per_feddan_egp": float(round(c_baseline, 2)),
        "additional_cost_per_feddan_egp": float(round(additional_cost, 2)),
        "total_cost_per_feddan_egp": float(round(total_cost, 2)),
        "excluded_costs": list(EXCLUDED_COSTS),
        "fertilizer_savings_egp": float(round(n_savings, 2)),
        "water_pumping_savings_egp": float(round(water_savings, 2)),
        "net_profit_per_feddan_egp": float(round(net_profit, 2)),
        # Compatibility field: identical to net profit. Market suitability no
        # longer scales profit up or down.
        "profit_adjusted_per_feddan_egp": float(round(net_profit, 2)),
        "is_loss": bool(net_profit < 0),
        "break_even_yield_ratio": (
            float(round(break_even_ratio, 4)) if break_even_ratio is not None else None
        ),
        "net_profit_per_ha_usd": float(round((net_profit / FEDDAN_TO_HA) / fx, 2)),
        "profit_adjusted_per_ha_usd": float(round((net_profit / FEDDAN_TO_HA) / fx, 2)),
        "total_farm_net_profit_egp": float(round(net_profit * area, 2)),
        "total_farm_profit_adjusted_egp": float(round(net_profit * area, 2)),
        "risk_disclosure": list(RISK_DISCLOSURE),
        "provenance": profile["provenance"],
    }


def evaluate_sequence_economics(
    crops: List[Dict[str, Any]],
    yield_ratios: List[float],
    urea_bags_saved_total: float = 0.0,
    water_saved_m3_total_feddan: float = 0.0,
    area_feddan: Optional[float] = None,
    *,
    urea_bags_saved_per_season: Optional[List[float]] = None,
    water_saved_m3_per_season: Optional[List[float]] = None,
    soil_ec_ds_m: Optional[float] = None,
) -> Dict[str, Any]:
    """Sequence economics on the user's actual area (required, no default).

    Savings timing is explicit: per-season lists apply to that season only.
    Bare totals without timing are reported as unallocated and are NOT spread
    evenly across seasons (future savings never subsidize past seasons) and
    NOT added to cumulative profit.
    """
    if area_feddan is None:
        raise ValueError(
            "area_feddan is required: pass the user's actual area; there is no default farm size"
        )
    area = _finite("area_feddan", area_feddan)
    if area <= 0:
        raise ValueError("area_feddan must be > 0")
    n = len(crops)
    if len(yield_ratios) != n:
        raise ValueError("yield_ratios must have one value per crop/season")
    for name, seq in (
        ("urea_bags_saved_per_season", urea_bags_saved_per_season),
        ("water_saved_m3_per_season", water_saved_m3_per_season),
    ):
        if seq is not None and len(seq) != n:
            raise ValueError(f"{name} must have one value per crop/season")

    seasonal = []
    for i, c in enumerate(crops):
        cid = c.get("id")
        if not cid:
            raise UnknownCropError(f"Season {i} has no crop id; refusing to substitute wheat")
        econ = calc_single_crop_economics(
            crop_id=cid,
            yield_ratio_ya_ym=yield_ratios[i],
            area_feddan=area,
            urea_bags_saved_per_feddan=(
                urea_bags_saved_per_season[i]
                if urea_bags_saved_per_season is not None
                else float(c.get("urea_bags_saved_per_feddan", 0.0))
            ),
            water_saved_m3_per_feddan=(
                water_saved_m3_per_season[i]
                if water_saved_m3_per_season is not None
                else float(c.get("water_saved_m3_per_feddan", 0.0))
            ),
            soil_ec_ds_m=soil_ec_ds_m,
        )
        seasonal.append(econ)

    tot_gross = sum(e["gross_revenue_per_feddan_egp"] for e in seasonal)
    tot_cost = sum(e["total_cost_per_feddan_egp"] for e in seasonal)
    tot_net = sum(e["net_profit_per_feddan_egp"] for e in seasonal)
    tot_net_usd_ha = sum(e["net_profit_per_ha_usd"] for e in seasonal)
    allocated_urea_egp = sum(e["fertilizer_savings_egp"] for e in seasonal)
    allocated_water_egp = sum(e["water_pumping_savings_egp"] for e in seasonal)

    unallocated_urea_bags = _finite("urea_bags_saved_total", urea_bags_saved_total)
    unallocated_water_m3 = _finite("water_saved_m3_total_feddan", water_saved_m3_total_feddan)

    return {
        "seasons_evaluated": n,
        "area_feddan": area,
        "seasonal_economics": seasonal,
        "cumulative_gross_revenue_egp_feddan": float(round(tot_gross, 2)),
        "cumulative_baseline_cost_egp_feddan": float(round(tot_cost, 2)),
        "cumulative_net_profit_egp_feddan": float(round(tot_net, 2)),
        "cumulative_profit_adjusted_egp_feddan": float(round(tot_net, 2)),
        "cumulative_net_profit_usd_ha": float(round(tot_net_usd_ha, 2)),
        "cumulative_profit_adjusted_usd_ha": float(round(tot_net_usd_ha, 2)),
        "total_farm_net_profit_egp": float(round(tot_net * area, 2)),
        "total_farm_profit_adjusted_egp": float(round(tot_net * area, 2)),
        "is_loss": bool(tot_net < 0),
        "allocated_urea_fertilizer_savings_egp": float(round(allocated_urea_egp, 2)),
        "allocated_water_pumping_savings_egp": float(round(allocated_water_egp, 2)),
        # Legacy names now mean allocated (timed) savings only.
        "total_urea_fertilizer_savings_egp": float(round(allocated_urea_egp, 2)),
        "total_water_pumping_savings_egp": float(round(allocated_water_egp, 2)),
        "unallocated_savings": {
            "urea_bags_total": unallocated_urea_bags,
            "water_m3_total_feddan": unallocated_water_m3,
            "included_in_profit": False,
            "reason": "savings_without_per_season_timing_are_not_distributed_across_seasons",
        },
        "average_market_suitability_index": (
            float(round(sum(e["market_suitability_index"] for e in seasonal) / n, 4))
            if n
            else None
        ),
        "market_suitability_quality": "unverified_subjective_estimate_not_market_data",
        "market_risk_profile": "unknown",
        "risk_disclosure": list(RISK_DISCLOSURE),
        "excluded_costs": list(EXCLUDED_COSTS),
    }
