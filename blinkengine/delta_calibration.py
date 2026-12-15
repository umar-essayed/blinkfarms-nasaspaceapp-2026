# ==============================================================================
# BlinkEngine — Nile Delta calibration layer (R14)
#
# WHAT THIS IS / IS NOT
# ---------------------
# This module contains NO invented equations and NO claimed invention.
# The governing equations remain the published standard ones used in
# agronomy.py (FAO-56 Kc curve / TAW / RAW, Saxton-Rawls cross-check).
# The engineering contribution here is narrower and defensible:
#
#   1. Local parameterisation: where a peer-reviewed Egyptian field
#      study exists, its published parameter range replaces the generic
#      catalog estimate, with the range carried through the output
#      instead of a single point. Where no local study was found, the
#      code says so explicitly instead of dressing a generic value as
#      "Delta calibrated".
#   2. Measurement assimilation: a scalar Kalman / Bayesian update with
#      declared error variances replaces the R11 ad-hoc blending weight.
#      The variances are declared assumptions (no field error statistics
#      exist for this deployment), so the posterior is a principled
#      weighting, not a measured accuracy claim.
#   3. Plausibility envelope: published Delta clay soil-water constants
#      are used only to flag soil-limit inputs that fall outside every
#      published local measurement — never to overwrite a soil source.
#
# REFERENCES (real, verifiable; see docs/AGRONOMY_SOURCES.md R14 section)
# ----------------------------------------------------------------------
# [Saffan2025] Saffan, Belal, Omar & Mosaad (2025), "Adjusted Crop
#   Coefficient for Wheat Using Energy Balance Systems in North Nile
#   Delta of Egypt", Egyptian Journal of Soil Science 65(2):1151-1165.
#   Sakha Agricultural Research Station, 4.2 ha, seasons 2022/23-2024/25,
#   energy-balance ETa vs FAO Penman-Monteith ET0. Wheat Kc ranges:
#   ini 0.43-0.68, dev 0.75-1.02, mid 0.94-1.11, end 0.40-0.64.
#   Finding: FAO-56 underestimates ini/end, slightly overestimates mid.
# [Kafr2022] Agriculture 2022, 12, 1164 (Kafrelsheikh University farm,
#   North Delta; clay 58.8%, bulk density 1.23 g/cm3): FC 40.66%,
#   WP 21.33%, available water 19.33% as reported.
# [Sakha2019] Sakha Agricultural Research Station clay (mean 0-60 cm,
#   clay 50.5%, bulk density 1.21 Mg/m3): FC 40.80%, WP 22.17%,
#   available water 18.63% as reported.
# [Kafr2014] Misr J. Ag. Eng. 31(3):765-780 (Kafrelsheikh clay, mean
#   0-60 cm, clay 52.67%): FC 40.61%, WP 22.21%, available water 18.39%
#   as reported.
# [Itai2008] Tishreen Univ. J. 30(5) 2008 (Itai El Baroud ancient Delta
#   clay, clay ~54%): FC ~32.55% (mean of 0.2/0.5 bar), PWP 16.11%
#   (~14 bar), available water ~16.44% as reported.
#
# Basis caution: the soil papers report soil-water constants in %;
# whether each figure is volumetric or gravimetric is not stated
# uniformly in the accessible text, so these values are used ONLY as a
# reported-% plausibility envelope (FC, WP, AWC), never converted and
# never substituted for a field's soil-limit source.
# ==============================================================================

import math
from typing import Any, Dict, List, Optional, Tuple

# --- [Saffan2025] wheat Kc ranges measured in the North Nile Delta.
# Midpoints are used as the point estimate; the published range is
# always carried alongside so the spread is visible, not hidden.
DELTA_WHEAT_KC = {
    "kc_ini": (0.43, 0.68),
    "kc_mid": (0.94, 1.11),
    "kc_end": (0.40, 0.64),
    "kc_dev_observed": (0.75, 1.02),  # observed dev-stage band, info only
    "source": "saffan_etal_2025_sakha_energy_balance_3_seasons",
    "reference": ("Saffan et al. 2025, Egyptian Journal of Soil Science "
                  "65(2):1151-1165, Sakha ARS, North Nile Delta"),
}

