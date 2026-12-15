# ==============================================================================
# BlinkEngine — keyless live input sources (Open-Meteo, SoilGrids, NASA POWER)
#
# Contract (see docs/LIVE_DATA_CONTRACT.md — the merge contract with the
# live-data slice):
# - Every input is a record: value (or null + missing_reason), unit,
#   source_name/product/url, observation_time, retrieved_at, data_state,
#   quality_status, is_degraded + degraded_reasons, spatial/temporal
#   resolution, limitations. No record may claim LIVE for a model nowcast,
#   a forecast, a static soil map, or delayed NASA POWER data.
# - Open-Meteo values are gridded weather-model output (data_state
#   FORECAST, quality modeled_derived), NOT station/field measurements.
#   Soil moisture layers are model soil state, not a probe in the field.
# - SoilGrids values are static 250 m soil-map predictions
#   (data_state ESTIMATED, observation_time null), NOT a soil lab test.
# - NASA POWER is delayed daily assimilation (data_state DELAYED/DEGRADED).
# - A failed source yields null inputs with a reason. Nothing is substituted
#   silently; there is no synthetic fallback weather/soil in this module.
# - Fetchers accept an injectable `fetch_json(url, timeout) -> dict` so
#   contract tests run on mock payloads with no network.
# ==============================================================================

import copy
import json
import os
import math
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from nasa_client import (
    bounded_cache_set,
    compute_live_biophysical_atmosphere,
    fetch_nasa_power_live,
    validate_coordinates,
)

FetchJson = Callable[[str, float], Dict[str, Any]]

OPEN_METEO_BASE = "https://api.open-meteo.com/v1/forecast"
OPEN_METEO_SOURCE = {
    "source_name": "Open-Meteo",
    "source_product": "Open-Meteo forecast API (gridded weather model; current values are model nowcast)",
    "source_url": "https://open-meteo.com/en/docs",
    "spatial_resolution": "gridded model cell (returned grid point in bundle.grid); not field-scale",
    "temporal_resolution": "hourly model output; daily aggregates",
    "limitations": (
        "Gridded model output, not a weather station or in-field sensor; "
        "soil-moisture layers are modelled soil state and can disagree with "
        "SoilGrids hydraulic limits and with actual field moisture."
    ),
}
SOILGRIDS_BASE = "https://rest.isric.org/soilgrids/v2.0/properties/query"
SOILGRIDS_SOURCE = {
    "source_name": "ISRIC SoilGrids",
    "source_product": "SoilGrids 2.0 REST (static soil-property map predictions)",
    "source_url": "https://soilgrids.org/",
    "spatial_resolution": "250 m soil-map grid cell; not a field soil sample",
    "temporal_resolution": "static map (no observation date)",
    "limitations": (
        "Machine-learning soil-map prediction with local uncertainty; not a "
        "laboratory analysis of this field. wv0033/wv1500 approximate field "
        "capacity / wilting point at -33/-1500 kPa and need field calibration."
    ),
}
NASA_SOURCE = {
    "source_name": "NASA POWER",
    "source_product": "NASA POWER daily point (MERRA-2/GEOS assimilation)",
    "source_url": "https://power.larc.nasa.gov/",
    "spatial_resolution": "0.5 deg x 0.625 deg grid cell (~50 km); not field-scale",
    "temporal_resolution": "Daily, published with multi-day latency",
    "limitations": (
        "Delayed daily gridded assimilation, not a live feed and not an "
        "in-field sensor; does not resolve field microclimate."
    ),
}

# Open-Meteo soil layers: (variable, top_cm, bottom_cm)
SOIL_LAYERS = [
    ("soil_moisture_0_to_1cm", 0, 1),
    ("soil_moisture_1_to_3cm", 1, 3),
    ("soil_moisture_3_to_9cm", 3, 9),
    ("soil_moisture_9_to_27cm", 9, 27),
    ("soil_moisture_27_to_81cm", 27, 81),
]
# SoilGrids depths used for the 0-60 cm root-zone profile.
SOILGRIDS_DEPTHS = ["0-5cm", "5-15cm", "15-30cm", "30-60cm"]
SOILGRIDS_PROPERTIES = ["clay", "sand", "silt", "soc", "phh2o", "bdod", "wv0033", "wv1500"]

# Per-process caches (restart/second instance = cold; never shared —
# docs/ARCHITECTURE.md). Bounded by count with oldest-first eviction.
_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_CACHE_MAX_ENTRIES = 512
# Failures are cached briefly too: measured 2026-12-15, SoilGrids regularly
# hangs past 25 s, and without a negative cache every repeat request paid
# the full timeout again (warm repeat measured 25.15 s). 60 s bounds the
# damage while still letting a retry recover quickly; the cached failure
# and its age are declared in the missing_reason, never hidden.
_FAILURE_CACHE: Dict[str, Tuple[float, str]] = {}
_CACHE_LOCK = threading.Lock()
OPEN_METEO_CACHE_TTL_SEC = 600.0
SOILGRIDS_CACHE_TTL_SEC = 86400.0
FAILURE_CACHE_TTL_SEC = 60.0
# Stale-if-error caps: past the fresh TTL a cached copy may still be served
# when the source is down, but only within these caps and always marked
# stale with its age. SoilGrids is a static map, so its cap is long;
# Open-Meteo is weather, so its cap is hours, not days.
OPEN_METEO_STALE_MAX_SEC = 6 * 3600.0
SOILGRIDS_STALE_MAX_SEC = 30 * 86400.0
# Per-source fetch timeouts. Sources run in parallel (collect_live_inputs),
# so the worst case is the slowest single timeout, not the sum.
# SoilGrids is genuinely slow (10-40 s observed; cold decision measured
# 12.36 s on 2026-12-15 with the old 12 s budget, ending in a timeout
# anyway). r11: the foreground budget is 6 s — past it the decision
# degrades honestly (depth unavailable / stale copy labelled) instead of
# hanging, and a background warm retry with a 30 s budget fills the 24 h
# cache so the next request for the point is fast. The warm copy's age
# is declared from its stored time like any other cache hit.
# r13 measured cold (2026-12-15 evening, Tanta area, 3 fresh points):
# Open-Meteo 1.1-1.8 s, NASA POWER 1.5-2.6 s, SoilGrids direct
# 8.7-12.5 s when it answers at all (and all-null values that night).
# A 6 s SoilGrids foreground budget therefore almost never succeeds
# cold — it is pure waiting before the same honest "unavailable".
# Budgets tightened to what the measurements support: the decision
# degrades sooner and declared, the 30 s background warm + prefetch
# fill the 24 h cache, and the UI auto-retries once. A timeout is
# always "unavailable", never a substituted number.
OPEN_METEO_TIMEOUT_SEC = 7.0  # core source; tonight it degraded to 5.7-8.1s elapsed
SOILGRIDS_TIMEOUT_SEC = 3.5
SOILGRIDS_WARM_TIMEOUT_SEC = 30.0
NASA_POWER_TIMEOUT_SEC = 4.0

