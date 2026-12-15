# ==============================================================================
# BlinkEngine — real live-data sources (keyless where the provider allows it)
#
# Sources and honest states:
# - Open-Meteo forecast (no key): hourly/daily forecast + modelled soil
#   moisture layers + ET0. It is a weather MODEL forecast, labelled FORECAST /
#   modeled_derived, never a field measurement.
# - NASA POWER daily (no key needed): delayed gridded assimilation, labelled
#   DELAYED with its real observation age (see nasa_client.py).
# - SoilGrids (ISRIC REST, no key): static 250 m modelled soil-property map.
#   Null pixels (urban/water/no-data) are reported as no_data, never filled.
# - Sentinel-2 L2A / Landsat C2 L2 via Earth Search STAC (AWS, no key): real
#   scenes over the point; NDVI computed from the actual COG pixels through a
#   TiTiler point read (public demo instance by default, TITILER_BASE env to
#   self-host) applying the asset raster:bands scale/offset. If the pixel
#   read fails, the scene is still returned and ndvi=null with the reason —
#   NDVI is never estimated from cloud cover or crop type.
# - With a field polygon ([lat, lon] pairs) NDVI is a zonal sample mean:
#   a bounded grid of sample points inside the polygon, each read from the
#   same scene COGs, SCL-masked (Sentinel-2), reported with sample counts,
#   coverage %, mean/median/std and the scene date/cloud. It is a sample
#   mean over <=25 points, NOT a full-raster zonal statistic, and says so.
#   Too few valid samples -> the centre-point value, labelled
#   basis="point_fallback", never dressed up as a polygon mean.
# - MODIS MOD13Q1 NDVI via ORNL DAAC subset REST (no key): 250 m 16-day
#   composite, published with weeks of lag; age is reported, not hidden.
# - SMAP / ECOSTRESS / HLS via NASA Earthdata CMR: token-gated. Without
#   EARTHDATA_BEARER_TOKEN the status is not_configured and no network call
#   is made; with a token only granule metadata search exists today
#   (satellite_ingestion.py) — no values are claimed.
#
# Every result is one envelope:
#   {source, status, data, provenance{...retrieved_at, observation_time,
#    observation_age_days, is_degraded, degraded_reasons, cache_hit,
#    attempts}, error}
# status: ok | degraded | no_data | unavailable | not_configured
# All fetches: explicit timeout, bounded retry (network/429/5xx only),
# in-memory TTL cache. Failures degrade that source only.
# ==============================================================================

import copy
import gzip
import hashlib
import json
import math
import statistics
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from nasa_client import bounded_cache_set, fetch_nasa_power_live, validate_coordinates
from satellite_ingestion import get_satellite_ingestion_status

USER_AGENT = "BlinkEngine-LiveData/1.0 (BlinkFarms)"
# Declared per-source budgets (r11): each is a TOTAL deadline including
# retries, so a hanging source costs its budget once, not budget x attempts.
DEFAULT_TIMEOUT_SEC = 10.0
SOILGRIDS_TIMEOUT_SEC = 8.0
MODIS_TIMEOUT_SEC = 12.0
STAC_TIMEOUT_SEC = 8.0
TITILER_TIMEOUT_SEC = 6.0
MAX_RETRIES = 2  # retries after the first attempt (3 attempts total)

OPEN_METEO_BASE = "https://api.open-meteo.com/v1/forecast"
SOILGRIDS_BASE_DEFAULT = "https://rest.isric.org/soilgrids/v2.0"
EARTH_SEARCH_BASE_DEFAULT = "https://earth-search.aws.element84.com/v1"
TITILER_BASE_DEFAULT = "https://titiler.xyz"
ORNL_MODIS_BASE_DEFAULT = "https://modis.ornl.gov/rst/api/v1"

# Per-source cache TTL (seconds). Static/slow sources cache longer.
CACHE_TTL_SEC = {
    "open_meteo": 1800,
    "nasa_power": 6 * 3600,
    "soilgrids": 30 * 24 * 3600,
    "sentinel2": 6 * 3600,
    "landsat": 6 * 3600,
    "modis_ndvi": 24 * 3600,
}

SOURCE_REGISTRY: Dict[str, Dict[str, Any]] = {
    "open_meteo": {
        "display_name": "Open-Meteo forecast",
        "provider": "Open-Meteo (DWD ICON / ECMWF IFS blend)",
        "requires_key": False,
        "key_env_var": None,
        "data_state": "FORECAST",
        "spatial_resolution": "~2-11 km model grid (model dependent)",
        "temporal_resolution": "Hourly forecast, updated several times daily",
        "limitations": "Model forecast, not a station or field measurement; "
                       "soil moisture is modelled, not sensed in the field.",
    },
    "nasa_power": {
        "display_name": "NASA POWER daily weather",
        "provider": "NASA POWER (MERRA-2/GEOS assimilation)",
        "requires_key": False,
        "key_env_var": None,
        "data_state": "DELAYED",
        "spatial_resolution": "0.5 x 0.625 deg grid (~50 km)",
        "temporal_resolution": "Daily, multi-day publication latency",
        "limitations": "Delayed gridded assimilation; not live, not field-scale.",
    },
    "soilgrids": {
        "display_name": "SoilGrids soil properties",
        "provider": "ISRIC SoilGrids v2.0 REST",
        "requires_key": False,
        "key_env_var": None,
        "data_state": "HISTORICAL",
        "spatial_resolution": "250 m modelled map pixel",
        "temporal_resolution": "Static map (v2.0, 2020 release)",
        "limitations": "Modelled from global soil profiles; not a lab sample "
                       "of this field. Urban/water pixels return null.",
    },
    "sentinel2": {
        "display_name": "Sentinel-2 L2A scene + NDVI (polygon sample mean or point)",
        "provider": "Earth Search STAC (Element 84 / AWS Open Data) + TiTiler COG point reads",
        "requires_key": False,
        "key_env_var": None,
        "data_state": "DELAYED",
        "spatial_resolution": "10 m (B04/B08)",
        "temporal_resolution": "~5 day revisit, cloud dependent",
        "limitations": "With a field polygon: mean of <=25 SCL-masked sample "
                       "points inside it (sample mean, not full-raster zonal "
                       "statistics; counts/coverage reported). Without one: "
                       "single-pixel NDVI at the point, labelled basis=point. "
                       "Default TiTiler is a public demo with no SLA; set "
                       "TITILER_BASE to a self-hosted instance for production.",
    },
    "landsat": {
        "display_name": "Landsat 8/9 C2 L2 scene + NDVI (polygon sample mean or point)",
        "provider": "Earth Search STAC (Element 84 / AWS Open Data) + TiTiler COG point reads",
        "requires_key": False,
        "key_env_var": None,
        "data_state": "DELAYED",
        "spatial_resolution": "30 m (red/NIR)",
        "temporal_resolution": "8 day combined revisit, cloud dependent",
        "limitations": "Polygon sample mean as Sentinel-2 but 30 m pixels and "
                       "no SCL cloud mask (QA masking not implemented), so "
                       "cloudy samples can survive; scene cloud % is reported. "
                       "Same TiTiler caveat as Sentinel-2.",
    },
    "modis_ndvi": {
        "display_name": "MODIS MOD13Q1 NDVI",
        "provider": "ORNL DAAC MODIS subset REST",
        "requires_key": False,
        "key_env_var": None,
        "data_state": "DELAYED",
        "spatial_resolution": "250 m pixel",
        "temporal_resolution": "16-day composite, weeks of publication lag",
        "limitations": "Coarse composite; latest value can be 4-8 weeks old. "
                       "Age is reported in provenance.",
    },
    "earthdata": {
        "display_name": "SMAP / ECOSTRESS / HLS (NASA Earthdata CMR)",
        "provider": "NASA Earthdata CMR",
        "requires_key": True,
        "key_env_var": "EARTHDATA_BEARER_TOKEN",
        "data_state": "NOT_CONFIGURED",
        "spatial_resolution": "SMAP 9 km, ECOSTRESS ~70 m, HLS 30 m (nominal)",
        "temporal_resolution": "Product dependent; none is live",
        "limitations": "Without a token: not_configured, no call made. With a "
                       "token: granule metadata search only; download/QA/"
                       "pixel extraction not implemented, no values claimed.",
    },
}

