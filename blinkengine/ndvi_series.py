# ==============================================================================
# BlinkEngine — NDVI time series for one field (season growth curve)
#
# Real Sentinel-2 L2A scenes over the field across a declared window, one
# NDVI value per scene date, computed from the actual COG pixels with the
# same method as the single-scene reading (live_data.fetch_stac_scene):
# SCL-masked polygon sample mean when a boundary exists, labelled centre
# point otherwise. Nothing here is interpolated, smoothed, or estimated:
# a date with no usable scene is absent or failed-with-reason, never filled.
#
# Declared bounds (engineering limits, not agronomic truths):
# - Window: 30..365 days back (default 180 — roughly one season).
# - Scene cloud cover: dates whose best scene exceeds the threshold
#   (default 30%) are EXCLUDED and announced (date + cloud %), not hidden.
# - Duplicate tiles on one date (field near a tile edge intersects several
#   scenes): one scene per date — prefer a footprint containing the field
#   bbox, then lowest cloud. Merged duplicates are counted.
# - At most max_points dates (default 12, bound 4..16) are read; when more
#   dates are eligible they are thinned evenly across the window (latest
#   always kept) and the thinned-out count is announced.
# - Per-scene polygon grid is <=9 sample points (vs 25 for the single
#   headline scene) so a season stays inside a bounded upstream budget:
#   <=12 scenes x 9 samples x 3 COG reads. The grid size is in `method`.
# - Total deadline (default 75 s): scenes not started before it are failed
#   points with reason=deadline_exceeded; partial series still returns.
# - Cache: 6 h in-process, age declared in provenance. A series with any
#   failed point is NOT cached, so a retry can heal it.
#
# Sudden-drop alert rule (deterministic, declared in the payload): NDVI
# falls by >= DROP_THRESHOLD (0.12 absolute) between two consecutive valid
# points at most DROP_MAX_GAP_DAYS (45) apart. It means "go look at the
# field" — no cause (disease/pest/water) is inferred or claimed.
#
# Comparison honesty: there is no regional-baseline source and the
# previous season is not fetched (it would double the upstream reads), so
# both are reported unavailable with the reason instead of inventing a
# baseline. The only comparison offered is against the mean of this
# field's own valid points in the window, labelled as exactly that.
# ==============================================================================

import copy
import hashlib
import statistics
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from live_data import (
    EARTH_SEARCH_BASE_DEFAULT,
    LOW_COVERAGE_PCT,
    MIN_POLYGON_VALID_SAMPLES,
    STAC_TIMEOUT_SEC,
    TITILER_TIMEOUT_SEC,
    LiveDataError,
    _SCL_BAD,
    _envelope,
    _env,
    _fetch_json,
    _ndvi_from_dn,
    _now,
    _polygon_ndvi_stats,
    _provenance,
    _titiler_point,
    _unavailable,
    validate_polygon,
)
from nasa_client import bounded_cache_set, validate_coordinates

SERIES_SOURCE = "sentinel2"
DAYS_BACK_DEFAULT = 180
DAYS_BACK_MIN, DAYS_BACK_MAX = 30, 365
MAX_CLOUD_DEFAULT = 30.0
MAX_POINTS_DEFAULT = 12
MAX_POINTS_MIN, MAX_POINTS_MAX = 4, 16
SAMPLES_PER_SCENE = 9
TOTAL_TIMEOUT_DEFAULT = 75.0
DROP_THRESHOLD = 0.12
DROP_MAX_GAP_DAYS = 45
CATALOGUE_LIMIT_MAX = 300
SERIES_CACHE_TTL_SEC = 6 * 3600

_SERIES_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_SERIES_CACHE_MAX = 128
_SERIES_CACHE_LOCK = threading.Lock()