_WARM_INFLIGHT: set = set()
_WARM_LOCK = threading.Lock()


def _background_warm_soilgrids(lat: float, lon: float) -> bool:
    """Retry a timed-out SoilGrids fetch off the request path.

    One warm thread per point; success stores into the declared 24 h
    cache (and clears the failure cache), failure leaves the failure
    cache in place. Returns True when a warm was started. Disabled by
    BLINK_DISABLE_BG_WARM=1 (tests that assert exact call counts).
    """
    if os.environ.get("BLINK_DISABLE_BG_WARM") == "1":
        return False
    key = f"sg:{lat:.3f}:{lon:.3f}"
    with _WARM_LOCK:
        if key in _WARM_INFLIGHT:
            return False
        _WARM_INFLIGHT.add(key)

    def warm() -> None:
        try:
            payload = _fetch_with_retry(soilgrids_url(lat, lon),
                                        SOILGRIDS_WARM_TIMEOUT_SEC)
            result = parse_soilgrids(payload, _now_iso())
            _store_result(key, result, SOILGRIDS_CACHE_TTL_SEC)
        except Exception:
            pass  # failure cache already declares the outage
        finally:
            with _WARM_LOCK:
                _WARM_INFLIGHT.discard(key)

    threading.Thread(target=warm, daemon=True,
                     name=f"soilgrids-warm-{key}").start()
    return True


def prefetch_live_inputs(lat, lon) -> Dict[str, Any]:
    """Warm the declared caches for a point without blocking the caller.

    Fire-and-forget: each source fetches in its own daemon thread under
    its normal timeout/TTL; a later decision for the point then reads
    cache hits whose age is declared. Returns immediately.
    """
    vlat, vlon = validate_coordinates(lat, lon)
    for name, fn in (("open_meteo", fetch_open_meteo),
                     ("soilgrids", fetch_soilgrids),
                     ("nasa_power", fetch_nasa_power_inputs)):
        def run(fn=fn):
            try:
                fn(vlat, vlon)
            except Exception:
                pass  # failure/stale caches declare the state
        threading.Thread(target=run, daemon=True,
                         name=f"prefetch-{name}").start()
    return {"prefetch_started": True, "lat": vlat, "lon": vlon,
            "cache_ttl_sec": {"open_meteo": OPEN_METEO_CACHE_TTL_SEC,
                              "soilgrids": SOILGRIDS_CACHE_TTL_SEC}}


def clear_caches() -> None:
    with _CACHE_LOCK:
        _CACHE.clear()
        _FAILURE_CACHE.clear()


def _cached_result(key: str, ttl_sec: float) -> Optional[Dict[str, Any]]:
    """Fresh cache hit as an isolated copy carrying its declared age."""
    with _CACHE_LOCK:
        hit = _CACHE.get(key)
    if not hit:
        return None
    age = time.monotonic() - hit[0]
    if age >= ttl_sec:
        return None
    cached = copy.deepcopy(hit[1])
    cached["from_cache"] = True
    cached["cache_age_sec"] = round(age, 1)
    cached["cache_ttl_sec"] = ttl_sec
    cached["stale"] = False
    return cached


def _stale_result(key: str, ttl_sec: float, stale_max_sec: float,
                  error: Exception) -> Optional[Dict[str, Any]]:
    """Expired-but-usable copy served only when the source just failed.

    Every input record gains a degraded reason naming the outage and the
    copy's age, so stale data can never pass as fresh downstream.
    """
    with _CACHE_LOCK:
        hit = _CACHE.get(key)
    if not hit:
        return None
    age = time.monotonic() - hit[0]
    if age >= stale_max_sec:
        return None
    cached = copy.deepcopy(hit[1])
    reason = (
        f"source fetch failed ({type(error).__name__}: {error}); "
        f"serving cached copy aged {age:.0f}s (fresh TTL {ttl_sec:.0f}s, "
        f"stale cap {stale_max_sec:.0f}s)"
    )
    for rec in cached.get("inputs", {}).values():
        if rec.get("value") is not None:
            rec["is_degraded"] = True
            rec["degraded_reasons"] = list(rec.get("degraded_reasons") or []) + [reason]
    cached["from_cache"] = True
    cached["cache_age_sec"] = round(age, 1)
    cached["cache_ttl_sec"] = ttl_sec
    cached["stale"] = True
    return cached


def _raise_if_failure_cached(key: str) -> None:
    with _CACHE_LOCK:
        hit = _FAILURE_CACHE.get(key)
    if not hit:
        return
    age = time.monotonic() - hit[0]
    if age < FAILURE_CACHE_TTL_SEC:
        raise RuntimeError(
            f"{hit[1]} (failure cached {age:.0f}s ago; "
            f"next retry in {FAILURE_CACHE_TTL_SEC - age:.0f}s)"
        )


