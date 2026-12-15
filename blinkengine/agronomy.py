# ==============================================================================
# BlinkEngine — agronomic arithmetic with physical bounds (FAO-56 based)
#
# Sources (see docs/AGRONOMY_SOURCES.md for the full audit trail):
# - Allen et al. (1998) FAO Irrigation & Drainage Paper 56: Kc stage curve
#   (Ch. 6), TAW = 1000*(theta_fc - theta_wp)*Zr, RAW = p*TAW, p adjusted
#   for ETc (Eq. 62), soil texture hydraulic ranges (Table 19), application
#   efficiency ranges (Ch. 8 / Annex), leaching requirement (Ayers &
#   Westcot, FAO-29: LR = ECw / (5*ECe - ECw)).
# - Egyptian feddan = 4200.83 m2 (24 qirat); 1 mm over 1 feddan = 4.20083 m3;
#   1 mm over 1 ha = 10 m3; 1 feddan = 0.420083 ha.
#
# Honesty rules enforced here:
# - A recommended single irrigation depth never exceeds RAW (management-
#   allowed depletion) and never exceeds TAW (root-zone storage capacity).
#   The uncapped refill-to-field-capacity figure is reported separately as a
#   diagnostic; capping is always flagged, never silent.
# - When modelled moisture sits below the wilting point of the soil-limit
#   source (depletion > TAW, physically impossible storage), the two soil
#   models disagree beyond use: no depth is issued, only an urgency word
#   plus the conflict reason. No cosmetic clipping, no invented fallback.
# - Moisture known only for a shallow profile (Open-Meteo 0-81 cm) is not
#   extrapolated over a deeper root zone: the depth basis is the shallower
#   of root depth and known profile depth, and the extrapolation that was
#   refused is reported.
# ==============================================================================

import math
from typing import Any, Dict, List, Optional, Tuple

FEDDAN_M2 = 4200.83
HA_M2 = 10000.0
FEDDAN_TO_HA = FEDDAN_M2 / HA_M2            # 0.420083
M3_PER_MM_FEDDAN = FEDDAN_M2 / 1000.0       # 4.20083 m3 per mm per feddan
M3_PER_MM_HA = HA_M2 / 1000.0               # 10 m3 per mm per ha

# Declared application-efficiency assumptions by system (uncalibrated point
# values inside FAO-56 ranges: drip 0.85-0.95, sprinkler 0.70-0.85,
# surface/basin 0.50-0.70). Caller-supplied measured efficiency wins.
IRRIGATION_EFFICIENCY_ASSUMPTIONS = {
    "drip": 0.90, "sprinkler": 0.78, "pivot": 0.78, "flood": 0.60,
}

# Conflict thresholds for cross-source soil disagreement (declared).
SEVERE_BELOW_WP = 0.01        # theta this far below WP => depletion > TAW
ALT_FC_DISAGREE = 0.06        # |fc - fc_alt| beyond this is a disagreement
ALT_WP_DISAGREE = 0.05        # |wp - wp_alt| beyond this is a disagreement


def mm_to_m3(depth_mm: float, *, area_feddan: Optional[float] = None,
             area_ha: Optional[float] = None,
             area_m2: Optional[float] = None) -> float:
    """Volume (m3) of a water depth (mm) over an area. Exactly one area."""
    given = [a for a in (area_feddan, area_ha, area_m2) if a is not None]
    if len(given) != 1:
        raise ValueError("supply exactly one of area_feddan/area_ha/area_m2")
    if given[0] <= 0:
        raise ValueError("area must be > 0")
    if area_feddan is not None:
        return depth_mm * M3_PER_MM_FEDDAN * area_feddan
    if area_ha is not None:
        return depth_mm * M3_PER_MM_HA * area_ha
    return depth_mm / 1000.0 * area_m2