# STAC fields-extension trims (measured live 2026-12-15): metadata search
# with assets/geometry/links excluded is ~0.3 KB/scene; the asset fetch for
# the selected ids with every non-NDVI asset excluded is ~3.5 KB/scene.
_META_FIELDS = {
    "include": ["id", "bbox", "properties.datetime", "properties.platform",
                "properties.eo:cloud_cover",
                "properties.earthsearch:boa_offset_applied"],
    "exclude": ["geometry", "links", "assets"],
}
_NON_NDVI_ASSETS = [
    "nir-jp2", "green-jp2", "visual-jp2", "aot", "red-jp2",
    "tileinfo_metadata", "swir16", "swir16-jp2", "granule_metadata",
    "rededge2-jp2", "cloud", "nir09-jp2", "visual", "blue-jp2", "rededge2",
    "rededge3", "rededge1", "scl-jp2", "nir08", "green", "nir08-jp2",
    "product_metadata", "wvp", "wvp-jp2", "blue", "swir22-jp2", "snow",
    "swir22", "aot-jp2", "rededge1-jp2", "coastal", "coastal-jp2",
    "thumbnail", "nir09", "rededge3-jp2",
]
_ASSET_FIELDS = {
    "include": _META_FIELDS["include"] + ["assets.red", "assets.nir",
                                          "assets.scl"],
    "exclude": ["geometry", "links"] + [f"assets.{a}" for a in _NON_NDVI_ASSETS],
}


def clear_series_cache() -> None:
    with _SERIES_CACHE_LOCK:
        _SERIES_CACHE.clear()


def _parse_dt(value: Any) -> Optional[datetime]:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _contains(bbox: Any, lat0: float, lon0: float,
              lat1: float, lon1: float) -> bool:
    """Scene bbox [min_lon, min_lat, max_lon, max_lat] contains the field bbox."""
    if not (isinstance(bbox, (list, tuple)) and len(bbox) >= 4):
        return False
    try:
        return (float(bbox[0]) <= lon0 and float(bbox[1]) <= lat0
                and float(bbox[2]) >= lon1 and float(bbox[3]) >= lat1)
    except (TypeError, ValueError):
        return False


def _thin_evenly(items: List[Any], max_points: int) -> List[Any]:
    """Evenly spaced subset across the window; first and latest kept."""
    n = len(items)
    if n <= max_points:
        return list(items)
    idx = sorted({round(i * (n - 1) / (max_points - 1))
                  for i in range(max_points)})
    return [items[i] for i in idx]