def _store_result(key: str, result: Dict[str, Any], ttl_sec: float) -> Dict[str, Any]:
    result["from_cache"] = False
    result["cache_age_sec"] = 0.0
    result["cache_ttl_sec"] = ttl_sec
    result["stale"] = False
    with _CACHE_LOCK:
        bounded_cache_set(_CACHE, key, (time.monotonic(), copy.deepcopy(result)),
                          _CACHE_MAX_ENTRIES)
        _FAILURE_CACHE.pop(key, None)
    return result


def _store_failure(key: str, error: Exception) -> None:
    with _CACHE_LOCK:
        bounded_cache_set(
            _FAILURE_CACHE, key,
            (time.monotonic(), f"{type(error).__name__}: {error}"),
            _CACHE_MAX_ENTRIES)


def _now_iso(now: Optional[datetime] = None) -> str:
    return (now or datetime.now(timezone.utc)).isoformat()


def _default_fetch_json(url: str, timeout_sec: float) -> Dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "BlinkEngine/3.7 (live-inputs)", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        if resp.status != 200:
            raise RuntimeError(f"HTTP {resp.status} from {urllib.parse.urlparse(url).netloc}")
        return json.loads(resp.read().decode("utf-8"))


def _fetch_with_retry(url: str, timeout_sec: float) -> Dict[str, Any]:
    """One retry for the default network fetcher (SoilGrids regularly
    fails once then answers; observed live 2026-12-15), bounded by the
    declared per-source timeout: the retry only gets the budget the
    first attempt left unused, so a hung source can never double the
    parallel worst case or blow the decision deadline. Injected test
    fetchers are never retried, so contract tests stay deterministic."""
    deadline = time.monotonic() + timeout_sec
    try:
        return _default_fetch_json(url, timeout_sec)
    except Exception:
        remaining = deadline - time.monotonic()
        if remaining <= 0.5:
            raise
        return _default_fetch_json(url, remaining)


def make_input(
    name: str,
    value: Optional[float],
    unit: str,
    source: Dict[str, str],
    *,
    data_state: str,
    quality_status: str,
    observation_time: Optional[str],
    retrieved_at: str,
    degraded_reasons: Optional[List[str]] = None,
    missing_reason: Optional[str] = None,
    processing_method: str = "value as published by source",
) -> Dict[str, Any]:
    """One provenance-carrying input record (the live-data contract unit)."""
    reasons = list(degraded_reasons or [])
    if value is None and not missing_reason:
        missing_reason = "source returned no usable value"
    return {
        "name": name,
        "value": value,
        "unit": unit,
        "source_name": source["source_name"],
        "source_product": source["source_product"],
        "source_url": source["source_url"],
        "data_state": "UNAVAILABLE" if value is None else data_state,
        "quality_status": "unavailable" if value is None else quality_status,
        "observation_time": observation_time,
        "retrieved_at": retrieved_at,
        "is_degraded": bool(reasons) or value is None,
        "degraded_reasons": reasons,
        "missing_reason": missing_reason if value is None else None,
        "spatial_resolution": source["spatial_resolution"],
        "temporal_resolution": source["temporal_resolution"],
        "processing_method": processing_method,
        "limitations": source["limitations"],
    }


def _checked(value: Any, lo: float, hi: float) -> Optional[float]:
    """Float value if present/finite/plausible, else None (never clamped)."""
    if value is None or isinstance(value, bool):
        return None
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(v) or v < lo or v > hi:
        return None
    return v


def _parse_time(raw: Any) -> Optional[datetime]:
    try:
        dt = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


# ------------------------------------------------------------------------------
# Open-Meteo
# ------------------------------------------------------------------------------

def open_meteo_url(lat: float, lon: float) -> str:
    params = {
        "latitude": f"{lat:.4f}",
        "longitude": f"{lon:.4f}",
        "timezone": "UTC",
        "wind_speed_unit": "ms",
        "past_days": "7",
        "forecast_days": "3",
        "current": "temperature_2m,relative_humidity_2m,wind_speed_10m,precipitation,shortwave_radiation",
        "hourly": (
            "temperature_2m,relative_humidity_2m,wind_speed_10m,wind_gusts_10m,"
            "precipitation,shortwave_radiation,et0_fao_evapotranspiration,"
            + ",".join(v for v, _, _ in SOIL_LAYERS)
        ),
        "daily": (
            "temperature_2m_max,temperature_2m_min,precipitation_sum,"
            "et0_fao_evapotranspiration,wind_speed_10m_max"
        ),
    }
    return OPEN_METEO_BASE + "?" + urllib.parse.urlencode(params)


def _theta_root(hourly: Dict[str, Any], idx: int) -> Tuple[Optional[float], List[str]]:
    """Depth-weighted 0-81 cm soil moisture at one hourly index."""
    total_w = 0.0
    acc = 0.0
    missing = []
    for var, top, bottom in SOIL_LAYERS:
        series = hourly.get(var) or []
        v = _checked(series[idx], 0.0, 1.0) if idx < len(series) else None
        if v is None:
            missing.append(var)
            continue
        w = float(bottom - top)
        acc += v * w
        total_w += w
    if total_w == 0:
        return None, missing
    return acc / total_w, missing


