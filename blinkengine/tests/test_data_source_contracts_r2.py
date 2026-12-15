"""R2 non-circular data-source contracts (network fully mocked).

Expected values come from the fixture payload / FAO-56 tables, never from
re-running the code under test. These tests prove parsing, provenance and
honest-degradation behaviour against a *simulated* upstream; they do NOT
prove NASA/Earthdata live availability or satellite ingestion (see
docs/PROOF_LIMITS.md).
"""
import json
import os
import sys
import urllib.error
from datetime import datetime, timedelta, timezone

import pytest

ENGINE_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

import nasa_client  # noqa: E402
import satellite_ingestion as sat  # noqa: E402


class FakeResp:
    def __init__(self, payload, status=200):
        self._body = json.dumps(payload).encode()
        self.status = status

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


@pytest.fixture(autouse=True)
def _clear_cache():
    nasa_client._POWER_CACHE.clear()
    yield
    nasa_client._POWER_CACHE.clear()


def _power_payload(days, overrides=None):
    params = {
        "T2M": 20.0, "T2M_MAX": 26.0, "T2M_MIN": 14.0, "RH2M": 50.0,
        "ALLSKY_SFC_SW_DWN": 18.0, "WS2M": 2.0, "PRECTOTCORR": 0.0,
    }
    params.update(overrides or {})
    return {
        "geometry": {"coordinates": [31.0, 30.0, 30.0]},
        "properties": {"parameter": {k: {d: v for d in days} for k, v in params.items()}},
    }


def _window(age_days=10):
    end = datetime.now(timezone.utc).date() - timedelta(days=age_days)
    start = end - timedelta(days=2)
    fmt = "%Y%m%d"
    days = [(start + timedelta(days=i)).strftime(fmt) for i in range(3)]
    return start.strftime(fmt), end.strftime(fmt), days


def _mock_power(monkeypatch, payload, calls=None):
    def fake(req, timeout=None):
        if calls is not None:
            calls.append(req.full_url)
        return FakeResp(payload)
    monkeypatch.setattr(nasa_client.urllib.request, "urlopen", fake)


# --- NASA POWER parsing / provenance ---------------------------------------

def test_power_maps_payload_exactly_and_labels_delayed(monkeypatch):
    start, end, days = _window(age_days=10)
    _mock_power(monkeypatch, _power_payload(days))
    r = nasa_client.fetch_nasa_power_live(30.0, 31.0, start, end)
    assert (r["t_air"], r["t_max"], r["t_min"]) == (20.0, 26.0, 14.0)
    assert r["rh_pct"] == 50.0 and r["relative_humidity"] == 0.5
    assert r["wind_speed_2m"] == 2.0 and r["precip_mm"] == 0.0
    assert r["elevation_m"] == 30.0
    assert r["observation_date"] == end and r["observation_age_days"] == 10
    assert r["status"] == "DELAYED_OBSERVATION" and r["is_degraded"] is False
    assert r["substituted_fields"] == []
    prov = r["provenance"]
    assert prov["source_name"] == "NASA POWER"
    assert prov["data_state"] == "DELAYED" and prov["observation_age_days"] == 10
    assert "not a live feed" in prov["limitations"]


def test_power_fill_value_is_substituted_and_flagged_degraded(monkeypatch):
    start, end, days = _window()
    _mock_power(monkeypatch, _power_payload(days, {"RH2M": -999.0}))
    r = nasa_client.fetch_nasa_power_live(30.0, 31.0, start, end)
    assert r["status"] == "DEGRADED" and r["is_degraded"] is True
    fields = [s["field"] for s in r["substituted_fields"]]
    assert "rh_pct" in fields
    assert any("rh_pct" in reason for reason in r["degraded_reasons"])


def test_power_picks_latest_valid_day_not_fill_day(monkeypatch):
    start, end, days = _window(age_days=10)
    payload = _power_payload(days)
    payload["properties"]["parameter"]["T2M"][end] = -999.0  # latest is fill
    _mock_power(monkeypatch, payload)
    r = nasa_client.fetch_nasa_power_live(30.0, 31.0, start, end)
    assert r["observation_date"] == days[1]
    assert r["observation_age_days"] == 11


@pytest.mark.parametrize("payload", [
    {}, {"properties": {"parameter": {}}},
    {"properties": {"parameter": {"T2M_MAX": {"20260101": 1.0}}}},
])
def test_power_malformed_payload_raises(monkeypatch, payload):
    start, end, _ = _window()
    _mock_power(monkeypatch, payload)
    with pytest.raises(ValueError):
        nasa_client.fetch_nasa_power_live(30.0, 31.0, start, end)


