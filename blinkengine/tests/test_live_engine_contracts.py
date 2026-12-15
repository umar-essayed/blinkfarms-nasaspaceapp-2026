"""Mock contract tests for live inputs + live recommendations. No network."""
import os
import sys
from datetime import datetime, timedelta, timezone

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
ENGINE_ROOT = os.path.abspath(os.path.join(CURRENT_DIR, ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

from live_inputs import collect_live_inputs, parse_open_meteo, parse_soilgrids
from live_engine import compute_live_recommendations

NOW = datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc)
INPUT_KEYS = {"name", "value", "unit", "source_name", "source_product", "source_url",
              "data_state", "quality_status", "observation_time", "retrieved_at",
              "is_degraded", "degraded_reasons", "missing_reason", "spatial_resolution",
              "temporal_resolution", "processing_method", "limitations"}


def om_payload(theta=0.25, theta_7d=0.30, sw=600.0, wind=2.0):
    start = NOW - timedelta(days=7)
    times = [(start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(240)]
    n = len(times)
    # theta steps from theta_7d (first 24h) to theta afterwards
    layer = [theta_7d] * 24 + [theta] * (n - 24)
    hourly = {"time": times, "temperature_2m": [25.0] * n,
              "relative_humidity_2m": [50] * n, "wind_speed_10m": [wind] * n,
              "wind_gusts_10m": [wind + 1] * n, "precipitation": [0.0] * n,
              "shortwave_radiation": [sw] * n, "et0_fao_evapotranspiration": [0.2] * n}
    for var in ["soil_moisture_0_to_1cm", "soil_moisture_1_to_3cm", "soil_moisture_3_to_9cm",
                "soil_moisture_9_to_27cm", "soil_moisture_27_to_81cm"]:
        hourly[var] = list(layer)
    days = [(NOW.date() + timedelta(days=d - 7)).isoformat() for d in range(10)]
    return {
        "latitude": 30.86, "longitude": 31.06, "elevation": 6.0,
        "current": {"time": NOW.strftime("%Y-%m-%dT%H:%M"), "temperature_2m": 25.0,
                    "relative_humidity_2m": 50, "wind_speed_10m": wind,
                    "precipitation": 0.0, "shortwave_radiation": sw},
        "hourly": hourly,
        "daily": {"time": days, "temperature_2m_max": [30.0] * 10,
                  "temperature_2m_min": [15.0] * 10, "precipitation_sum": [0.0] * 10,
                  "et0_fao_evapotranspiration": [4.0] * 10, "wind_speed_10m_max": [5.0] * 10},
    }


def sg_payload(fc=320, wp=160):
    def layer(name, d_factor, mean):
        return {"name": name, "unit_measure": {"d_factor": d_factor},
                "depths": [{"label": lbl, "range": {"top_depth": t, "bottom_depth": b},
                            "values": {"mean": mean}}
                           for lbl, t, b in [("0-5cm", 0, 5), ("5-15cm", 5, 15),
                                             ("15-30cm", 15, 30), ("30-60cm", 30, 60)]]}
    return {"properties": {"layers": [
        layer("clay", 10, 400), layer("sand", 10, 350), layer("silt", 10, 250),
        layer("soc", 10, 200), layer("phh2o", 10, 72), layer("bdod", 100, 130),
        layer("wv0033", 10, fc), layer("wv1500", 10, wp)]}}


def fake_fetch(om=None, sg=None, fail=()):
    def fetch(url, timeout):
        if "open-meteo" in url:
            if "open_meteo" in fail:
                raise RuntimeError("boom")
            return om if om is not None else om_payload()
        if "soilgrids" in url or "isric" in url:
            if "soilgrids" in fail:
                raise RuntimeError("boom")
            return sg if sg is not None else sg_payload()
        raise AssertionError(url)
    return fetch


def fake_nasa(lat, lon):
    return {"t_air": 20.0, "t_max": 26.0, "t_min": 14.0, "relative_humidity": 0.5,
            "rh_pct": 50.0, "wind_speed_2m": 2.0, "solar_insolation_mj_m2": 18.0,
            "precip_mm": 0.0, "elevation_m": 10.0, "latitude": lat, "longitude": lon,
            "observation_date_iso": "2026-12-10", "observation_age_days": 4,
            "retrieved_at": NOW.isoformat(), "is_degraded": False,
            "degraded_reasons": [], "substituted_fields": []}


def bundle(**kw):
    return collect_live_inputs(30.85, 31.05, fetch_json=fake_fetch(**kw),
                               nasa_fetcher=fake_nasa, now=NOW)


def test_input_records_carry_full_provenance_and_honest_states():
    b = bundle()
    for name, rec in b["inputs"].items():
        assert INPUT_KEYS <= set(rec), name
        assert rec["data_state"] != "LIVE", name  # model/map/delayed is not LIVE
        if rec["value"] is None:
            assert rec["missing_reason"], name
    assert b["inputs"]["et0_today_mm_day"]["value"] == 4.0
    assert b["inputs"]["et0_today_mm_day"]["data_state"] == "FORECAST"
    assert b["inputs"]["theta_root_0_81_m3m3"]["value"] == 0.25
    assert b["inputs"]["theta_root_7d_ago_m3m3"]["value"] == 0.30
    assert b["inputs"]["theta_fc_soilgrids_m3m3"]["value"] == 0.32
    assert b["inputs"]["theta_wp_soilgrids_m3m3"]["value"] == 0.16
    assert b["inputs"]["soil_clay_pct"]["value"] == 40.0
    assert b["inputs"]["theta_fc_soilgrids_m3m3"]["observation_time"] is None
    assert b["inputs"]["nasa_et0_mm_day"]["data_state"] == "DELAYED"
    assert b["nasa_observation"]["observation_age_days"] == 4
    assert b["source_status"]["open_meteo"]["status"] in {"ok", "degraded"}


def test_recommendations_arithmetic_and_null_rules():
    r = compute_live_recommendations(bundle(), {"z_r_m": 1.0, "area_feddan": 2.0}, now=NOW)
    recs = r["recommendations"]
    assert recs["et0"]["value"] == 4.0 and recs["et0"]["alternative_delayed"]["value"] is not None
    assert recs["etc"]["value"] is None and "kc" in recs["etc"]["missing_reason"]
    # REW = (0.25-0.16)/(0.32-0.16) = 0.5625
    assert abs(recs["soil_water_status_rew"]["value"] - 0.562) < 0.01
    # r8 root fix: theta is known only for 0-81 cm, so the depth basis is
    # 0.81 m, not the full 1.0 m root zone: net = (0.32-0.25)*810 = 56.7mm
    # (the old 70mm extrapolated modelled moisture below its profile).
    # No crop => no p/RAW, TAW bound = 0.16*810 = 129.6mm not binding.
    assert recs["irrigation"]["net_depth_mm"] == 56.7
    assert recs["irrigation"]["basis_depth_m"] == 0.81
    assert recs["irrigation"]["taw_mm"] == 129.6
    assert recs["irrigation"]["gross_depth_mm"] is None
    assert recs["irrigation"]["volume_per_feddan_m3"] == round(56.7 * 4.20083, 1)
    assert recs["esi"]["value"] is None and "ndvi" in recs["esi"]["missing_reason"]
    assert recs["spray"]["value"] is True and recs["spray"]["windows_next_48h"]
    for rec in recs.values():
        assert rec["limitations"] and rec["status"] in {"ok", "degraded", "unavailable"}
    alerts = {a["id"]: a for a in r["alerts"]}
    assert alerts["flash_drought_esi"]["active"] is None
    # delta REW = (0.25-0.30)/0.16 = -0.3125 -> depletion alert fires
    assert alerts["soil_moisture_depletion_7d"]["active"] is True
    assert alerts["heat_forecast_3d"]["active"] is False


def test_esi_and_gross_irrigation_with_caller_inputs_and_night_guard():
    r = compute_live_recommendations(
        bundle(), {"z_r_m": 1.0, "ndvi": 0.7, "kc": 1.1, "irrigation_efficiency": 0.8}, now=NOW)
    assert r["recommendations"]["etc"]["value"] == 4.4
    # gross = 56.7 / 0.8 efficiency (basis-depth fix above)
    assert r["recommendations"]["irrigation"]["gross_depth_mm"] == 70.9
    esi = r["recommendations"]["esi"]
    assert esi["value"] is not None and 0 <= esi["value"] <= 1 and esi["status"] == "degraded"
    night = compute_live_recommendations(
        bundle(om=om_payload(sw=0.0)), {"z_r_m": 1.0, "ndvi": 0.7}, now=NOW)
    assert night["recommendations"]["esi"]["value"] is None
    assert "night" in night["recommendations"]["esi"]["missing_reason"]


def test_source_failure_yields_nulls_not_invented_numbers():
    b = collect_live_inputs(30.85, 31.05, fetch_json=fake_fetch(fail=("open_meteo", "soilgrids")),
                            nasa_fetcher=lambda lat, lon: (_ for _ in ()).throw(RuntimeError("down")),
                            now=NOW)
    assert all(v["status"] == "unavailable" for v in b["source_status"].values())
    assert all(rec["value"] is None and rec["missing_reason"] for rec in b["inputs"].values())
    r = compute_live_recommendations(b, {"z_r_m": 1.0, "ndvi": 0.7}, now=NOW)
    assert r["recommendations"]["et0"]["value"] is None
    assert r["recommendations"]["irrigation"]["value"] is None
    assert r["recommendations"]["spray"]["windows_next_48h"] == []
    assert r["unavailable"]


def test_implausible_and_missing_values_become_null_degraded():
    payload = om_payload()
    payload["current"]["temperature_2m"] = 999
    payload["hourly"]["soil_moisture_27_to_81cm"] = [None] * 240
    parsed = parse_open_meteo(payload, NOW.isoformat(), now=NOW)
    assert parsed["inputs"]["t_air_c"]["value"] is None
    assert parsed["inputs"]["theta_root_0_81_m3m3"]["is_degraded"] is True
    sg = parse_soilgrids({"properties": {"layers": []}}, NOW.isoformat())
    assert sg["inputs"]["theta_fc_soilgrids_m3m3"]["value"] is None


def test_spray_windows_come_from_forecast_not_fixed_slot():
    r = compute_live_recommendations(bundle(om=om_payload(wind=9.0)), {"z_r_m": 1.0}, now=NOW)
    assert r["recommendations"]["spray"]["value"] is False
    assert r["recommendations"]["spray"]["windows_next_48h"] == []


def test_live_endpoint_wiring(monkeypatch):
    monkeypatch.setenv("ALLOW_ANONYMOUS", "true")
    for mod in list(sys.modules):
        if mod == "api_server":
            del sys.modules[mod]
    import api_server
    from fastapi.testclient import TestClient
    monkeypatch.setattr(api_server, "collect_live_inputs", lambda lat, lon, include_nasa_power=True, sources=None: bundle())
    # No real satellite fetch in unit tests (r11 NDVI-for-ESI).
    monkeypatch.setattr(api_server, "_fetch_ndvi_for_esi",
                        lambda lat, lon, polygon: (None, None, "test: ndvi off"))
    client = TestClient(api_server.app, raise_server_exceptions=False)
    resp = client.post("/api/v1/telemetry/live", json={"lat": 30.85, "lon": 31.05, "crop_id": "wheat"})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["success"] is True
    assert body["recommendations"]["irrigation"]["value"] is not None  # z_r from wheat assumption
    assert body["inputs"]["et0_today_mm_day"]["source_name"] == "Open-Meteo"
    bad = client.post("/api/v1/telemetry/live", json={"lat": 999, "lon": 31.05})
    assert bad.status_code == 422


def test_irrigation_urgency_from_declared_rew_bands():
    # fc=0.32, wp=0.16 in the fake SoilGrids payload.
    soon = compute_live_recommendations(
        bundle(om=om_payload(theta=0.19)), {"z_r_m": 1.0}, now=NOW)
    assert soon["recommendations"]["irrigation"]["urgency"] == "irrigate_soon"
    plan = compute_live_recommendations(
        bundle(om=om_payload(theta=0.23)), {"z_r_m": 1.0}, now=NOW)
    assert plan["recommendations"]["irrigation"]["urgency"] == "plan_irrigation"
    ok = compute_live_recommendations(bundle(), {"z_r_m": 1.0}, now=NOW)
    assert ok["recommendations"]["irrigation"]["urgency"] == "on_schedule"
    assert any("uncalibrated" in lim
               for lim in ok["recommendations"]["irrigation"]["limitations"])


def test_irrigation_urgency_null_without_moisture():
    b = collect_live_inputs(30.85, 31.05, fetch_json=fake_fetch(fail=("open_meteo", "soilgrids")),
                            nasa_fetcher=lambda lat, lon: (_ for _ in ()).throw(RuntimeError("down")),
                            now=NOW)
    r = compute_live_recommendations(b, {"z_r_m": 1.0}, now=NOW)
    assert r["recommendations"]["irrigation"]["urgency"] is None
    assert r["recommendations"]["irrigation"]["urgency_basis_rew"] is None