def parse_open_meteo(
    payload: Dict[str, Any], retrieved_at: str, now: Optional[datetime] = None
) -> Dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    inputs: Dict[str, Dict[str, Any]] = {}
    current = payload.get("current") or {}
    cur_time = _parse_time(current.get("time"))
    cur_iso = cur_time.isoformat() if cur_time else None

    def cur_input(name, var, unit, lo, hi):
        raw = current.get(var)
        v = _checked(raw, lo, hi)
        inputs[name] = make_input(
            name, v, unit, OPEN_METEO_SOURCE,
            data_state="FORECAST", quality_status="modeled_derived",
            observation_time=cur_iso, retrieved_at=retrieved_at,
            missing_reason=None if v is not None else f"Open-Meteo current.{var} missing or implausible: {raw!r}",
            processing_method="model nowcast value as published (not a station measurement)",
        )

    cur_input("t_air_c", "temperature_2m", "degC", -60, 60)
    cur_input("rh_pct", "relative_humidity_2m", "%", 0, 100)
    cur_input("wind_speed_10m_ms", "wind_speed_10m", "m/s", 0, 60)
    cur_input("precip_current_mm", "precipitation", "mm", 0, 500)
    cur_input("shortwave_radiation_wm2", "shortwave_radiation", "W/m2", 0, 1400)

    hourly = payload.get("hourly") or {}
    times = [_parse_time(t) for t in (hourly.get("time") or [])]
    hourly_series: List[Dict[str, Any]] = []
    for i, t in enumerate(times):
        if t is None:
            continue
        theta, _ = _theta_root(hourly, i)
        hourly_series.append({
            "time": t.isoformat(),
            "t_air_c": _checked((hourly.get("temperature_2m") or [None] * (i + 1))[i], -60, 60),
            "rh_pct": _checked((hourly.get("relative_humidity_2m") or [None] * (i + 1))[i], 0, 100),
            "wind_speed_10m_ms": _checked((hourly.get("wind_speed_10m") or [None] * (i + 1))[i], 0, 60),
            "wind_gusts_10m_ms": _checked((hourly.get("wind_gusts_10m") or [None] * (i + 1))[i], 0, 80),
            "precip_mm": _checked((hourly.get("precipitation") or [None] * (i + 1))[i], 0, 500),
            "shortwave_radiation_wm2": _checked((hourly.get("shortwave_radiation") or [None] * (i + 1))[i], 0, 1400),
            "theta_root_0_81_m3m3": theta,
        })

    # Soil moisture at the hour closest to (not after) retrieval time.
    past_idx = [i for i, t in enumerate(times) if t is not None and t <= now]
    soil_idx = past_idx[-1] if past_idx else None
    soil_time_iso = times[soil_idx].isoformat() if soil_idx is not None and times[soil_idx] else None
    for var, top, bottom in SOIL_LAYERS:
        series = hourly.get(var) or []
        v = _checked(series[soil_idx], 0.0, 1.0) if soil_idx is not None and soil_idx < len(series) else None
        name = f"theta_{top}_{bottom}cm_m3m3"
        inputs[name] = make_input(
            name, v, "m3/m3", OPEN_METEO_SOURCE,
            data_state="FORECAST", quality_status="modeled_derived",
            observation_time=soil_time_iso, retrieved_at=retrieved_at,
            missing_reason=None if v is not None else f"Open-Meteo hourly.{var} missing/implausible at {soil_time_iso}",
            processing_method="modelled soil-layer moisture as published",
        )
    if soil_idx is not None:
        theta_now, missing_layers = _theta_root(hourly, soil_idx)
    else:
        theta_now, missing_layers = None, [v for v, _, _ in SOIL_LAYERS]
    inputs["theta_root_0_81_m3m3"] = make_input(
        "theta_root_0_81_m3m3", theta_now, "m3/m3", OPEN_METEO_SOURCE,
        data_state="FORECAST", quality_status="modeled_derived",
        observation_time=soil_time_iso, retrieved_at=retrieved_at,
        degraded_reasons=[f"layers missing, weighted over the rest: {', '.join(missing_layers)}"] if missing_layers and theta_now is not None else [],
        missing_reason=None if theta_now is not None else "all Open-Meteo soil-moisture layers missing/implausible",
        processing_method="depth-weighted mean of 0-1/1-3/3-9/9-27/27-81 cm model layers",
    )

    # Theta ~7 days ago (past_days model archive) for depletion trend.
    target_7d = now - timedelta(days=7)
    cand = [(abs((t - target_7d).total_seconds()), i) for i, t in enumerate(times) if t is not None]
    theta_7d, theta_7d_iso = None, None
    if cand:
        dist, idx7 = min(cand)
        if dist <= 3 * 3600:
            theta_7d, _ = _theta_root(hourly, idx7)
            theta_7d_iso = times[idx7].isoformat() if times[idx7] else None
    inputs["theta_root_7d_ago_m3m3"] = make_input(
        "theta_root_7d_ago_m3m3", theta_7d, "m3/m3", OPEN_METEO_SOURCE,
        data_state="HISTORICAL", quality_status="modeled_derived",
        observation_time=theta_7d_iso, retrieved_at=retrieved_at,
        missing_reason=None if theta_7d is not None else "no hourly soil moisture within 3 h of 7 days ago in payload",
        processing_method="depth-weighted 0-81 cm model layers, past_days archive",
    )

    # Forecast precipitation next 24 h (sum of hourly model values).
    future = [h for h in hourly_series
              if now < _parse_time(h["time"]) <= now + timedelta(hours=24)]
    precip_vals = [h["precip_mm"] for h in future if h["precip_mm"] is not None]
    precip_24 = sum(precip_vals) if precip_vals else None
    inputs["precip_forecast_next_24h_mm"] = make_input(
        "precip_forecast_next_24h_mm", precip_24, "mm", OPEN_METEO_SOURCE,
        data_state="FORECAST", quality_status="modeled_derived",
        observation_time=now.isoformat(), retrieved_at=retrieved_at,
        degraded_reasons=[f"only {len(precip_vals)}/24 hourly values present"] if precip_24 is not None and len(precip_vals) < 24 else [],
        missing_reason=None if precip_24 is not None else "no hourly precipitation forecast in next 24 h",
        processing_method="sum of hourly forecast precipitation over next 24 h",
    )

    daily = payload.get("daily") or {}
    daily_series = []
    for i, d in enumerate(daily.get("time") or []):
        def dv(var, lo, hi, i=i):
            s = daily.get(var) or []
            return _checked(s[i], lo, hi) if i < len(s) else None
        daily_series.append({
            "date": str(d),
            "t_max_c": dv("temperature_2m_max", -60, 65),
            "t_min_c": dv("temperature_2m_min", -60, 60),
            "precip_sum_mm": dv("precipitation_sum", 0, 500),
            "et0_mm_day": dv("et0_fao_evapotranspiration", 0, 20),
            "wind_max_ms": dv("wind_speed_10m_max", 0, 60),
        })
    today = now.date().isoformat()
    tomorrow = (now.date() + timedelta(days=1)).isoformat()
    by_date = {d["date"]: d for d in daily_series}
    for name, date, key, unit, lo, hi in [
        ("et0_today_mm_day", today, "et0_mm_day", "mm/day", 0, 20),
        ("et0_tomorrow_mm_day", tomorrow, "et0_mm_day", "mm/day", 0, 20),
        ("t_max_today_c", today, "t_max_c", "degC", -60, 65),
        ("t_min_today_c", today, "t_min_c", "degC", -60, 60),
    ]:
        row = by_date.get(date)
        v = row[key] if row else None
        inputs[name] = make_input(
            name, v, unit, OPEN_METEO_SOURCE,
            data_state="FORECAST", quality_status="modeled_derived",
            observation_time=date, retrieved_at=retrieved_at,
            missing_reason=None if v is not None else f"Open-Meteo daily {key} for {date} missing/implausible",
            processing_method=(
                "Open-Meteo FAO-56 reference evapotranspiration (model inputs)"
                if key == "et0_mm_day" else "daily model aggregate as published"
            ),
        )

    return {
        "inputs": inputs,
        "hourly": hourly_series,
        "daily": daily_series,
        "grid": {
            "latitude": payload.get("latitude"),
            "longitude": payload.get("longitude"),
            "elevation_m": payload.get("elevation"),
        },
    }


