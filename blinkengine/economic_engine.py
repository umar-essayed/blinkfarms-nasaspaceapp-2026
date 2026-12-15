# ==============================================================================
# BlinkFarms — crop economics from USER-ENTERED inputs only (r11)
#
# Catalog prices/costs are unverified estimates (source=unknown, as_of=null),
# so they never produce a profit/revenue/cost figure on any surface — not
# even labelled "unverified". The only economics this module computes is
# transparent arithmetic on numbers the user explicitly entered (price,
# cost, expected yield), echoed back in `inputs` so the calculation can be
# checked line by line. Missing any of them raises instead of substituting
# a catalog value; callers surface that as «غير متاح» / unavailable.
#
# Profit is plain arithmetic and may be a loss. Unknown crops raise
# UnknownCropError instead of taking wheat.
# ==============================================================================

import math
from typing import Any, Dict, List, Optional

from master_crop_database import UnknownCropError, get_crop_or_raise, salinity_yield_factor

FEDDAN_TO_HA = 0.420083  # 1 feddan = 4200.83 m2 = 0.420083 ha

# What a user must enter before any profit figure exists. Surfaced verbatim
# in unavailable blocks so the UI/chat can ask for exactly these.
REQUIRED_USER_INPUTS = [
    "price_egp_ton",
    "baseline_cost_egp_feddan",
    "potential_yield_ton_feddan",
]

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
    "economics_computed_only_from_user_entered_price_cost_and_yield",
    "actual_price_yield_and_cost_can_differ_and_profit_can_be_a_loss",
    "excluded_costs_are_not_included_unless_passed_as_additional_cost_per_feddan_egp",
    "salinity_factor_when_applied_uses_unverified_threshold_and_slope_estimates",
]