# Per-process cache (restart/second instance = cold; never shared —
# docs/ARCHITECTURE.md). Bounded by count with oldest-first eviction.
_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_CACHE_MAX_ENTRIES = 512
_CACHE_LOCK = threading.Lock()


def clear_cache() -> None:
    with _CACHE_LOCK:
        _CACHE.clear()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _env(name: str, default: str) -> str:
    return os.environ.get(name, "").strip() or default


class LiveDataError(RuntimeError):
    def __init__(self, message: str, *, status_code: Optional[int] = None,
                 attempts: int = 1, body: str = ""):
        super().__init__(message)
        self.status_code = status_code
        self.attempts = attempts
        self.body = body


def _fetch_json(url: str, *, payload: Optional[Dict[str, Any]] = None,
                timeout: float = DEFAULT_TIMEOUT_SEC,
                opener: Optional[Callable[..., Any]] = None,
                sleep: Callable[[float], None] = time.sleep,
                ) -> Tuple[Any, int]:
    """GET (or POST JSON) with bounded retry on network errors / 429 / 5xx.

    Returns (parsed_json, attempts). Raises LiveDataError otherwise.
    """
    open_fn = opener or urllib.request.urlopen
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    last_error: Optional[LiveDataError] = None
    # Total deadline: retries share the declared budget instead of each
    # getting a fresh timeout (old worst case: 30 s x 3 attempts = 90 s).
    deadline = time.monotonic() + timeout
    for attempt in range(1, MAX_RETRIES + 2):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        req = urllib.request.Request(
            url, data=data,
            # gzip: Earth Search STAC search bodies are ~100-200 KB identity
            # and truncated mid-read (IncompleteRead) on real networks
            # 2026-12-15; the compressed body arrives intact.
            headers={"User-Agent": USER_AGENT, "Accept": "application/json",
                     "Accept-Encoding": "gzip",
                     **({"Content-Type": "application/json"} if data else {})},
            method="POST" if data else "GET",
        )
        try:
            with open_fn(req, timeout=remaining) as resp:
                status = getattr(resp, "status", 200)
                raw = resp.read()
                encoding = ""
                headers = getattr(resp, "headers", None)
                if headers is not None:
                    try:
                        encoding = headers.get("Content-Encoding", "") or ""
                    except Exception:  # noqa: BLE001 - mock headers in tests
                        encoding = ""
                if "gzip" in encoding.lower():
                    raw = gzip.decompress(raw)
                body = raw.decode("utf-8", errors="replace")
            if status >= 400:
                raise LiveDataError(f"HTTP {status} from {urllib.parse.urlsplit(url).netloc}",
                                    status_code=status, attempts=attempt, body=body[:500])
            return json.loads(body), attempt
        except urllib.error.HTTPError as he:
            try:
                body = he.read().decode("utf-8", errors="replace")[:500]
            except Exception:  # noqa: BLE001
                body = ""
            last_error = LiveDataError(f"HTTP {he.code} from {urllib.parse.urlsplit(url).netloc}",
                                       status_code=he.code, attempts=attempt, body=body)
            if he.code != 429 and he.code < 500:
                raise last_error from None
        except LiveDataError as le:
            last_error = le
            if le.status_code is not None and le.status_code != 429 and le.status_code < 500:
                raise
        except Exception as exc:  # noqa: BLE001 - network/timeout/parse: retry bounded
            last_error = LiveDataError(f"{type(exc).__name__}: {exc}", attempts=attempt)
        if attempt <= MAX_RETRIES:
            backoff = min(0.5 * (2 ** (attempt - 1)), 4.0)
            if time.monotonic() + backoff >= deadline:
                break
            sleep(backoff)
    assert last_error is not None
    raise last_error


def _provenance(source: str, *, observation_time: Optional[str],
                degraded_reasons: List[str], attempts: int,
                cache_hit: bool = False, processing_method: str = "",
                quality_status: str = "modeled_derived") -> Dict[str, Any]:
    meta = SOURCE_REGISTRY[source]
    retrieved = _now()
    age_days: Optional[int] = None
    if observation_time:
        try:
            obs = datetime.fromisoformat(observation_time.replace("Z", "+00:00"))
            if obs.tzinfo is None:
                obs = obs.replace(tzinfo=timezone.utc)
            age_days = max(0, (retrieved.date() - obs.date()).days)
        except ValueError:
            age_days = None
    return {
        "source_name": meta["display_name"],
        "source_product": meta["provider"],
        "data_state": "DEGRADED" if degraded_reasons and meta["data_state"] not in ("NOT_CONFIGURED",) else meta["data_state"],
        "quality_status": "provisional" if degraded_reasons else quality_status,
        "observation_time": observation_time,
        "retrieved_at": retrieved.isoformat(),
        "observation_age_days": age_days,
        "latency_days": age_days,
        "is_degraded": bool(degraded_reasons),
        "degraded_reasons": list(degraded_reasons),
        "spatial_resolution": meta["spatial_resolution"],
        "temporal_resolution": meta["temporal_resolution"],
        "processing_method": processing_method,
        "limitations": meta["limitations"],
        "cache_hit": cache_hit,
        "attempts": attempts,
    }


def _envelope(source: str, status: str, data: Optional[Dict[str, Any]],
              provenance: Dict[str, Any], error: Optional[str] = None) -> Dict[str, Any]:
    return {"source": source, "status": status, "data": data,
            "provenance": provenance, "error": error}


