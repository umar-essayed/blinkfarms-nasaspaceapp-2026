"""R2 API contracts: auth matrix, validation, honest fallback, field flow.

Runs the real FastAPI app via TestClient with the NASA fetch mocked at the
api_server boundary. Proves engine behaviour only; live Supabase/Google
auth and browser flow are NOT proven here (docs/PROOF_LIMITS.md).
"""
import importlib
import os
import sys

import pytest

ENGINE_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

KEY = "r2-test-engine-key"
AUTH = {"X-API-Key": KEY}
FULL = {  # all weather supplied -> no upstream fetch needed
    "lat": 30.0, "lon": 31.0, "crop_id": "wheat", "soil_type": "clay",
    "area_feddan": 10.0, "t_air": 25.0, "t_max": 30.0, "t_min": 20.0,
    "rh": 50.0, "r_net": 200.0, "pet": 5.0, "u_wind": 2.0, "precip_mm": 0.0,
}


def _client(env):
    """Reload api_server under `env`; returns (client, module, restore)."""
    import api_server
    saved = {k: os.environ.get(k) for k in
             ("ENGINE_API_KEY", "ALLOW_ANONYMOUS", "RATE_LIMIT_PER_MINUTE")}
    for k, v in env.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v
    importlib.reload(api_server)
    from fastapi.testclient import TestClient
    client = TestClient(api_server.app, raise_server_exceptions=False)

    def restore():
        for k, v in saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        importlib.reload(api_server)

    return client, api_server, restore


@pytest.fixture()
def keyed():
    client, mod, restore = _client(
        {"ENGINE_API_KEY": KEY, "ALLOW_ANONYMOUS": "false",
         "RATE_LIMIT_PER_MINUTE": "1000"})
    yield client, mod
    restore()


# --- auth matrix -------------------------------------------------------------

def test_locked_by_default_when_no_key_configured():
    client, _mod, restore = _client(
        {"ENGINE_API_KEY": None, "ALLOW_ANONYMOUS": "false",
         "RATE_LIMIT_PER_MINUTE": "1000"})
    try:
        assert client.post("/api/v1/telemetry", json=FULL).status_code == 503
        assert client.get("/api/v1/health").status_code == 200  # health is public
    finally:
        restore()


@pytest.mark.parametrize("headers", [{}, {"X-API-Key": "wrong"},
                                     {"X-API-Key": KEY + "x"}])
def test_missing_or_wrong_key_rejected(keyed, headers):
    client, _ = keyed
    assert client.post("/api/v1/telemetry", json=FULL,
                       headers=headers).status_code == 401
    assert client.post("/api/v1/simulate/what-if", json={},
                       headers=headers).status_code == 401
    assert client.get("/api/v1/field-memory/whatever",
                      headers=headers).status_code == 401


def test_correct_key_accepted(keyed):
    client, _ = keyed
    r = client.post("/api/v1/telemetry", json=FULL, headers=AUTH)
    assert r.status_code == 200, r.text


def test_health_declares_not_ingested_satellites(keyed):
    client, _ = keyed
    body = client.get("/api/v1/health").json()
    not_ingested = " ".join(body["data_sources"]["not_ingested"])
    for name in ("SMAP", "ECOSTRESS", "HLS"):
        assert name in not_ingested
    assert body["anonymous_access"] is False


# --- validation ---------------------------------------------------------------

@pytest.mark.parametrize("patch", [
    {"lat": 90.1}, {"lat": -90.1}, {"lon": 180.1}, {"area_feddan": -1},
    {"area_feddan": 0}, {"ndvi": 1.5}, {"rh": 101}, {"pet": 0},
    {"theta_root_30m": 2.0}, {"irrigation_efficiency": 0},
])
def test_impossible_telemetry_inputs_422(keyed, patch):
    client, _ = keyed
    r = client.post("/api/v1/telemetry", json={**FULL, **patch}, headers=AUTH)
    assert r.status_code == 422, (patch, r.text)


@pytest.mark.parametrize("field_id", ["../etc/passwd", "a/b", "a.b", "x" * 65, ""])
def test_field_id_traversal_rejected(keyed, field_id):
    client, _ = keyed
    r = client.post("/api/v1/telemetry",
                    json={**FULL, "field_id": field_id}, headers=AUTH)
    # empty string is treated as "no field" by the endpoint; the rest must 400
    assert r.status_code == (200 if field_id == "" else 400), r.text


def test_unknown_crop_what_if_404_not_wheat(keyed):
    client, _ = keyed
    r = client.post("/api/v1/simulate/what-if",
                    json={"base_crop_id": "definitely_not_a_crop"},
                    headers=AUTH)
    assert r.status_code == 404


# --- honest fallback / no invented numbers ------------------------------------

