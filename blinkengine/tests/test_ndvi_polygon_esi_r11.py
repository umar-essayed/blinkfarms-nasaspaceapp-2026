"""R11: polygon zonal NDVI sampling + ESI wiring/bounds. Mocked network.

Polygon NDVI is a bounded grid-sample mean inside the field boundary
(SCL-masked), never a point dressed as a field mean. ESI consumes that
NDVI with declared age/coverage bounds and one bounded decision effect.
"""
import io
import json
import os
import statistics
import sys
import urllib.error
import urllib.parse

import pytest

ENGINE_ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
TESTS_ROOT = os.path.dirname(os.path.abspath(__file__))
for _p in (ENGINE_ROOT, TESTS_ROOT):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import live_data  # noqa: E402
from live_engine import compute_live_recommendations  # noqa: E402
from test_live_engine_contracts import NOW, bundle, om_payload  # noqa: E402

LAT, LON = 30.805, 31.005
SQUARE = [[30.80, 31.00], [30.80, 31.01], [30.81, 31.01], [30.81, 31.00]]


@pytest.fixture(autouse=True)
def _clean_cache():
    live_data.clear_cache()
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


def _stac_payload(features=True):
    asset = lambda href: {  # noqa: E731
        "href": href,
        "raster:bands": [{"nodata": 0, "scale": 0.0001, "offset": -0.1}]}
    if not features:
        return {"features": []}
    return {"features": [{
        "id": "S2C_TEST", "collection": "sentinel-2-l2a",
        "properties": {"datetime": "2026-12-13T08:41:41Z",
                       "platform": "sentinel-2c", "eo:cloud_cover": 4.2,
                       "earthsearch:boa_offset_applied": True},
        "assets": {"red": asset("https://example.test/B04.tif"),
                   "nir": asset("https://example.test/B08.tif"),
                   "scl": {"href": "https://example.test/SCL.tif",
                           "raster:bands": [{"nodata": 0}]},
                   "thumbnail": {"href": "https://example.test/preview.jpg"}},
    }]}


def make_opener(*, scl_class=4, fail_samples=False, features=True):
    """Red DN=1000 everywhere; NIR DN=3000 north half, 2000 south half.

    With BOA offset applied: north NDVI=(.3-.1)/(.3+.1)=0.5,
    south NDVI=(.2-.1)/(.2+.1)=1/3. Centre point (30.805) is north edge
    rule lat>=30.805 -> 0.5.
    """
    def opener(req, timeout=None):
        url = req.full_url
        if "earth-search" in url:
            return FakeResponse(_stac_payload(features))
        # TiTiler point: /cog/point/{lon},{lat}?url=<cog>
        path = urllib.parse.urlsplit(url).path
        lon_s, lat_s = path.rsplit("/", 1)[-1].split(",")
        plat, plon = float(lat_s), float(lon_s)
        if fail_samples and (abs(plat - LAT) > 1e-9 or abs(plon - LON) > 1e-9):
            raise urllib.error.HTTPError(url, 500, "err", {}, io.BytesIO(b""))
        if "B04" in url:
            return FakeResponse({"values": [1000.0]})
        if "B08" in url:
            return FakeResponse({"values": [3000.0 if plat >= 30.805 else 2000.0]})
        if "SCL" in url:
            cls = scl_class(plat, plon) if callable(scl_class) else scl_class
            return FakeResponse({"values": [float(cls)]})
        raise AssertionError(f"unexpected URL {url}")
    return opener


def _expected_values():
    pts, _spacing = live_data.polygon_sample_points(
        live_data.validate_polygon(SQUARE), pixel_m=10.0)
    return pts, [0.5 if plat >= 30.805 else 1.0 / 3.0 for plat, _ in pts]


# --- polygon NDVI -------------------------------------------------------------