def _cached(source: str, key: str, producer: Callable[[], Dict[str, Any]]) -> Dict[str, Any]:
    ttl = CACHE_TTL_SEC.get(source, 0)
    now = time.time()
    with _CACHE_LOCK:
        hit = _CACHE.get(key)
        if hit and ttl and now - hit[0] < ttl:
            result = copy.deepcopy(hit[1])
            result["provenance"]["cache_hit"] = True
            result["provenance"]["cache_age_sec"] = round(now - hit[0], 1)
            return result
    result = producer()
    if result["status"] in ("ok", "degraded", "no_data"):
        with _CACHE_LOCK:
            bounded_cache_set(_CACHE, key, (now, copy.deepcopy(result)),
                              _CACHE_MAX_ENTRIES)
    return result


def _unavailable(source: str, exc: Exception, attempts: int = 1) -> Dict[str, Any]:
    reason = f"source request failed: {exc}"
    prov = _provenance(source, observation_time=None, degraded_reasons=[reason],
                       attempts=attempts, quality_status="unavailable")
    prov["data_state"] = "UNAVAILABLE"
    return _envelope(source, "unavailable", None, prov, error=str(exc))


# --- Open-Meteo ---------------------------------------------------------------

_HOURLY_VARS = [
    "temperature_2m", "relative_humidity_2m", "precipitation",
    "et0_fao_evapotranspiration", "soil_temperature_0cm",
    "soil_moisture_0_to_1cm", "soil_moisture_1_to_3cm",
    "soil_moisture_3_to_9cm", "soil_moisture_9_to_27cm",
    "soil_moisture_27_to_81cm",
]
_SOIL_LAYERS = [v for v in _HOURLY_VARS if v.startswith("soil_moisture_")]


def fetch_open_meteo(lat: Any, lon: Any, forecast_days: int = 7, *,
                     timeout: float = DEFAULT_TIMEOUT_SEC,
                     opener: Optional[Callable[..., Any]] = None) -> Dict[str, Any]:
    vlat, vlon = validate_coordinates(lat, lon)
    if not 1 <= int(forecast_days) <= 16:
        raise ValueError("forecast_days must be between 1 and 16")
    key = f"open_meteo:{vlat:.3f}:{vlon:.3f}:{int(forecast_days)}"

    def produce() -> Dict[str, Any]:
        query = urllib.parse.urlencode({
            "latitude": vlat, "longitude": vlon,
            "current": "temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m",
            "hourly": ",".join(_HOURLY_VARS),
            "daily": "temperature_2m_max,temperature_2m_min,precipitation_sum,"
                     "et0_fao_evapotranspiration,precipitation_probability_max",
            "forecast_days": int(forecast_days), "timezone": "auto",
            # Open-Meteo defaults wind to km/h; the engine contract is m/s.
            "wind_speed_unit": "ms",
        })
        try:
            payload, attempts = _fetch_json(f"{OPEN_METEO_BASE}?{query}",
                                            timeout=timeout, opener=opener)
        except LiveDataError as exc:
            return _unavailable("open_meteo", exc, exc.attempts)
        hourly = payload.get("hourly") or {}
        daily = payload.get("daily") or {}
        current = payload.get("current") or {}
        degraded: List[str] = []
        missing = [v for v in _HOURLY_VARS if not hourly.get(v)]
        if missing:
            degraded.append(f"hourly variables missing from response: {', '.join(missing)}")
        if not daily.get("time"):
            degraded.append("daily forecast missing from response")
        # Soil moisture at the current hour (nearest hourly index <= now local).
        soil_now: Dict[str, Optional[float]] = {}
        times = hourly.get("time") or []
        cur_time = current.get("time")
        idx = 0
        if cur_time and times:
            past = [i for i, t in enumerate(times) if t <= cur_time]
            idx = past[-1] if past else 0
        for layer in _SOIL_LAYERS:
            series = hourly.get(layer) or []
            soil_now[layer] = series[idx] if idx < len(series) else None
        if all(v is None for v in soil_now.values()):
            degraded.append("modelled soil moisture layers are null at this point")
        data = {
            "latitude": payload.get("latitude"), "longitude": payload.get("longitude"),
            "timezone": payload.get("timezone"), "elevation_m": payload.get("elevation"),
            "current": current,
            "soil_moisture_now_m3_m3": soil_now,
            "hourly": hourly, "hourly_units": payload.get("hourly_units"),
            "daily": daily, "daily_units": payload.get("daily_units"),
        }
        obs = None
        if cur_time:
            offset = payload.get("utc_offset_seconds") or 0
            try:
                obs = (datetime.fromisoformat(cur_time)
                       - timedelta(seconds=int(offset))).replace(tzinfo=timezone.utc).isoformat()
            except ValueError:
                obs = None
        prov = _provenance(
            "open_meteo", observation_time=obs, degraded_reasons=degraded,
            attempts=attempts,
            processing_method="Open-Meteo forecast API values as published; "
                              "soil moisture is the model land-surface state.")
        return _envelope("open_meteo", "degraded" if degraded else "ok", data, prov)

    return _cached("open_meteo", key, produce)


# --- NASA POWER (delayed) -----------------------------------------------------

def fetch_nasa_power(lat: Any, lon: Any, *, timeout: float = DEFAULT_TIMEOUT_SEC) -> Dict[str, Any]:
    vlat, vlon = validate_coordinates(lat, lon)
    key = f"nasa_power:{vlat:.3f}:{vlon:.3f}"

    def produce() -> Dict[str, Any]:
        attempts = 0
        last: Optional[Exception] = None
        for attempt in range(1, MAX_RETRIES + 2):
            attempts = attempt
            try:
                raw = fetch_nasa_power_live(vlat, vlon, timeout_sec=timeout)
                break
            except Exception as exc:  # noqa: BLE001
                last = exc
                if attempt <= MAX_RETRIES:
                    time.sleep(min(0.5 * (2 ** (attempt - 1)), 4.0))
        else:
            return _unavailable("nasa_power", last or RuntimeError("unknown"), attempts)
        degraded = list(raw.get("degraded_reasons") or [])
        prov = _provenance(
            "nasa_power", observation_time=raw.get("observation_date_iso"),
            degraded_reasons=degraded, attempts=attempts,
            cache_hit=bool(raw.get("from_cache")),
            processing_method="NASA POWER daily point assimilation as published; "
                              "substituted fields listed in data.substituted_fields.")
        return _envelope("nasa_power", "degraded" if degraded else "ok", raw, prov)

    return _cached("nasa_power", key, produce)


# --- SoilGrids ----------------------------------------------------------------

_SOIL_PROPERTIES = ["clay", "sand", "silt", "phh2o", "soc", "bdod", "cec"]
_SOIL_DEPTHS = ["0-5cm", "5-15cm", "15-30cm", "30-60cm"]


