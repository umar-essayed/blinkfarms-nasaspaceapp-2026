"""R11 irrigation uncertainty + field measurement tests.

The depth is a sensitivity range with named drivers (declared theta step
x soil-limit source spread), never a confidence interval and never a
single confident number. A dated user measurement corrects modelled
theta with a declared age-decaying weight; stale/impossible readings are
labelled or rejected. Severe conflict still issues no primary number
and no range.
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
    assess_soil_water, measurement_weight, validate_field_measurement,
)
from live_engine import compute_live_recommendations  # noqa: E402

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)

# Tanta-sample-like chain (maize catalog p=0.55, root 1.4 m capped to the
# 0.81 m known profile, Delta clay limits): the ~71 mm class.
TANTA = dict(theta=0.20, theta_fc=0.323, theta_wp=0.163, z_r_m=1.4,
             p_table=0.55, theta_profile_depth_m=0.81,
             theta_fc_alt=0.29, theta_wp_alt=0.19)


def test_tanta_depth_carries_range_split_and_uncalibrated_label():
    a = assess_soil_water(**TANTA)
    assert a["recommended_net_mm"] == pytest.approx(71.3, abs=0.2)
    assert a["calibration"] == "uncalibrated_model"
    rng = a["depth_range_mm"]
    assert rng["basis"].endswith("not_confidence_interval")
    assert rng["low_mm"] < a["recommended_net_mm"] <= rng["high_mm"]
    assert rng["refill_low_mm"] < rng["refill_high_mm"]
    assert any("theta sensitivity" in d for d in rng["drivers"])
    assert any("soil-limit source spread" in d for d in rng["drivers"])
    # Refill 99.6 > RAW bound 71.3: remainder is split, not a dose.
    assert a["split_application"]["first_dose_mm"] == pytest.approx(71.3, abs=0.2)
    assert a["split_application"]["remainder_mm"] == pytest.approx(28.3, abs=0.3)
    # No infiltration data -> no invented per-method maximum.
    assert a["method_max_mm"] is None and "infiltration" in a["method_max_reason"]


def test_range_collapsed_by_bound_reports_uncapped_need():
    # Zagazig documented values: every theta scenario hits RAW, so the
    # dose range collapses; the uncapped need range must still show.
    a = assess_soil_water(0.196, 0.312, 0.163, 0.9, p_table=0.55,
                          theta_profile_depth_m=0.81)
    rng = a["depth_range_mm"]
    assert rng["low_mm"] == rng["high_mm"] == a["recommended_net_mm"]
    assert rng["dose_range_capped_by_bound"] is True
    assert rng["refill_high_mm"] - rng["refill_low_mm"] >= 30.0
    assert any("collapses to the bound" in d for d in rng["drivers"])
    assert any("no independent soil-limit cross-check" in d
               for d in rng["drivers"])


def test_range_widens_with_alt_source_and_theta_step():
    base = assess_soil_water(0.24, 0.27, 0.13, 1.3, p_table=0.55,
                             etc_mm_day=7.0)
    rng = base["depth_range_mm"]
    # theta step 0.02 over 1.3 m basis = +/-26 mm sensitivity.
    assert rng["high_mm"] - rng["low_mm"] == pytest.approx(52.0, abs=1.0)
    assert rng["low_mm"] <= base["recommended_net_mm"] <= rng["high_mm"]


def test_severe_conflict_no_depth_no_range():
    a = assess_soil_water(0.12, 0.32, 0.17, 1.2, p_table=0.55,
                          theta_profile_depth_m=0.81)
    assert a["recommended_net_mm"] is None
    assert a["depth_range_mm"] is None
    assert a["split_application"] is None
    assert a["decision"] == "verify_in_field"


def test_fresh_measurement_corrects_depth_and_shrinks_range():
    plain = assess_soil_water(**TANTA)
    meas = {"theta_m3m3": 0.26,
            "theta_measured_at": (NOW - timedelta(hours=6)).isoformat()}
    a = assess_soil_water(**TANTA, field_measurement=meas, now=NOW)
    assert a["calibration"] == "field_measurement_applied"
    info = a["field_measurement"]
    assert info["theta_weight"] > 0.8
    assert info["theta_effective_m3m3"] == pytest.approx(0.251, abs=0.003)
    # Wetter measured soil -> smaller dose, urgency drops.
    assert a["recommended_net_mm"] < plain["recommended_net_mm"] - 10
    assert a["urgency"] == "on_schedule"
    # Model share (1-w) shrinks the theta sensitivity step.
    assert a["depth_range_mm"]["theta_step_m3m3"] < 0.005
    plain_width = (plain["depth_range_mm"]["refill_high_mm"]
                   - plain["depth_range_mm"]["refill_low_mm"])
    meas_width = (a["depth_range_mm"]["refill_high_mm"]
                  - a["depth_range_mm"]["refill_low_mm"])
    assert meas_width < plain_width


def test_fresh_measurement_resolves_severe_conflict_stale_cannot():
    meas = {"theta_m3m3": 0.24, "theta_measured_at": NOW.isoformat()}
    a = assess_soil_water(0.12, 0.32, 0.17, 1.2, p_table=0.55,
                          theta_profile_depth_m=0.81,
                          field_measurement=meas, now=NOW)
    assert a["recommended_net_mm"] is not None
    assert a["conflict_level"] != "severe"
    stale = {"theta_m3m3": 0.24,
             "theta_measured_at": (NOW - timedelta(days=20)).isoformat()}
    b = assess_soil_water(0.12, 0.32, 0.17, 1.2, p_table=0.55,
                          theta_profile_depth_m=0.81,
                          field_measurement=stale, now=NOW)
    assert b["recommended_net_mm"] is None
    assert b["calibration"] == "field_measurement_stale"
    assert b["field_measurement"]["stale"] is True
    assert b["field_measurement"]["applied"] is False


def test_measurement_weight_decays_and_expires():
    assert measurement_weight(0) == pytest.approx(0.90)
    assert measurement_weight(3) == pytest.approx(0.45)
    assert measurement_weight(6) == pytest.approx(0.225)
    assert measurement_weight(14) > 0
    assert measurement_weight(14.1) == 0.0


def test_impossible_measurements_rejected():
    for bad in [
        {"theta_m3m3": 0.80, "theta_measured_at": NOW.isoformat()},   # > porosity
        {"theta_m3m3": 0.0, "theta_measured_at": NOW.isoformat()},
        {"theta_m3m3": -0.1, "theta_measured_at": NOW.isoformat()},
        {"theta_m3m3": 0.25},                                        # undated
        {"theta_m3m3": 0.25,
         "theta_measured_at": (NOW + timedelta(days=1)).isoformat()},  # future
        {"irrigation_depth_mm": 500, "irrigation_at": NOW.isoformat()},
        {"irrigation_depth_mm": 40},                                 # undated
        {},                                                          # empty
    ]:
        with pytest.raises(ValueError):
            validate_field_measurement(bad, now=NOW)


def test_last_irrigation_credited_minus_etc_capped_at_fc():
    # Model says dry; user irrigated 60 mm yesterday, ETc 2 mm/day.
    meas = {"irrigation_depth_mm": 60,
            "irrigation_at": (NOW - timedelta(days=1)).isoformat()}
    a = assess_soil_water(**TANTA, etc_mm_day=2.0,
                          field_measurement=meas, now=NOW)
    info = a["field_measurement"]
    assert info["irrigation_credited_mm"] == pytest.approx(58.0)
    assert a["calibration"] == "field_measurement_applied"
    assert a["recommended_net_mm"] < 71.3
    # Huge recent irrigation saturates: excess reported, theta capped at FC.
    big = {"irrigation_depth_mm": 200,
           "irrigation_at": (NOW - timedelta(hours=2)).isoformat()}
    b = assess_soil_water(**TANTA, etc_mm_day=2.0,
                          field_measurement=big, now=NOW)
    assert b["theta_effective_m3m3"] == pytest.approx(TANTA["theta_fc"], abs=0.001)
    assert b["saturation_warning"] is True
    assert b["field_measurement"]["saturation_excess_mm"] > 0
    assert b["recommended_net_mm"] == 0.0
    assert b["decision"] == "no_irrigation_needed"


def test_irrigation_not_double_counted_after_theta_reading():
    meas = {"theta_m3m3": 0.26, "theta_measured_at": NOW.isoformat(),
            "irrigation_depth_mm": 60,
            "irrigation_at": (NOW - timedelta(days=1)).isoformat()}
    a = assess_soil_water(**TANTA, etc_mm_day=2.0,
                          field_measurement=meas, now=NOW)
    assert a["field_measurement"]["irrigation_credited_mm"] == 0.0
    assert any("not added again" in n
               for n in a["field_measurement"]["notes"])


def test_irrigation_without_etc_old_not_credited():
    meas = {"irrigation_depth_mm": 60,
            "irrigation_at": (NOW - timedelta(days=3)).isoformat()}
    a = assess_soil_water(**TANTA, field_measurement=meas, now=NOW)
    assert a["field_measurement"]["irrigation_credited_mm"] == 0.0
    assert a["calibration"] == "field_measurement_stale"
    assert a["recommended_net_mm"] == pytest.approx(71.3, abs=0.2)


def test_saturation_warning_at_field_capacity():
    a = assess_soil_water(0.32, 0.32, 0.17, 1.0, p_table=0.55)
    assert a["saturation_warning"] is True
    assert a["recommended_net_mm"] == 0.0


def _bundle(theta=0.20, fc=0.323, wp=0.163):
    def rec(v, unit="x"):
        return {"value": v, "unit": unit, "is_degraded": False}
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
            "hourly": [], "daily": [], "coordinates": [30.85, 31.05],
            "source_status": {}, "grid": None, "nasa_observation": None}


def test_live_engine_range_volume_and_calibration_labels():
    params = {"z_r_m": 1.4, "area_feddan": 5.0, "crop_id": "maize"}
    r = compute_live_recommendations(_bundle(), params, now=NOW)
    irr = r["recommendations"]["irrigation"]
    assert irr["calibration"] == "uncalibrated_model"
    assert any("Uncalibrated model" in l for l in irr["limitations"])
    rng = irr["depth_range_mm"]
    assert rng["low_mm"] <= irr["value"] <= rng["high_mm"]
    vol = irr["volume_range_per_feddan_m3"]
    assert vol["low_m3"] == pytest.approx(rng["low_mm"] * 4.20083, abs=0.2)
    assert irr["volume_range_total_m3"]["high_m3"] == pytest.approx(
        vol["high_m3"] * 5.0, abs=1.0)
    assert irr["split_application"]["remainder_mm"] > 0

    meas = {"theta_m3m3": 0.27, "theta_measured_at": NOW.isoformat()}
    r2 = compute_live_recommendations(
        _bundle(), {**params, "field_measurement": meas}, now=NOW)
    irr2 = r2["recommendations"]["irrigation"]
    assert irr2["calibration"] == "field_measurement_applied"
    assert irr2["value"] < irr["value"]
    assert irr2["urgency"] == "on_schedule"
    # REW follows the corrected theta.
    assert r2["recommendations"]["soil_water_status_rew"]["value"] > \
        r["recommendations"]["soil_water_status_rew"]["value"]


def test_live_api_rejects_impossible_measurement_422(monkeypatch):
    monkeypatch.setenv("ALLOW_ANONYMOUS", "true")
    for mod in list(sys.modules):
        if mod == "api_server":
            del sys.modules[mod]
    import api_server
    from fastapi.testclient import TestClient

    client = TestClient(api_server.app, raise_server_exceptions=False)
    for bad in [
        {"theta_m3m3": 0.9, "theta_measured_at": "2026-12-15"},
        {"theta_m3m3": 0.25, "theta_measured_at": "2999-01-01"},
        {"theta_m3m3": 0.25},
        {"irrigation_depth_mm": 999, "irrigation_at": "2026-12-14"},
        {"theta_m3m3": 0.25, "theta_measured_at": "2026-12-15",
         "surprise": 1},
    ]:
        resp = client.post("/api/v1/telemetry/live", json={
            "lat": 30.85, "lon": 31.05, "crop_id": "maize",
            "field_measurement": bad})
        assert resp.status_code == 422, (bad, resp.text[:200])
