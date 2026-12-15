"""R9 tool/API contracts: strict schemas, bounds, structured errors.

Adversarial inputs (SSRF-ish ids, traversal, injection strings, impossible
numbers, invented fields) must be rejected with the unified error envelope
and never executed. No planted defaults: omitted coordinates/area/crop are
errors or declared per-feddan basis, never a silent default field.
"""
import importlib
import os
import sys

import pytest

ENGINE_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

KEY = "r9-test-engine-key"
AUTH = {"X-API-Key": KEY}


@pytest.fixture()
def client():
    import api_server
    saved = {k: os.environ.get(k) for k in
             ("ENGINE_API_KEY", "ALLOW_ANONYMOUS", "RATE_LIMIT_PER_MINUTE")}
    os.environ.update({"ENGINE_API_KEY": KEY, "ALLOW_ANONYMOUS": "false",
                       "RATE_LIMIT_PER_MINUTE": "1000"})
    importlib.reload(api_server)
    from fastapi.testclient import TestClient
    yield TestClient(api_server.app, raise_server_exceptions=False), api_server
    for k, v in saved.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v
    importlib.reload(api_server)


def assert_structured(resp, status):
    assert resp.status_code == status, resp.text
    body = resp.json()
    assert body["success"] is False
    assert isinstance(body["error"], str) and body["error"]
    assert body["errorDetail"]["code"] == body["error"]
    assert body["errorDetail"]["message"] == body["message"]
    assert isinstance(body["errorDetail"]["retryable"], bool)
    return body


# --- strict schema: invented fields / wrong types ----------------------------

def test_unknown_fields_rejected_everywhere(client):
    c, _ = client
    for path, payload in [
        ("/api/v1/telemetry", {"lat": 30, "lon": 31, "url": "http://169.254.169.254/"}),
        ("/api/v1/simulate", {"lat": 30, "lon": 31, "admin": True}),
        ("/api/v1/simulate/what-if", {"base_crop_id": "wheat", "exec": "rm -rf"}),
        ("/api/v1/field-intelligence", {"ndvi": 0.5, "score_override": 100}),
        ("/api/v1/irrigation/optimize", {
            "theta_fc": 0.35, "theta_current": 0.2, "theta_wp": 0.15,
            "z_r_m": 0.6, "area_feddan": 5, "irrigation_system": "drip",
            "callback_url": "http://evil.example/"}),
    ]:
        assert_structured(c.post(path, json=payload, headers=AUTH), 422)


def test_no_planted_defaults(client):
    c, _ = client
    # simulate without coordinates: was silently Tanta-area defaults
    assert_structured(c.post("/api/v1/simulate", json={}, headers=AUTH), 422)
    # what-if without base crop: was silently wheat
    assert_structured(c.post("/api/v1/simulate/what-if", json={}, headers=AUTH), 422)
    # ingest without lat/lon/area: was silently a default field
    body = assert_structured(c.post(
        "/api/v1/field-memory/ingest-5yr-history",
        json={"field_id": "r9-field"}, headers=AUTH), 422)
    assert "lat" in body["errorDetail"]["message"]
    # irrigation without system/efficiency: was silently drip
    assert_structured(c.post("/api/v1/irrigation/optimize", json={
        "theta_fc": 0.35, "theta_current": 0.2, "theta_wp": 0.15,
        "z_r_m": 0.6, "area_feddan": 5}, headers=AUTH), 422)


def test_what_if_without_area_is_per_feddan_only(client):
    c, _ = client
    r = c.post("/api/v1/simulate/what-if",
               json={"base_crop_id": "wheat", "water_cut_percent": 20},
               headers=AUTH)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["delta"]["total_farm_profit_diff_egp"] is None
    assert body["area_basis"] == "per_feddan_only_area_not_supplied"
    assert body["units"]["profit_diff_egp_feddan"] == "EGP/feddan"
    # r11: no user-entered price/cost/yield => no profit number at all.
    assert body["delta"]["profit_diff_egp_feddan"] is None
    assert body["baseline"]["economics"]["status"] == "unavailable_no_user_inputs"


# --- impossible numbers -------------------------------------------------------