def fetch_open_meteo(lat, lon, fetch_json: Optional[FetchJson] = None,
                     now: Optional[datetime] = None,
                     timeout_sec: float = OPEN_METEO_TIMEOUT_SEC) -> Dict[str, Any]:
    lat, lon = validate_coordinates(lat, lon)
    now = now or datetime.now(timezone.utc)
    url = open_meteo_url(lat, lon)
    if fetch_json is None:
        key = f"om:{lat:.3f}:{lon:.3f}"
        hit = _cached_result(key, OPEN_METEO_CACHE_TTL_SEC)
        if hit is not None:
            return hit
        _raise_if_failure_cached(key)
        try:
            # Engine retry, bounded inside the declared per-source timeout
            # so the parallel worst case / decision deadline still hold.
            payload = _fetch_with_retry(url, timeout_sec)
        except Exception as e:
            stale = _stale_result(key, OPEN_METEO_CACHE_TTL_SEC,
                                   OPEN_METEO_STALE_MAX_SEC, e)
            if stale is not None:
                return stale
            _store_failure(key, e)
            raise
        result = parse_open_meteo(payload, _now_iso(now), now=now)
        return _store_result(key, result, OPEN_METEO_CACHE_TTL_SEC)
    payload = fetch_json(url, timeout_sec)
    result = parse_open_meteo(payload, _now_iso(now), now=now)
    result["from_cache"] = False
    result["cache_age_sec"] = 0.0
    result["cache_ttl_sec"] = OPEN_METEO_CACHE_TTL_SEC
    result["stale"] = False
    return result


# ------------------------------------------------------------------------------
# SoilGrids
# ------------------------------------------------------------------------------

def soilgrids_url(lat: float, lon: float) -> str:
    parts = [f"lon={lon:.4f}", f"lat={lat:.4f}"]
    parts += [f"property={p}" for p in SOILGRIDS_PROPERTIES]
    parts += [f"depth={d}" for d in SOILGRIDS_DEPTHS]
    parts.append("value=mean")
    return SOILGRIDS_BASE + "?" + "&".join(parts)


