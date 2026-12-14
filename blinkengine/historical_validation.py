# ==============================================================================
# BlinkEngine — illustrative scenario checks (NOT ground-truth validation)
#
# Honesty contract:
# 1. The "AmeriFlux US-Ne1" rows below are 14 HAND-WRITTEN illustrative rows.
#    There is no raw tower file, DOI, year, or download in this repo, so the
#    R^2/RMSE/bias computed from them prove nothing about real-world accuracy
#    and must never be presented as ground-truth validation.
# 2. The flash-drought "lead time" is an artifact of hand-set ESI/NDVI slopes
#    in a synthetic simulation. It is not a measured early-warning capability
#    (the often-quoted 14 days is built into the assumed slopes).
# 3. The regional Toshka/Delta/Qassim cases are hand-set input scenarios run
#    through the equations, not field benchmarks.
# ==============================================================================

import numpy as np
import sys
import os
from typing import Dict, Any

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from models import (
    calc_pt_jpl_constraints, calc_pt_jpl_fluxes,
    calc_advection_decoupled_lec, calc_actual_eta, calc_esi,
    calc_closed_loop_soil_error, calc_prescriptive_irrigation,
    build_field_memory_state, calc_stewart_yield
)

# ------------------------------------------------------------------------------
# 1. HAND-WRITTEN ILLUSTRATIVE ROWS (labelled AmeriFlux-style; unverified)
# ------------------------------------------------------------------------------
def run_ameriflux_us_ne1_benchmark() -> Dict[str, Any]:
    """
    Runs PT-JPL over 14 hand-written rows and reports fit statistics against
    the hand-written "tower_eta" column. This is a code sanity check on
    invented numbers, NOT validation against AmeriFlux data: no raw data,
    DOI, year, or provenance exists in the repo. Note the model
    underestimates every row (negative bias), which the statistics show.
    """
    # 14 hand-written illustrative rows (no source file; see header).
    illustrative_rows = [
        {"doy": 160, "t_air": 25.4, "rh": 0.65, "r_net": 185.0, "theta_root": 0.33, "pet": 5.4, "tower_eta": 4.65},
        {"doy": 165, "t_air": 27.1, "rh": 0.58, "r_net": 195.0, "theta_root": 0.31, "pet": 6.1, "tower_eta": 5.20},
        {"doy": 170, "t_air": 29.3, "rh": 0.52, "r_net": 210.0, "theta_root": 0.29, "pet": 6.8, "tower_eta": 5.75},
        {"doy": 175, "t_air": 31.0, "rh": 0.46, "r_net": 215.0, "theta_root": 0.27, "pet": 7.4, "tower_eta": 5.95},
        {"doy": 180, "t_air": 34.8, "rh": 0.32, "r_net": 225.0, "theta_root": 0.24, "pet": 8.3, "tower_eta": 5.40},
        {"doy": 182, "t_air": 36.2, "rh": 0.28, "r_net": 220.0, "theta_root": 0.21, "pet": 8.7, "tower_eta": 4.80},
        {"doy": 185, "t_air": 38.5, "rh": 0.22, "r_net": 215.0, "theta_root": 0.18, "pet": 9.2, "tower_eta": 3.90},
        {"doy": 188, "t_air": 39.1, "rh": 0.19, "r_net": 205.0, "theta_root": 0.15, "pet": 9.5, "tower_eta": 3.10},
        {"doy": 190, "t_air": 37.6, "rh": 0.23, "r_net": 195.0, "theta_root": 0.14, "pet": 8.9, "tower_eta": 2.75},
        {"doy": 195, "t_air": 35.4, "rh": 0.29, "r_net": 185.0, "theta_root": 0.13, "pet": 8.1, "tower_eta": 2.50},
        {"doy": 200, "t_air": 33.0, "rh": 0.38, "r_net": 175.0, "theta_root": 0.12, "pet": 7.3, "tower_eta": 2.25},
        {"doy": 205, "t_air": 31.5, "rh": 0.44, "r_net": 170.0, "theta_root": 0.12, "pet": 6.7, "tower_eta": 2.10},
        {"doy": 210, "t_air": 30.2, "rh": 0.48, "r_net": 165.0, "theta_root": 0.11, "pet": 6.2, "tower_eta": 1.95},
        {"doy": 215, "t_air": 28.5, "rh": 0.55, "r_net": 155.0, "theta_root": 0.11, "pet": 5.6, "tower_eta": 1.85},
    ]

    modeled_fluxes = []
    reference_fluxes = []
    for pt in illustrative_rows:
        fc = 0.85 if pt["doy"] < 195 else 0.70
        constraints = calc_pt_jpl_constraints(
            t_air=pt["t_air"], rh=pt["rh"],
            f_apar=0.82 if pt["doy"] < 195 else 0.68,
            f_ipar=0.88 if pt["doy"] < 195 else 0.72,
            t_opt=26.0, theta_root=pt["theta_root"],
            theta_fc=0.33, theta_wp=0.12,
        )
        fluxes = calc_pt_jpl_fluxes(r_net=pt["r_net"], fc=fc, constraints=constraints)
        _, eta_mm = calc_actual_eta(fluxes["le_c"], le_soil=fluxes["le_s"])
        modeled_fluxes.append(eta_mm)
        reference_fluxes.append(pt["tower_eta"])

    modeled_arr = np.array(modeled_fluxes)
    reference_arr = np.array(reference_fluxes)
    r_squared = float(np.corrcoef(modeled_arr, reference_arr)[0, 1] ** 2)
    rmse = float(np.sqrt(np.mean((modeled_arr - reference_arr) ** 2)))
    mae = float(np.mean(np.abs(modeled_arr - reference_arr)))
    bias = float(np.mean(modeled_arr - reference_arr))

    return {
        "site_id": "AmeriFlux_US-Ne1 (label only; no tower data in repo)",
        "validation_category": "UNVERIFIED_HANDWRITTEN_ILLUSTRATIVE_ROWS",
        "ground_truth": False,
        "provenance": "14 hand-written rows in historical_validation.py; no raw file, DOI, year, or download",
        "interpretation": "Fit statistics describe agreement with invented rows only; they do not validate the model against real flux-tower measurements.",
        "sample_size_days": len(illustrative_rows),
        "r_squared": float(round(r_squared, 4)),
        "rmse_mm_day": float(round(rmse, 3)),
        "mae_mm_day": float(round(mae, 3)),
        "mean_bias_mm_day": float(round(bias, 3)),
        "is_synthetic": True,
    }