def detect_drops(valid_points: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Declared sudden-drop rule over consecutive valid points (ascending)."""
    alerts = []
    for prev, cur in zip(valid_points, valid_points[1:]):
        drop = round(prev["ndvi"] - cur["ndvi"], 4)
        gap = (cur["_dt"].date() - prev["_dt"].date()).days
        if drop >= DROP_THRESHOLD and gap <= DROP_MAX_GAP_DAYS:
            alerts.append({
                "from_date": prev["date"], "to_date": cur["date"],
                "from_ndvi": prev["ndvi"], "to_ndvi": cur["ndvi"],
                "drop": drop, "gap_days": gap,
            })
    return alerts


def fetch_ndvi_series(lat: Any, lon: Any, *, polygon: Any = None,
                      days_back: int = DAYS_BACK_DEFAULT,
                      max_cloud_cover: float = MAX_CLOUD_DEFAULT,
                      max_points: int = MAX_POINTS_DEFAULT,
                      total_timeout: float = TOTAL_TIMEOUT_DEFAULT,
                      opener=None) -> Dict[str, Any]:
    """Season NDVI series envelope (same shape as live_data sources)."""
    vlat, vlon = validate_coordinates(lat, lon)
    if not DAYS_BACK_MIN <= int(days_back) <= DAYS_BACK_MAX:
        raise ValueError(
            f"days_back must be between {DAYS_BACK_MIN} and {DAYS_BACK_MAX}")
    if not 0.0 <= float(max_cloud_cover) <= 80.0:
        raise ValueError("max_cloud_cover must be between 0 and 80")
    if not MAX_POINTS_MIN <= int(max_points) <= MAX_POINTS_MAX:
        raise ValueError(
            f"max_points must be between {MAX_POINTS_MIN} and {MAX_POINTS_MAX}")
    if not 10.0 <= float(total_timeout) <= 180.0:
        raise ValueError("total_timeout must be between 10 and 180 seconds")
    pts = validate_polygon(polygon) if polygon is not None else None
    days_back, max_points = int(days_back), int(max_points)
    max_cloud_cover = float(max_cloud_cover)

    poly_key = "point"
    if pts:
        poly_key = "poly" + hashlib.sha1(
            ",".join(f"{a:.6f}:{b:.6f}" for a, b in pts).encode()
        ).hexdigest()[:12]
    cache_key = (f"ndvi_series:{vlat:.4f}:{vlon:.4f}:{days_back}:"
                 f"{max_cloud_cover}:{max_points}:{poly_key}")
    now_ts = time.time()
    with _SERIES_CACHE_LOCK:
        hit = _SERIES_CACHE.get(cache_key)
        if hit and now_ts - hit[0] < SERIES_CACHE_TTL_SEC:
            result = copy.deepcopy(hit[1])
            result["provenance"]["cache_hit"] = True
            result["provenance"]["cache_age_sec"] = round(now_ts - hit[0], 1)
            return result

    deadline = time.monotonic() + float(total_timeout)
    base = _env("EARTH_SEARCH_BASE", EARTH_SEARCH_BASE_DEFAULT).rstrip("/")
    end = _now()
    start = end - timedelta(days=days_back)
    if pts:
        lats = [p[0] for p in pts]
        lons = [p[1] for p in pts]
        lat0, lat1, lon0, lon1 = min(lats), max(lats), min(lons), max(lons)
        intersects = {"type": "Polygon", "coordinates": [
            [[b, a] for a, b in pts] + [[pts[0][1], pts[0][0]]]]}
    else:
        lat0 = lat1 = vlat
        lon0 = lon1 = vlon
        intersects = {"type": "Point", "coordinates": [vlon, vlat]}

    def remaining(cap: float) -> float:
        return max(0.5, min(cap, deadline - time.monotonic()))

    # --- Phase A: scene catalogue (metadata only) ---------------------------
    catalogue_limit = min(CATALOGUE_LIMIT_MAX, max(60, days_back * 2))
    body = {
        "collections": ["sentinel-2-l2a"],
        "intersects": intersects,
        "datetime": f"{start.strftime('%Y-%m-%dT%H:%M:%SZ')}/"
                    f"{end.strftime('%Y-%m-%dT%H:%M:%SZ')}",
        "limit": catalogue_limit,
        "sortby": [{"field": "properties.datetime", "direction": "desc"}],
        "fields": _META_FIELDS,
    }
    try:
        payload, attempts = _fetch_json(
            f"{base}/search", payload=body,
            timeout=remaining(STAC_TIMEOUT_SEC * 2), opener=opener)
    except LiveDataError as exc:
        return _unavailable(SERIES_SOURCE, exc, exc.attempts)
    features = payload.get("features") or []
    scenes_matched = payload.get("numberMatched")
    if not isinstance(scenes_matched, int):
        scenes_matched = (payload.get("context") or {}).get("matched")

    degraded: List[str] = []
    by_date: Dict[str, List[Dict[str, Any]]] = {}
    for feat in features:
        props = feat.get("properties") or {}
        dt = _parse_dt(props.get("datetime"))
        if dt is None or not feat.get("id"):
            continue
        cloud = props.get("eo:cloud_cover")
        by_date.setdefault(dt.date().isoformat(), []).append({
            "id": feat["id"], "datetime": props.get("datetime"), "_dt": dt,
            "platform": props.get("platform"),
            "cloud_cover_pct": (round(float(cloud), 2)
                                if isinstance(cloud, (int, float)) else None),
            "contains_field": _contains(feat.get("bbox"), lat0, lon0, lat1, lon1),
        })
    if isinstance(scenes_matched, int) and scenes_matched > len(features):
        oldest = min((s["_dt"] for group in by_date.values() for s in group),
                     default=None)
        degraded.append(
            f"scene catalogue truncated: {scenes_matched} scenes match the "
            f"window, {len(features)} returned"
            + (f", oldest returned {oldest.date().isoformat()}; earlier "
               "dates were not examined" if oldest else ""))

    # One scene per date: containing footprint first, then lowest cloud.
    chosen_by_date: Dict[str, Dict[str, Any]] = {}
    duplicates_merged = 0
    for date, group in by_date.items():
        duplicates_merged += len(group) - 1
        chosen_by_date[date] = sorted(
            group,
            key=lambda s: (not s["contains_field"],
                           s["cloud_cover_pct"] is None,
                           s["cloud_cover_pct"] or 0.0))[0]

    eligible: List[Dict[str, Any]] = []
    excluded_cloud: List[Dict[str, Any]] = []
    for date in sorted(chosen_by_date):
        scene = chosen_by_date[date]
        if scene["cloud_cover_pct"] is None:
            excluded_cloud.append({"date": date, "scene_id": scene["id"],
                                   "cloud_cover_pct": None,
                                   "reason": "cloud_cover_unknown"})
        elif scene["cloud_cover_pct"] > max_cloud_cover:
            excluded_cloud.append({"date": date, "scene_id": scene["id"],
                                   "cloud_cover_pct": scene["cloud_cover_pct"],
                                   "reason": "cloud_above_threshold"})
        else:
            eligible.append(scene)
    selected = _thin_evenly(eligible, max_points)
    thinned_out = len(eligible) - len(selected)

    method = {
        "basis": "polygon_mean" if pts else "point",
        "samples_per_scene_max": SAMPLES_PER_SCENE if pts else 1,
        "min_valid_samples": MIN_POLYGON_VALID_SAMPLES if pts else 1,
        "low_coverage_pct": LOW_COVERAGE_PCT if pts else None,
        "cloud_threshold_pct": max_cloud_cover,
        "window_days_back": days_back,
        "max_points": max_points,
        "thinning": "eligible dates thinned evenly across the window, "
                    "latest always kept" if thinned_out else "none needed",
        "drop_rule": (f"alert when NDVI falls >= {DROP_THRESHOLD} between "
                      f"consecutive valid points <= {DROP_MAX_GAP_DAYS} days "
                      "apart; cause is not inferred"),
        "interpolation": "none — missing/failed dates are never filled",
    }
    window = {"start": start.date().isoformat(), "end": end.date().isoformat(),
              "days_back": days_back}

    def finish(status: str, points: List[Dict[str, Any]]) -> Dict[str, Any]:
        valid = [p for p in points if p["ndvi"] is not None]
        failed = [p for p in points if p["ndvi"] is None]
        values = [p["ndvi"] for p in valid]
        alerts = detect_drops(valid)
        summary: Dict[str, Any] = {
            "scenes_matched": scenes_matched,
            "scenes_returned": len(features),
            "dates_found": len(chosen_by_date),
            "duplicate_tile_scenes_merged": duplicates_merged,
            "eligible_dates": len(eligible),
            "excluded_cloud_dates": len(excluded_cloud),
            "thinned_out_dates": thinned_out,
            "valid_points": len(valid),
            "failed_points": len(failed),
            "latest": ({"date": valid[-1]["date"], "ndvi": valid[-1]["ndvi"]}
                       if valid else None),
            "series_mean": round(statistics.fmean(values), 4) if values else None,
            "series_median": (round(statistics.median(values), 4)
                              if values else None),
            "series_min": min(values) if values else None,
            "series_max": max(values) if values else None,
            "latest_vs_series_mean": (
                round(valid[-1]["ndvi"] - statistics.fmean(values), 4)
                if len(values) >= 3 else None),
            "first_to_last_delta": (
                round(valid[-1]["ndvi"] - valid[0]["ndvi"], 4)
                if len(values) >= 2 else None),
            "drop_alerts": len(alerts),
        }
        comparison = {
            "regional_baseline": {
                "available": False,
                "reason": "no regional NDVI baseline source is connected; "
                          "a baseline is not invented"},
            "previous_season": {
                "available": False,
                "reason": "previous-season scenes were not fetched for "
                          "this series (bounded upstream budget)"},
            "own_series_mean": (
                {"available": True, "mean_ndvi": summary["series_mean"],
                 "points": len(values),
                 "latest_delta": summary["latest_vs_series_mean"],
                 "basis": "mean of this field's own valid points in the "
                          "window — not a regional or seasonal norm"}
                if len(values) >= 3 else
                {"available": False,
                 "reason": f"only {len(values)} valid point(s); an own-series "
                           "mean needs at least 3"}),
        }
        for p in points:
            p.pop("_dt", None)
        data = {"points": points, "excluded_cloud": excluded_cloud,
                "alerts": alerts, "summary": summary,
                "comparison": comparison, "method": method, "window": window}
        obs = valid[-1]["datetime"] if valid else (
            selected[-1]["datetime"] if selected else None)
        prov = _provenance(
            SERIES_SOURCE, observation_time=obs, degraded_reasons=degraded,
            attempts=attempts,
            processing_method=(
                "Earth Search STAC catalogue over the "
                + ("field polygon; per-scene NDVI is the SCL-masked sample "
                   f"mean of <= {SAMPLES_PER_SCENE} grid points inside it."
                   if pts else
                   "point; per-scene NDVI is the centre pixel, SCL-checked.")
                + " Cloud-excluded and failed dates are listed, not filled."))
        prov["cache_hit"] = False
        prov["cache_age_sec"] = None
        result = _envelope(SERIES_SOURCE, status, data, prov)
        # Cache only a complete series: a partial one must stay retryable.
        if not failed and status in ("ok", "degraded", "no_data"):
            with _SERIES_CACHE_LOCK:
                bounded_cache_set(_SERIES_CACHE, cache_key,
                                  (time.time(), copy.deepcopy(result)),
                                  _SERIES_CACHE_MAX)
        return result

    if not selected:
        reason = (f"no scene date at or under {max_cloud_cover}% cloud in the "
                  f"last {days_back} days "
                  f"({len(excluded_cloud)} date(s) excluded for cloud)")
        degraded.append(reason)
        return finish("no_data", [])

    # --- Phase B: COG assets for the selected scene ids ---------------------
    try:
        asset_payload, used = _fetch_json(
            f"{base}/search",
            payload={"collections": ["sentinel-2-l2a"],
                     "ids": [s["id"] for s in selected],
                     # STAC default limit is 10: without this the oldest
                     # selected scenes silently vanish (measured live).
                     "limit": len(selected),
                     "fields": _ASSET_FIELDS},
            timeout=remaining(STAC_TIMEOUT_SEC * 2), opener=opener)
        attempts += used
        assets_by_id = {f.get("id"): f
                        for f in (asset_payload.get("features") or [])}
    except LiveDataError as exc:
        degraded.append(f"scene asset fetch failed ({exc}); no NDVI values "
                        "were computed for the selected dates")
        points = [_failed_point(s, "asset_fetch_failed", str(exc))
                  for s in selected]
        return finish("degraded", points)

    # --- Phase C: per-scene NDVI, bounded parallelism + deadline ------------
    def compute(scene: Dict[str, Any]) -> Dict[str, Any]:
        point = {"date": scene["_dt"].date().isoformat(),
                 "datetime": scene["datetime"], "scene_id": scene["id"],
                 "platform": scene["platform"],
                 "cloud_cover_pct": scene["cloud_cover_pct"],
                 "ndvi": None, "basis": None, "coverage_pct": None,
                 "samples_valid": None, "samples_requested": None,
                 "median": None, "std": None, "low_coverage": False,
                 "status": "failed", "reason": None, "_dt": scene["_dt"]}
        feat = assets_by_id.get(scene["id"])
        if not feat:
            point["reason"] = "scene_assets_unavailable"
            return point
        assets = feat.get("assets") or {}
        boa = (feat.get("properties") or {}).get(
            "earthsearch:boa_offset_applied") is True
        if deadline - time.monotonic() < 2.0:
            point["reason"] = "deadline_exceeded"
            return point
        try:
            if pts:
                stats, _used = _polygon_ndvi_stats(
                    SERIES_SOURCE, pts, assets, boa,
                    remaining(TITILER_TIMEOUT_SEC), opener,
                    max_samples=SAMPLES_PER_SCENE)
                point.update({
                    "coverage_pct": stats["coverage_pct"],
                    "samples_valid": stats["samples_valid"],
                    "samples_requested": stats["samples_requested"],
                    "median": stats["median"], "std": stats["std"]})
                if stats["samples_valid"] >= MIN_POLYGON_VALID_SAMPLES:
                    point.update({"ndvi": stats["mean"],
                                  "basis": "polygon_mean", "status": "ok"})
                    if (stats["coverage_pct"] is not None
                            and stats["coverage_pct"] < LOW_COVERAGE_PCT):
                        point["low_coverage"] = True
                else:
                    point["reason"] = (
                        stats.get("failure") or
                        f"only {stats['samples_valid']}/"
                        f"{stats['samples_requested']} samples valid "
                        f"(masked={stats['samples_masked_scl']}, "
                        f"invalid={stats['samples_invalid']}, "
                        f"read_failed={stats['samples_read_failed']})")
            else:
                red_asset = assets.get("red") or {}
                nir_asset = assets.get("nir") or assets.get("nir08") or {}
                scl_asset = assets.get("scl") or {}
                if not red_asset.get("href") or not nir_asset.get("href"):
                    point["reason"] = "scene has no red/NIR COG assets"
                    return point
                timeout = remaining(TITILER_TIMEOUT_SEC)
                red_dn, _ = _titiler_point(red_asset["href"], vlat, vlon,
                                           timeout, opener)
                nir_dn, _ = _titiler_point(nir_asset["href"], vlat, vlon,
                                           timeout, opener)
                if scl_asset.get("href"):
                    scl_dn, _ = _titiler_point(scl_asset["href"], vlat, vlon,
                                               timeout, opener)
                    scl_class = int(scl_dn) if scl_dn is not None else None
                    if scl_class in _SCL_BAD:
                        point["reason"] = f"pixel_scl_{_SCL_BAD[scl_class]}"
                        return point
                value, why = _ndvi_from_dn(red_asset, nir_asset,
                                           red_dn, nir_dn, boa)
                if value is None:
                    point["reason"] = f"pixel_{why}"
                else:
                    point.update({"ndvi": round(value, 4), "basis": "point",
                                  "status": "ok", "samples_valid": 1,
                                  "samples_requested": 1,
                                  "coverage_pct": 100.0})
        except LiveDataError as exc:
            point["reason"] = f"upstream_read_failed: {exc}"
        return point

    with ThreadPoolExecutor(max_workers=min(4, len(selected))) as pool:
        points = list(pool.map(compute, selected))
    points.sort(key=lambda p: p["_dt"])

    failed = [p for p in points if p["ndvi"] is None]
    low = [p for p in points if p["low_coverage"]]
    if failed:
        degraded.append(
            f"{len(failed)}/{len(points)} selected date(s) have no NDVI "
            "value; each failed point carries its reason")
    if low:
        degraded.append(
            f"{len(low)} point(s) have low sample coverage "
            f"(<{LOW_COVERAGE_PCT}%) after cloud/nodata masking")
    valid_count = len(points) - len(failed)
    status = "degraded" if (failed or low or degraded) else "ok"
    if valid_count == 0:
        status = "no_data"
    return finish(status, points)


def _failed_point(scene: Dict[str, Any], reason: str,
                  detail: str = "") -> Dict[str, Any]:
    return {"date": scene["_dt"].date().isoformat(),
            "datetime": scene["datetime"], "scene_id": scene["id"],
            "platform": scene["platform"],
            "cloud_cover_pct": scene["cloud_cover_pct"],
            "ndvi": None, "basis": None, "coverage_pct": None,
            "samples_valid": None, "samples_requested": None,
            "median": None, "std": None, "low_coverage": False,
            "status": "failed",
            "reason": f"{reason}: {detail}" if detail else reason,
            "_dt": scene["_dt"]}