def test_power_all_fill_raises_instead_of_inventing(monkeypatch):
    start, end, days = _window()
    _mock_power(monkeypatch, _power_payload(days, {"T2M": -999.0}))
    with pytest.raises(ValueError, match="No valid"):
        nasa_client.fetch_nasa_power_live(30.0, 31.0, start, end)


def test_power_http_error_propagates(monkeypatch):
    start, end, _ = _window()

    def boom(req, timeout=None):
        raise urllib.error.HTTPError(req.full_url, 503, "down", None, None)
    monkeypatch.setattr(nasa_client.urllib.request, "urlopen", boom)
    with pytest.raises(urllib.error.HTTPError):
        nasa_client.fetch_nasa_power_live(30.0, 31.0, start, end)


@pytest.mark.parametrize("lat,lon", [(91, 0), (-91, 0), (0, 181), (float("nan"), 0),
                                     (True, 0), ("x", 0), (None, 0)])
def test_power_bad_coordinates_rejected_before_network(monkeypatch, lat, lon):
    calls = []
    _mock_power(monkeypatch, {}, calls)
    with pytest.raises(ValueError):
        nasa_client.fetch_nasa_power_live(lat, lon)
    assert calls == []


def test_power_future_or_reversed_dates_rejected_before_network(monkeypatch):
    calls = []
    _mock_power(monkeypatch, {}, calls)
    future = (datetime.now(timezone.utc) + timedelta(days=5)).strftime("%Y%m%d")
    with pytest.raises(ValueError):
        nasa_client.fetch_nasa_power_live(30.0, 31.0, "20260101", future)
    with pytest.raises(ValueError):
        nasa_client.fetch_nasa_power_live(30.0, 31.0, "20260201", "20260101")
    with pytest.raises(ValueError):
        nasa_client.fetch_nasa_power_live(30.0, 31.0, "not-a-date", "20260101")
    assert calls == []


def test_power_cache_avoids_second_network_call(monkeypatch):
    start, end, days = _window()
    calls = []
    _mock_power(monkeypatch, _power_payload(days), calls)
    nasa_client.fetch_nasa_power_live(30.0, 31.0, start, end)
    second = nasa_client.fetch_nasa_power_live(30.0, 31.0, start, end)
    assert len(calls) == 1 and second["from_cache"] is True


# --- FAO-56 derived atmosphere: checked against published table values ----

def test_atmosphere_matches_fao56_table_at_25c():
    # FAO-56 Table: saturation vapour pressure at 25 C = 3.17 kPa.
    out = nasa_client.compute_live_biophysical_atmosphere({
        "t_air": 25.0, "t_max": 25.0, "t_min": 25.0, "relative_humidity": 0.5,
        "wind_speed_2m": 2.0, "solar_insolation_mj_m2": 20.0,
        "elevation_m": 0.0, "latitude": 30.0, "longitude": 31.0,
        "observation_date_iso": "2026-06-21",
    })
    assert out["es_kpa"] == pytest.approx(3.17, abs=0.02)
    assert out["ea_kpa"] == pytest.approx(1.58, abs=0.02)
    assert out["vpd_kpa"] == pytest.approx(1.58, abs=0.02)
    assert out["et0_mm_day"] > 0
    assert out["data_state"] == "ESTIMATED"  # derived, never "measured/live"


@pytest.mark.parametrize("missing", ["t_air", "relative_humidity", "wind_speed_2m"])
def test_atmosphere_missing_input_raises(missing):
    weather = {"t_air": 25.0, "t_max": 30.0, "t_min": 20.0,
               "relative_humidity": 0.5, "wind_speed_2m": 2.0,
               "solar_insolation_mj_m2": 20.0}
    del weather[missing]
    with pytest.raises(ValueError):
        nasa_client.compute_live_biophysical_atmosphere(weather)


def test_atmosphere_percent_rh_normalization_is_flagged():
    out = nasa_client.compute_live_biophysical_atmosphere({
        "t_air": 25.0, "t_max": 30.0, "t_min": 20.0, "relative_humidity": 50,
        "wind_speed_2m": 2.0, "solar_insolation_mj_m2": 20.0,
        # elevation/latitude are required inputs (r8: no silent Cairo
        # defaults of 120 m / 30 deg when the caller omits them).
        "elevation_m": 10.0, "latitude": 30.85, "longitude": 31.05,
        "observation_date_iso": "2026-06-21",
    })
    assert out["is_degraded"] is True
    assert any("percent" in r for r in out["degraded_reasons"])