def fetch_soilgrids(lat: Any, lon: Any, *, timeout: float = SOILGRIDS_TIMEOUT_SEC,
                    opener: Optional[Callable[..., Any]] = None) -> Dict[str, Any]:
    vlat, vlon = validate_coordinates(lat, lon)
    key = f"soilgrids:{vlat:.4f}:{vlon:.4f}"

    def produce() -> Dict[str, Any]:
        base = _env("SOILGRIDS_API_BASE", SOILGRIDS_BASE_DEFAULT)
        params = [("lon", vlon), ("lat", vlat)]
        params += [("property", p) for p in _SOIL_PROPERTIES]
        params += [("depth", d) for d in _SOIL_DEPTHS]
        params += [("value", "mean"), ("value", "uncertainty")]
        url = f"{base}/properties/query?{urllib.parse.urlencode(params)}"
        try:
            payload, attempts = _fetch_json(url, timeout=timeout, opener=opener)
        except LiveDataError as exc:
            return _unavailable("soilgrids", exc, exc.attempts)
        layers = ((payload.get("properties") or {}).get("layers")) or []
        properties: Dict[str, Any] = {}
        null_cells = total_cells = 0
        for layer in layers:
            unit = layer.get("unit_measure") or {}
            d_factor = unit.get("d_factor") or 1
            depths: Dict[str, Any] = {}
            for depth in layer.get("depths") or []:
                values = depth.get("values") or {}
                mean = values.get("mean")
                total_cells += 1
                if mean is None:
                    null_cells += 1
                depths[depth.get("label")] = {
                    "mean": (mean / d_factor) if isinstance(mean, (int, float)) else None,
                    "uncertainty": values.get("uncertainty"),
                    "unit": unit.get("target_units"),
                }
            properties[layer.get("name")] = {
                "mapped_units": unit.get("mapped_units"),
                "target_units": unit.get("target_units"),
                "depths": depths,
            }
        degraded: List[str] = []
        if total_cells and null_cells == total_cells:
            degraded.append("SoilGrids pixel is null (urban/water/no-data) at "
                            "this exact point; no soil values exist here")
            status = "no_data"
        elif null_cells:
            degraded.append(f"{null_cells}/{total_cells} property-depth cells "
                            "are null at this point")
            status = "degraded"
        else:
            status = "ok"
        prov = _provenance(
            "soilgrids", observation_time=None, degraded_reasons=degraded,
            attempts=attempts, quality_status="regional_proxy",
            processing_method="SoilGrids v2.0 mean/uncertainty per depth; "
                              "mean converted with the API d_factor to target units.")
        data = {"latitude": vlat, "longitude": vlon, "properties": properties,
                "null_cells": null_cells, "total_cells": total_cells}
        return _envelope("soilgrids", status, data, prov)

    return _cached("soilgrids", key, produce)


# --- Earth Search STAC scenes + COG point NDVI --------------------------------

_STAC_COLLECTIONS = {"sentinel2": "sentinel-2-l2a", "landsat": "landsat-c2-l2"}
# SCL classes that invalidate a vegetation reading at the pixel.
_SCL_BAD = {0: "no_data", 1: "saturated", 3: "cloud_shadow", 6: "water",
            8: "cloud_medium_probability", 9: "cloud_high_probability",
            10: "thin_cirrus", 11: "snow_ice"}


def _titiler_point(cog_url: str, lat: float, lon: float, timeout: float,
                   opener: Optional[Callable[..., Any]]) -> Tuple[Optional[float], int]:
    base = _env("TITILER_BASE", TITILER_BASE_DEFAULT).rstrip("/")
    url = (f"{base}/cog/point/{lon},{lat}?"
           f"{urllib.parse.urlencode({'url': cog_url})}")
    payload, attempts = _fetch_json(url, timeout=timeout, opener=opener)
    values = payload.get("values") or []
    value = values[0] if values else None
    return (float(value) if isinstance(value, (int, float)) else None), attempts


def _reflectance(asset: Dict[str, Any], dn: Optional[float],
                 boa_offset_applied: bool = False) -> Optional[float]:
    if dn is None:
        return None
    bands = asset.get("raster:bands") or [{}]
    nodata = bands[0].get("nodata")
    if nodata is not None and dn == nodata:
        return None
    scale = bands[0].get("scale", 1.0)
    # Earth Search sentinel-2-l2a COGs already have the BOA offset removed
    # (earthsearch:boa_offset_applied=true; live vegetation red DN ~250-600).
    # Applying the nominal -0.1 raster:bands offset again drives red
    # reflectance negative and NDVI to null on real scenes.
    offset = 0.0 if boa_offset_applied else bands[0].get("offset", 0.0)
    return dn * scale + offset


# --- Field-polygon zonal NDVI sampling ---------------------------------------
# Bounded grid samples inside the polygon, each a real COG pixel read.
# Declared bounds (not agronomic truths): at most MAX_POLYGON_SAMPLES points,
# a polygon mean needs >= MIN_POLYGON_VALID_SAMPLES valid samples, coverage
# under LOW_COVERAGE_PCT is degraded, and a "field" spanning > ~55 km is
# rejected instead of sampled (it is a region, and sampling it would spend
# upstream quota pretending to be a field mean).
MAX_POLYGON_SAMPLES = 25  # 5x5 grid; cold cost ~75 TiTiler reads
MIN_POLYGON_VALID_SAMPLES = 3
LOW_COVERAGE_PCT = 30.0
MAX_POLYGON_SPAN_DEG = 0.5
_PIXEL_M = {"sentinel2": 10.0, "landsat": 30.0}

# In-field greenness zones (r14): absolute NDVI cuts, the same 0.2/0.4
# boundaries the UI legend and classifyNdvi use — not in-field terciles,
# which would always paint a third of every field "weak". The engine
# zones are SAMPLE-based (the same grid samples as the polygon mean, no
# extra upstream reads) and are labelled as such; the map's zone layer
# uses full-raster categorical counts, so the two shares can differ and
# each carries its method. Greenness only — never a cause diagnosis.
ZONE_LOW_MAX = 0.2
ZONE_MID_MAX = 0.4
ZONE_WEAK_SHARE_PCT = 15.0
ZONE_WHOLE_FIELD_PCT = 50.0


def sample_zones(values: List[float]) -> Optional[Dict[str, Any]]:
    """Low/mid/high shares of sampled NDVI values, or None with no samples.

    Shares are of valid samples only; each sample is 1/len(values) of the
    estimate, so with <=25 samples the granularity is coarse and declared
    via samples_valid. Recommendation mirrors the UI rule: a weak share
    inside a greener field -> inspect_weak; a mostly-low field ->
    inspect_whole; otherwise none.
    """
    if not values:
        return None
    counts = {"low": 0, "mid": 0, "high": 0}
    for value in values:
        if value < ZONE_LOW_MAX:
            counts["low"] += 1
        elif value < ZONE_MID_MAX:
            counts["mid"] += 1
        else:
            counts["high"] += 1
    total = len(values)
    shares = {k: round(100.0 * v / total, 1) for k, v in counts.items()}
    if shares["low"] >= ZONE_WHOLE_FIELD_PCT:
        recommendation = "inspect_whole"
    elif shares["low"] >= ZONE_WEAK_SHARE_PCT:
        recommendation = "inspect_weak"
    else:
        recommendation = "none"
    return {
        "basis": "sample",
        "thresholds": {"low_max": ZONE_LOW_MAX, "mid_max": ZONE_MID_MAX},
        "counts": counts,
        "share_pct": shares,
        "samples_valid": total,
        "recommendation": recommendation,
        "method": "shares of the valid grid samples inside the polygon "
                  "(sample estimate, not full-raster pixel counts)",
    }


