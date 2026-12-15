"""Live-data contract tests: mocked network only, no real requests.

Covers per-source parsing, provenance/degraded honesty, bounded retry,
TTL cache, NDVI math with scale/offset, and failure isolation.
"""
import io
import json
import os
import sys
import urllib.error

import pytest

ENGINE_ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

import live_data  # noqa: E402

LAT, LON = 30.95, 31.10


@pytest.fixture(autouse=True)
def _clean_cache(monkeypatch):
    live_data.clear_cache()
    monkeypatch.delenv("EARTHDATA_BEARER_TOKEN", raising=False)
    yield
    live_data.clear_cache()


class FakeResponse:
    def __init__(self, payload, status=200):
        self._body = json.dumps(payload).encode()
        self.status = status

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def opener_for(routes):
    """routes: list of (url_substring, payload_or_exception). Records calls."""
    calls = []

    def opener(req, timeout=None):
        url = req.full_url
        calls.append(url)
        for needle, outcome in routes:
            if needle in url:
                if isinstance(outcome, Exception):
                    raise outcome
                return FakeResponse(outcome)
        raise AssertionError(f"unexpected URL in test: {url}")

    opener.calls = calls
    return opener


def http_error(code, body=b""):
    return urllib.error.HTTPError("https://x", code, "err", {}, io.BytesIO(body))


OPEN_METEO_PAYLOAD = {
    "latitude": LAT, "longitude": LON, "timezone": "Africa/Cairo",
    "utc_offset_seconds": 7200, "elevation": 12,
    "current": {"time": "2026-12-14T23:00", "temperature_2m": 14.0,
                "relative_humidity_2m": 70, "precipitation": 0.0},
    "hourly": {"time": ["2026-12-14T22:00", "2026-12-14T23:00"],
               **{v: [0.2, 0.21] for v in live_data._HOURLY_VARS}},
    "hourly_units": {"soil_moisture_0_to_1cm": "m³/m³"},
    "daily": {"time": ["2026-12-14"], "temperature_2m_max": [19.0],
              "et0_fao_evapotranspiration": [2.0], "precipitation_sum": [0.0]},
    "daily_units": {},
}


def test_open_meteo_ok_forecast_labelled_and_cached():
    opener = opener_for([("api.open-meteo.com", OPEN_METEO_PAYLOAD)])
    result = live_data.fetch_open_meteo(LAT, LON, opener=opener)
    assert result["status"] == "ok"
    assert result["provenance"]["data_state"] == "FORECAST"
    assert result["data"]["soil_moisture_now_m3_m3"]["soil_moisture_0_to_1cm"] == 0.21
    assert result["data"]["daily"]["et0_fao_evapotranspiration"] == [2.0]
    again = live_data.fetch_open_meteo(LAT, LON, opener=opener)
    assert again["provenance"]["cache_hit"] is True
    assert len(opener.calls) == 1


def test_retry_then_success_and_exhaustion_is_unavailable():
    attempts = {"n": 0}

    def flaky(req, timeout=None):
        attempts["n"] += 1
        if attempts["n"] < 3:
            raise http_error(503)
        return FakeResponse(OPEN_METEO_PAYLOAD)

    result = live_data.fetch_open_meteo(LAT, LON, opener=flaky)
    assert result["status"] == "ok"
    assert result["provenance"]["attempts"] == 3

    live_data.clear_cache()
    dead = opener_for([("api.open-meteo.com", http_error(503))])
    result = live_data.fetch_open_meteo(LAT, LON, opener=dead)
    assert result["status"] == "unavailable"
    assert result["data"] is None
    assert result["provenance"]["data_state"] == "UNAVAILABLE"
    assert len(dead.calls) == 3  # bounded: 1 + MAX_RETRIES


def test_no_retry_on_client_error():
    opener = opener_for([("api.open-meteo.com", http_error(400))])
    result = live_data.fetch_open_meteo(LAT, LON, opener=opener)
    assert result["status"] == "unavailable"
    assert len(opener.calls) == 1


def _soil_payload(mean):
    return {"properties": {"layers": [
        {"name": "clay",
         "unit_measure": {"d_factor": 10, "mapped_units": "g/kg",
                          "target_units": "%"},
         "depths": [{"label": "0-5cm",
                     "values": {"mean": mean, "uncertainty": 44}}]}]}}


def test_soilgrids_converts_units_and_null_pixel_is_no_data():
    opener = opener_for([("rest.isric.org", _soil_payload(322))])
    result = live_data.fetch_soilgrids(LAT, LON, opener=opener)
    assert result["status"] == "ok"
    clay = result["data"]["properties"]["clay"]["depths"]["0-5cm"]
    assert clay["mean"] == pytest.approx(32.2)
    assert clay["unit"] == "%"

    live_data.clear_cache()
    opener = opener_for([("rest.isric.org", _soil_payload(None))])
    result = live_data.fetch_soilgrids(30.79, 30.99, opener=opener)
    assert result["status"] == "no_data"
    assert result["provenance"]["is_degraded"] is True