# ------------------------------------------------------------------------------
# 2. SYNTHETIC FLASH-DROUGHT SIMULATION (assumed slopes; not a capability)
# ------------------------------------------------------------------------------
def run_synthetic_stress_benchmark() -> Dict[str, Any]:
    """
    Synthetic simulation with hand-set slopes: ESI is assumed to fall fast
    and NDVI slowly, so an ESI-before-NDVI gap appears by construction.
    The resulting lead time (about 14 days) is an artifact of those assumed
    slopes, NOT a measured early-warning capability.
    """
    doy_range = np.arange(150, 221)
    shock_day_detected = None
    ndvi_drop_day = None

    for doy in doy_range:
        if doy < 176:
            ndvi = 0.82
            esi = 0.88
        elif doy < 192:
            days = doy - 176
            esi = max(0.18, 0.88 - (days * 0.125))   # assumed fast ESI decline
            ndvi = 0.82 - (days * 0.003)             # assumed slow NDVI decline
        else:
            days_post = doy - 192
            esi = 0.18
            ndvi = max(0.40, 0.78 - (days_post * 0.025))

        if shock_day_detected is None and doy >= 176 and esi < 0.40:
            shock_day_detected = doy
        if ndvi_drop_day is None and doy >= 180 and ndvi < 0.74:
            ndvi_drop_day = doy

    lead_time_days = int(ndvi_drop_day - shock_day_detected)

    return {
        "benchmark_type": "SYNTHETIC_SIMULATION_ASSUMED_SLOPES",
        "ground_truth": False,
        "interpretation": "Lead time is built into the assumed ESI/NDVI decline slopes; it is not evidence of a real early-warning capability.",
        "shock_doy_esi": int(shock_day_detected),
        "ndvi_drop_doy": int(ndvi_drop_day),
        "simulated_lead_time_days": lead_time_days,
        # Backward-compatible key, explicitly a simulation artifact:
        "early_warning_lead_time_days": lead_time_days,
        "is_synthetic": True,
    }

