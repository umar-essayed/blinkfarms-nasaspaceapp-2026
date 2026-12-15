"""R14: NDVI season time series. Mocked STAC + TiTiler, no network.

Contract: one real scene value per date, cloud-excluded dates announced,
failed dates carry reasons, nothing interpolated, declared drop rule,
honest comparison (no invented baseline), cache only when complete.
"""
import io
import json
import os
import sys
import urllib.error
import urllib.parse

import pytest

ENGINE_ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

import ndvi_series  # noqa: E402
from ndvi_series import detect_drops, fetch_ndvi_series  # noqa: E402

LAT, LON = 30.805, 31.005
SQUARE = [[30.80, 31.00], [30.80, 31.01], [30.81, 31.01], [30.81, 31.00]]
CONTAINS = [30.90, 30.70, 31.10, 30.90]       # bbox around the field
NOT_CONTAINS = [31.005, 30.70, 31.20, 30.90]  # tile edge cuts the field


@pytest.fixture(autouse=True)
def _clean_cache():
    ndvi_series.clear_series_cache()
    yield
    ndvi_series.clear_series_cache()


class FakeResponse:
    def __init__(self, payload, status=200):
        self._body = json.dumps(payload).encode()
        self.status = status
        self.headers = {}

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def _asset(href):
    return {"href": href,
            "raster:bands": [{"nodata": 0, "scale": 0.0001, "offset": -0.1}]}


class FakeUpstream:
    """Scenes: list of dicts {id, date, cloud, contains, nir_dn, scl}.

    Red DN is 1000 everywhere (reflectance 0.1); NDVI = (nir-0.1)/(nir+0.1)
    with nir = nir_dn/10000. nir_dn 3000 -> 0.5, 1500 -> 0.2, 1222 -> ~0.1.
    """

    def __init__(self, scenes, *, fail_scene_ids=(), missing_asset_ids=(),
                 matched=None):
        self.scenes = scenes
        self.fail_scene_ids = set(fail_scene_ids)
        self.missing_asset_ids = set(missing_asset_ids)
        self.matched = matched
        self.catalogue_calls = 0
        self.asset_calls = 0
        self.by_id = {s["id"]: s for s in scenes}

    def _feature(self, scene, with_assets):
        feat = {
            "id": scene["id"], "collection": "sentinel-2-l2a",
            "bbox": CONTAINS if scene.get("contains", True) else NOT_CONTAINS,
            "properties": {
                "datetime": f"{scene['date']}T08:41:41Z",
                "platform": "sentinel-2c",
                "eo:cloud_cover": scene.get("cloud", 1.0),
                "earthsearch:boa_offset_applied": True},
        }
        if with_assets:
            base = f"https://example.test/{scene['id']}"
            feat["assets"] = {"red": _asset(f"{base}/B04.tif"),
                              "nir": _asset(f"{base}/B08.tif"),
                              "scl": {"href": f"{base}/SCL.tif",
                                      "raster:bands": [{"nodata": 0}]}}
        return feat

    def __call__(self, req, timeout=None):
        url = req.full_url
        if "earth-search" in url:
            body = json.loads(req.data.decode())
            if "ids" in body:
                self.asset_calls += 1
                assert body.get("limit") == len(body["ids"]), \
                    "ids search must set limit (STAC default 10 drops scenes)"
                return FakeResponse({"features": [
                    self._feature(self.by_id[i], True)
                    for i in body["ids"] if i not in self.missing_asset_ids]})
            self.catalogue_calls += 1
            payload = {"features": [self._feature(s, False)
                                    for s in self.scenes]}
            if self.matched is not None:
                payload["numberMatched"] = self.matched
            return FakeResponse(payload)
        # TiTiler point read: ?url=<cog href>
        cog = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)["url"][0]
        scene_id = cog.split("/")[-2]
        scene = self.by_id[scene_id]
        if scene_id in self.fail_scene_ids:
            raise urllib.error.HTTPError(url, 500, "err", {}, io.BytesIO(b""))
        if cog.endswith("B04.tif"):
            return FakeResponse({"values": [1000.0]})
        if cog.endswith("B08.tif"):
            return FakeResponse({"values": [float(scene.get("nir_dn", 3000))]})
        if cog.endswith("SCL.tif"):
            return FakeResponse({"values": [float(scene.get("scl", 4))]})
        raise AssertionError(f"unexpected cog {cog}")


def _scenes(specs):
    return [{"id": f"S2_{i}", "date": date, "cloud": cloud, **extra}
            for i, (date, cloud, extra) in enumerate(specs)]


# --- bounds -------------------------------------------------------------------