def economics_unavailable() -> Dict[str, Any]:
    """The one unavailable-economics block every surface shares.

    No numeric profit/revenue/cost, no catalog assumption values — only
    what the user would have to enter for a figure to exist.
    """
    return {
        "status": "unavailable_no_user_inputs",
        "quality": "unavailable",
        "source": "none",
        "as_of": None,
        "official": False,
        "profitIncludedInRanking": False,
        "requiredUserInputs": list(REQUIRED_USER_INPUTS),
        "excludedCosts": list(EXCLUDED_COSTS),
        "messageAr": "الربح غير متاح: لا توجد أسعار موثقة، ولا يُحسب ربح من أسعار الكتالوج. أدخل سعرك وتكلفتك ومحصولك المتوقع ليُحسب من أرقامك أنت.",
        "messageEn": "Profit unavailable: no verified prices exist and no profit is computed from catalog prices. Enter your price, cost, and expected yield to compute it from your own numbers.",
    }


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
    urea_bag_price_egp: Optional[float] = None,
    water_pumping_cost_per_m3_egp: Optional[float] = None,
) -> Dict[str, Any]:
    """Per-feddan economics from user-entered price/cost/yield ONLY.

    price_egp_ton, baseline_cost_egp_feddan and potential_yield_ton_feddan
    are required user inputs: omitting any raises ValueError naming the
    missing inputs — catalog values are never substituted. Savings are
    monetised only when the user also entered the matching unit price
    (urea bag / pumping m3); otherwise the physical saving is reported
    and its money value is null, never priced from a catalog assumption.
    yield_ratio_ya_ym is not floored: 0 means total crop failure and the
    result is a loss of the full cost.
    """
    crop = get_crop_or_raise(crop_id)  # raises UnknownCropError, no fallback

    entered = {
        "price_egp_ton": price_egp_ton,
        "baseline_cost_egp_feddan": baseline_cost_egp_feddan,
        "potential_yield_ton_feddan": potential_yield_ton_feddan,
    }
    missing = [name for name, value in entered.items() if value is None]
    if missing:
        raise ValueError(
            "user-entered economics inputs required, missing: "
            + ", ".join(missing)
            + "; catalog prices/costs are unverified and never substituted"
        )

    ratio = _finite("yield_ratio_ya_ym", yield_ratio_ya_ym)
    if ratio < 0:
        raise ValueError("yield_ratio_ya_ym must be >= 0")
    area = _finite("area_feddan", area_feddan)
    if area <= 0:
        raise ValueError("area_feddan must be > 0 (pass the user's actual area)")

    ym_feddan = _finite("potential_yield_ton_feddan", potential_yield_ton_feddan)
    price_egp = _finite("price_egp_ton", price_egp_ton)
    c_baseline = _finite("baseline_cost_egp_feddan", baseline_cost_egp_feddan)
    if ym_feddan < 0 or price_egp < 0 or c_baseline < 0:
        raise ValueError("user-entered yield, price and cost must be >= 0")
    additional_cost = _finite("additional_cost_per_feddan_egp", additional_cost_per_feddan_egp)

    # Salinity: catalog threshold+slope model, applied only when the caller
    # supplies a soil EC. Declared estimate, disclosed in risk_disclosure.
    sal_factor = 1.0
    if soil_ec_ds_m is not None:
        sal_factor = salinity_yield_factor(crop, _finite("soil_ec_ds_m", soil_ec_ds_m))
    effective_ratio = ratio * sal_factor

    ya_feddan = effective_ratio * ym_feddan
    gross_revenue = ya_feddan * price_egp

    urea_bags = _finite("urea_bags_saved_per_feddan", urea_bags_saved_per_feddan)
    water_saved = _finite("water_saved_m3_per_feddan", water_saved_m3_per_feddan)
    # Signed savings: negative values are extra costs, never clamped away.
    # Money value exists only with a user-entered unit price.
    n_savings = (
        urea_bags * _finite("urea_bag_price_egp", urea_bag_price_egp)
        if urea_bag_price_egp is not None else None
    )
    water_savings = (
        water_saved * _finite("water_pumping_cost_per_m3_egp", water_pumping_cost_per_m3_egp)
        if water_pumping_cost_per_m3_egp is not None else None
    )
    savings_egp = (n_savings or 0.0) + (water_savings or 0.0)
    total_cost = c_baseline + additional_cost
    net_profit = gross_revenue - total_cost + savings_egp

    denom = ym_feddan * price_egp
    break_even_ratio = ((total_cost - savings_egp) / denom) if denom > 0 else None

    return {
        "crop_id": crop["id"],
        "name_ar": crop["name_ar"],
        "name_en": crop["name_en"],
        "area_feddan": area,
        # The exact user-entered inputs behind every number below.
        "inputs": {
            "source": "user_entered",
            "price_egp_ton": price_egp,
            "baseline_cost_egp_feddan": c_baseline,
            "potential_yield_ton_feddan": ym_feddan,
            "additional_cost_per_feddan_egp": additional_cost,
            "urea_bag_price_egp": urea_bag_price_egp,
            "water_pumping_cost_per_m3_egp": water_pumping_cost_per_m3_egp,
            "yield_ratio_ya_ym": ratio,
        },
        "actual_yield_ya_ton_feddan": float(round(ya_feddan, 4)),
        "actual_yield_ya_ton_ha": float(round(ya_feddan / FEDDAN_TO_HA, 4)),
        "yield_efficiency_ratio": float(round(effective_ratio, 4)),
        "yield_ratio_before_salinity": ratio,
        "salinity_yield_factor": sal_factor,
        "soil_ec_ds_m": soil_ec_ds_m,
        "above_user_expected_yield": bool(effective_ratio > 1.0),
        "gross_revenue_per_feddan_egp": float(round(gross_revenue, 2)),
        "total_cost_per_feddan_egp": float(round(total_cost, 2)),
        "excluded_costs": list(EXCLUDED_COSTS),
        "urea_bags_saved_per_feddan": urea_bags,
        "water_saved_m3_per_feddan": water_saved,
        "fertilizer_savings_egp": (
            float(round(n_savings, 2)) if n_savings is not None else None
        ),
        "water_pumping_savings_egp": (
            float(round(water_savings, 2)) if water_savings is not None else None
        ),
        "savings_priced": n_savings is not None or water_savings is not None,
        "net_profit_per_feddan_egp": float(round(net_profit, 2)),
        "is_loss": bool(net_profit < 0),
        "break_even_yield_ratio": (
            float(round(break_even_ratio, 4)) if break_even_ratio is not None else None
        ),
        "total_farm_net_profit_egp": float(round(net_profit * area, 2)),
        "risk_disclosure": list(RISK_DISCLOSURE),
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
    """Sequence economics from per-crop USER-ENTERED price/cost/yield.

    Each crop dict must carry price_egp_ton, baseline_cost_egp_feddan and
    potential_yield_ton_feddan entered by the user; a crop missing any of
    them raises — catalog values are never substituted. Savings timing is
    explicit: per-season lists apply to that season only; bare totals
    without timing are reported unallocated, never spread across seasons
    and never added to cumulative profit.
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
            price_egp_ton=c.get("price_egp_ton"),
            baseline_cost_egp_feddan=c.get("baseline_cost_egp_feddan"),
            potential_yield_ton_feddan=c.get("potential_yield_ton_feddan"),
            urea_bag_price_egp=c.get("urea_bag_price_egp"),
            water_pumping_cost_per_m3_egp=c.get("water_pumping_cost_per_m3_egp"),
            soil_ec_ds_m=soil_ec_ds_m,
        )
        seasonal.append(econ)

    tot_gross = sum(e["gross_revenue_per_feddan_egp"] for e in seasonal)
    tot_cost = sum(e["total_cost_per_feddan_egp"] for e in seasonal)
    tot_net = sum(e["net_profit_per_feddan_egp"] for e in seasonal)
    allocated_urea_egp = sum(e["fertilizer_savings_egp"] or 0.0 for e in seasonal)
    allocated_water_egp = sum(e["water_pumping_savings_egp"] or 0.0 for e in seasonal)

    unallocated_urea_bags = _finite("urea_bags_saved_total", urea_bags_saved_total)
    unallocated_water_m3 = _finite("water_saved_m3_total_feddan", water_saved_m3_total_feddan)

    return {
        "seasons_evaluated": n,
        "area_feddan": area,
        "inputs_source": "user_entered",
        "seasonal_economics": seasonal,
        "cumulative_gross_revenue_egp_feddan": float(round(tot_gross, 2)),
        "cumulative_baseline_cost_egp_feddan": float(round(tot_cost, 2)),
        "cumulative_net_profit_egp_feddan": float(round(tot_net, 2)),
        "total_farm_net_profit_egp": float(round(tot_net * area, 2)),
        "is_loss": bool(tot_net < 0),
        "allocated_urea_fertilizer_savings_egp": float(round(allocated_urea_egp, 2)),
        "allocated_water_pumping_savings_egp": float(round(allocated_water_egp, 2)),
        "unallocated_savings": {
            "urea_bags_total": unallocated_urea_bags,
            "water_m3_total_feddan": unallocated_water_m3,
            "included_in_profit": False,
            "reason": "savings_without_per_season_timing_are_not_distributed_across_seasons",
        },
        "risk_disclosure": list(RISK_DISCLOSURE),
        "excluded_costs": list(EXCLUDED_COSTS),
    }