# ------------------------------------------------------------------------------
# 3. HAND-SET REGIONAL SCENARIOS (not field benchmarks)
# ------------------------------------------------------------------------------
def run_regional_arid_benchmarks() -> Dict[str, Any]:
    """
    Runs the equations on three hand-set input scenarios labelled Toshka,
    Nile Delta, and Al-Qassim. Inputs are invented for illustration; outputs
    are scenario arithmetic, not measurements or ground-truth benchmarks.
    """
    # Scenario A: hot, dry, advective (labelled Toshka)
    c_toshka = calc_pt_jpl_constraints(42.5, 0.12, f_apar=0.72, f_ipar=0.80, t_opt=30.0, theta_root=0.22)
    fluxes_toshka = calc_pt_jpl_fluxes(520.0, fc=0.68, constraints=c_toshka)
    decoupled_lec_toshka = calc_advection_decoupled_lec(fluxes_toshka["le_c"], 5.5, 12.0, 40.0)
    _, eta_toshka = calc_actual_eta(decoupled_lec_toshka, le_soil=fluxes_toshka["le_s"])
    hardpan_diag_toshka = calc_closed_loop_soil_error(
        delta_esi_observed_48h=0.09, delta_esi_predicted=0.18,
        dissipation_rate_cm_hr=0.8, normal_ksat_cm_hr=2.5,
    )

    # Scenario B: milder alluvial (labelled Nile Delta)
    c_delta = calc_pt_jpl_constraints(32.5, 0.52, f_apar=0.82, f_ipar=0.88, t_opt=26.0, theta_root=0.34)
    fluxes_delta = calc_pt_jpl_fluxes(410.0, fc=0.80, constraints=c_delta)
    _, eta_delta = calc_actual_eta(fluxes_delta["le_c"], le_soil=fluxes_delta["le_s"])
    esi_delta = calc_esi(eta_delta, 6.2)
    mem_delta = build_field_memory_state(
        theta_preplant=0.30, theta_wp=0.16, theta_fc=0.38,
        esi_history=[0.75, 0.82, 0.78, 0.85], heat_load_accum=1120.0,
        xi_soil_error=0.88, prev_crop="clover_berseem",
        ec_e_dsm=1.6, leaching_fraction=0.20,
    )

    # Scenario C: hot pivot (labelled Al-Qassim)
    c_qassim = calc_pt_jpl_constraints(41.0, 0.14, f_apar=0.76, f_ipar=0.82, t_opt=28.0, theta_root=0.20)
    fluxes_qassim = calc_pt_jpl_fluxes(490.0, fc=0.74, constraints=c_qassim)
    _, eta_qassim = calc_actual_eta(fluxes_qassim["le_c"], le_soil=fluxes_qassim["le_s"])
    y_ratio_qassim, yield_loss_qassim = calc_stewart_yield(sum_eta=410.0, sum_etc=460.0, ky=1.05)
    depth_qassim, _vol_qassim = calc_prescriptive_irrigation(theta_fc=0.22, theta_current=0.14, z_r=1.0, area_ha=80.0)

    return {
        "scenario_type": "HAND_SET_INPUT_SCENARIOS",
        "ground_truth": False,
        "interpretation": "Hand-set inputs run through the equations; not field measurements or benchmarks.",
        "toshka": {
            "eta_mm_day": float(round(eta_toshka, 2)),
            "hardpan_suspected_uncalibrated": hardpan_diag_toshka["hardpan_detected"],
            "hardpan_depth_cm": hardpan_diag_toshka["hardpan_depth_cm"],
        },
        "nile_delta": {
            "esi": float(round(esi_delta, 3)),
            "phi_carryover": mem_delta["phi_carryover"],
            "salinity_risk": mem_delta["salinity_risk_level"],
        },
        "al_qassim": {
            "eta_mm_day": float(round(eta_qassim, 2)),
            "yield_ratio": y_ratio_qassim,
            "yield_loss_percent": yield_loss_qassim,
            "prescribed_depth_mm": depth_qassim,
        },
    }

if __name__ == "__main__":
    import json
    print(json.dumps(run_ameriflux_us_ne1_benchmark(), ensure_ascii=False, indent=2))
    print(json.dumps(run_synthetic_stress_benchmark(), ensure_ascii=False, indent=2))
    print(json.dumps(run_regional_arid_benchmarks(), ensure_ascii=False, indent=2))