def test_polygon_mean_known_samples_with_coverage_and_point_separate():
    pts, expected = _expected_values()
    assert 3 <= len(pts) <= 25
    result = live_data.fetch_stac_scene(
        "sentinel2", LAT, LON, polygon=SQUARE, opener=make_opener())
    assert result["status"] == "ok"
    detail = result["data"]["ndvi_detail"]
    assert detail["basis"] == "polygon_mean"
    assert detail["point_ndvi"] == pytest.approx(0.5)
    poly = detail["polygon"]
    assert poly["samples_requested"] == len(pts)
    assert poly["samples_valid"] == len(pts)
    assert poly["coverage_pct"] == 100.0
    assert poly["mean"] == pytest.approx(statistics.fmean(expected), abs=1e-4)
    assert poly["median"] == pytest.approx(statistics.median(expected), abs=1e-4)
    assert poly["std"] == pytest.approx(statistics.pstdev(expected), abs=1e-4)
    assert poly["scene_datetime"] == "2026-12-13T08:41:41Z"
    assert poly["scene_cloud_cover_pct"] == 4.2
    assert result["data"]["ndvi"] == poly["mean"]
    # The headline is the field mean, not the centre pixel.
    assert result["data"]["ndvi"] != detail["point_ndvi"]


def test_polygon_scl_masking_excludes_cloudy_samples():
    # Northern half cloudy (SCL 8): only southern samples survive.
    opener = make_opener(scl_class=lambda plat, plon: 8 if plat >= 30.805 else 4)
    result = live_data.fetch_stac_scene(
        "sentinel2", LAT, LON, polygon=SQUARE, opener=opener)
    poly = result["data"]["ndvi_detail"]["polygon"]
    assert poly["samples_masked_scl"] > 0
    assert poly["samples_valid"] == poly["samples_requested"] - poly["samples_masked_scl"]
    assert poly["mean"] == pytest.approx(1.0 / 3.0, abs=1e-4)
    assert poly["coverage_pct"] < 100.0


def test_all_samples_masked_falls_back_to_labelled_point():
    result = live_data.fetch_stac_scene(
        "sentinel2", LAT, LON, polygon=SQUARE, opener=make_opener(scl_class=9))
    detail = result["data"]["ndvi_detail"]
    assert detail["basis"] == "point_fallback"
    assert result["data"]["ndvi"] == detail["point_ndvi"] == pytest.approx(0.5)
    assert detail["polygon"]["samples_valid"] == 0
    assert any("NOT a field mean" in r
               for r in result["provenance"]["degraded_reasons"])
    assert result["status"] == "degraded"


def test_sample_read_failures_fall_back_not_fabricate():
    result = live_data.fetch_stac_scene(
        "sentinel2", LAT, LON, polygon=SQUARE,
        opener=make_opener(fail_samples=True))
    detail = result["data"]["ndvi_detail"]
    assert detail["basis"] == "point_fallback"
    assert detail["polygon"]["samples_read_failed"] == detail["polygon"]["samples_requested"]


def test_tiny_polygon_cannot_claim_field_mean():
    tiny = [[30.805, 31.005], [30.805, 31.00505],
            [30.805045, 31.00505], [30.805045, 31.005]]  # ~5x5 m
    result = live_data.fetch_stac_scene(
        "sentinel2", LAT, LON, polygon=tiny, opener=make_opener())
    detail = result["data"]["ndvi_detail"]
    assert detail["polygon"]["samples_requested"] <= 25
    assert detail["basis"] == "point_fallback"  # <3 valid samples
    assert any("NOT a field mean" in r
               for r in result["provenance"]["degraded_reasons"])


def test_polygon_outside_any_scene_is_no_data():
    result = live_data.fetch_stac_scene(
        "sentinel2", LAT, LON, polygon=SQUARE,
        opener=make_opener(features=False))
    assert result["status"] == "no_data"
    assert result["data"]["ndvi"] is None
    assert result["data"]["ndvi_detail"]["basis"] == "none"


