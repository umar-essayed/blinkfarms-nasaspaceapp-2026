"""R14 Delta calibration + Kalman assimilation + reference verification.

Honesty frame: no equation here is claimed as invented. FAO-56 /
Saxton-Rawls remain the governing published methods. What is tested:
(1) wheat Kc magnitudes come from the published Sakha field study with
its range carried, and non-wheat crops are explicitly not locally
calibrated; (2) field-measurement assimilation is a scalar Kalman
update under declared variances whose posterior sigma provably shrinks
and whose gain decays with reading age; (3) engine arithmetic matches
hand-computed reference cases from the published formulas (arithmetic
verification, NOT field validation); (4) physical bounds
depth <= RAW <= TAW hold across an input grid including measurements.
"""
import os
import sys
from datetime import datetime, timedelta, timezone

import pytest

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
ENGINE_ROOT = os.path.abspath(os.path.join(CURRENT_DIR, ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

from agronomy import (  # noqa: E402
    assess_soil_water, kc_at_dap, leaching_requirement, p_adjusted,
)
from delta_calibration import (  # noqa: E402
    DELTA_CLAY_SITES, assimilate_theta, delta_clay_envelope,
    delta_kc_at_dap, soil_limits_plausibility,
)
from live_engine import compute_live_recommendations  # noqa: E402
from master_crop_database import get_crop  # noqa: E402

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)
TANTA = dict(theta=0.20, theta_fc=0.323, theta_wp=0.163, z_r_m=1.4,
             p_table=0.55, theta_profile_depth_m=0.81,
             theta_fc_alt=0.29, theta_wp_alt=0.19)


# --- 1. Delta wheat Kc (Saffan et al. 2025, Sakha) ---------------------

def test_delta_wheat_kc_matches_published_sakha_ranges():
    wheat = get_crop("wheat")  # catalog stages 20/35/50/35
    ini = delta_kc_at_dap(wheat, 10)
    assert ini["kc_range"] == [0.43, 0.68]
    assert ini["kc"] == pytest.approx(0.555)
    mid = delta_kc_at_dap(wheat, 80)
    assert mid["kc_range"] == [0.94, 1.11]
    assert mid["kc"] == pytest.approx(1.025)
    end = delta_kc_at_dap(wheat, 140)
    assert end["kc_range"] == [0.40, 0.64]
    assert end["kc"] == pytest.approx(0.52)
    assert "Saffan" in ini["kc_reference"]
    assert "stage lengths are catalog" in ini["kc_limitations"]


def test_delta_kc_deviation_from_catalog_is_quantified_not_hidden():
    wheat = get_crop("wheat")
    # Catalog ini 0.35 vs measured Delta midpoint 0.555 (+59%): the
    # generic value understates early-season wheat ETc in the Delta,
    # matching the paper's FAO-56-underestimates-ini finding.
    assert delta_kc_at_dap(wheat, 10)["kc"] / kc_at_dap(wheat, 10)["kc"] \
        == pytest.approx(1.586, abs=0.01)
    # Catalog mid 1.15 vs measured 1.025 (-11%): generic overstates mid.
    assert delta_kc_at_dap(wheat, 80)["kc"] / kc_at_dap(wheat, 80)["kc"] \
        == pytest.approx(0.891, abs=0.01)


def test_no_local_kc_claim_for_crops_without_a_study():
    for crop_id in ("maize", "cotton", "clover_berseem", "rice", "potato"):
        assert delta_kc_at_dap(get_crop(crop_id), 60) is None


# --- 2. Kalman assimilation --------------------------------------------

def test_kalman_posterior_between_prior_and_reading_sigma_shrinks():
    a = assimilate_theta(0.20, 0.26, age_days=0.25)
    assert 0.20 < a["theta_posterior_m3m3"] < 0.26
    assert a["theta_posterior_m3m3"] == pytest.approx(0.2515, abs=0.001)
    assert a["kalman_gain"] == pytest.approx(0.858, abs=0.01)
    assert a["sigma_posterior_m3m3"] < a["sigma_prior_m3m3"]
    assert a["sigma_posterior_m3m3"] == pytest.approx(0.0188, abs=0.001)
    assert "declared" in a["assumptions"]
    assert "not_measured_errors" in a["method"]


def test_kalman_gain_decays_with_age_and_better_probe_wins():
    gains = [assimilate_theta(0.20, 0.26, d)["kalman_gain"]
             for d in (0, 1, 3, 6, 14)]
    assert gains == sorted(gains, reverse=True)
    assert gains[0] == pytest.approx(0.862, abs=0.01)
    assert gains[2] == pytest.approx(0.51, abs=0.03)   # 3 days
    assert gains[3] == pytest.approx(0.23, abs=0.03)   # 6 days
    lab = assimilate_theta(0.20, 0.26, 0, sigma_meas=0.01)
    hand = assimilate_theta(0.20, 0.26, 0, sigma_meas=0.06)
    assert lab["kalman_gain"] > 0.95 > hand["kalman_gain"]
    assert lab["sigma_posterior_m3m3"] < hand["sigma_posterior_m3m3"]


def test_kalman_rejects_impossible_inputs():
    for args in [(1.2, 0.26, 0), (0.20, -0.1, 0), (0.20, 0.26, -1)]:
        with pytest.raises(ValueError):
            assimilate_theta(*args)
    with pytest.raises(ValueError):
        assimilate_theta(0.20, 0.26, 0, sigma_meas=0.5)


def test_assimilation_narrows_depth_range_by_its_own_arithmetic():
    plain = assess_soil_water(**TANTA)
    meas = {"theta_m3m3": 0.26,
            "theta_measured_at": (NOW - timedelta(hours=6)).isoformat()}
    a = assess_soil_water(**TANTA, field_measurement=meas, now=NOW)
    info = a["field_measurement"]
    assert info["weighting"].startswith("scalar_kalman")
    assim = info["assimilation"]
    assert assim["sigma_posterior_m3m3"] < assim["sigma_prior_m3m3"]
    assert info["theta_weight"] == pytest.approx(assim["kalman_gain"],
                                                 abs=0.001)
    plain_w = (plain["depth_range_mm"]["refill_high_mm"]
               - plain["depth_range_mm"]["refill_low_mm"])
    meas_w = (a["depth_range_mm"]["refill_high_mm"]
              - a["depth_range_mm"]["refill_low_mm"])
    assert meas_w < plain_w
    # Declared reading accuracy is honoured end to end.
    precise = assess_soil_water(
        **TANTA, now=NOW, field_measurement={
            **meas, "theta_sigma_m3m3": 0.01})
    assert precise["field_measurement"]["theta_weight"] > \
        info["theta_weight"]
    with pytest.raises(ValueError):
        assess_soil_water(**TANTA, now=NOW, field_measurement={
            **meas, "theta_sigma_m3m3": 0.5})


# --- 3. Reference arithmetic (published formulas, hand-computed) -------

def test_reference_taw_raw_kafr_elsheikh_clay():
    # Agriculture 2022 Kafrelsheikh clay FC 40.66% WP 21.33% (AWC 19.33).
    # Hand calc: TAW = 1000*(0.4066-0.2133)*0.81 = 156.6 mm.
    # p (FAO-56 Eq.62, p_table 0.55, ETc 2.26) = 0.55+0.04*(5-2.26)=0.660.
    # RAW = 0.660*156.6 = 103.3 mm.
    a = assess_soil_water(0.30, 0.4066, 0.2133, 0.9, p_table=0.55,
                          etc_mm_day=2.26, theta_profile_depth_m=0.81)
    assert a["taw_mm"] == pytest.approx(156.6, abs=0.2)
    assert a["p_used"] == pytest.approx(0.660, abs=0.001)
    assert a["raw_mm"] == pytest.approx(103.3, abs=0.3)
    # Depletion = (0.4066-0.30)*810 = 86.3 mm <= RAW, so dose = depletion.
    assert a["recommended_net_mm"] == pytest.approx(86.3, abs=0.2)
    assert a["capped_by_raw"] is False


def test_reference_p_adjustment_and_leaching():
    assert p_adjusted(0.55, 7.0) == pytest.approx(0.47)   # Eq. 62
    assert p_adjusted(0.55, 5.0) == pytest.approx(0.55)
    assert p_adjusted(0.55, None) == pytest.approx(0.55)
    # Ayers & Westcot LR = ECw/(5*ECe-ECw) = 1/(30-1) = 0.0345.
    assert leaching_requirement(1.0, 6.0) == pytest.approx(0.0345, abs=0.001)


def test_reference_kc_curve_development_midpoint():
    wheat = get_crop("wheat")
    # Dev stage 20-55 d; at 37.5 d frac=0.5: catalog Kc=(0.35+1.15)/2=0.75,
    # Delta Kc=(0.555+1.025)/2=0.79.
    assert kc_at_dap(wheat, 37.5)["kc"] == pytest.approx(0.75)
    assert delta_kc_at_dap(wheat, 37.5)["kc"] == pytest.approx(0.79)


def test_physical_bounds_hold_across_grid_with_measurements():
    meas = {"theta_m3m3": 0.28, "theta_measured_at": NOW.isoformat()}
    checked = 0
    for theta in (0.10, 0.16, 0.20, 0.26, 0.34, 0.42):
        for fc, wp in ((0.323, 0.163), (0.4066, 0.2133), (0.12, 0.05)):
            for p in (0.35, 0.55, None):
                for fm in (None, meas):
                    a = assess_soil_water(
                        theta, fc, wp, 1.2, p_table=p, etc_mm_day=3.0,
                        theta_profile_depth_m=0.81,
                        field_measurement=fm, now=NOW)
                    if a["recommended_net_mm"] is not None:
                        assert a["recommended_net_mm"] <= a["taw_mm"] + 0.05
                        if a["raw_mm"] is not None:
                            assert a["recommended_net_mm"] <= \
                                a["raw_mm"] + 0.05
                        rng = a["depth_range_mm"]
                        assert rng["low_mm"] <= a["recommended_net_mm"] \
                            <= rng["high_mm"] + 0.05
                        checked += 1
    assert checked > 50


# --- 4. Delta clay envelope ---------------------------------------------

def test_delta_clay_envelope_from_published_sites():
    env = delta_clay_envelope()
    assert env["site_count"] == 4
    assert env["fc_pct_range"] == [32.55, 40.80]
    assert env["wp_pct_range"] == [16.11, 22.21]
    assert env["awc_pct_range"] == [16.44, 19.33]
    for site in DELTA_CLAY_SITES:
        assert site["reference"]  # every site citable, none invented


def test_soil_plausibility_flags_outliers_never_overwrites():
    # Tanta-like SoilGrids limits sit inside the published envelope.
    ok = soil_limits_plausibility(0.323, 0.163, clay_pct=55.0)
    assert ok["inside_envelope"] is True and ok["flags"] == []
    # Sandy limits on a claimed Delta clay field must flag.
    bad = soil_limits_plausibility(0.12, 0.05, clay_pct=55.0)
    assert bad["inside_envelope"] is False and len(bad["flags"]) == 3
    # Not applicable to genuinely sandy fields.
    na = soil_limits_plausibility(0.12, 0.05, clay_pct=8.0)
    assert na["applicable"] is False and na["flags"] == []
    a = assess_soil_water(**TANTA, clay_pct=55.0)
    assert a["delta_soil_plausibility"]["inside_envelope"] is True


# --- 5. Live engine wiring ----------------------------------------------

def _bundle(et0=2.2):
    def rec(v, unit="x"):
        return {"value": v, "unit": unit, "is_degraded": False}
    return {"inputs": {
                "theta_root_0_81_m3m3": rec(0.20, "m3/m3"),
                "theta_root_7d_ago_m3m3": rec(0.20, "m3/m3"),
                "theta_fc_soilgrids_m3m3": rec(0.323, "m3/m3"),
                "theta_wp_soilgrids_m3m3": rec(0.163, "m3/m3"),
                "soil_clay_pct": rec(55.0, "%"),
                "soil_sand_pct": rec(20.0, "%"),
                "soil_soc_g_kg": rec(12.0, "g/kg"),
                "et0_today_mm_day": rec(et0, "mm/day"),
                "t_air_c": rec(18.6, "degC"), "rh_pct": rec(35.0, "%"),
                "wind_speed_10m_ms": rec(3.0, "m/s"),
                "shortwave_radiation_wm2": rec(400.0, "W/m2"),
                "precip_forecast_next_24h_mm": rec(0.0, "mm"),
                "precip_current_mm": rec(0.0, "mm")},
            "hourly": [], "daily": [], "coordinates": [30.85, 31.05],
            "source_status": {}, "grid": None, "nasa_observation": None}


def test_live_wheat_etc_uses_delta_kc_maize_stays_catalog():
    wheat = compute_live_recommendations(
        _bundle(), {"z_r_m": 1.2, "crop_id": "wheat",
                    "days_after_planting": 80}, now=NOW)
    etc = wheat["recommendations"]["etc"]
    assert etc["kc"] == pytest.approx(1.025)          # Sakha midpoint
    assert etc["value"] == pytest.approx(2.2 * 1.025, abs=0.01)
    sources = [a["source"] for a in etc["assumptions"]]
    assert any("saffan" in s for s in sources)
    assert any("Saffan" in s for s in sources)        # published range
    assert any("Sakha" in lim for lim in etc["limitations"])

    maize = compute_live_recommendations(
        _bundle(), {"z_r_m": 1.4, "crop_id": "maize",
                    "days_after_planting": 80}, now=NOW)
    etc_m = maize["recommendations"]["etc"]
    assert etc_m["kc"] == pytest.approx(1.20)         # catalog, unchanged
    assert any("not locally calibrated" in lim
               for lim in etc_m["limitations"])