def validate_polygon(polygon: Any) -> List[Tuple[float, float]]:
    """Normalize [[lat, lon], ...] or raise ValueError. Never repairs silently."""
    if not isinstance(polygon, (list, tuple)) or len(polygon) < 3:
        raise ValueError("polygon must be a list of at least 3 [lat, lon] pairs")
    if len(polygon) > 500:
        raise ValueError("polygon exceeds 500 points")
    pts: List[Tuple[float, float]] = []
    for pair in polygon:
        if not isinstance(pair, (list, tuple)) or len(pair) != 2:
            raise ValueError(f"polygon points must be [lat, lon] pairs, got {pair!r}")
        plat, plon = validate_coordinates(pair[0], pair[1])
        pts.append((plat, plon))
    if pts[0] == pts[-1] and len(pts) > 3:
        pts = pts[:-1]
    lats = [p[0] for p in pts]
    lons = [p[1] for p in pts]
    if max(lats) - min(lats) > MAX_POLYGON_SPAN_DEG or \
            max(lons) - min(lons) > MAX_POLYGON_SPAN_DEG:
        raise ValueError("polygon span exceeds 0.5 degrees; not a single field")
    # Shoelace area in degree^2: a degenerate (collinear/zero-area) ring has
    # no inside to sample.
    area2 = abs(sum(pts[i][1] * pts[(i + 1) % len(pts)][0]
                    - pts[(i + 1) % len(pts)][1] * pts[i][0]
                    for i in range(len(pts))))
    if area2 <= 1e-12:
        raise ValueError("polygon has zero area")
    return pts


def _point_in_polygon(lat: float, lon: float,
                      pts: List[Tuple[float, float]]) -> bool:
    inside = False
    n = len(pts)
    for i in range(n):
        lat1, lon1 = pts[i]
        lat2, lon2 = pts[(i + 1) % n]
        if (lon1 > lon) != (lon2 > lon):
            lat_at = lat1 + (lon - lon1) * (lat2 - lat1) / (lon2 - lon1)
            if lat < lat_at:
                inside = not inside
    return inside


def polygon_sample_points(pts: List[Tuple[float, float]], *,
                          max_samples: int = MAX_POLYGON_SAMPLES,
                          pixel_m: float = 10.0,
                          ) -> Tuple[List[Tuple[float, float]], float]:
    """Deterministic grid of points inside the polygon + spacing used (m).

    Spacing targets max_samples over the bbox, floored at the pixel size so
    samples are distinct pixels where the field allows it. A polygon smaller
    than the spacing is retried at half spacing (floor 5 m); still empty
    means no sample grid fits and the caller must fall back, labelled.
    """
    lats = [p[0] for p in pts]
    lons = [p[1] for p in pts]
    lat0, lat1, lon0, lon1 = min(lats), max(lats), min(lons), max(lons)
    mid_lat = (lat0 + lat1) / 2.0
    m_per_deg_lat = 111_320.0
    m_per_deg_lon = max(1.0, 111_320.0 * math.cos(math.radians(mid_lat)))
    width_m = max((lon1 - lon0) * m_per_deg_lon, 1.0)
    height_m = max((lat1 - lat0) * m_per_deg_lat, 1.0)
    spacing_m = max(math.sqrt(width_m * height_m / max_samples), pixel_m)
    for _ in range(5):
        dlat = spacing_m / m_per_deg_lat
        dlon = spacing_m / m_per_deg_lon
        # Centre the grid in the bbox so edge fields are not biased to a side.
        n_lat = max(1, int(height_m / spacing_m))
        n_lon = max(1, int(width_m / spacing_m))
        start_lat = mid_lat - (n_lat - 1) * dlat / 2.0
        start_lon = (lon0 + lon1) / 2.0 - (n_lon - 1) * dlon / 2.0
        inside = [(start_lat + i * dlat, start_lon + j * dlon)
                  for i in range(n_lat) for j in range(n_lon)
                  if _point_in_polygon(start_lat + i * dlat,
                                       start_lon + j * dlon, pts)]
        if inside:
            if len(inside) > max_samples:
                stride = math.ceil(len(inside) / max_samples)
                inside = inside[::stride][:max_samples]
            return inside, round(spacing_m, 1)
        spacing_m = max(spacing_m / 2.0, 5.0)
    return [], round(spacing_m, 1)


def _ndvi_from_dn(red_asset, nir_asset, red_dn, nir_dn, boa_applied):
    """(ndvi|None, reason|None) with the same validity rules as the point read."""
    red = _reflectance(red_asset, red_dn, boa_applied)
    nir = _reflectance(nir_asset, nir_dn, boa_applied)
    if red is None or nir is None:
        return None, "nodata"
    if red < 0 or nir < 0:
        return None, "negative_reflectance"
    if (nir + red) <= 0:
        return None, "nonpositive_sum"
    value = (nir - red) / (nir + red)
    if not (-1.0 <= value <= 1.0 and math.isfinite(value)):
        return None, "out_of_range"
    return value, None