# Crops with a local published Kc calibration wired in. Everything else
# is explicitly NOT Delta-calibrated; adding a crop requires a real
# citable field study, not a plausible-looking number.
DELTA_KC_CALIBRATED_CROPS = {"wheat": DELTA_WHEAT_KC}

# --- Published Delta clay soil-water constants (reported %, see basis
# caution above). Envelope use only.
DELTA_CLAY_SITES: List[Dict[str, Any]] = [
    {"site": "Kafrelsheikh University farm, North Delta",
     "clay_pct": 58.8, "fc_pct": 40.66, "wp_pct": 21.33, "awc_pct": 19.33,
     "reference": "Agriculture 2022, 12, 1164"},
    {"site": "Sakha Agricultural Research Station (0-60 cm mean)",
     "clay_pct": 50.5, "fc_pct": 40.80, "wp_pct": 22.17, "awc_pct": 18.63,
     "reference": "Sakha ARS sorghum/cowpea deficit study, 2018-2019 seasons"},
    {"site": "Kafrelsheikh clay (0-60 cm mean)",
     "clay_pct": 52.67, "fc_pct": 40.61, "wp_pct": 22.21, "awc_pct": 18.39,
     "reference": "Misr J. Ag. Eng. 2014, 31(3):765-780"},
    {"site": "Itai El Baroud ancient Delta clay, western Delta",
     "clay_pct": 54.0, "fc_pct": 32.55, "wp_pct": 16.11, "awc_pct": 16.44,
     "reference": "Tishreen Univ. J. 2008, 30(5)"},
]


def _mid(rng: Tuple[float, float]) -> float:
    return (rng[0] + rng[1]) / 2.0


def kc_curve_value(kc_ini: float, kc_mid: float, kc_end: float,
                   stage_days: List[float],
                   days_after_planting: float) -> Tuple[float, str, bool]:
    """FAO-56 single-Kc stage curve (Allen et al. 1998, Ch. 6).

    Returns (kc, stage, past_maturity). Shared by the catalog curve in
    agronomy.py and the Delta-calibrated curve here so the shape can
    never diverge between them.
    """
    dap = float(days_after_planting)
    if not math.isfinite(dap) or dap < 0:
        raise ValueError("days_after_planting must be finite and >= 0")
    stages = [float(d) for d in stage_days]
    if len(stages) != 4 or any(d <= 0 for d in stages):
        raise ValueError("stage_days must be 4 positive lengths")
    bounds = [0.0]
    for d in stages:
        bounds.append(bounds[-1] + d)
    if dap < bounds[1]:
        return kc_ini, "initial", False
    if dap < bounds[2]:
        frac = (dap - bounds[1]) / stages[1]
        return kc_ini + frac * (kc_mid - kc_ini), "development", False
    if dap < bounds[3]:
        return kc_mid, "mid_season", False
    if dap <= bounds[4]:
        frac = (dap - bounds[3]) / stages[3]
        return kc_mid + frac * (kc_end - kc_mid), "late_season", False
    return kc_end, "past_maturity", True