@pytest.mark.parametrize("bad", [
    [], [[30.8, 31.0], [30.81, 31.01]],                     # too few
    [[30.8, 31.0], [30.8, 31.01], [30.8, 31.02]],           # collinear/zero area
    [[30.0, 31.0], [30.0, 31.6], [30.6, 31.6], [30.6, 31.0]],  # span > 0.5 deg
    [[999.0, 31.0], [30.8, 31.01], [30.81, 31.01]],        # out of range
    [[30.8], [30.8, 31.01], [30.81, 31.01]],               # not a pair
])
def test_invalid_polygons_rejected(bad):
    with pytest.raises(ValueError):
        live_data.validate_polygon(bad)
    with pytest.raises(ValueError):
        live_data.fetch_stac_scene("sentinel2", LAT, LON, polygon=bad,
                                   opener=make_opener())


def test_sample_points_inside_and_bounded():
    pts = live_data.validate_polygon(SQUARE)
    samples, spacing = live_data.polygon_sample_points(pts, pixel_m=10.0)
    assert 0 < len(samples) <= 25
    assert spacing >= 10.0
    for plat, plon in samples:
        assert live_data._point_in_polygon(plat, plon, pts)


def test_point_basis_unchanged_without_polygon():
    result = live_data.fetch_stac_scene("sentinel2", LAT, LON, opener=make_opener())
    detail = result["data"]["ndvi_detail"]
    assert detail["basis"] == "point"
    assert detail["polygon"] is None
    assert result["data"]["ndvi"] == pytest.approx(0.5)


# --- ESI bounds + bounded effect ---------------------------------------------
# bundle(): theta=0.25, fc=0.32, wp=0.16 -> REW 0.5625 (on_schedule).
# Low daytime radiation (sw=100) makes PT-JPL ETa small vs ET0 -> severe ESI.

def _esi_params(**meta):
    base = {"basis": "polygon_mean", "source": "sentinel2_live_data",
            "scene_datetime": "2026-12-13T08:41:41Z", "age_days": 2,
            "coverage_pct": 100.0, "samples_valid": 25}
    base.update(meta)
    return {"z_r_m": 1.0, "ndvi": 0.42, "ndvi_meta": base}


def _low_sw_bundle():
    return bundle(om=om_payload(sw=100.0))


def test_esi_from_fresh_polygon_ndvi_escalates_one_step_only():
    plain = compute_live_recommendations(_low_sw_bundle(), {"z_r_m": 1.0}, now=NOW)
    r = compute_live_recommendations(_low_sw_bundle(), _esi_params(), now=NOW)
    esi = r["recommendations"]["esi"]
    irr = r["recommendations"]["irrigation"]
    assert esi["value"] is not None and esi["value"] < 0.40, esi
    assert esi["interpretation"] == "severe_stress"
    assert esi["ndvi_basis"] == "polygon_mean"
    assert esi["ndvi_age_days"] == 2
    assert plain["recommendations"]["irrigation"]["urgency"] == "on_schedule"
    assert irr["urgency"] == "plan_irrigation"
    assert irr["urgency_escalated_by_esi"] is True
    assert esi["decision_effect"] == \
        "urgency_escalated_on_schedule_to_plan_irrigation"
    # Depth in mm is never touched by ESI.
    assert irr["value"] == plain["recommendations"]["irrigation"]["value"]


@pytest.mark.parametrize("meta", [
    {"basis": "point_fallback", "coverage_pct": None},
    {"basis": "point", "coverage_pct": None},
    {"coverage_pct": 20.0},          # low coverage: no escalation
    {"age_days": 15},                # not fresh: no escalation
    {"basis": "caller_supplied", "age_days": None, "coverage_pct": None},
])
def test_esi_no_escalation_without_fresh_covered_polygon(meta):
    r = compute_live_recommendations(_low_sw_bundle(), _esi_params(**meta), now=NOW)
    irr = r["recommendations"]["irrigation"]
    assert r["recommendations"]["esi"]["value"] is not None
    assert irr["urgency"] == "on_schedule"
    assert irr["urgency_escalated_by_esi"] is False
    assert r["recommendations"]["esi"]["decision_effect"] == "none"