def _polygon_ndvi_stats(source: str, pts: List[Tuple[float, float]], assets,
                        boa_applied: bool, timeout: float,
                        opener, max_samples: int = MAX_POLYGON_SAMPLES,
                        ) -> Tuple[Dict[str, Any], int]:
    """Sample the scene COGs inside the polygon; returns (stats, attempts).

    `max_samples` bounds the grid (default the single-scene 25); the NDVI
    time series (ndvi_series.py) declares a smaller per-scene grid so a
    12-scene season stays inside a bounded upstream read budget.
    """
    if not 1 <= int(max_samples) <= MAX_POLYGON_SAMPLES:
        raise ValueError(f"max_samples must be between 1 and {MAX_POLYGON_SAMPLES}")
    red_asset = assets.get("red") or {}
    nir_asset = assets.get("nir") or assets.get("nir08") or {}
    scl_asset = assets.get("scl") or {}
    samples, spacing_m = polygon_sample_points(
        pts, max_samples=int(max_samples), pixel_m=_PIXEL_M[source])
    stats: Dict[str, Any] = {
        "method": "grid sample points inside polygon, per-sample COG pixel "
                  "NDVI (sample mean, not full-raster zonal statistics)",
        "sample_spacing_m": spacing_m, "pixel_m": _PIXEL_M[source],
        "samples_requested": len(samples), "samples_valid": 0,
        "samples_masked_scl": 0, "samples_invalid": 0, "samples_read_failed": 0,
        "coverage_pct": None, "mean": None, "median": None, "std": None,
        "min": None, "max": None, "sample_zones": None,
        "scl_mask_applied": bool(scl_asset.get("href")),
    }
    if not samples or not red_asset.get("href") or not nir_asset.get("href"):
        stats["failure"] = ("no sample grid fits inside the polygon"
                            if not samples else "scene has no red/NIR COG assets")
        return stats, 0

    sample_timeout = min(timeout, TITILER_TIMEOUT_SEC)  # one slow sample must not stall the mean

    def read_sample(point):
        plat, plon = point
        red_dn, a1 = _titiler_point(red_asset["href"], plat, plon, sample_timeout, opener)
        nir_dn, a2 = _titiler_point(nir_asset["href"], plat, plon, sample_timeout, opener)
        scl_class, a3 = None, 0
        if scl_asset.get("href"):
            scl_dn, a3 = _titiler_point(scl_asset["href"], plat, plon, sample_timeout, opener)
            scl_class = int(scl_dn) if scl_dn is not None else None
        return red_dn, nir_dn, scl_class, a1 + a2 + a3

    values: List[float] = []
    attempts = 0
    with ThreadPoolExecutor(max_workers=min(16, len(samples))) as pool:
        futures = [pool.submit(read_sample, p) for p in samples]
        for future in futures:
            try:
                red_dn, nir_dn, scl_class, used = future.result()
                attempts += used
            except LiveDataError:
                stats["samples_read_failed"] += 1
                continue
            if scl_class in _SCL_BAD:
                stats["samples_masked_scl"] += 1
                continue
            value, _reason = _ndvi_from_dn(red_asset, nir_asset,
                                           red_dn, nir_dn, boa_applied)
            if value is None:
                stats["samples_invalid"] += 1
            else:
                values.append(value)
    stats["samples_valid"] = len(values)
    stats["coverage_pct"] = round(100.0 * len(values) / len(samples), 1)
    if values:
        stats["mean"] = round(statistics.fmean(values), 4)
        stats["median"] = round(statistics.median(values), 4)
        stats["std"] = round(statistics.pstdev(values), 4) if len(values) > 1 else 0.0
        stats["min"] = round(min(values), 4)
        stats["max"] = round(max(values), 4)
        stats["sample_zones"] = sample_zones(values)
    return stats, attempts