def delta_kc_at_dap(crop: Dict[str, Any],
                    days_after_planting: float) -> Optional[Dict[str, Any]]:
    """Delta-calibrated Kc for crops with a local published study.

    Returns None for every crop without one — the caller must then use
    the catalog estimate and label it as not locally calibrated.
    Stage lengths still come from the catalog (no local phenology
    lengths were published in [Saffan2025]'s accessible record), and
    that limitation is stated in the output.
    """
    calib = DELTA_KC_CALIBRATED_CROPS.get(str(crop.get("id", "")).lower())
    if calib is None:
        return None
    stages = crop["stage_days"]
    kc, stage, past = kc_curve_value(
        _mid(calib["kc_ini"]), _mid(calib["kc_mid"]), _mid(calib["kc_end"]),
        stages, days_after_planting)
    kc_low, _, _ = kc_curve_value(
        calib["kc_ini"][0], calib["kc_mid"][0], calib["kc_end"][0],
        stages, days_after_planting)
    kc_high, _, _ = kc_curve_value(
        calib["kc_ini"][1], calib["kc_mid"][1], calib["kc_end"][1],
        stages, days_after_planting)
    return {
        "kc": round(kc, 3),
        "kc_range": [round(kc_low, 3), round(kc_high, 3)],
        "stage": stage,
        "days_after_planting": float(days_after_planting),
        "season_length_days": float(sum(stages)),
        "past_maturity": past,
        "kc_source": calib["source"],
        "kc_reference": calib["reference"],
        "kc_limitations": (
            "Kc magnitudes measured at Sakha (North Delta) over 3 "
            "seasons; stage lengths are catalog estimates, and the "
            "published range is inter-season spread, not a confidence "
            "interval for this field/variety."),
    }


def delta_clay_envelope() -> Dict[str, Any]:
    """Min/max envelope of the published Delta clay constants above."""
    def env(key: str) -> List[float]:
        vals = [s[key] for s in DELTA_CLAY_SITES]
        return [min(vals), max(vals)]
    return {
        "fc_pct_range": env("fc_pct"),
        "wp_pct_range": env("wp_pct"),
        "awc_pct_range": env("awc_pct"),
        "clay_pct_range": env("clay_pct"),
        "site_count": len(DELTA_CLAY_SITES),
        "basis": "as_reported_percent_envelope_only_not_converted",
    }


def soil_limits_plausibility(theta_fc: float, theta_wp: float,
                             clay_pct: Optional[float] = None
                             ) -> Dict[str, Any]:
    """Flag soil-limit inputs outside every published Delta clay site.

    Only meaningful for Delta clay fields (clay >= 40% when texture is
    known). This never modifies the inputs; it reports whether the
    FC/WP/AWC triple is inside the published local envelope so a
    soil-map value that no Delta clay measurement resembles is visible
    instead of silently trusted. AWC is the most robust comparator
    because it is basis-consistent within each paper.
    """
    env = delta_clay_envelope()
    fc_pct, wp_pct = theta_fc * 100.0, theta_wp * 100.0
    awc_pct = fc_pct - wp_pct
    applicable = clay_pct is None or clay_pct >= 40.0
    flags: List[str] = []
    if applicable:
        if not (env["fc_pct_range"][0] - 2.0 <= fc_pct
                <= env["fc_pct_range"][1] + 2.0):
            flags.append(
                f"field capacity {fc_pct:.1f}% is outside the published "
                f"Delta clay envelope {env['fc_pct_range'][0]:.1f}-"
                f"{env['fc_pct_range'][1]:.1f}% (4 sites)")
        if not (env["wp_pct_range"][0] - 2.0 <= wp_pct
                <= env["wp_pct_range"][1] + 2.0):
            flags.append(
                f"wilting point {wp_pct:.1f}% is outside the published "
                f"Delta clay envelope {env['wp_pct_range'][0]:.1f}-"
                f"{env['wp_pct_range'][1]:.1f}% (4 sites)")
        if not (env["awc_pct_range"][0] - 2.0 <= awc_pct
                <= env["awc_pct_range"][1] + 2.0):
            flags.append(
                f"available water capacity {awc_pct:.1f}% is outside the "
                f"published Delta clay envelope {env['awc_pct_range'][0]:.1f}-"
                f"{env['awc_pct_range'][1]:.1f}% (4 sites)")
    return {
        "applicable": applicable,
        "inside_envelope": applicable and not flags,
        "flags": flags,
        "envelope": env,
        "note": ("Plausibility check against published Delta clay "
                 "measurements only; inputs are never overwritten. "
                 "Reported-% basis differs between papers, so a flag "
                 "means 'verify', not 'wrong'."),
    }