def parse_soilgrids(payload: Dict[str, Any], retrieved_at: str) -> Dict[str, Any]:
    layers = ((payload.get("properties") or {}).get("layers")) or []
    by_name = {l.get("name"): l for l in layers if isinstance(l, dict)}
    inputs: Dict[str, Dict[str, Any]] = {}
    profile: Dict[str, Any] = {}

    def weighted(prop: str) -> Tuple[Optional[float], List[str], Dict[str, Optional[float]]]:
        """Depth-weighted 0-60 cm mean in target units (mean / d_factor)."""
        layer = by_name.get(prop)
        if not layer:
            return None, [f"property {prop} absent from SoilGrids response"], {}
        d_factor = (layer.get("unit_measure") or {}).get("d_factor") or 1
        per_depth: Dict[str, Optional[float]] = {}
        acc = total_w = 0.0
        missing = []
        for depth in layer.get("depths") or []:
            label = depth.get("label")
            rng = depth.get("range") or {}
            top, bottom = rng.get("top_depth"), rng.get("bottom_depth")
            mean = (depth.get("values") or {}).get("mean")
            v = _checked(mean, -1e7, 1e7)
            converted = (v / float(d_factor)) if v is not None else None
            per_depth[str(label)] = converted
            if converted is None or top is None or bottom is None:
                missing.append(str(label))
                continue
            w = float(bottom) - float(top)
            acc += converted * w
            total_w += w
        if total_w == 0:
            return None, [f"no usable depths for {prop}"], per_depth
        reasons = [f"depths missing, weighted over the rest: {', '.join(missing)}"] if missing else []
        return acc / total_w, reasons, per_depth

    specs = [
        # input name, property, unit, scale to input unit, plausible range
        ("soil_clay_pct", "clay", "%", 1.0, (0, 100)),
        ("soil_sand_pct", "sand", "%", 1.0, (0, 100)),
        ("soil_silt_pct", "silt", "%", 1.0, (0, 100)),
        ("soil_soc_g_kg", "soc", "g/kg", 1.0, (0, 300)),
        ("soil_ph", "phh2o", "pH", 1.0, (2, 12)),
        ("soil_bulk_density_kg_dm3", "bdod", "kg/dm3", 1.0, (0.5, 2.2)),
        # wv target unit is 10-2 cm3/cm3, i.e. percent by volume -> /100.
        ("theta_fc_soilgrids_m3m3", "wv0033", "m3/m3", 0.01, (0.01, 0.8)),
        ("theta_wp_soilgrids_m3m3", "wv1500", "m3/m3", 0.01, (0.0, 0.7)),
    ]
    for name, prop, unit, scale, (lo, hi) in specs:
        raw, reasons, per_depth = weighted(prop)
        profile[prop] = {"depths_target_units": per_depth}
        v = _checked(raw * scale, lo, hi) if raw is not None else None
        if raw is not None and v is None:
            reasons = reasons + [f"converted value {raw * scale} outside plausible range [{lo}, {hi}]"]
        inputs[name] = make_input(
            name, v, unit, SOILGRIDS_SOURCE,
            data_state="ESTIMATED", quality_status="modeled_derived",
            observation_time=None, retrieved_at=retrieved_at,
            degraded_reasons=reasons,
            missing_reason=None if v is not None else f"SoilGrids {prop} unavailable: {'; '.join(reasons) or 'no value'}",
            processing_method=(
                "depth-weighted 0-60 cm mean of SoilGrids map prediction"
                + ("; wv0033 (-33 kPa) as field-capacity approximation" if prop == "wv0033" else "")
                + ("; wv1500 (-1500 kPa) as wilting-point approximation" if prop == "wv1500" else "")
            ),
        )
    # Cross-property sanity: impossible hydraulic limits or texture that
    # does not sum to ~100% are source disagreement, not usable numbers.
    fc_rec, wp_rec = inputs["theta_fc_soilgrids_m3m3"], inputs["theta_wp_soilgrids_m3m3"]
    if fc_rec["value"] is not None and wp_rec["value"] is not None \
            and fc_rec["value"] <= wp_rec["value"]:
        for rec in (fc_rec, wp_rec):
            rec["value"] = None
            rec["data_state"] = "UNAVAILABLE"
            rec["quality_status"] = "unavailable"
            rec["is_degraded"] = True
            rec["missing_reason"] = ("SoilGrids field capacity <= wilting point "
                                     "at this pixel; hydraulic limits unusable")
    tex = [inputs[k]["value"] for k in
           ("soil_clay_pct", "soil_sand_pct", "soil_silt_pct")]
    if all(v is not None for v in tex) and not (95.0 <= sum(tex) <= 105.0):
        for k in ("soil_clay_pct", "soil_sand_pct", "soil_silt_pct"):
            inputs[k]["is_degraded"] = True
            inputs[k]["degraded_reasons"].append(
                f"clay+sand+silt sums to {sum(tex):.0f}%, not ~100%")
    soc_rec = inputs["soil_soc_g_kg"]
    if soc_rec["value"] is not None and soc_rec["value"] > 30.0:
        soc_rec["is_degraded"] = True
        soc_rec["degraded_reasons"].append(
            "SOC >30 g/kg is implausible for most arid/alluvial cropland; "
            "SoilGrids SOC is known to overestimate here — lab test needed")
    return {"inputs": inputs, "soil_profile": profile}


def fetch_soilgrids(lat, lon, fetch_json: Optional[FetchJson] = None,
                    now: Optional[datetime] = None,
                    timeout_sec: float = SOILGRIDS_TIMEOUT_SEC) -> Dict[str, Any]:
    lat, lon = validate_coordinates(lat, lon)
    now = now or datetime.now(timezone.utc)
    url = soilgrids_url(lat, lon)
    if fetch_json is None:
        key = f"sg:{lat:.3f}:{lon:.3f}"
        hit = _cached_result(key, SOILGRIDS_CACHE_TTL_SEC)
        if hit is not None:
            return hit
        _raise_if_failure_cached(key)
        try:
            # Engine retry, bounded inside the declared per-source timeout
            # so the parallel worst case / decision deadline still hold.
            payload = _fetch_with_retry(url, timeout_sec)
        except Exception as e:
            stale = _stale_result(key, SOILGRIDS_CACHE_TTL_SEC,
                                   SOILGRIDS_STALE_MAX_SEC, e)
            if stale is not None:
                _background_warm_soilgrids(lat, lon)
                return stale
            _store_failure(key, e)
            _background_warm_soilgrids(lat, lon)
            raise
        result = parse_soilgrids(payload, _now_iso(now))
        return _store_result(key, result, SOILGRIDS_CACHE_TTL_SEC)
    payload = fetch_json(url, timeout_sec)
    result = parse_soilgrids(payload, _now_iso(now))
    result["from_cache"] = False
    result["cache_age_sec"] = 0.0
    result["cache_ttl_sec"] = SOILGRIDS_CACHE_TTL_SEC
    result["stale"] = False
    return result


# ------------------------------------------------------------------------------
# NASA POWER (delayed) wrapped into the same input-record contract
# ------------------------------------------------------------------------------