def test_missing_satellite_inputs_are_null_with_reasons(keyed):
    client, _ = keyed
    body = client.post("/api/v1/telemetry", json=FULL, headers=AUTH).json()
    assert body["metrics"]["ndvi"] is None
    assert body["metrics"]["esi"] is None
    assert body["telemetry"]["isFlashDroughtAlert"] is None
    assert body["telemetry"]["alertStatus"] == "unavailable"
    assert body["dailyTrajectory45d"] == [] and body["historyDays"] == []
    sat = body["provenance"]["satellite_inputs"]
    assert set(sat.values()) == {"not_ingested"}
    items = {u["item"] for u in body["unavailable"]}
    assert {"ndvi/savi/fc", "theta_root", "canopy_temp"} <= items
    assert body["provenance"]["weather_source"] == "client_supplied"


def test_nasa_failure_yields_unavailable_weather_not_synthetic(keyed, monkeypatch):
    client, mod = keyed

    def boom(lat, lon):
        raise RuntimeError("upstream down (mocked)")
    monkeypatch.setattr(mod, "fetch_nasa_power_live", boom)
    body = client.post("/api/v1/telemetry",
                       json={"lat": 30.0, "lon": 31.0, "crop_id": "wheat"},
                       headers=AUTH).json()
    assert body["provenance"]["weather_source"] == "unavailable"
    assert body["telemetry"]["airTempC"] is None
    assert body["metrics"]["ambient_air_c"] is None
    assert any(u["item"] == "weather" for u in body["unavailable"])


def test_nasa_success_path_uses_mocked_observation_date(keyed, monkeypatch):
    client, mod = keyed
    monkeypatch.setattr(mod, "fetch_nasa_power_live", lambda lat, lon: {
        "t_air": 21.0, "t_max": 27.0, "t_min": 15.0, "rh_pct": 40.0,
        "wind_speed_2m": 3.0, "precip_mm": 0.0,
        "observation_date": "20260101"})
    monkeypatch.setattr(mod, "compute_live_biophysical_atmosphere",
                        lambda obs: {"r_net_wm2": 180.0, "et0_mm_day": 4.5})
    body = client.post("/api/v1/telemetry",
                       json={"lat": 30.0, "lon": 31.0, "crop_id": "wheat"},
                       headers=AUTH).json()
    assert body["provenance"]["weather_source"] == "nasa_power_daily"
    assert body["provenance"]["nasa_observation_date"] == "20260101"
    assert body["telemetry"]["airTempC"] == 21.0
    assert body["metrics"]["ndvi"] is None  # weather success invents no NDVI


def test_simulate_shock_changes_no_numbers(keyed):
    client, _ = keyed
    plain = client.post("/api/v1/telemetry", json=FULL, headers=AUTH).json()
    shocked = client.post("/api/v1/telemetry",
                          json={**FULL, "simulate_shock": True},
                          headers=AUTH).json()
    assert shocked["metrics"] == plain["metrics"]
    assert shocked["telemetry"]["isFlashDroughtAlert"] is None
    assert "deprecated" in shocked["simulate_shock_note"]


def test_supplied_ndvi_from_reflectance_matches_formula(keyed):
    # NDVI = (0.5-0.1)/(0.5+0.1) = 0.6667 by definition, computed here.
    client, _ = keyed
    body = client.post("/api/v1/telemetry",
                       json={**FULL, "rho_nir": 0.5, "rho_red": 0.1},
                       headers=AUTH).json()
    assert body["metrics"]["ndvi"] == pytest.approx(0.667, abs=0.001)


# --- field register -> read -> dashboard telemetry flow (engine level) -------

def test_register_field_then_dashboard_telemetry_flow(keyed):
    client, _ = keyed
    fid = "r2-flow-field"
    reg = client.post("/api/v1/field-memory/register", headers=AUTH, json={
        "field_id": fid,
        "polygon_coords": [[30.0, 31.0], [30.01, 31.0], [30.01, 31.01]],
        "area_feddan": 10.0,
    })
    assert reg.status_code == 200, reg.text
    got = client.get(f"/api/v1/field-memory/{fid}", headers=AUTH)
    assert got.status_code == 200 and got.json()["field_id"] == fid

    tele = client.post("/api/v1/telemetry", headers=AUTH,
                       json={**FULL, "field_id": fid}).json()
    assert tele["telemetry"]["fieldId"] == fid
    assert tele["field_memory"]["record_found"] is True
    assert tele["field_memory"]["status"] == "not_updated_by_telemetry"

    missing = client.get("/api/v1/field-memory/r2-no-such-field", headers=AUTH)
    assert missing.status_code == 404


def test_rate_limit_returns_429():
    client, _mod, restore = _client(
        {"ENGINE_API_KEY": KEY, "ALLOW_ANONYMOUS": "false",
         "RATE_LIMIT_PER_MINUTE": "2"})
    try:
        codes = [client.get("/api/v1/health").status_code for _ in range(3)]
        assert codes[:2] == [200, 200] and codes[2] == 429
    finally:
        restore()