def fetch_stac_scene(source: str, lat: Any, lon: Any, *, days_back: int = 45,
                     max_cloud_cover: float = 30.0, compute_ndvi: bool = True,
                     polygon: Any = None,
                     timeout: float = STAC_TIMEOUT_SEC,
                     opener: Optional[Callable[..., Any]] = None) -> Dict[str, Any]:
    if source not in _STAC_COLLECTIONS:
        raise ValueError(f"Unknown STAC source {source!r}")
    vlat, vlon = validate_coordinates(lat, lon)
    if not 1 <= int(days_back) <= 365:
        raise ValueError("days_back must be between 1 and 365")
    pts = validate_polygon(polygon) if polygon is not None else None
    poly_key = ""
    if pts:
        digest = hashlib.sha1(
            ",".join(f"{a:.6f}:{b:.6f}" for a, b in pts).encode()).hexdigest()[:12]
        poly_key = f":poly{digest}"
    key = (f"{source}:{vlat:.4f}:{vlon:.4f}:{int(days_back)}:"
           f"{max_cloud_cover}:{compute_ndvi}{poly_key}")

    def produce() -> Dict[str, Any]:
        base = _env("EARTH_SEARCH_BASE", EARTH_SEARCH_BASE_DEFAULT).rstrip("/")
        end = _now()
        start = end - timedelta(days=int(days_back))
        intersects = (
            {"type": "Polygon",
             "coordinates": [[[b, a] for a, b in pts] + [[pts[0][1], pts[0][0]]]]}
            if pts else {"type": "Point", "coordinates": [vlon, vlat]})
        body = {
            "collections": [_STAC_COLLECTIONS[source]],
            "intersects": intersects,
            "datetime": f"{start.strftime('%Y-%m-%dT%H:%M:%SZ')}/"
                        f"{end.strftime('%Y-%m-%dT%H:%M:%SZ')}",
            # limit 5, not 10: the 10-feature body (~200 KB) truncated /
            # disconnected mid-read on real networks (measured 2026-12-15,
            # IncompleteRead + RemoteDisconnected x3); 5 features (~100 KB,
            # gzip on the wire) arrives intact and still spans ~25 days of
            # Sentinel-2 revisits for the cloud-threshold scene choice.
            "limit": 5,
            "sortby": [{"field": "properties.datetime", "direction": "desc"}],
        }
        try:
            payload, attempts = _fetch_json(f"{base}/search", payload=body,
                                            timeout=timeout, opener=opener)
        except LiveDataError as exc:
            return _unavailable(source, exc, exc.attempts)
        features = payload.get("features") or []
        scenes = []
        for feat in features:
            props = feat.get("properties") or {}
            assets = feat.get("assets") or {}
            scenes.append({
                "id": feat.get("id"),
                "datetime": props.get("datetime"),
                "platform": props.get("platform"),
                "cloud_cover_pct": props.get("eo:cloud_cover"),
                "thumbnail_url": (assets.get("thumbnail") or {}).get("href"),
                "collection": feat.get("collection"),
            })
        if not scenes:
            reason = (f"no {_STAC_COLLECTIONS[source]} scene over this point in "
                      f"the last {int(days_back)} days")
            prov = _provenance(source, observation_time=None,
                               degraded_reasons=[reason], attempts=attempts,
                               quality_status="unavailable")
            return _envelope(source, "no_data",
                             {"scenes": [], "selected_scene": None, "ndvi": None,
                              "ndvi_detail": {"computed": False, "basis": "none",
                                              "point_ndvi": None, "polygon": None}},
                             prov)
        # Most recent scene under the cloud threshold; else most recent + flag.
        chosen_idx = next(
            (i for i, s in enumerate(scenes)
             if isinstance(s["cloud_cover_pct"], (int, float))
             and s["cloud_cover_pct"] <= max_cloud_cover), 0)
        chosen = features[chosen_idx]
        degraded: List[str] = []
        if chosen_idx == 0 and isinstance(scenes[0]["cloud_cover_pct"], (int, float)) \
                and scenes[0]["cloud_cover_pct"] > max_cloud_cover:
            degraded.append(
                f"no scene under {max_cloud_cover}% cloud in window; using most "
                f"recent at {scenes[0]['cloud_cover_pct']:.1f}% scene cloud cover")
        assets = chosen.get("assets") or {}
        red_asset = assets.get("red") or {}
        nir_asset = assets.get("nir") or assets.get("nir08") or {}
        boa_applied = (chosen.get("properties") or {}).get(
            "earthsearch:boa_offset_applied") is True
        # basis: polygon_mean | point | point_fallback | none. The headline
        # ndvi is the polygon sample mean when enough samples are valid;
        # otherwise the centre pixel, labelled as what it is.
        ndvi: Optional[float] = None
        point_ndvi: Optional[float] = None
        ndvi_detail: Dict[str, Any] = {
            "computed": False, "basis": "none", "point_ndvi": None,
            "polygon": None,
            "scene_datetime": scenes[chosen_idx]["datetime"],
            "scene_cloud_cover_pct": scenes[chosen_idx]["cloud_cover_pct"],
        }
        if compute_ndvi and red_asset.get("href") and nir_asset.get("href"):
            def _read_point():
                nonlocal point_ndvi
                local_attempts = 0
                try:
                    red_dn, a1 = _titiler_point(red_asset["href"], vlat, vlon, min(timeout, TITILER_TIMEOUT_SEC), opener)
                    nir_dn, a2 = _titiler_point(nir_asset["href"], vlat, vlon, min(timeout, TITILER_TIMEOUT_SEC), opener)
                    local_attempts += a1 + a2
                    red = _reflectance(red_asset, red_dn, boa_applied)
                    nir = _reflectance(nir_asset, nir_dn, boa_applied)
                    ndvi_detail.update({"red_dn": red_dn, "nir_dn": nir_dn,
                                        "red_reflectance": red, "nir_reflectance": nir,
                                        "method": "TiTiler COG point read, asset "
                                                  "raster:bands scale/offset applied"})
                    value, reason = _ndvi_from_dn(red_asset, nir_asset,
                                                  red_dn, nir_dn, boa_applied)
                    if value is not None:
                        point_ndvi = round(value, 4)
                    elif reason == "negative_reflectance":
                        # Known L2A artifact over dark targets after the -0.1
                        # BOA offset; a ratio from negative reflectance is junk.
                        degraded.append(
                            f"point NDVI not reported: negative surface reflectance "
                            f"at pixel (red={red:.4f}, nir={nir:.4f} after scale/offset)")
                    else:
                        degraded.append(f"point NDVI not computed: pixel {reason}")
                    scl_asset = assets.get("scl") or {}
                    if scl_asset.get("href"):
                        try:
                            scl_dn, a3 = _titiler_point(scl_asset["href"], vlat, vlon,
                                                        min(timeout, TITILER_TIMEOUT_SEC), opener)
                            local_attempts += a3
                            scl_class = int(scl_dn) if scl_dn is not None else None
                            ndvi_detail["scl_class"] = scl_class
                            if scl_class in _SCL_BAD and not pts:
                                degraded.append(
                                    f"pixel SCL class is {_SCL_BAD[scl_class]} "
                                    f"({scl_class}); NDVI at this pixel is not a "
                                    "clean vegetation reading")
                        except LiveDataError:
                            if not pts:
                                degraded.append("SCL pixel class could not be read; "
                                                "cloud contamination at the pixel is unverified")
                except LiveDataError as exc:
                    degraded.append(f"point NDVI not computed: COG point read failed "
                                    f"({exc}); scene metadata/thumbnail are still real")
                    ndvi_detail["error"] = str(exc)
                return local_attempts

            stats = None
            if pts:
                # Centre point (fallback/comparison) and polygon samples in
                # parallel: sequential reads measured ~16 s cold on the
                # public TiTiler demo, over the decision deadline.
                with ThreadPoolExecutor(max_workers=2) as _pool:
                    _point_future = _pool.submit(_read_point)
                    _stats_future = _pool.submit(
                        _polygon_ndvi_stats, source, pts, assets, boa_applied,
                        timeout, opener)
                    attempts += _point_future.result()
                    stats, used = _stats_future.result()
                    attempts += used
            else:
                attempts += _read_point()
            ndvi_detail["point_ndvi"] = point_ndvi

            if pts and stats is not None:
                stats["scene_datetime"] = scenes[chosen_idx]["datetime"]
                stats["scene_cloud_cover_pct"] = scenes[chosen_idx]["cloud_cover_pct"]
                ndvi_detail["polygon"] = stats
                if stats["samples_valid"] >= MIN_POLYGON_VALID_SAMPLES:
                    ndvi = stats["mean"]
                    ndvi_detail.update({"computed": True, "basis": "polygon_mean"})
                    if stats["coverage_pct"] is not None and \
                            stats["coverage_pct"] < LOW_COVERAGE_PCT:
                        degraded.append(
                            f"polygon NDVI coverage is low: "
                            f"{stats['samples_valid']}/{stats['samples_requested']} "
                            f"samples valid ({stats['coverage_pct']}%) after "
                            "cloud/nodata masking; mean may not represent the field")
                    if stats["samples_read_failed"]:
                        degraded.append(
                            f"{stats['samples_read_failed']} polygon sample "
                            "read(s) failed upstream and were excluded")
                    if not stats["scl_mask_applied"]:
                        degraded.append(
                            "no SCL cloud mask for this source; cloudy samples "
                            "may be included in the polygon mean")
                else:
                    why = stats.get("failure") or (
                        f"only {stats['samples_valid']}/{stats['samples_requested']} "
                        f"polygon samples valid (need >={MIN_POLYGON_VALID_SAMPLES}; "
                        f"masked={stats['samples_masked_scl']}, "
                        f"invalid={stats['samples_invalid']}, "
                        f"read_failed={stats['samples_read_failed']})")
                    if point_ndvi is not None:
                        ndvi = point_ndvi
                        ndvi_detail.update({"computed": True,
                                            "basis": "point_fallback"})
                        degraded.append(
                            f"polygon NDVI unavailable ({why}); headline NDVI "
                            "is the centre-point pixel only, NOT a field mean")
                    else:
                        degraded.append(
                            f"polygon NDVI unavailable ({why}) and the centre "
                            "point has no valid NDVI either")
            elif point_ndvi is not None:
                ndvi = point_ndvi
                ndvi_detail.update({"computed": True, "basis": "point"})
        elif compute_ndvi:
            degraded.append("NDVI not computed: scene has no red/NIR COG assets")
        thumb = scenes[chosen_idx].get("thumbnail_url") or ""
        if thumb.startswith("s3://"):
            degraded.append("scene thumbnail is an s3:// URI (requester-pays "
                            "bucket), not browser-accessible without AWS credentials")
        data = {"scenes": scenes, "selected_scene": scenes[chosen_idx],
                "ndvi": ndvi, "ndvi_detail": ndvi_detail}
        prov = _provenance(
            source, observation_time=scenes[chosen_idx]["datetime"],
            degraded_reasons=degraded, attempts=attempts,
            processing_method="Earth Search STAC search over the "
                              + ("field polygon; NDVI is the SCL-masked sample "
                                 "mean inside it when basis=polygon_mean, else "
                                 "the labelled centre-point pixel."
                                 if pts else
                                 "point; NDVI from the actual COG pixel when "
                                 "computed=true (basis=point)."))
        return _envelope(source, "degraded" if degraded else "ok", data, prov)

    return _cached(source, key, produce)


# --- MODIS NDVI (ORNL DAAC) ---------------------------------------------------