def fetch_nasa_power_inputs(lat, lon, nasa_fetcher=None,
                            now: Optional[datetime] = None,
                            timeout_sec: float = NASA_POWER_TIMEOUT_SEC) -> Dict[str, Any]:
    lat, lon = validate_coordinates(lat, lon)
    now = now or datetime.now(timezone.utc)
    retrieved = _now_iso(now)
    if nasa_fetcher is None:
        # Default path carries the declared per-source timeout; injected
        # fetchers (tests) keep the plain (lat, lon) signature.
        obs = fetch_nasa_power_live(lat, lon, timeout_sec=timeout_sec)
    else:
        obs = nasa_fetcher(lat, lon)  # may raise; caller converts to unavailable
    atmo = compute_live_biophysical_atmosphere(obs)
    obs_iso = obs.get("observation_date_iso")
    degraded = list(obs.get("degraded_reasons") or [])
    state = "DEGRADED" if obs.get("is_degraded") else "DELAYED"
    quality = "provisional" if obs.get("is_degraded") else "modeled_derived"
    specs = [
        ("nasa_t_air_c", obs.get("t_air"), "degC", "daily mean air temperature as published"),
        ("nasa_rh_pct", obs.get("rh_pct"), "%", "daily mean relative humidity as published"),
        ("nasa_wind_speed_2m_ms", obs.get("wind_speed_2m"), "m/s", "daily mean 2 m wind as published"),
        ("nasa_precip_mm", obs.get("precip_mm"), "mm/day", "daily precipitation as published"),
        ("nasa_et0_mm_day", atmo.get("et0_mm_day"), "mm/day",
         "FAO-56 Penman-Monteith computed from the delayed observation"),
        ("nasa_r_net_wm2", atmo.get("r_net_wm2"), "W/m2",
         "FAO-56 net radiation computed from the delayed observation (daily mean)"),
    ]
    inputs = {}
    for name, value, unit, method in specs:
        inputs[name] = make_input(
            name, _checked(value, -1e4, 1e4), unit, NASA_SOURCE,
            data_state=state, quality_status=quality,
            observation_time=obs_iso, retrieved_at=obs.get("retrieved_at") or retrieved,
            degraded_reasons=degraded,
            missing_reason=None if value is not None else "NASA POWER observation lacks this field",
            processing_method=method,
        )
    # Propagate the NASA client's own cache state: previously source_status
    # always claimed from_cache=false for NASA even on a cache hit.
    retrieved_dt = _parse_time(obs.get("retrieved_at"))
    cache_age = (
        max(0.0, (now - retrieved_dt).total_seconds())
        if retrieved_dt is not None and obs.get("from_cache") else 0.0
    )
    return {
        "inputs": inputs,
        "observation_date": obs_iso,
        "observation_age_days": obs.get("observation_age_days"),
        "substituted_fields": obs.get("substituted_fields") or [],
        "from_cache": bool(obs.get("from_cache")),
        "cache_age_sec": round(cache_age, 1),
        # NASA client cache is keyed by the requested date window, so it
        # rolls over daily rather than expiring on a TTL.
        "cache_ttl_sec": None,
        "stale": False,
    }


# ------------------------------------------------------------------------------
# Bundle collector: each source fails independently into nulls + reasons
# ------------------------------------------------------------------------------

_UNAVAILABLE_SPECS = {
    "open_meteo": [
        ("t_air_c", "degC"), ("rh_pct", "%"), ("wind_speed_10m_ms", "m/s"),
        ("precip_current_mm", "mm"), ("shortwave_radiation_wm2", "W/m2"),
        ("theta_root_0_81_m3m3", "m3/m3"), ("theta_root_7d_ago_m3m3", "m3/m3"),
        ("precip_forecast_next_24h_mm", "mm"), ("et0_today_mm_day", "mm/day"),
        ("et0_tomorrow_mm_day", "mm/day"), ("t_max_today_c", "degC"),
        ("t_min_today_c", "degC"),
    ],
    "soilgrids": [
        ("soil_clay_pct", "%"), ("soil_sand_pct", "%"), ("soil_silt_pct", "%"),
        ("soil_soc_g_kg", "g/kg"), ("soil_ph", "pH"),
        ("soil_bulk_density_kg_dm3", "kg/dm3"),
        ("theta_fc_soilgrids_m3m3", "m3/m3"), ("theta_wp_soilgrids_m3m3", "m3/m3"),
    ],
    "nasa_power": [
        ("nasa_t_air_c", "degC"), ("nasa_rh_pct", "%"),
        ("nasa_wind_speed_2m_ms", "m/s"), ("nasa_precip_mm", "mm/day"),
        ("nasa_et0_mm_day", "mm/day"), ("nasa_r_net_wm2", "W/m2"),
    ],
}
_SOURCE_BY_KEY = {"open_meteo": OPEN_METEO_SOURCE, "soilgrids": SOILGRIDS_SOURCE,
                  "nasa_power": NASA_SOURCE}


def _unavailable_inputs(source_key: str, reason: str, retrieved_at: str) -> Dict[str, Any]:
    return {
        name: make_input(
            name, None, unit, _SOURCE_BY_KEY[source_key],
            data_state="UNAVAILABLE", quality_status="unavailable",
            observation_time=None, retrieved_at=retrieved_at,
            missing_reason=reason,
        )
        for name, unit in _UNAVAILABLE_SPECS[source_key]
    }