def test_esi_stale_ndvi_unavailable_with_reason():
    r = compute_live_recommendations(
        _low_sw_bundle(), _esi_params(age_days=30), now=NOW)
    esi = r["recommendations"]["esi"]
    assert esi["value"] is None and esi["status"] == "unavailable"
    assert "30" in esi["missing_reason"] and "exceeds" in esi["missing_reason"]
    assert r["recommendations"]["irrigation"]["urgency"] == "on_schedule"


@pytest.mark.parametrize("ndvi", [0.99, 0.0, -0.2])
def test_esi_extreme_ndvi_unavailable(ndvi):
    params = _esi_params()
    params["ndvi"] = ndvi
    r = compute_live_recommendations(_low_sw_bundle(), params, now=NOW)
    assert r["recommendations"]["esi"]["value"] is None
    assert r["recommendations"]["esi"]["status"] == "unavailable"


def test_esi_missing_ndvi_reason_passes_through():
    r = compute_live_recommendations(
        bundle(), {"z_r_m": 1.0,
                   "ndvi_unavailable_reason": "satellite NDVI unavailable: no scene"},
        now=NOW)
    esi = r["recommendations"]["esi"]
    assert esi["value"] is None
    assert esi["missing_reason"] == "satellite NDVI unavailable: no scene"
    assert esi["ndvi_used"] is None


def test_esi_old_but_usable_ndvi_is_degraded_labelled():
    r = compute_live_recommendations(
        bundle(), _esi_params(age_days=15), now=NOW)
    esi = r["recommendations"]["esi"]
    assert esi["value"] is not None
    assert any("15 days old" in lim for lim in esi["limitations"])


# --- API wiring ----------------------------------------------------------------

def _client(monkeypatch):
    monkeypatch.setenv("ALLOW_ANONYMOUS", "true")
    sys.modules.pop("api_server", None)
    import api_server
    from fastapi.testclient import TestClient
    monkeypatch.setattr(api_server, "collect_live_inputs",
                        lambda lat, lon, include_nasa_power=True, sources=None: bundle())
    return api_server, TestClient(api_server.app, raise_server_exceptions=False)


def test_telemetry_live_polygon_ndvi_feeds_esi(monkeypatch):
    api_server, client = _client(monkeypatch)
    seen = {}

    def fake_fetch(lat, lon, polygon):
        seen["polygon"] = polygon
        return 0.42, {"basis": "polygon_mean", "source": "sentinel2_live_data",
                      "scene_datetime": "2026-12-13T08:41:41Z", "age_days": 2,
                      "coverage_pct": 100.0, "samples_valid": 25}, None

    monkeypatch.setattr(api_server, "_fetch_ndvi_for_esi", fake_fetch)
    resp = client.post("/api/v1/telemetry/live", json={
        "lat": LAT, "lon": LON, "crop_id": "wheat",
        "polygon_boundary": SQUARE})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert seen["polygon"] == SQUARE
    assert body["ndvi_source"]["basis"] == "polygon_mean"
    esi = body["recommendations"]["esi"]
    assert esi["ndvi_used"] == 0.42
    assert esi["ndvi_basis"] == "polygon_mean"
    bad = client.post("/api/v1/telemetry/live", json={
        "lat": LAT, "lon": LON, "polygon_boundary": [[999, 31], [30, 31], [30, 32]]})
    assert bad.status_code == 422


def test_live_data_post_forwards_polygon(monkeypatch):
    api_server, client = _client(monkeypatch)
    seen = {}

    def fake_bundle(lat, lon, sources=None, polygon=None):
        seen.update(lat=lat, lon=lon, sources=sources, polygon=polygon)
        return {"latitude": lat, "longitude": lon, "sources": {}}

    monkeypatch.setattr(api_server, "fetch_live_bundle", fake_bundle)
    resp = client.post("/api/v1/live-data", json={
        "lat": LAT, "lon": LON, "polygon_boundary": SQUARE})
    assert resp.status_code == 200, resp.text
    assert seen["polygon"] == SQUARE
    bad = client.post("/api/v1/live-data", json={
        "lat": LAT, "lon": LON, "polygon_boundary": [[30.8, 31.0]]})
    assert bad.status_code in (400, 422)