# --- Earthdata probe: metadata reachability != ingestion -------------------

def test_earthdata_no_token_no_network(monkeypatch):
    monkeypatch.delenv("EARTHDATA_BEARER_TOKEN", raising=False)
    calls = []
    monkeypatch.setattr(nasa_client.urllib.request, "urlopen",
                        lambda *a, **k: calls.append(1))
    r = nasa_client.verify_earthdata_token()
    assert r["status"] == "not_configured" and r["ingestion_verified"] is False
    assert calls == []


def test_earthdata_token_probe_never_claims_ingestion_or_leaks(monkeypatch):
    monkeypatch.setenv("EARTHDATA_BEARER_TOKEN", "r2-fake-token-value")
    payload = {"feed": {"entry": [{"id": "G123"}]}}
    monkeypatch.setattr(nasa_client.urllib.request, "urlopen",
                        lambda req, timeout=None: FakeResp(payload))
    r = nasa_client.verify_earthdata_token()
    assert r["ingestion_verified"] is False and r["token_valid"] is None
    assert r["authenticated"] is False
    assert "r2-fake-token-value" not in json.dumps(r)


# --- Satellite ingestion: metadata only, value always None -----------------

def test_satellite_status_without_token():
    r = sat.get_satellite_ingestion_status(environ={})
    assert r["status"] == "not_configured" and r["live"] is False
    assert r["data_available"] is False
    for product in r["products"].values():
        assert product["data_available"] is False and product["live"] is False
        assert product["provenance"]["observation_time"] is None


def test_satellite_search_without_token_makes_no_network_call():
    def opener(*a, **k):  # pragma: no cover - must not run
        raise AssertionError("network called without token")
    r = sat.search_satellite_granules("smap", 30.0, 31.0, "2026-01-01",
                                      "2026-01-10", environ={}, opener=opener)
    assert r["status"] == "not_configured" and r["value"] is None
    assert r["granules"] == [] and r["live"] is False


def test_satellite_granules_found_still_no_value():
    payload = {"feed": {"entry": [{
        "id": "G1", "title": "granule", "time_start": "2026-01-02T00:00:00Z",
        "time_end": "2026-01-02T03:00:00Z",
        "links": [{"rel": "http://esipfed.org/ns/fedsearch/1.1/data#",
                   "href": "https://example.invalid/file.h5"}],
    }]}}
    seen = {}

    def opener(req, timeout=None):
        seen["auth"] = req.headers.get("Authorization", "")
        seen["url"] = req.full_url
        return FakeResp(payload)
    r = sat.fetch_satellite_observation(
        "ecostress", 30.0, 31.0, "2026-01-01", "2026-01-10",
        environ={"EARTHDATA_BEARER_TOKEN": "r2-fake"}, opener=opener)
    assert r["status"] == "granules_found_not_downloaded"
    assert r["value"] is None and r["data_available"] is False and r["live"] is False
    assert r["granules"][0]["downloaded"] is False
    assert r["granules"][0]["parsed"] is False
    assert "r2-fake" not in json.dumps(r)
    assert "short_name=ECO2LSTE" in seen["url"]


def test_satellite_http_401_is_failure_not_data():
    def opener(req, timeout=None):
        raise urllib.error.HTTPError(req.full_url, 401, "unauthorized", None, None)
    r = sat.search_satellite_granules(
        "hls", 30.0, 31.0, "2026-01-01", "2026-01-10",
        environ={"EARTHDATA_BEARER_TOKEN": "r2-fake"}, opener=opener)
    assert r["status"] == "metadata_search_failed" and r["status_code"] == 401
    assert r["value"] is None and r["granules"] == []


@pytest.mark.parametrize("args", [
    ("nope", 30.0, 31.0, "2026-01-01", "2026-01-10"),
    ("smap", 999.0, 31.0, "2026-01-01", "2026-01-10"),
    ("smap", 30.0, 31.0, "2026-01-10", "2026-01-01"),
    ("smap", 30.0, 31.0, "01/01/2026", "2026-01-10"),
])
def test_satellite_invalid_inputs_raise(args):
    with pytest.raises(ValueError):
        sat.search_satellite_granules(*args, environ={})
