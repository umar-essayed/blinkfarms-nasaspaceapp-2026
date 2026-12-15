"""R8 agronomy realism tests: physical bounds, Kc stages, unit conversions.

Acceptance bounds are agronomic, from FAO-56 (Allen et al. 1998):
- single irrigation depth <= RAW <= TAW; depletion > TAW is impossible
  storage => no depth, urgency only;
- Delta winter wheat ETc ~1-3.5 mm/day, summer maize mid-season ~6-8;
- 1 mm/feddan = 4.20083 m3, 1 mm/ha = 10 m3;
- catalog Kc/water/yield inside FAO-56 Table 12/22 plausible ranges.
"""
import os
import sys
from datetime import datetime, timezone

import numpy as np
import pytest

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
ENGINE_ROOT = os.path.abspath(os.path.join(CURRENT_DIR, ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

from agronomy import (  # noqa: E402
    assess_soil_water, effective_root_depth_m, kc_at_dap,
    leaching_requirement, mm_to_m3, p_adjusted,
)
from master_crop_database import CROPS_BY_ID, get_crop  # noqa: E402
from models import (  # noqa: E402
    calc_ndvi, calc_smart_irrigation_optimizer, simulate_fao56_daily_balance,
)
from crop_rotation_engine import ROTATION_CROPS, simulate_single_season  # noqa: E402
from live_engine import compute_live_recommendations  # noqa: E402

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)


# --- unit conversions -------------------------------------------------------
def test_mm_to_m3_feddan_ha_m2():
    assert mm_to_m3(1.0, area_feddan=1.0) == pytest.approx(4.20083)
    assert mm_to_m3(1.0, area_ha=1.0) == pytest.approx(10.0)
    assert mm_to_m3(50.0, area_m2=4200.83) == pytest.approx(210.04, abs=0.01)
    # 5 feddan x 60 mm = 1260 m3 (typical Delta wheat irrigation volume)
    assert mm_to_m3(60.0, area_feddan=5.0) == pytest.approx(1260.2, abs=0.5)
    with pytest.raises(ValueError):
        mm_to_m3(10.0, area_feddan=1.0, area_ha=1.0)


# --- Kc stage curve ---------------------------------------------------------
def test_kc_curve_wheat_and_maize():
    wheat = get_crop("wheat")  # stages 20/35/50/35, kc .35/1.15/.25
    assert kc_at_dap(wheat, 10)["kc"] == 0.35
    assert kc_at_dap(wheat, 10)["stage"] == "initial"
    dev = kc_at_dap(wheat, 37)  # halfway through development
    assert 0.35 < dev["kc"] < 1.15 and dev["stage"] == "development"
    assert kc_at_dap(wheat, 80)["kc"] == 1.15
    assert kc_at_dap(wheat, 140)["kc"] == pytest.approx(0.25)
    assert kc_at_dap(wheat, 200)["past_maturity"] is True
    maize = get_crop("maize")
    # Summer Delta ET0 ~6.5, mid Kc 1.2 => ETc ~7.8 mm/day (peak, plausible)
    etc_peak = 6.5 * kc_at_dap(maize, 80)["kc"]
    assert 6.0 <= etc_peak <= 8.5
    # Winter Delta ET0 ~2.0, wheat mid => ETc ~2.3 (not summer numbers)
    assert 1.0 <= 2.0 * kc_at_dap(wheat, 80)["kc"] <= 3.5
    with pytest.raises(ValueError):
        kc_at_dap(wheat, -1)


def test_root_depth_growth():
    wheat = get_crop("wheat")  # max 1.2 m, full by day 55
    assert effective_root_depth_m(wheat, 0)["z_r_m"] == pytest.approx(0.30)
    assert effective_root_depth_m(wheat, 55)["z_r_m"] == pytest.approx(1.2)
    assert effective_root_depth_m(wheat, None)["z_r_m"] == 1.2
    assert "no_planting_date" in effective_root_depth_m(wheat, None)["source"]


def test_p_adjusted_fao56_eq62():
    assert p_adjusted(0.55, 5.0) == pytest.approx(0.55)
    assert p_adjusted(0.55, 2.0) == pytest.approx(0.67)   # low demand, more depletion allowed
    assert p_adjusted(0.55, 9.0) == pytest.approx(0.39)   # high demand, irrigate earlier
    assert p_adjusted(0.55, None) == 0.55


# --- the 128.6 mm class: bounded, flagged, never primary --------------------
def test_delta_clay_depth_bounded_by_raw_not_refill():
    # Zagazig-rural live values 2026-12-15: theta .196, SG fc .312 wp .163,
    # clover z_r 0.9 m, p 0.55. Old engine: 104.8 mm primary depth.
    a = assess_soil_water(0.196, 0.312, 0.163, 0.9, p_table=0.55,
                          theta_profile_depth_m=0.81)
    assert a["basis_depth_m"] == 0.81 and a["extrapolation_refused"]
    assert a["taw_mm"] == pytest.approx(120.7, abs=0.5)
    assert a["refill_to_fc_mm"] == pytest.approx(94.0, abs=0.5)  # diagnostic
    assert a["recommended_net_mm"] <= a["raw_mm"] <= a["taw_mm"]
    assert a["capped_by_raw"] is True
    assert a["urgency"] == "irrigate_soon"
    assert any("RAW" in r for r in a["conflict_reasons"])


def test_severe_conflict_theta_below_wilting_point_issues_no_depth():
    # theta below WP => depletion > TAW, impossible storage (128.6 class
    # when extrapolated): urgency only, depth None.
    a = assess_soil_water(0.13, 0.32, 0.17, 1.2, p_table=0.55,
                          theta_profile_depth_m=0.81)
    assert a["recommended_net_mm"] is None
    assert a["recommended_gross_mm"] is None
    assert a["decision"] == "verify_in_field"
    assert a["conflict_level"] == "severe"
    assert a["urgency"] == "irrigate_soon"
    assert a["depletion_mm"] > a["taw_mm"]


def test_normal_scheduling_depths_across_soils():
    # Sandy reclaimed (fc .12 wp .05), tomato z .7 p .4, theta at trigger:
    a = assess_soil_water(0.085, 0.12, 0.05, 0.7, p_table=0.4, etc_mm_day=6.0)
    assert a["taw_mm"] == pytest.approx(49.0)
    assert 10.0 <= a["recommended_net_mm"] <= a["raw_mm"] + 0.1
    # Loam maize mid-season, theta comfortably above trigger:
    b = assess_soil_water(0.24, 0.27, 0.13, 1.3, p_table=0.55, etc_mm_day=7.0)
    assert b["urgency"] == "on_schedule"
    assert b["recommended_net_mm"] == pytest.approx(39.0)
    # At field capacity: zero depth is a real zero, decision says so.
    c = assess_soil_water(0.32, 0.32, 0.17, 1.0, p_table=0.55)
    assert c["recommended_net_mm"] == 0.0
    assert c["decision"] == "no_irrigation_needed"
    # Gross with drip efficiency 0.9 and leaching LR from ECw 1.5/ECe 2.5.
    d = assess_soil_water(0.22, 0.30, 0.15, 1.0, p_table=0.5, efficiency=0.9,
                          ec_water_ds_m=1.5, ec_threshold_ds_m=2.5)
    assert d["leaching_requirement"] == pytest.approx(1.5 / 11.0, abs=0.001)
    assert d["recommended_gross_mm"] > d["recommended_net_mm"] / 0.9


def test_leaching_requirement_rejects_impossible_water():
    assert leaching_requirement(0.5, 6.0) == pytest.approx(0.5 / 29.5, abs=0.001)
    with pytest.raises(ValueError):
        leaching_requirement(8.0, 1.5)  # ECw beyond 5*ECe


def test_optimizer_bounded_and_efficiency_ranges():
    r = calc_smart_irrigation_optimizer(
        theta_fc=0.32, theta_current=0.20, theta_wp=0.17, z_r_m=1.2,
        area_feddan=5.0, irrigation_system="flood", p_depletion=0.55)
    assert r["prescribed_depth_mm"] is not None
    assert r["net_depth_mm"] <= r["raw_mm"] + 0.1
    assert r["efficiency_factor"] == 0.60
    severe = calc_smart_irrigation_optimizer(
        theta_fc=0.32, theta_current=0.12, theta_wp=0.17, z_r_m=1.2,
        area_feddan=5.0, irrigation_system="drip", p_depletion=0.55)
    assert severe["prescribed_depth_mm"] is None
    assert severe["decision"] == "verify_in_field"
    assert severe["urgency"] == "irrigate_soon"


# --- FAO-56 daily balance ---------------------------------------------------
def test_daily_balance_wheat_winter_delta():
    days = 140
    et0 = np.linspace(1.8, 4.2, days)          # Delta Nov-Mar ramp
    wheat = get_crop("wheat")
    kc = np.array([kc_at_dap(wheat, d)["kc"] for d in range(days)])
    out = simulate_fao56_daily_balance(
        days, et0, np.zeros(days), kc, theta_fc=0.36, theta_wp=0.22,
        z_r=1.2, p_depletion=0.55, initial_depletion=20.0,
        auto_irrigate=True)
    seasonal_etc = float(np.sum(kc * et0))
    assert 300.0 <= seasonal_etc <= 550.0       # wheat seasonal ETc, Delta
    assert out["taw"] == pytest.approx(168.0)   # (0.36-0.22)*1200
    assert np.all(out["dr"] <= out["taw"] + 1e-6)
    assert np.all(out["ks"] >= 0.0) and np.all(out["ks"] <= 1.0)
    # Irrigation events are RAW-scale, not 120+ mm dumps.
    events = out["irrigation"][out["irrigation"] > 0]
    assert len(events) >= 3 and np.all(events <= 130.0)


def test_daily_balance_rejects_bad_inputs_and_ks_hits_zero():
    with pytest.raises(ValueError):
        simulate_fao56_daily_balance(5, np.ones(5), np.zeros(5), np.ones(5),
                                     0.20, 0.25, 1.0, 0.5, 0.0)  # fc<wp
    with pytest.raises(ValueError):
        simulate_fao56_daily_balance(5, -np.ones(5), np.zeros(5), np.ones(5),
                                     0.32, 0.17, 1.0, 0.5, 0.0)  # negative ET0
    out = simulate_fao56_daily_balance(
        60, np.full(60, 7.0), np.zeros(60), np.full(60, 1.2),
        0.12, 0.05, 0.7, 0.4, 40.0)  # sand, no irrigation: stress to zero ETa
    # Ks -> 0 as Dr -> TAW (asymptotic in the daily recursion; the old
    # 0.05 floor kept transpiring 5% forever from an empty profile).
    assert out["ks"][-1] < 0.01
    assert out["eta"][-1] < 0.1


# --- catalog plausibility ---------------------------------------------------
def test_catalog_agronomic_ranges():
    for cid, c in CROPS_BY_ID.items():
        assert 0.1 <= c["kc_ini"] <= 1.2, cid
        assert 0.5 <= c["kc_mid"] <= 1.4, cid
        # Seasonal water need vs stage-Kc integral at a Delta ET0 of
        # 2-7 mm/day must be the same order of magnitude (no 10x errors).
        kc_days = sum(d * k for d, k in zip(
            c["stage_days"], [c["kc_ini"], (c["kc_ini"] + c["kc_mid"]) / 2,
                              c["kc_mid"], (c["kc_mid"] + c["kc_end"]) / 2]))
        implied_et0 = c["water_need_mm"] / kc_days
        assert 1.0 <= implied_et0 <= 9.0, (cid, implied_et0)


# --- rotation yield is no longer zero / inconsistent ------------------------
def test_rotation_yield_consistent_with_economics():
    season, _ = simulate_single_season(
        ROTATION_CROPS["wheat"], 1, "winter", {}, 6500, 0, 0, {})
    assert season["yieldActualTonHa"] > 0
    assert season["yieldActualTonHa"] == pytest.approx(
        season["economics"]["actual_yield_ya_ton_ha"])
    # Wheat potential 2.9 t/feddan = 6.9 t/ha at ratio 1.0.
    assert season["yieldActualTonHa"] == pytest.approx(2.9 / 0.420083, abs=0.05)
    assert season["yieldBiomassTonHa"] > season["yieldActualTonHa"]
    assert season["failureRiskBasis"].startswith("stewart")


def test_rotation_extra_water_is_charged_not_free():
    # Rice uses more than the 6500 m3/ha baseline: signed saving < 0.
    # R9: pumping/profit money is unavailable (unverified prices), so no
    # EGP figure is produced for the extra water either.
    thirsty, _ = simulate_single_season(
        ROTATION_CROPS["rice"], 2, "summer", {}, 6500, 0, 0, {})
    assert thirsty["waterSavedVsBaselineM3Feddan"] < 0
    assert thirsty["economics"]["status"] == "unavailable_no_user_inputs"
    assert "water_pumping_savings_egp" not in thirsty["economics"]
    assert thirsty["netIncomeUsdHa"] is None


# --- NDVI zero is not a measurement -----------------------------------------
def test_ndvi_zero_reflectance_raises():
    with pytest.raises(ValueError):
        calc_ndvi(0.0, 0.0)
    assert calc_ndvi(0.65, 0.12) == pytest.approx(0.688, abs=0.001)


# --- live engine: ETc from planting date, bounded depth, spray gusts -------
def _bundle(theta=0.196, fc=0.312, wp=0.163, gust=3.0):
    def rec(v, unit="x"):
        return {"value": v, "unit": unit, "is_degraded": False}
    hourly = [{"time": f"2026-12-{15 + (12 + i) // 24:02d}T{(12 + i) % 24:02d}:00:00+00:00",
               "wind_speed_10m_ms": 2.0, "wind_gusts_10m_ms": gust,
               "t_air_c": 20.0, "precip_mm": 0.0} for i in range(1, 49)]
    return {"inputs": {
                "theta_root_0_81_m3m3": rec(theta, "m3/m3"),
                "theta_root_7d_ago_m3m3": rec(theta, "m3/m3"),
                "theta_fc_soilgrids_m3m3": rec(fc, "m3/m3"),
                "theta_wp_soilgrids_m3m3": rec(wp, "m3/m3"),
                "soil_clay_pct": rec(35.4, "%"), "soil_sand_pct": rec(31.7, "%"),
                "soil_soc_g_kg": rec(12.0, "g/kg"),
                "et0_today_mm_day": rec(2.11, "mm/day"),
                "t_air_c": rec(18.6, "degC"), "rh_pct": rec(35.0, "%"),
                "wind_speed_10m_ms": rec(3.0, "m/s"),
                "shortwave_radiation_wm2": rec(400.0, "W/m2"),
                "precip_forecast_next_24h_mm": rec(0.0, "mm"),
                "precip_current_mm": rec(0.0, "mm")},
            "hourly": hourly, "daily": [], "coordinates": [30.65, 31.55],
            "source_status": {}, "grid": None, "nasa_observation": None}


def test_live_etc_from_crop_and_planting_date():
    r = compute_live_recommendations(
        _bundle(), {"z_r_m": 0.9, "area_feddan": 3.0, "crop_id": "clover_berseem",
                    "planting_date": "2026-11-01"}, now=NOW)
    etc = r["recommendations"]["etc"]
    assert etc["value"] is not None and 0.5 <= etc["value"] <= 3.5
    assert etc["growth_stage"] in {"development", "mid_season"}
    irr = r["recommendations"]["irrigation"]
    assert irr["value"] is not None and irr["value"] <= irr["raw_mm"] + 0.1
    assert irr["value"] < 100.0  # never the old unbounded 104.8/128.6 class
    assert irr["capped_by_raw"] is True
    assert irr["volume_per_feddan_m3"] == pytest.approx(
        irr["value"] * 4.20083, abs=0.2)


def test_live_severe_conflict_urgency_only():
    r = compute_live_recommendations(
        _bundle(theta=0.12), {"z_r_m": 1.2, "crop_id": "wheat",
                              "planting_date": "2026-11-20"}, now=NOW)
    irr = r["recommendations"]["irrigation"]
    assert irr["value"] is None and irr["volume_per_feddan_m3"] is None
    assert irr["urgency"] == "irrigate_soon"
    assert irr["decision"] == "verify_in_field"
    assert irr["missing_reason"]


def test_spray_window_rejects_gusts():
    calm = compute_live_recommendations(_bundle(gust=3.0), {"z_r_m": 0.9}, now=NOW)
    assert calm["recommendations"]["spray"]["windows_next_48h"]
    gusty = compute_live_recommendations(_bundle(gust=9.5), {"z_r_m": 0.9}, now=NOW)
    assert gusty["recommendations"]["spray"]["windows_next_48h"] == []


def test_live_future_planting_date_rejected_422(monkeypatch):
    monkeypatch.setenv("ALLOW_ANONYMOUS", "true")
    for mod in list(sys.modules):
        if mod == "api_server":
            del sys.modules[mod]
    import api_server
    from fastapi.testclient import TestClient

    client = TestClient(api_server.app, raise_server_exceptions=False)
    resp = client.post("/api/v1/telemetry/live", json={
        "lat": 30.85, "lon": 31.05, "crop_id": "wheat",
        "planting_date": "2999-01-01", "area_feddan": 5})
    assert resp.status_code == 422, resp.text[:200]