def kc_at_dap(crop: Dict[str, Any], days_after_planting: float) -> Dict[str, Any]:
    """FAO-56 single-Kc stage curve from catalog stage lengths.

    Kc_ini flat over initial stage, linear ini->mid over development,
    Kc_mid flat over mid-season, linear mid->end over late season.
    Catalog Kc values are unverified estimates (see catalog provenance);
    the curve shape is FAO-56 Ch. 6. Past the catalog season length the
    crop is reported past_maturity with Kc_end, never silently recycled.
    """
    dap = float(days_after_planting)
    if not math.isfinite(dap) or dap < 0:
        raise ValueError("days_after_planting must be finite and >= 0")
    stages = [float(d) for d in crop["stage_days"]]
    if len(stages) != 4 or any(d <= 0 for d in stages):
        raise ValueError("catalog stage_days must be 4 positive lengths")
    kc_ini, kc_mid, kc_end = (float(crop["kc_ini"]), float(crop["kc_mid"]),
                              float(crop["kc_end"]))
    bounds = [0.0]
    for d in stages:
        bounds.append(bounds[-1] + d)
    total = bounds[-1]
    if dap < bounds[1]:
        kc, stage = kc_ini, "initial"
    elif dap < bounds[2]:
        frac = (dap - bounds[1]) / stages[1]
        kc, stage = kc_ini + frac * (kc_mid - kc_ini), "development"
    elif dap < bounds[3]:
        kc, stage = kc_mid, "mid_season"
    elif dap <= total:
        frac = (dap - bounds[3]) / stages[3]
        kc, stage = kc_mid + frac * (kc_end - kc_mid), "late_season"
    else:
        kc, stage = kc_end, "past_maturity"
    return {"kc": round(kc, 3), "stage": stage,
            "days_after_planting": dap, "season_length_days": total,
            "past_maturity": dap > total,
            "kc_source": "catalog_estimate_fao56_stage_curve"}


def effective_root_depth_m(crop: Dict[str, Any],
                           days_after_planting: Optional[float] = None) -> Dict[str, Any]:
    """Effective rooting depth: grows from 0.30 m at planting to the catalog
    maximum by the end of the development stage (FAO-56 root growth), then
    stays at maximum. Without a planting date the catalog maximum is used
    and labelled as such (it overstates early-season storage)."""
    z_max = float(crop["root_depth_m"])
    if z_max <= 0:
        raise ValueError("catalog root_depth_m must be > 0")
    if days_after_planting is None:
        return {"z_r_m": z_max, "z_r_max_m": z_max,
                "source": "catalog_max_root_depth_assumption_no_planting_date"}
    dap = float(days_after_planting)
    if dap < 0:
        raise ValueError("days_after_planting must be >= 0")
    stages = [float(d) for d in crop["stage_days"]]
    full_by = stages[0] + stages[1]
    z_min = min(0.30, z_max)
    frac = min(1.0, dap / full_by) if full_by > 0 else 1.0
    z = z_min + frac * (z_max - z_min)
    return {"z_r_m": round(z, 3), "z_r_max_m": z_max,
            "source": "catalog_max_with_fao56_root_growth_from_planting_date"}


def p_adjusted(p_table: float, etc_mm_day: Optional[float]) -> float:
    """FAO-56 Eq. 62 depletion-fraction adjustment for evaporative demand:
    p = p_table + 0.04*(5 - ETc), bounded to [0.10, 0.80]. Without ETc the
    table value is used unchanged."""
    if not (0.0 < p_table < 1.0):
        raise ValueError("p_table must be in (0, 1)")
    if etc_mm_day is None:
        return float(p_table)
    return float(min(0.80, max(0.10, p_table + 0.04 * (5.0 - etc_mm_day))))


def leaching_requirement(ec_water_ds_m: float, ec_threshold_ds_m: float) -> float:
    """Ayers & Westcot (FAO-29) leaching requirement LR = ECw/(5*ECe-ECw).
    Raises when the water is too saline for the crop threshold (LR >= 1
    or denominator <= 0): no depth of that water fixes it."""
    if ec_water_ds_m < 0 or ec_threshold_ds_m <= 0:
        raise ValueError("EC values must be >= 0 (water) and > 0 (threshold)")
    denom = 5.0 * ec_threshold_ds_m - ec_water_ds_m
    if denom <= 0:
        raise ValueError("irrigation water EC too high for crop threshold; "
                         "leaching requirement is not finite")
    lr = ec_water_ds_m / denom
    if lr >= 1.0:
        raise ValueError("leaching requirement >= 1: water too saline for crop")
    return float(lr)