def fetch_modis_ndvi(lat: Any, lon: Any, *, days_back: int = 150,
                     timeout: float = MODIS_TIMEOUT_SEC,
                     opener: Optional[Callable[..., Any]] = None) -> Dict[str, Any]:
    vlat, vlon = validate_coordinates(lat, lon)
    if not 32 <= int(days_back) <= 730:
        raise ValueError("days_back must be between 32 and 730")
    key = f"modis_ndvi:{vlat:.4f}:{vlon:.4f}:{int(days_back)}"

    def produce() -> Dict[str, Any]:
        base = _env("ORNL_MODIS_BASE", ORNL_MODIS_BASE_DEFAULT).rstrip("/")
        end = _now().date()
        start = end - timedelta(days=int(days_back))

        def modis_date(d) -> str:
            return f"A{d.year}{d.timetuple().tm_yday:03d}"

        query = urllib.parse.urlencode({
            "latitude": vlat, "longitude": vlon,
            "band": "250m_16_days_NDVI",
            "startDate": modis_date(start), "endDate": modis_date(end),
            "kmAboveBelow": 0, "kmLeftRight": 0,
        })
        try:
            payload, attempts = _fetch_json(
                f"{base}/MOD13Q1/subset?{query}", timeout=timeout, opener=opener)
        except LiveDataError as exc:
            if exc.status_code == 400 and "No data" in exc.body:
                reason = ("ORNL DAAC has no MOD13Q1 composite for this point in "
                          f"the requested window ({exc.body.strip()[:160]})")
                prov = _provenance("modis_ndvi", observation_time=None,
                                   degraded_reasons=[reason], attempts=exc.attempts,
                                   quality_status="unavailable")
                return _envelope("modis_ndvi", "no_data",
                                 {"series": [], "latest": None}, prov)
            return _unavailable("modis_ndvi", exc, exc.attempts)
        try:
            scale = float(payload.get("scale") or 0.0001)
        except (TypeError, ValueError):
            scale = 0.0001
        series = []
        for item in payload.get("subset") or []:
            raw = (item.get("data") or [None])[0]
            # MOD13Q1 fill = -3000; valid NDVI DN range is -2000..10000.
            value = (round(raw * scale, 4)
                     if isinstance(raw, (int, float)) and -2000 <= raw <= 10000
                     else None)
            series.append({"calendar_date": item.get("calendar_date"),
                           "modis_date": item.get("modis_date"),
                           "tile": item.get("tile"), "raw_dn": raw,
                           "ndvi": value})
        valid = [s for s in series if s["ndvi"] is not None]
        degraded: List[str] = []
        if not valid:
            degraded.append("all MOD13Q1 composites in window are fill/invalid")
            status, latest = "no_data", None
        else:
            status, latest = "ok", valid[-1]
            if len(valid) < len(series):
                degraded.append(f"{len(series) - len(valid)} composite(s) in "
                                "window are fill/invalid and excluded")
                status = "degraded"
        prov = _provenance(
            "modis_ndvi",
            observation_time=(latest or {}).get("calendar_date"),
            degraded_reasons=degraded, attempts=attempts,
            processing_method=f"ORNL DAAC MOD13Q1 subset, DN x {scale}; "
                              "fill -3000 excluded.")
        return _envelope("modis_ndvi", status,
                         {"series": series, "latest": latest,
                          "cellsize_m": payload.get("cellsize")}, prov)

    return _cached("modis_ndvi", key, produce)


# --- Earthdata (SMAP / ECOSTRESS / HLS) ---------------------------------------

def fetch_earthdata_status() -> Dict[str, Any]:
    """Honest Earthdata state; no network call, no token value exposed."""
    status = get_satellite_ingestion_status()
    configured = bool(status.get("token_present"))
    degraded = [] if configured else [
        "EARTHDATA_BEARER_TOKEN is not configured; SMAP/ECOSTRESS/HLS values "
        "do not exist in this system"]
    prov = _provenance(
        "earthdata", observation_time=None, degraded_reasons=degraded,
        attempts=0,
        quality_status="not_configured" if not configured else "unavailable",
        processing_method="Configuration check only; with a token, CMR granule "
                          "metadata search (satellite_ingestion.py).")
    if configured:
        prov["data_state"] = "UNAVAILABLE"
    return _envelope("earthdata",
                     "not_configured" if not configured else "degraded",
                     status, prov)


# --- Bundle -------------------------------------------------------------------

_FETCHERS: Dict[str, Callable[..., Dict[str, Any]]] = {
    "open_meteo": lambda lat, lon, **kw: fetch_open_meteo(lat, lon, opener=kw.get("opener")),
    "nasa_power": lambda lat, lon, **kw: fetch_nasa_power(lat, lon),
    "soilgrids": lambda lat, lon, **kw: fetch_soilgrids(lat, lon, opener=kw.get("opener")),
    "sentinel2": lambda lat, lon, **kw: fetch_stac_scene(
        "sentinel2", lat, lon, polygon=kw.get("polygon"), opener=kw.get("opener")),
    "landsat": lambda lat, lon, **kw: fetch_stac_scene(
        "landsat", lat, lon, polygon=kw.get("polygon"), opener=kw.get("opener")),
    "modis_ndvi": lambda lat, lon, **kw: fetch_modis_ndvi(lat, lon, opener=kw.get("opener")),
    "earthdata": lambda lat, lon, **kw: fetch_earthdata_status(),
}


def fetch_source(source: str, lat: Any, lon: Any, *, polygon: Any = None,
                 opener: Optional[Callable[..., Any]] = None) -> Dict[str, Any]:
    if source not in _FETCHERS:
        raise ValueError(f"Unknown live-data source {source!r}; "
                         f"expected one of {sorted(_FETCHERS)}")
    vlat, vlon = validate_coordinates(lat, lon)
    if polygon is not None:
        validate_polygon(polygon)  # reject before spending upstream quota
    return _FETCHERS[source](vlat, vlon, polygon=polygon, opener=opener)


def fetch_live_bundle(lat: Any, lon: Any, sources: Optional[List[str]] = None, *,
                      polygon: Any = None,
                      opener: Optional[Callable[..., Any]] = None) -> Dict[str, Any]:
    """All sources in parallel; one source failing never sinks the bundle.

    `polygon` ([lat, lon] pairs) only affects sentinel2/landsat NDVI
    (zonal sample mean); point sources ignore it.
    """
    vlat, vlon = validate_coordinates(lat, lon)
    if polygon is not None:
        validate_polygon(polygon)
    wanted = sources or list(_FETCHERS)
    unknown = [s for s in wanted if s not in _FETCHERS]
    if unknown:
        raise ValueError(f"Unknown live-data sources: {unknown}")
    results: Dict[str, Any] = {}
    with ThreadPoolExecutor(max_workers=min(7, len(wanted))) as pool:
        futures = {pool.submit(fetch_source, s, vlat, vlon, polygon=polygon,
                               opener=opener): s
                   for s in wanted}
        for future, source in futures.items():
            try:
                results[source] = future.result()
            except Exception as exc:  # noqa: BLE001 - isolate per source
                results[source] = _unavailable(source, exc)
    return {
        "latitude": vlat, "longitude": vlon,
        "retrieved_at": _now().isoformat(),
        "sources": {s: results[s] for s in wanted},
    }