def test_input_bounds_rejected_not_clamped():
    up = FakeUpstream([])
    for kwargs in ({"days_back": 29}, {"days_back": 366},
                   {"max_cloud_cover": -1}, {"max_cloud_cover": 81},
                   {"max_points": 3}, {"max_points": 17},
                   {"total_timeout": 5}):
        with pytest.raises(ValueError):
            fetch_ndvi_series(LAT, LON, polygon=SQUARE, opener=up, **kwargs)
    with pytest.raises(ValueError):
        fetch_ndvi_series(91, LON, opener=up)
    with pytest.raises(ValueError):
        fetch_ndvi_series(LAT, LON, polygon=[[30.8, 31.0]], opener=up)


# --- catalogue handling: dedupe, cloud exclusion, thinning --------------------

def test_cloud_dates_excluded_and_announced_dedupe_prefers_containing():
    scenes = _scenes([
        ("2026-12-13", 40.0, {"contains": False}),   # same date, edge tile
        ("2026-12-13", 2.0, {}),                     # containing + clear
        ("2026-12-08", 55.0, {}),                    # cloudy date
        ("2026-12-03", None, {}),                    # cloud unknown
        ("2026-11-28", 5.0, {"nir_dn": 1500}),
    ])
    result = fetch_ndvi_series(LAT, LON, polygon=SQUARE,
                               opener=FakeUpstream(scenes))
    assert result["status"] == "ok"
    data = result["data"]
    assert [p["date"] for p in data["points"]] == ["2026-11-28", "2026-12-13"]
    assert data["points"][1]["cloud_cover_pct"] == 2.0
    assert data["points"][0]["ndvi"] == pytest.approx(0.2, abs=1e-4)
    assert data["points"][1]["ndvi"] == pytest.approx(0.5, abs=1e-4)
    assert data["points"][1]["basis"] == "polygon_mean"
    assert data["points"][1]["samples_valid"] >= 3
    excluded = {(e["date"], e["reason"]) for e in data["excluded_cloud"]}
    assert excluded == {("2026-12-08", "cloud_above_threshold"),
                        ("2026-12-03", "cloud_cover_unknown")}
    assert data["summary"]["duplicate_tile_scenes_merged"] == 1
    assert data["summary"]["excluded_cloud_dates"] == 2
    assert data["method"]["cloud_threshold_pct"] == 30.0
    assert data["method"]["samples_per_scene_max"] == 9


def test_thinning_even_across_window_keeps_latest_and_announces():
    specs = [(f"2026-{month:02d}-15", 1.0, {}) for month in range(1, 12)]
    specs += [("2026-12-01", 1.0, {})]
    specs += [("2026-12-13", 1.0, {})]
    result = fetch_ndvi_series(LAT, LON, polygon=SQUARE, days_back=365,
                               max_points=4, opener=FakeUpstream(_scenes(specs)))
    dates = [p["date"] for p in result["data"]["points"]]
    assert len(dates) == 4
    assert dates[0] == "2026-01-15" and dates[-1] == "2026-12-13"
    assert result["data"]["summary"]["eligible_dates"] == 13
    assert result["data"]["summary"]["thinned_out_dates"] == 9


def test_all_cloud_is_no_data_with_exclusions_listed():
    scenes = _scenes([("2026-12-13", 90.0, {}), ("2026-12-08", 60.0, {})])
    result = fetch_ndvi_series(LAT, LON, polygon=SQUARE,
                               opener=FakeUpstream(scenes))
    assert result["status"] == "no_data"
    assert result["data"]["points"] == []
    assert len(result["data"]["excluded_cloud"]) == 2
    assert result["data"]["summary"]["latest"] is None


def test_catalogue_truncation_is_declared_degraded():
    scenes = _scenes([("2026-12-13", 1.0, {})])
    result = fetch_ndvi_series(LAT, LON, polygon=SQUARE,
                               opener=FakeUpstream(scenes, matched=999))
    assert result["status"] == "degraded"
    assert any("catalogue truncated" in r
               for r in result["provenance"]["degraded_reasons"])


# --- partial failure + cache --------------------------------------------------

def test_partial_failure_keeps_valid_points_and_skips_cache(monkeypatch):
    monkeypatch.setattr("time.sleep", lambda _s: None)  # retry backoff
    scenes = _scenes([("2026-12-13", 1.0, {}),
                      ("2026-12-03", 1.0, {}),
                      ("2026-11-23", 1.0, {"nir_dn": 1500})])
    up = FakeUpstream(scenes, fail_scene_ids={"S2_1"})
    result = fetch_ndvi_series(LAT, LON, polygon=SQUARE, opener=up)
    assert result["status"] == "degraded"
    points = result["data"]["points"]
    assert [p["ndvi"] is not None for p in points] == [True, False, True]
    assert "read_failed=6" in points[1]["reason"]
    assert result["data"]["summary"]["failed_points"] == 1
    assert result["provenance"]["cache_hit"] is False
    # Not cached: a retry reaches the catalogue again and can heal.
    fetch_ndvi_series(LAT, LON, polygon=SQUARE, opener=up)
    assert up.catalogue_calls == 2