def _stac_payload():
    asset = lambda href: {  # noqa: E731
        "href": href,
        "raster:bands": [{"nodata": 0, "scale": 0.0001, "offset": -0.1}]}
    return {"features": [{
        "id": "S2C_TEST", "collection": "sentinel-2-l2a",
        "properties": {"datetime": "2026-12-13T08:41:41Z",
                       "platform": "sentinel-2c", "eo:cloud_cover": 0.01},
        "assets": {"red": asset("https://example.test/B04.tif"),
                   "nir": asset("https://example.test/B08.tif"),
                   "scl": {"href": "https://example.test/SCL.tif",
                           "raster:bands": [{"nodata": 0}]},
                   "thumbnail": {"href": "https://example.test/preview.jpg"}},
    }]}


def test_sentinel2_ndvi_applies_scale_offset():
    opener = opener_for([
        ("earth-search", _stac_payload()),
        ("B04.tif", {"values": [1968.0]}),
        ("B08.tif", {"values": [2759.0]}),
        ("SCL.tif", {"values": [4.0]}),  # vegetation
    ])
    result = live_data.fetch_stac_scene("sentinel2", LAT, LON, opener=opener)
    assert result["status"] == "ok"
    # reflectance red=0.0968 nir=0.1759 -> NDVI 0.29 (offset matters)
    assert result["data"]["ndvi"] == pytest.approx(0.29, abs=0.001)
    assert result["data"]["selected_scene"]["thumbnail_url"].endswith("preview.jpg")
    assert result["provenance"]["observation_time"] == "2026-12-13T08:41:41Z"


def test_sentinel2_boa_offset_applied_scene_uses_dn_ratio():
    # Real Earth Search COGs: earthsearch:boa_offset_applied=true and
    # vegetation red DN is a few hundred. Applying the nominal -0.1 offset
    # again made red reflectance negative and NDVI null on live scenes.
    payload = _stac_payload()
    payload["features"][0]["properties"]["earthsearch:boa_offset_applied"] = True
    opener = opener_for([
        ("earth-search", payload),
        ("B04.tif", {"values": [512.0]}),
        ("B08.tif", {"values": [1899.0]}),
        ("SCL.tif", {"values": [5.0]}),
    ])
    result = live_data.fetch_stac_scene("sentinel2", LAT, LON, opener=opener)
    assert result["data"]["ndvi"] == pytest.approx((1899 - 512) / (1899 + 512), abs=0.001)


def test_sentinel2_titiler_failure_keeps_scene_ndvi_null():
    opener = opener_for([
        ("earth-search", _stac_payload()),
        ("titiler", http_error(500)),
    ])
    result = live_data.fetch_stac_scene("sentinel2", LAT, LON, opener=opener)
    assert result["status"] == "degraded"
    assert result["data"]["ndvi"] is None
    assert result["data"]["selected_scene"]["id"] == "S2C_TEST"
    assert any("NDVI not computed" in r
               for r in result["provenance"]["degraded_reasons"])


def test_modis_ndvi_scale_fill_and_no_data():
    payload = {"scale": "0.0001", "cellsize": 231.65, "subset": [
        {"modis_date": "A2026289", "calendar_date": "2026-10-16",
         "tile": "h20v05", "data": [-3000]},
        {"modis_date": "A2026305", "calendar_date": "2026-11-01",
         "tile": "h20v05", "data": [1089]},
    ]}
    opener = opener_for([("modis.ornl.gov", payload)])
    result = live_data.fetch_modis_ndvi(LAT, LON, opener=opener)
    assert result["data"]["latest"]["ndvi"] == pytest.approx(0.1089)
    assert result["status"] == "degraded"  # one fill composite excluded
    assert result["provenance"]["observation_age_days"] >= 0

    live_data.clear_cache()
    opener = opener_for([("modis.ornl.gov",
                          http_error(400, b'"No data available for time period"'))])
    result = live_data.fetch_modis_ndvi(LAT, LON, opener=opener)
    assert result["status"] == "no_data"
    assert result["data"]["latest"] is None


def test_earthdata_not_configured_makes_no_network_call():
    result = live_data.fetch_earthdata_status()
    assert result["status"] == "not_configured"
    assert result["provenance"]["data_state"] == "NOT_CONFIGURED"
    assert result["provenance"]["attempts"] == 0
    assert result["data"]["token_present"] is False


def test_invalid_coordinates_rejected_everywhere():
    for fn in (live_data.fetch_open_meteo, live_data.fetch_soilgrids,
               live_data.fetch_modis_ndvi):
        with pytest.raises(ValueError):
            fn(999, 0, opener=opener_for([]))
    with pytest.raises(ValueError):
        live_data.fetch_source("bogus", LAT, LON)


def test_bundle_isolates_source_failure():
    opener = opener_for([
        ("api.open-meteo.com", OPEN_METEO_PAYLOAD),
        ("rest.isric.org", http_error(500)),
    ])
    bundle = live_data.fetch_live_bundle(
        LAT, LON, ["open_meteo", "soilgrids", "earthdata"], opener=opener)
    assert bundle["sources"]["open_meteo"]["status"] == "ok"
    assert bundle["sources"]["soilgrids"]["status"] == "unavailable"
    assert bundle["sources"]["earthdata"]["status"] == "not_configured"