def assess_soil_water(
    theta: float,
    theta_fc: float,
    theta_wp: float,
    z_r_m: float,
    *,
    p_table: Optional[float] = None,
    etc_mm_day: Optional[float] = None,
    efficiency: Optional[float] = None,
    theta_profile_depth_m: Optional[float] = None,
    theta_fc_alt: Optional[float] = None,
    theta_wp_alt: Optional[float] = None,
    ec_water_ds_m: Optional[float] = None,
    ec_threshold_ds_m: Optional[float] = None,
) -> Dict[str, Any]:
    """Bounded irrigation assessment from one moisture value + soil limits.

    Returns rew/taw/raw/depletion, the diagnostic refill-to-FC depth, and a
    recommended net/gross depth that respects RAW/TAW bounds — or None with
    decision='verify_in_field' when sources conflict severely. Urgency is
    always reported when REW is computable, even when no depth is issued.
    """
    for name, v in (("theta", theta), ("theta_fc", theta_fc),
                    ("theta_wp", theta_wp)):
        if v is None or not math.isfinite(float(v)) or not (0.0 <= v <= 1.0):
            raise ValueError(f"{name} must be a volumetric fraction in [0, 1]")
    if theta_fc <= theta_wp:
        raise ValueError("theta_fc must exceed theta_wp")
    if z_r_m is None or z_r_m <= 0:
        raise ValueError("z_r_m must be > 0")
    if efficiency is not None and not (0.0 < efficiency <= 1.0):
        raise ValueError("efficiency must be in (0, 1]")

    reasons: List[str] = []
    conflict = "none"

    def escalate(level: str, reason: str) -> None:
        nonlocal conflict
        reasons.append(reason)
        if level == "severe" or (level == "moderate" and conflict == "none"):
            conflict = level

    # Depth basis: never extrapolate known-profile moisture deeper.
    basis_z = float(z_r_m)
    extrapolated_refused = False
    if theta_profile_depth_m is not None and theta_profile_depth_m < z_r_m:
        basis_z = float(theta_profile_depth_m)
        extrapolated_refused = True
        reasons.append(
            f"moisture known only to {theta_profile_depth_m:.2f} m; depth "
            f"basis limited to that profile instead of extrapolating over "
            f"the full {z_r_m:.2f} m root zone")

    awc = theta_fc - theta_wp
    taw_mm = 1000.0 * awc * basis_z
    p_used = p_adjusted(p_table, etc_mm_day) if p_table is not None else None
    raw_mm = p_used * taw_mm if p_used is not None else None
    rew_raw = (theta - theta_wp) / awc
    rew = min(1.0, max(0.0, rew_raw))
    depletion_mm = max(0.0, (theta_fc - theta) * basis_z * 1000.0)
    refill_mm = depletion_mm  # diagnostic: refill basis profile to FC

    if theta < theta_wp - SEVERE_BELOW_WP:
        escalate("severe",
                 f"modelled theta {theta:.3f} is below the soil source's "
                 f"wilting point {theta_wp:.3f}: depletion "
                 f"{depletion_mm:.0f} mm exceeds total available water "
                 f"{taw_mm:.0f} mm, which is physically impossible storage. "
                 "The moisture model and the soil-limit source disagree; "
                 "no depth is issued from contradictory sources.")
    elif theta < theta_wp:
        escalate("moderate",
                 f"modelled theta {theta:.3f} is at/below wilting point "
                 f"{theta_wp:.3f}; treat magnitude with caution")
    if theta > theta_fc + 0.05:
        escalate("moderate",
                 f"modelled theta {theta:.3f} exceeds field capacity "
                 f"{theta_fc:.3f} by >0.05: cross-source disagreement; "
                 "no irrigation depth is needed either way")

    # Independent pedotransfer cross-check (e.g. Saxton-Rawls from texture).
    alt = None
    if theta_fc_alt is not None and theta_wp_alt is not None \
            and theta_fc_alt > theta_wp_alt:
        alt_depletion = max(0.0, (theta_fc_alt - theta) * basis_z * 1000.0)
        alt = {"theta_fc_alt": round(theta_fc_alt, 3),
               "theta_wp_alt": round(theta_wp_alt, 3),
               "refill_to_fc_alt_mm": round(alt_depletion, 1)}
        if abs(theta_fc - theta_fc_alt) > ALT_FC_DISAGREE or \
                abs(theta_wp - theta_wp_alt) > ALT_WP_DISAGREE:
            escalate("moderate",
                     f"soil-limit sources disagree (fc {theta_fc:.3f} vs "
                     f"{theta_fc_alt:.3f}, wp {theta_wp:.3f} vs "
                     f"{theta_wp_alt:.3f}); refill diagnostic ranges "
                     f"{min(refill_mm, alt_depletion):.0f}-"
                     f"{max(refill_mm, alt_depletion):.0f} mm")

    # Urgency from REW bands (declared, uncalibrated; scheduling attention).
    if rew < 0.30:
        urgency = "irrigate_soon"
    elif rew < 0.50:
        urgency = "plan_irrigation"
    else:
        urgency = "on_schedule"

    capped_by_raw = False
    if conflict == "severe":
        recommended_net = None
        decision = "verify_in_field"
    else:
        recommended_net = refill_mm
        # Physical/management bound: one application never exceeds RAW
        # (when p is known) nor TAW. Excess stays for a split application
        # after re-measurement; the flag makes the bound explicit.
        bound = taw_mm if raw_mm is None else min(raw_mm, taw_mm)
        if recommended_net > bound:
            recommended_net = bound
            capped_by_raw = raw_mm is not None and bound == raw_mm
            reasons.append(
                f"refill-to-field-capacity diagnostic {refill_mm:.0f} mm "
                f"exceeds the single-application bound "
                f"{'RAW' if capped_by_raw else 'TAW'} {bound:.0f} mm; "
                "recommended depth is the bound, remainder only as a split "
                "application after field verification")
            if conflict == "none":
                conflict = "moderate"
        decision = ("irrigate" if urgency == "irrigate_soon" and recommended_net > 0
                    else "plan" if recommended_net > 0 else "no_irrigation_needed")

    lr = None
    gross_mm = None
    if recommended_net is not None:
        denom = efficiency if efficiency is not None else 1.0
        if ec_water_ds_m is not None and ec_threshold_ds_m is not None:
            lr = leaching_requirement(ec_water_ds_m, ec_threshold_ds_m)
            denom *= (1.0 - lr)
        if efficiency is not None or lr is not None:
            gross_mm = recommended_net / denom

    return {
        "rew": round(rew, 3),
        "rew_raw_unclipped": round(rew_raw, 3),
        "taw_mm": round(taw_mm, 1),
        "raw_mm": round(raw_mm, 1) if raw_mm is not None else None,
        "p_used": round(p_used, 3) if p_used is not None else None,
        "depletion_mm": round(depletion_mm, 1),
        "refill_to_fc_mm": round(refill_mm, 1),
        "recommended_net_mm": (round(recommended_net, 1)
                               if recommended_net is not None else None),
        "recommended_gross_mm": round(gross_mm, 1) if gross_mm is not None else None,
        "leaching_requirement": round(lr, 3) if lr is not None else None,
        "basis_depth_m": basis_z,
        "extrapolation_refused": extrapolated_refused,
        "capped_by_raw": capped_by_raw,
        "conflict_level": conflict,
        "conflict_reasons": reasons,
        "decision": decision,
        "urgency": urgency,
        "alt_soil_limits": alt,
    }