def test_missing_scene_assets_is_a_failed_point_not_a_gap():
    scenes = _scenes([("2026-12-13", 1.0, {}), ("2026-12-03", 1.0, {})])
    up = FakeUpstream(scenes, missing_asset_ids={"S2_1"})
    result = fetch_ndvi_series(LAT, LON, polygon=SQUARE, opener=up)
    failed = [p for p in result["data"]["points"] if p["ndvi"] is None]
    assert len(failed) == 1
    assert failed[0]["reason"] == "scene_assets_unavailable"
    assert result["status"] == "degraded"


def test_complete_series_cached_with_declared_age():
    scenes = _scenes([("2026-12-13", 1.0, {}), ("2026-12-03", 1.0, {})])
    up = FakeUpstream(scenes)
    first = fetch_ndvi_series(LAT, LON, polygon=SQUARE, opener=up)
    second = fetch_ndvi_series(LAT, LON, polygon=SQUARE, opener=up)
    assert first["provenance"]["cache_hit"] is False
    assert second["provenance"]["cache_hit"] is True
    assert second["provenance"]["cache_age_sec"] is not None
    assert up.catalogue_calls == 1
    assert second["data"]["points"] == first["data"]["points"]


# --- drop alert rule ------------------------------------------------------------

def _point(date, ndvi):
    from datetime import datetime, timezone
    return {"date": date, "ndvi": ndvi,
            "_dt": datetime.fromisoformat(date).replace(tzinfo=timezone.utc)}


def test_drop_rule_threshold_and_gap_bounds():
    alerts = detect_drops([_point("2026-11-01", 0.50),
                           _point("2026-11-11", 0.36),   # -0.14 in 10d: alert
                           _point("2026-11-21", 0.30),   # -0.06: no
                           _point("2027-02-01", 0.10)])  # -0.20 but 72d gap: no
    assert len(alerts) == 1
    assert alerts[0]["from_date"] == "2026-11-01"
    assert alerts[0]["drop"] == pytest.approx(0.14)
    assert alerts[0]["gap_days"] == 10


def test_drop_alert_in_series_payload_without_cause():
    scenes = _scenes([("2026-12-13", 1.0, {"nir_dn": 1500}),   # 0.20
                      ("2026-12-03", 1.0, {"nir_dn": 3000})])  # 0.50
    result = fetch_ndvi_series(LAT, LON, polygon=SQUARE,
                               opener=FakeUpstream(scenes))
    alerts = result["data"]["alerts"]
    assert len(alerts) == 1 and alerts[0]["drop"] == pytest.approx(0.30)
    assert "cause is not inferred" in result["data"]["method"]["drop_rule"]
    assert result["data"]["summary"]["drop_alerts"] == 1


# --- comparison honesty + point basis ------------------------------------------

def test_comparison_unavailable_reasons_and_own_mean_only():
    scenes = _scenes([("2026-12-13", 1.0, {"nir_dn": 3000}),
                      ("2026-12-03", 1.0, {"nir_dn": 3000}),
                      ("2026-11-23", 1.0, {"nir_dn": 1500})])
    result = fetch_ndvi_series(LAT, LON, polygon=SQUARE,
                               opener=FakeUpstream(scenes))
    comp = result["data"]["comparison"]
    assert comp["regional_baseline"]["available"] is False
    assert comp["previous_season"]["available"] is False
    assert comp["own_series_mean"]["available"] is True
    assert comp["own_series_mean"]["mean_ndvi"] == pytest.approx(0.4, abs=1e-4)
    assert "not a regional" in comp["own_series_mean"]["basis"]


def test_point_basis_labelled_and_scl_cloud_pixel_fails():
    scenes = _scenes([("2026-12-13", 1.0, {}),
                      ("2026-12-03", 1.0, {"scl": 9})])
    result = fetch_ndvi_series(LAT, LON, opener=FakeUpstream(scenes))
    points = result["data"]["points"]
    assert points[1]["basis"] == "point"
    assert points[1]["ndvi"] == pytest.approx(0.5, abs=1e-4)
    assert points[0]["ndvi"] is None
    assert points[0]["reason"] == "pixel_scl_cloud_high_probability"
    assert result["data"]["method"]["basis"] == "point"
