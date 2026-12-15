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
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

try:  # flat-module layout (engine dir on sys.path), as in live_engine.py
    from delta_calibration import (
        assimilate_theta, kc_curve_value, soil_limits_plausibility)
except ImportError:  # pragma: no cover - package-style import fallback
    from .delta_calibration import (
        assimilate_theta, kc_curve_value, soil_limits_plausibility)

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

# --- Uncertainty range (R11, declared sensitivity — NOT a confidence
# interval). No measured error variances exist for the modelled theta or
# the soil map at this field, so a statistical interval would be invented.
# Instead the depth is recomputed over explicit scenarios and the spread
# is reported with its drivers:
#   * soil limits: primary source vs the independent pedotransfer
#     cross-check (Saxton-Rawls) when available — a real second source;
#   * modelled theta shifted by a declared sensitivity step. The step is
#     a declared probe of "how much does the answer move if the model is
#     off by this much", not a measured model error. With a fresh field
#     measurement the model share of the blended theta is (1 - w), so the
#     step scales by exactly that share.
THETA_SENSITIVITY_STEP = 0.02  # m3/m3, declared sensitivity step

# --- Field-measurement assimilation (R11 blending replaced in R14 by
# the scalar Kalman update in delta_calibration.assimilate_theta, with
# declared — not measured — error variances). A reading is not used at
# all past MEASUREMENT_MAX_AGE_DAYS (labelled stale, never silently
# applied). measurement_weight() below is retained only as the R11
# reference curve the Kalman gain was checked against; assess_soil_water
# no longer blends with it.
MEASUREMENT_MAX_WEIGHT = 0.90
MEASUREMENT_HALF_LIFE_DAYS = 3.0
MEASUREMENT_MAX_AGE_DAYS = 14.0
# Physical plausibility bounds for user-entered values: volumetric water
# content cannot exceed soil porosity (~0.65 upper clip already used for
# saturation in the Saxton-Rawls implementation); a single irrigation
# above 300 mm is not a field application, it is a data-entry error.
MEASURED_THETA_MAX = 0.65
MEASURED_IRRIGATION_MAX_MM = 300.0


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
    stages = [float(d) for d in crop["stage_days"]]
    kc, stage, past = kc_curve_value(
        float(crop["kc_ini"]), float(crop["kc_mid"]), float(crop["kc_end"]),
        stages, dap)
    return {"kc": round(kc, 3), "stage": stage,
            "days_after_planting": dap,
            "season_length_days": float(sum(stages)),
            "past_maturity": past,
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


def _parse_measurement_time(value: Any, field: str,
                            now: datetime) -> datetime:
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        raise ValueError(f"{field} must be an ISO date/datetime")
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    if parsed > now:
        raise ValueError(f"{field} must not be in the future")
    return parsed


def validate_field_measurement(measurement: Dict[str, Any],
                               now: Optional[datetime] = None) -> Dict[str, Any]:
    """Validate a user-entered field measurement; impossible values raise.

    Shape: {theta_m3m3?, theta_measured_at?, irrigation_depth_mm?,
    irrigation_at?}. Each value needs its own date — an undated reading
    cannot be weighted or aged, so it is rejected, not guessed.
    """
    now = now or datetime.now(timezone.utc)
    if not isinstance(measurement, dict):
        raise ValueError("field_measurement must be an object")
    theta = measurement.get("theta_m3m3")
    irr_mm = measurement.get("irrigation_depth_mm")
    if theta is None and irr_mm is None:
        raise ValueError(
            "field_measurement needs theta_m3m3 and/or irrigation_depth_mm")
    out: Dict[str, Any] = {"theta_m3m3": None, "theta_measured_at": None,
                           "theta_sigma_m3m3": None,
                           "irrigation_depth_mm": None, "irrigation_at": None}
    if theta is not None:
        if not math.isfinite(float(theta)) or not (0.0 < float(theta) <= MEASURED_THETA_MAX):
            raise ValueError(
                f"measured theta must be in (0, {MEASURED_THETA_MAX}] m3/m3 "
                "(above soil porosity is impossible)")
        if not measurement.get("theta_measured_at"):
            raise ValueError("theta_measured_at is required with theta_m3m3")
        out["theta_m3m3"] = float(theta)
        out["theta_measured_at"] = _parse_measurement_time(
            measurement["theta_measured_at"], "theta_measured_at", now)
        sigma = measurement.get("theta_sigma_m3m3")
        if sigma is not None:
            if not math.isfinite(float(sigma)) or not (0.0 < float(sigma) <= 0.15):
                raise ValueError(
                    "theta_sigma_m3m3 must be in (0, 0.15] m3/m3 "
                    "(declared reading accuracy; larger is not a reading)")
            out["theta_sigma_m3m3"] = float(sigma)
    if irr_mm is not None:
        if not math.isfinite(float(irr_mm)) or not (0.0 < float(irr_mm) <= MEASURED_IRRIGATION_MAX_MM):
            raise ValueError(
                f"irrigation_depth_mm must be in (0, {MEASURED_IRRIGATION_MAX_MM:.0f}] mm")
        if not measurement.get("irrigation_at"):
            raise ValueError("irrigation_at is required with irrigation_depth_mm")
        out["irrigation_depth_mm"] = float(irr_mm)
        out["irrigation_at"] = _parse_measurement_time(
            measurement["irrigation_at"], "irrigation_at", now)
    return out


def measurement_weight(age_days: float) -> float:
    """R11 declared blending weight, retained as a reference curve only.

    assess_soil_water assimilates with the Kalman gain from
    delta_calibration.assimilate_theta since R14; this function stays so
    the old curve remains testable/comparable, not for production use.
    """
    if age_days < 0:
        raise ValueError("measurement age must be >= 0")
    if age_days > MEASUREMENT_MAX_AGE_DAYS:
        return 0.0
    return MEASUREMENT_MAX_WEIGHT * 0.5 ** (age_days / MEASUREMENT_HALF_LIFE_DAYS)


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
    field_measurement: Optional[Dict[str, Any]] = None,
    now: Optional[datetime] = None,
    clay_pct: Optional[float] = None,
) -> Dict[str, Any]:
    """Bounded irrigation assessment from one moisture value + soil limits.

    Returns rew/taw/raw/depletion, the diagnostic refill-to-FC depth, and a
    recommended net/gross depth that respects RAW/TAW bounds — or None with
    decision='verify_in_field' when sources conflict severely. Urgency is
    always reported when REW is computable, even when no depth is issued.

    R11: the depth also carries a declared sensitivity range
    (``depth_range_mm``: soil-limit source spread x modelled-theta step,
    not a confidence interval), a split-application remainder when the
    refill exceeds the single-application bound, and a saturation
    warning. An optional user-entered field measurement (measured theta
    and/or last actual irrigation depth, each dated) corrects the
    modelled theta with a declared age-decaying weight; without one the
    result is labelled ``calibration='uncalibrated_model'``.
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

    # --- Field measurement correction (declared weighting, see constants).
    # theta_model is the modelled value; theta becomes the effective value
    # every bound/gate below runs on, so a fresh measurement can resolve a
    # model-vs-soil-map severe conflict and a stale one cannot.
    theta_model = float(theta)
    meas_info = None
    calibration = "uncalibrated_model"
    theta_weight = 0.0
    saturation_excess_mm = 0.0
    if field_measurement is not None:
        now = now or datetime.now(timezone.utc)
        meas = validate_field_measurement(field_measurement, now=now)
        notes: List[str] = []
        theta_eff = theta_model
        theta_age_days = None
        stale = False
        assim = None
        if meas["theta_m3m3"] is not None:
            theta_age_days = (now - meas["theta_measured_at"]).total_seconds() / 86400.0
            stale = theta_age_days > MEASUREMENT_MAX_AGE_DAYS
            if stale:
                notes.append(
                    f"measured theta is {theta_age_days:.0f} days old "
                    f"(> {MEASUREMENT_MAX_AGE_DAYS:.0f}): stale, not used")
            else:
                # R14: scalar Kalman assimilation with declared error
                # variances (delta_calibration.assimilate_theta) replaces
                # the R11 ad-hoc age-decay weight. theta_weight is now
                # the Kalman gain; the posterior sigma is reported and
                # the sensitivity step scales by the model share (1-K),
                # so the range narrows by the update's own arithmetic.
                assim = assimilate_theta(
                    theta_model, meas["theta_m3m3"], theta_age_days,
                    **({"sigma_meas": meas["theta_sigma_m3m3"]}
                       if meas.get("theta_sigma_m3m3") is not None else {}))
                theta_weight = assim["kalman_gain"]
                theta_eff = assim["theta_posterior_m3m3"]
                notes.append(
                    f"measured theta {meas['theta_m3m3']:.3f} "
                    f"({theta_age_days:.1f} days old, Kalman gain "
                    f"{theta_weight:.2f} under declared sigmas) "
                    f"assimilated over modelled theta {theta_model:.3f}; "
                    f"posterior sigma {assim['sigma_posterior_m3m3']:.3f} "
                    f"vs prior {assim['sigma_prior_m3m3']:.3f} m3/m3")
        irr_age_days = None
        irr_added_mm = 0.0
        if meas["irrigation_depth_mm"] is not None:
            irr_age_days = (now - meas["irrigation_at"]).total_seconds() / 86400.0
            theta_after_irr = (
                meas["theta_measured_at"] is not None
                and meas["theta_measured_at"] >= meas["irrigation_at"]
                and theta_weight > 0)
            if theta_after_irr:
                # The probe reading already reflects that irrigation;
                # adding it again would double-count the same water.
                notes.append(
                    "last irrigation predates the measured theta and is "
                    "already reflected in it; not added again")
            elif etc_mm_day is not None:
                # Water still in the profile: applied depth minus crop use
                # since, at today's ETc (declared approximation — no ETc
                # history is available to integrate).
                irr_added_mm = max(
                    0.0, meas["irrigation_depth_mm"] - etc_mm_day * irr_age_days)
                notes.append(
                    f"last irrigation {meas['irrigation_depth_mm']:.0f} mm "
                    f"({irr_age_days:.1f} days ago) minus ETc since "
                    f"({etc_mm_day:.1f} mm/day) leaves {irr_added_mm:.0f} mm "
                    "credited to the profile")
            elif irr_age_days <= 1.0:
                irr_added_mm = meas["irrigation_depth_mm"]
                notes.append(
                    "last irrigation within a day credited in full; ETc "
                    "unknown so no crop-use deduction was possible")
            else:
                stale = stale or theta_weight == 0.0
                notes.append(
                    "last irrigation cannot be aged without ETc (crop/"
                    "planting date unknown); stored but not credited")
            if irr_added_mm > 0:
                uncapped = theta_eff + irr_added_mm / (basis_z * 1000.0)
                if uncapped > theta_fc:
                    # Storage cannot exceed field capacity: the excess
                    # drained or ran off. Reported, never stored.
                    saturation_excess_mm = (uncapped - theta_fc) * basis_z * 1000.0
                    notes.append(
                        f"credited irrigation exceeds profile storage to "
                        f"field capacity by {saturation_excess_mm:.0f} mm; "
                        "excess assumed drained/run off (saturation)")
                theta_eff = min(uncapped, theta_fc)
        applied = theta_weight > 0 or irr_added_mm > 0
        calibration = ("field_measurement_applied" if applied
                       else "field_measurement_stale")
        meas_info = {
            "theta_model_m3m3": round(theta_model, 3),
            "theta_measured_m3m3": meas["theta_m3m3"],
            "theta_measured_at": (meas["theta_measured_at"].isoformat()
                                  if meas["theta_measured_at"] else None),
            "theta_age_days": (round(theta_age_days, 2)
                               if theta_age_days is not None else None),
            "theta_weight": round(theta_weight, 3),
            "irrigation_depth_mm": meas["irrigation_depth_mm"],
            "irrigation_at": (meas["irrigation_at"].isoformat()
                              if meas["irrigation_at"] else None),
            "irrigation_age_days": (round(irr_age_days, 2)
                                    if irr_age_days is not None else None),
            "irrigation_credited_mm": round(irr_added_mm, 1),
            "saturation_excess_mm": round(saturation_excess_mm, 1),
            "theta_effective_m3m3": round(theta_eff, 3),
            "stale": bool(stale and not applied),
            "applied": bool(applied),
            "assimilation": (
                {k: (round(v, 4) if isinstance(v, float) else v)
                 for k, v in assim.items()} if assim is not None else None),
            "weighting": "scalar_kalman_declared_variances_not_measured_errors",
            "notes": notes,
        }
        theta = theta_eff
        reasons.extend(notes)
    theta_label = ("effective theta (field-measurement corrected)"
                   if calibration == "field_measurement_applied"
                   else "modelled theta")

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
                 f"{theta_label} {theta:.3f} is below the soil source's "
                 f"wilting point {theta_wp:.3f}: depletion "
                 f"{depletion_mm:.0f} mm exceeds total available water "
                 f"{taw_mm:.0f} mm, which is physically impossible storage. "
                 "The moisture model and the soil-limit source disagree; "
                 "no depth is issued from contradictory sources.")
    elif theta < theta_wp:
        escalate("moderate",
                 f"{theta_label} {theta:.3f} is at/below wilting point "
                 f"{theta_wp:.3f}; treat magnitude with caution")
    if theta > theta_fc + 0.05:
        escalate("moderate",
                 f"{theta_label} {theta:.3f} exceeds field capacity "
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

    # --- Sensitivity range (declared scenarios, not a confidence
    # interval): soil-limit sources x modelled-theta step. Every scenario
    # runs the same RAW/TAW bound; a scenario in severe conflict is
    # excluded and counted, never averaged in. Under a severe base
    # conflict there is no primary number and no range either.
    depth_range = None
    if conflict != "severe" and recommended_net is not None:
        # Model share of the effective theta: with a fresh measurement the
        # modelled-theta step moves the blend by only (1 - w) of itself.
        theta_step = THETA_SENSITIVITY_STEP * (1.0 - theta_weight)
        soil_sources = [(theta_fc, theta_wp, "primary_soil_limits")]
        if alt is not None:
            soil_sources.append((theta_fc_alt, theta_wp_alt,
                                 "pedotransfer_cross_check_limits"))
        scenario_depths: List[float] = []
        scenario_refills: List[float] = []
        severe_scenarios = 0
        for fc_s, wp_s, _src in soil_sources:
            taw_s = 1000.0 * (fc_s - wp_s) * basis_z
            bound_s = taw_s if p_used is None else min(p_used * taw_s, taw_s)
            for offset in (-theta_step, 0.0, theta_step):
                theta_s = theta + offset
                if theta_s < wp_s - SEVERE_BELOW_WP:
                    severe_scenarios += 1
                    continue
                refill_s = max(0.0, (fc_s - theta_s) * basis_z * 1000.0)
                scenario_depths.append(min(refill_s, bound_s))
                scenario_refills.append(refill_s)
        drivers = [
            f"modelled theta sensitivity step +/-{theta_step:.3f} m3/m3 "
            f"(declared, not measured model error) = "
            f"+/-{theta_step * basis_z * 1000.0:.0f} mm over the "
            f"{basis_z:.2f} m basis"
            + (f", scaled by the model share (1-w) after the field "
               f"measurement" if theta_weight > 0 else "")]
        if alt is not None:
            drivers.append(
                f"soil-limit source spread: refill diagnostic "
                f"{refill_mm:.0f} mm (primary) vs "
                f"{alt['refill_to_fc_alt_mm']:.0f} mm (pedotransfer "
                "cross-check)")
        else:
            drivers.append(
                "no independent soil-limit cross-check available; range "
                "covers the theta step only and understates soil-map "
                "uncertainty")
        if severe_scenarios:
            drivers.append(
                f"{severe_scenarios} scenario(s) fell below wilting point "
                "and were excluded as source conflict, not averaged")
        drivers.append(
            "root depth, Kc/p and application efficiency are catalog/"
            "caller assumptions held fixed; their uncertainty is not in "
            "this range")
        if max(scenario_depths) - min(scenario_depths) < 0.05 \
                and max(scenario_refills) - min(scenario_refills) >= 0.05:
            drivers.append(
                "every scenario hits the single-dose RAW/TAW bound, so "
                "the dose range collapses to the bound; the uncapped "
                f"need still ranges {min(scenario_refills):.0f}-"
                f"{max(scenario_refills):.0f} mm")
        depth_range = {
            "low_mm": round(min(scenario_depths), 1),
            "high_mm": round(max(scenario_depths), 1),
            # Uncapped need across the same scenarios. When every scenario
            # hits the RAW/TAW bound the dose range collapses to the bound
            # while the need still varies — reporting only the collapsed
            # range would fake certainty, so both are carried.
            "refill_low_mm": round(min(scenario_refills), 1),
            "refill_high_mm": round(max(scenario_refills), 1),
            "dose_range_capped_by_bound": bool(
                max(scenario_depths) - min(scenario_depths) < 0.05
                and max(scenario_refills) - min(scenario_refills) >= 0.05),
            "basis": "declared_sensitivity_scenarios_not_confidence_interval",
            "drivers": drivers,
            "scenario_count": len(scenario_depths),
            "severe_scenarios_excluded": severe_scenarios,
            "theta_step_m3m3": round(theta_step, 4),
        }

    # Split application: the part of the refill above the single-dose
    # bound is a remainder for after re-measurement, not a dose to apply
    # now. No per-method practical maximum is stated: without a measured
    # infiltration rate any drip/flood cap would be invented.
    split_application = None
    if conflict != "severe" and recommended_net is not None \
            and refill_mm > recommended_net + 0.05:
        split_application = {
            "first_dose_mm": round(recommended_net, 1),
            "remainder_mm": round(refill_mm - recommended_net, 1),
            "remainder_condition": (
                "only after re-measuring soil moisture; the remainder is "
                "the refill diagnostic above the RAW/TAW single-dose "
                "bound, not a scheduled second dose"),
        }
    saturation_warning = bool(theta >= theta_fc or saturation_excess_mm > 0)
    if saturation_warning and conflict != "severe":
        reasons.append(
            "profile is at/above field capacity: applying water now "
            "exceeds root-zone storage (drainage/runoff/waterlogging "
            "risk); no dose until depletion reopens storage")

    lr = None
    gross_mm = None
    gross_range = None
    if recommended_net is not None:
        denom = efficiency if efficiency is not None else 1.0
        if ec_water_ds_m is not None and ec_threshold_ds_m is not None:
            lr = leaching_requirement(ec_water_ds_m, ec_threshold_ds_m)
            denom *= (1.0 - lr)
        if efficiency is not None or lr is not None:
            gross_mm = recommended_net / denom
            if depth_range is not None:
                gross_range = {
                    "low_mm": round(depth_range["low_mm"] / denom, 1),
                    "high_mm": round(depth_range["high_mm"] / denom, 1),
                }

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
        "depth_range_mm": depth_range,
        "gross_depth_range_mm": gross_range,
        "split_application": split_application,
        "saturation_warning": saturation_warning,
        "calibration": calibration,
        "field_measurement": meas_info,
        "theta_effective_m3m3": round(float(theta), 3),
        # No infiltration-rate data exists per field/method, so no
        # practical per-method maximum dose is claimed.
        "method_max_mm": None,
        "method_max_reason": (
            "unavailable: no measured infiltration rate for this "
            "field/method; the RAW/TAW bound and split remainder govern"),
        # R14: published Delta clay envelope check (informational; the
        # soil-limit inputs themselves are never overwritten).
        "delta_soil_plausibility": soil_limits_plausibility(
            theta_fc, theta_wp, clay_pct),
    }