def collect_live_inputs(
    lat: float,
    lon: float,
    *,
    include_nasa_power: bool = True,
    sources: Optional[Tuple[str, ...]] = None,
    fetch_json: Optional[FetchJson] = None,
    nasa_fetcher=None,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    """
    Fetch all keyless sources for a point, in parallel. Never raises for a
    source outage (only for impossible coordinates); a dead source becomes
    null inputs with the failure as missing_reason and
    source_status='unavailable'. Each source_status entry declares
    elapsed_ms, from_cache, cache_age_sec, cache_ttl_sec and stale, so a
    cached or stale copy can never pass as a fresh live fetch.
    """
    lat, lon = validate_coordinates(lat, lon)
    now = now or datetime.now(timezone.utc)
    retrieved = _now_iso(now)
    bundle: Dict[str, Any] = {
        "coordinates": [lat, lon],
        "retrieved_at": retrieved,
        "inputs": {},
        "hourly": [],
        "daily": [],
        "grid": None,
        "soil_profile": None,
        "nasa_observation": None,
        "source_status": {},
    }

    def run(key, fn):
        """Fetch one source; returns (key, result_or_None, error, elapsed_ms).

        Runs on a worker thread and touches no shared bundle state; merging
        happens on the caller thread in a fixed order.
        """
        t0 = time.monotonic()
        try:
            result = fn()
        except Exception as e:  # noqa: BLE001 - source outage => honest nulls
            return key, None, e, round((time.monotonic() - t0) * 1000)
        return key, result, None, round((time.monotonic() - t0) * 1000)

    def apply(key, result, error, elapsed_ms, merge):
        if error is not None:
            reason = f"{key} fetch failed: {type(error).__name__}: {error}"
            bundle["inputs"].update(_unavailable_inputs(key, reason, retrieved))
            bundle["source_status"][key] = {
                "status": "unavailable", "error": reason,
                "from_cache": False, "cache_age_sec": None,
                "cache_ttl_sec": None, "stale": False,
                "elapsed_ms": elapsed_ms,
            }
            return
        merge(result)
        degraded = any(
            rec.get("is_degraded") for rec in result.get("inputs", {}).values()
        )
        bundle["source_status"][key] = {
            "status": "degraded" if degraded else "ok",
            "from_cache": bool(result.get("from_cache")),
            "cache_age_sec": result.get("cache_age_sec"),
            "cache_ttl_sec": result.get("cache_ttl_sec"),
            "stale": bool(result.get("stale")),
            "elapsed_ms": elapsed_ms,
            "error": None,
        }

    def merge_om(r):
        bundle["inputs"].update(r["inputs"])
        bundle["hourly"] = r["hourly"]
        bundle["daily"] = r["daily"]
        bundle["grid"] = r["grid"]

    def merge_sg(r):
        bundle["inputs"].update(r["inputs"])
        bundle["soil_profile"] = r["soil_profile"]

    def merge_nasa(r):
        bundle["inputs"].update(r["inputs"])
        bundle["nasa_observation"] = {
            "observation_date": r["observation_date"],
            "observation_age_days": r["observation_age_days"],
            "substituted_fields": r["substituted_fields"],
        }

    jobs = [
        ("open_meteo",
         lambda: fetch_open_meteo(lat, lon, fetch_json=fetch_json, now=now), merge_om),
        ("soilgrids",
         lambda: fetch_soilgrids(lat, lon, fetch_json=fetch_json, now=now), merge_sg),
    ]
    if include_nasa_power:
        jobs.append((
            "nasa_power",
            lambda: fetch_nasa_power_inputs(lat, lon, nasa_fetcher=nasa_fetcher, now=now),
            merge_nasa,
        ))
    # r13 fast path: `sources` restricts the bundle (e.g. weather only)
    # so first useful numbers do not wait on the slowest source. Excluded
    # sources are declared not_requested with null inputs — a partial
    # bundle can never masquerade as a complete one.
    if sources is not None:
        wanted = set(sources)
        excluded = [key for key, _fn, _m in jobs if key not in wanted]
        jobs = [job for job in jobs if job[0] in wanted]
    else:
        excluded = []
    # Parallel: total time is the slowest source, not the sum. Measured
    # before this change: 13.9 s cold when SoilGrids answered (~10 s) and
    # 27-28.6 s when it hung to its old 25 s timeout, sequentially.
    # r13 hard deadline per source: urllib's timeout is per socket
    # operation, not total — measured Open-Meteo elapsed 8.1 s under a
    # 6 s timeout (slow drip). Each future gets its declared budget
    # (+0.5 s slack) from submission; past it the source is declared
    # unavailable for this call while its thread finishes into the
    # cache for the next one. Injected test fetchers are instant, so
    # contract tests are unaffected.
    from concurrent.futures import TimeoutError as _FuturesTimeout
    budgets = {
        "open_meteo": OPEN_METEO_TIMEOUT_SEC,
        "soilgrids": SOILGRIDS_TIMEOUT_SEC,
        "nasa_power": NASA_POWER_TIMEOUT_SEC,
    }
    pool = ThreadPoolExecutor(max_workers=max(1, len(jobs)))
    try:
        submitted_at = time.monotonic()
        futures = [pool.submit(run, key, fn) for key, fn, _ in jobs]
        outcomes = []
        for (key, _fn, _m), future in zip(jobs, futures):
            budget = budgets.get(key, OPEN_METEO_TIMEOUT_SEC) + 0.5
            remaining = submitted_at + budget - time.monotonic()
            try:
                outcomes.append(future.result(timeout=max(0.0, remaining)))
            except _FuturesTimeout:
                outcomes.append((
                    key, None,
                    TimeoutError(
                        f"{key} exceeded its {budgets.get(key)}s budget; "
                        "declared unavailable this call (fetch continues "
                        "into cache)"),
                    round(budget * 1000),
                ))
    finally:
        pool.shutdown(wait=False, cancel_futures=False)
    for (key, _fn, merge), (_k, result, error, elapsed_ms) in zip(jobs, outcomes):
        apply(key, result, error, elapsed_ms, merge)
    if not include_nasa_power:
        excluded.append("nasa_power")
    for key in excluded:
        if key in bundle["source_status"]:
            continue
        bundle["inputs"].update(_unavailable_inputs(
            key, f"{key} not requested (fast/partial bundle)", retrieved))
        bundle["source_status"][key] = {
            "status": "not_requested", "error": None, "from_cache": False,
            "cache_age_sec": None, "cache_ttl_sec": None, "stale": False,
            "elapsed_ms": 0,
        }
    return bundle