@pytest.mark.parametrize("path,payload", [
    ("/api/v1/simulate/what-if", {"base_crop_id": "wheat", "water_cut_percent": 10000}),
    ("/api/v1/simulate/what-if", {"base_crop_id": "wheat", "water_cut_percent": -50}),
    ("/api/v1/simulate/what-if", {"base_crop_id": "wheat", "heatwave_c": 100}),
    ("/api/v1/simulate/what-if", {"base_crop_id": "wheat", "area_feddan": 1e12}),
    ("/api/v1/simulate", {"lat": 30, "lon": 31, "what_if_water_cut_percent": 500}),
    ("/api/v1/simulate", {"lat": 30, "lon": 31, "priorities": {"waterWeight": 99}}),
    ("/api/v1/field-intelligence", {"ndvi": 999, "esi": -3}),
    ("/api/v1/irrigation/optimize", {
        "theta_fc": 0.2, "theta_current": 0.1, "theta_wp": 0.3,  # wp >= fc
        "z_r_m": 0.6, "area_feddan": 5, "irrigation_system": "drip"}),
    ("/api/v1/irrigation/optimize", {
        "theta_fc": 0.35, "theta_current": 0.2, "theta_wp": 0.15,
        "z_r_m": 500, "area_feddan": 5, "irrigation_system": "drip"}),
    ("/api/v1/field-memory/analogues", {"vector": [0.0] * 16, "k": 100000}),
    ("/api/v1/field-memory/analogues", {"vector": [0.0] * 15, "k": 3}),
    ("/api/v1/field-memory/register", {
        "field_id": "r9-x", "area_feddan": 5,
        "polygon_coords": [[999, 31], [30, 31], [30, 32]]}),
    ("/api/v1/field-memory/register", {
        "field_id": "r9-x", "area_feddan": 5, "sand_pct": 80, "clay_pct": 80,
        "polygon_coords": [[30, 31], [30.01, 31], [30.01, 31.01]]}),
    ("/api/v1/telemetry", {"lat": 30, "lon": 31, "t_air": 5000}),
    ("/api/v1/telemetry/live", {"lat": 30, "lon": 31, "area_feddan": -1}),
])
def test_impossible_inputs_422(client, path, payload):
    c, _ = client
    assert_structured(c.post(path, json=payload, headers=AUTH), 422)


# --- traversal / injection / SSRF-shaped identifiers --------------------------

@pytest.mark.parametrize("path,payload", [
    ("/api/v1/simulate/what-if", {"base_crop_id": "../../etc/passwd"}),
    ("/api/v1/simulate/what-if", {"base_crop_id": "wheat; DROP TABLE fields"}),
    ("/api/v1/telemetry", {"lat": 30, "lon": 31, "crop_id": "http://169.254.169.254/"}),
    ("/api/v1/field-memory/ingest-5yr-history", {
        "field_id": "../other-user", "lat": 30, "lon": 31, "area_feddan": 5}),
    ("/api/v1/audit/execute", {
        "field_id": "a/b", "farm_name": "x", "lat": 30, "lon": 31}),
])
def test_traversal_and_injection_ids_rejected(client, path, payload):
    c, _ = client
    resp = c.post(path, json=payload, headers=AUTH)
    assert resp.status_code in (400, 422), resp.text
    assert resp.json()["success"] is False


def test_live_data_query_bounds_and_source_allowlist(client):
    c, _ = client
    assert_structured(c.get("/api/v1/live-data?lat=999&lon=31", headers=AUTH), 422)
    # Encoded traversal never matches a route: structured 404, no execution.
    assert_structured(
        c.get("/api/v1/live-data/..%2F..%2Fhealth?lat=30&lon=31", headers=AUTH), 404)
    assert_structured(
        c.get("/api/v1/live-data?lat=30&lon=31&sources=open_meteo,../../x",
              headers=AUTH), 422)
    assert_structured(c.get("/api/v1/crops?max_salinity=-5"), 422)
    assert_structured(
        c.get("/api/v1/xai/rationale/wheat?ec=-2", headers=AUTH), 422)


def test_oversized_body_413_structured(client):
    c, _ = client
    big = {"lat": 30, "lon": 31, "field_name_ar": "x" * 300_000}
    assert_structured(c.post("/api/v1/telemetry", json=big, headers=AUTH), 413)


def test_auth_errors_structured_and_key_compared(client):
    c, _ = client
    body = assert_structured(c.post("/api/v1/telemetry", json={"lat": 30, "lon": 31}), 401)
    assert body["error"] == "unauthorized"
    assert_structured(c.get("/api/v1/field-memory/nope", headers=AUTH), 404)


def test_audit_idempotency_key_replays_without_rerun(client, monkeypatch):
    c, mod = client
    calls = {"n": 0}

    def fake_pipeline(**kwargs):
        calls["n"] += 1
        return {"success": True, "run_id": f"run-{calls['n']}"}

    import audit_logger
    monkeypatch.setattr(audit_logger, "run_audited_field_pipeline", fake_pipeline)
    payload = {"field_id": "r9-audit", "farm_name": "Test", "lat": 30, "lon": 31}
    headers = {**AUTH, "Idempotency-Key": "r9-key-12345"}
    first = c.post("/api/v1/audit/execute", json=payload, headers=headers)
    second = c.post("/api/v1/audit/execute", json=payload, headers=headers)
    assert first.status_code == second.status_code == 200
    assert first.json()["run_id"] == second.json()["run_id"] == "run-1"
    assert second.json()["idempotent_replay"] is True
    assert calls["n"] == 1
    # malformed key is rejected, not ignored
    assert_structured(c.post(
        "/api/v1/audit/execute", json=payload,
        headers={**AUTH, "Idempotency-Key": "../bad key!"}), 422)