# --- Scalar Kalman / Bayesian assimilation of a field theta reading ---
#
# State: true root-zone theta. Prior: modelled theta with declared
# sigma. Observation: user reading with declared sigma that grows with
# age because the soil state drifts away from the reading (crop use,
# drainage, irrigation since). Posterior mean/variance are the standard
# scalar Kalman update:
#     K = P / (P + R_eff);  theta_post = theta_prior + K*(y - theta_prior)
#     P_post = (1 - K) * P
# R_eff = sigma_meas^2 + (drift_per_day * age_days)^2.
#
# Declared sigmas (assumptions, NOT measured error statistics):
# - sigma_model 0.05 m3/m3: modelled theta vs a point reading in Delta
#   clay routinely disagrees by several hundredths (the R8 cross-source
#   conflict); 0.05 declares that scale without claiming a measured RMSE.
# - sigma_meas 0.02 m3/m3 default: typical capacitance-probe class
#   accuracy; a lab gravimetric reading can declare a smaller sigma,
#   a hand-feel estimate a larger one, via theta_sigma_m3m3.
# - drift 0.015 m3/m3/day: order of daily root-zone theta change under
#   ETc 3-6 mm/day over a ~0.8 m profile plus drainage; declared.
# With these, K(age) tracks the R11 declared weight closely (fresh
# ~0.86, 3 d ~0.51, 6 d ~0.23) while giving a posterior variance that
# mathematically narrows the uncertainty range instead of a scaled step
# asserted by hand. Past MEASUREMENT_MAX_AGE_DAYS the caller still
# treats the reading as stale and does not assimilate it.
SIGMA_MODEL_THETA = 0.05
SIGMA_MEAS_THETA_DEFAULT = 0.02
THETA_DRIFT_PER_DAY = 0.015
SIGMA_MEAS_MAX = 0.15


def assimilate_theta(theta_model: float, theta_measured: float,
                     age_days: float,
                     sigma_model: float = SIGMA_MODEL_THETA,
                     sigma_meas: float = SIGMA_MEAS_THETA_DEFAULT,
                     drift_per_day: float = THETA_DRIFT_PER_DAY
                     ) -> Dict[str, Any]:
    """Kalman-update modelled theta with one dated field reading."""
    for name, v in (("theta_model", theta_model),
                    ("theta_measured", theta_measured)):
        if not math.isfinite(float(v)) or not (0.0 <= float(v) <= 1.0):
            raise ValueError(f"{name} must be a volumetric fraction in [0, 1]")
    if age_days < 0:
        raise ValueError("measurement age must be >= 0")
    if not (0.0 < sigma_model <= 0.5):
        raise ValueError("sigma_model must be in (0, 0.5]")
    if not (0.0 < sigma_meas <= SIGMA_MEAS_MAX):
        raise ValueError(f"sigma_meas must be in (0, {SIGMA_MEAS_MAX}]")
    if drift_per_day < 0:
        raise ValueError("drift_per_day must be >= 0")
    p_prior = sigma_model ** 2
    r_eff = sigma_meas ** 2 + (drift_per_day * age_days) ** 2
    gain = p_prior / (p_prior + r_eff)
    theta_post = theta_model + gain * (theta_measured - theta_model)
    p_post = (1.0 - gain) * p_prior
    return {
        "theta_posterior_m3m3": theta_post,
        "kalman_gain": gain,
        "sigma_prior_m3m3": sigma_model,
        "sigma_meas_declared_m3m3": sigma_meas,
        "sigma_meas_effective_m3m3": math.sqrt(r_eff),
        "sigma_posterior_m3m3": math.sqrt(p_post),
        "age_days": float(age_days),
        "method": "scalar_kalman_declared_variances_not_measured_errors",
        "assumptions": (
            f"declared sigma_model={sigma_model:.3f}, "
            f"sigma_meas={sigma_meas:.3f}, drift={drift_per_day:.3f}/day "
            "m3/m3; no field error statistics exist for this deployment, "
            "so the gain is a principled weighting under declared "
            "assumptions, not a measured accuracy."),
    }
