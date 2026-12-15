# ==============================================================================
# BlinkEngine — NASA POWER daily weather client (delayed, not live)
#
# NASA POWER daily point data is a modelled/assimilated gridded product
# published with multi-day latency. It is NOT a live sensor feed and NOT a
# field measurement, so this module never labels it LIVE / measured_high.
# Every result carries unified provenance: source, observation date,
# retrieval time, observation age, degradation state and limitations.
# Fill/missing values that are substituted are named in `substituted_fields`
# and flip the result to a degraded state instead of inheriting a clean label.
# Impossible coordinates are rejected (ValueError), never silently clipped.
# ==============================================================================

import copy
import os
import json
import math
import time
import urllib.request
import urllib.error
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

# Credentials come from the environment only; nothing is hardcoded.
# NASA POWER works without a key; NASA_API_KEY is optional.
NASA_API_KEY = os.environ.get("NASA_API_KEY", "")
EARTHDATA_BEARER_TOKEN = os.environ.get("EARTHDATA_BEARER_TOKEN", "")

NASA_POWER_API_BASE = os.environ.get(
    "NASA_POWER_API_BASE", "https://power.larc.nasa.gov/api/temporal/daily/point"
)
APPEEARS_API_BASE = os.environ.get(
    "APPEEARS_API_BASE", "https://appeears.earthdatacloud.nasa.gov/api"
)
CMR_GRANULES_URL = "https://cmr.earthdata.nasa.gov/search/granules.json"

POWER_SOURCE_NAME = "NASA POWER"
POWER_SOURCE_PRODUCT = "NASA POWER daily point (MERRA-2/GEOS assimilation)"
POWER_SOURCE_URL = "https://power.larc.nasa.gov/"
POWER_SPATIAL_RESOLUTION = "0.5 deg x 0.625 deg grid cell (~50 km); not field-scale"
POWER_TEMPORAL_RESOLUTION = "Daily, published with multi-day latency"
POWER_LIMITATIONS = (
    "Delayed daily gridded assimilation, not a live feed and not an in-field "
    "sensor; does not resolve field microclimate or canopy conditions."
)
# Days before today that the requested window ends. The actual observation
# date returned by the API (and its computed age) is what gets reported.
POWER_REQUEST_LAG_DAYS = 4

# In-memory cache for NASA POWER observations (key: "lat_lon_start_end").
# Per-process only: a restart or a second instance starts cold, and entries
# are never shared (declared in docs/ARCHITECTURE.md). Bounded by count —
# the key includes the date window, so without a cap every new point/date
# would grow the dict forever.
_POWER_CACHE: Dict[str, Dict[str, Any]] = {}
_POWER_CACHE_MAX_ENTRIES = 512


def bounded_cache_set(cache: Dict[str, Any], key: str, value: Any,
                      max_entries: int) -> None:
    """Insert into a plain dict cache, evicting oldest-inserted entries.

    Never clear()-all: wiping the whole cache on overflow would cold-start
    every other key at once. Caller holds any lock the cache needs.
    """
    cache.pop(key, None)
    while len(cache) >= max_entries:
        oldest = next(iter(cache), None)
        if oldest is None:
            break
        del cache[oldest]
    cache[key] = value


def _env(name: str) -> str:
    """Read configuration at call time so deployment env always wins."""
    return os.environ.get(name, "").strip()


def validate_coordinates(lat: Any, lon: Any) -> Tuple[float, float]:
    """
    Return (lat, lon) as floats, rejecting impossible coordinates.

    Raises ValueError for non-numeric, non-finite, or out-of-range values
    instead of clipping them to a different place on Earth.
    """
    if isinstance(lat, bool) or isinstance(lon, bool):
        raise ValueError(f"Invalid coordinates: lat={lat!r}, lon={lon!r}")
    try:
        lat_f = float(lat)
        lon_f = float(lon)
    except (TypeError, ValueError):
        raise ValueError(f"Invalid coordinates: lat={lat!r}, lon={lon!r}") from None
    if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
        raise ValueError(f"Coordinates must be finite: lat={lat!r}, lon={lon!r}")
    if not -90.0 <= lat_f <= 90.0:
        raise ValueError(f"Latitude out of range [-90, 90]: {lat_f}")
    if not -180.0 <= lon_f <= 180.0:
        raise ValueError(f"Longitude out of range [-180, 180]: {lon_f}")
    return lat_f, lon_f


def _parse_yyyymmdd(value: str, field: str) -> datetime:
    try:
        return datetime.strptime(str(value), "%Y%m%d").replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        raise ValueError(f"{field} must be a valid YYYYMMDD date: {value!r}") from None


def _provenance(
    *,
    data_state: str,
    quality_status: str,
    observation_date_iso: Optional[str],
    retrieved_at: str,
    observation_age_days: Optional[int],
    degraded_reasons: List[str],
    processing_method: str,
) -> Dict[str, Any]:
    """Unified provenance block (mirrors blinkui provenanceTypes.ts)."""
    return {
        "source_name": POWER_SOURCE_NAME,
        "source_product": POWER_SOURCE_PRODUCT,
        "source_url": POWER_SOURCE_URL,
        "data_state": data_state,
        "quality_status": quality_status,
        "observation_time": observation_date_iso,
        "retrieved_at": retrieved_at,
        "observation_age_days": observation_age_days,
        "latency_days": observation_age_days,
        "is_degraded": bool(degraded_reasons),
        "degraded_reasons": list(degraded_reasons),
        "spatial_resolution": POWER_SPATIAL_RESOLUTION,
        "temporal_resolution": POWER_TEMPORAL_RESOLUTION,
        "processing_method": processing_method,
        "limitations": POWER_LIMITATIONS,
    }


def verify_nasa_power_connection(timeout_sec: float = 6.0) -> Dict[str, Any]:
    """
    Probe NASA POWER reachability with one historical daily value.

    This proves only that the endpoint answered; it does not prove live data
    (POWER daily data is delayed) and it never echoes any key value.
    """
    t0 = time.time()
    probe_url = (
        f"{NASA_POWER_API_BASE}?parameters=T2M&community=AG"
        f"&longitude=31.23&latitude=30.04"
        f"&start=20260101&end=20260101&format=JSON"
    )
    api_key = _env("NASA_API_KEY")
    if api_key:
        probe_url += f"&api_key={api_key}"

    req = urllib.request.Request(
        probe_url,
        headers={
            "User-Agent": "BlinkEngine-NASA-SpaceApps/3.5 (Health-Probe)",
            "Accept": "application/json",
        },
    )
    base = {
        "endpoint": NASA_POWER_API_BASE,
        "key_configured": bool(api_key),
        "key_type": "CONFIGURED" if api_key else "NOT_CONFIGURED_NO_KEY",
        "data_state": "DELAYED",
        "note": "Reachability probe only; NASA POWER daily data is delayed, not live.",
        "verified_at": datetime.now(timezone.utc).isoformat(),
    }
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            return {
                **base,
                "reachable": resp.status == 200,
                "status_code": resp.status,
                "latency_ms": int((time.time() - t0) * 1000),
                "error": None,
            }
    except Exception as e:  # noqa: BLE001 - probe reports, never raises
        return {
            **base,
            "reachable": False,
            "status_code": getattr(e, "code", 503),
            "latency_ms": int((time.time() - t0) * 1000),
            "error": str(e),
        }


def fetch_nasa_power_live(
    lat: float,
    lon: float,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    timeout_sec: float = 12.0,
) -> Dict[str, Any]:
    """
    Fetch the most recent valid NASA POWER daily observation in a window.

    The historical function name is kept for caller compatibility; the data
    is delayed daily assimilation, and the result says so:
    - status is "DELAYED_OBSERVATION", or "DEGRADED" when any field had to
      be substituted for a fill/missing/implausible source value.
    - observation_date (YYYYMMDD, kept for existing callers),
      observation_date_iso, retrieved_at and observation_age_days are all
      reported so callers can show the real age of the data.
    - substituted_fields names every replaced field with its reason.

    Raises ValueError for impossible coordinates or invalid/future dates,
    and propagates network/HTTP errors so callers can fall back honestly.
    """
    valid_lat, valid_lon = validate_coordinates(lat, lon)

    now = datetime.now(timezone.utc)
    if end_date is None:
        end_dt = now - timedelta(days=POWER_REQUEST_LAG_DAYS)
        end_date = end_dt.strftime("%Y%m%d")
    else:
        end_dt = _parse_yyyymmdd(end_date, "end_date")
        if end_dt.date() > now.date():
            raise ValueError(f"end_date is in the future: {end_date}")
    if start_date is None:
        start_dt = end_dt - timedelta(days=7)
        start_date = start_dt.strftime("%Y%m%d")
    else:
        start_dt = _parse_yyyymmdd(start_date, "start_date")
    if start_dt > end_dt:
        raise ValueError(f"start_date {start_date} is after end_date {end_date}")

    cache_key = f"{valid_lat:.3f}_{valid_lon:.3f}_{start_date}_{end_date}"
    if cache_key in _POWER_CACHE:
        cached = copy.deepcopy(_POWER_CACHE[cache_key])
        cached["from_cache"] = True
        return cached

    params = "T2M,T2M_MAX,T2M_MIN,RH2M,ALLSKY_SFC_SW_DWN,WS2M,PRECTOTCORR"
    url = (
        f"{NASA_POWER_API_BASE}?parameters={params}&community=AG"
        f"&longitude={valid_lon:.4f}&latitude={valid_lat:.4f}"
        f"&start={start_date}&end={end_date}&format=JSON"
    )
    api_key = _env("NASA_API_KEY")
    if api_key:
        url += f"&api_key={api_key}"

    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "BlinkEngine-NASA-SpaceApps/3.5 (Biophysical Engine)",
            "Accept": "application/json",
        },
    )

    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        if resp.status != 200:
            raise RuntimeError(f"NASA POWER API returned HTTP {resp.status}")
        data = json.loads(resp.read().decode("utf-8"))

    properties = data.get("properties", {}) or {}
    parameters = properties.get("parameter", {}) or {}
    if not parameters or "T2M" not in parameters:
        raise ValueError(
            f"NASA POWER API returned invalid payload structure: {list(data.keys())}"
        )

    def valid_value(series: Any, day: str, lo: float, hi: float) -> Optional[float]:
        """Source value if present, finite, non-fill and plausible; else None."""
        if not isinstance(series, dict) or day not in series:
            return None
        try:
            value = float(series[day])
        except (TypeError, ValueError):
            return None
        if not math.isfinite(value) or value <= -900.0:  # NASA fill value
            return None
        if value < lo or value > hi:
            return None
        return value

    t2m_series = parameters.get("T2M", {})
    valid_dates = [
        d for d in t2m_series if valid_value(t2m_series, d, -60.0, 60.0) is not None
    ]
    if not valid_dates:
        raise ValueError("No valid non-fill observation days in NASA POWER response")

    latest_date = sorted(valid_dates)[-1]
    obs_dt = _parse_yyyymmdd(latest_date, "observation_date")
    observation_date_iso = obs_dt.strftime("%Y-%m-%d")
    retrieved_at = datetime.now(timezone.utc)
    observation_age_days = max(0, (retrieved_at.date() - obs_dt.date()).days)

    substituted: List[Dict[str, Any]] = []

    def field(
        name: str,
        param: str,
        lo: float,
        hi: float,
        substitute: float,
        substitute_method: str,
    ) -> float:
        value = valid_value(parameters.get(param, {}), latest_date, lo, hi)
        if value is not None:
            return value
        substituted.append(
            {
                "field": name,
                "source_parameter": param,
                "reason": "missing, fill (-999), or implausible value in NASA POWER response",
                "substitute_value": substitute,
                "substitute_method": substitute_method,
            }
        )
        return substitute

    t_mean = float(t2m_series[latest_date])
    t_max = field("t_max", "T2M_MAX", -50.0, 65.0, round(t_mean + 5.0, 2),
                  "t_air + 5 C local estimate")
    t_min = field("t_min", "T2M_MIN", -60.0, 55.0, round(t_mean - 5.0, 2),
                  "t_air - 5 C local estimate")
    if t_max < t_mean:
        substituted.append({
            "field": "t_max", "source_parameter": "T2M_MAX",
            "reason": "T2M_MAX below T2M mean (inconsistent)",
            "substitute_value": round(t_mean + 3.0, 2),
            "substitute_method": "t_air + 3 C local estimate",
        })
        t_max = t_mean + 3.0
    if t_min > t_mean:
        substituted.append({
            "field": "t_min", "source_parameter": "T2M_MIN",
            "reason": "T2M_MIN above T2M mean (inconsistent)",
            "substitute_value": round(t_mean - 3.0, 2),
            "substitute_method": "t_air - 3 C local estimate",
        })
        t_min = t_mean - 3.0

    rh = field("rh_pct", "RH2M", 0.0, 100.0, 45.0, "fixed 45% local estimate")
    ws = field("wind_speed_2m", "WS2M", 0.0, 60.0, 2.5, "fixed 2.5 m/s local estimate")
    sw_mj = field("solar_insolation_mj_m2", "ALLSKY_SFC_SW_DWN", 0.0, 45.0, 20.0,
                  "fixed 20 MJ/m2/day local estimate")
    precip = field("precip_mm", "PRECTOTCORR", 0.0, 500.0, 0.0,
                   "assumed 0 mm; real precipitation unknown")

    # POWER returns elevation as geometry.coordinates[2]; some payloads
    # also carry properties.elevation. Accept either, flag neither.
    geometry_coords = (data.get("geometry", {}) or {}).get("coordinates") or []
    elevation_raw = (
        geometry_coords[2]
        if isinstance(geometry_coords, (list, tuple)) and len(geometry_coords) > 2
        else properties.get("elevation")
    )
    try:
        elevation_m = float(elevation_raw)
        if not math.isfinite(elevation_m) or not -500.0 <= elevation_m <= 9000.0:
            raise ValueError
    except (TypeError, ValueError):
        elevation_m = 120.0
        substituted.append({
            "field": "elevation_m", "source_parameter": "properties.elevation",
            "reason": "missing or implausible elevation in NASA POWER response",
            "substitute_value": elevation_m,
            "substitute_method": "fixed 120 m local estimate",
        })

    degraded_reasons = [
        f"{item['field']}: {item['reason']}; substituted via {item['substitute_method']}"
        for item in substituted
    ]
    is_degraded = bool(substituted)
    retrieved_iso = retrieved_at.isoformat()

    result = {
        # Honest state: delayed daily assimilation, degraded if substituted.
        "status": "DEGRADED" if is_degraded else "DELAYED_OBSERVATION",
        "data_state": "DEGRADED" if is_degraded else "DELAYED",
        "quality_status": "provisional" if is_degraded else "modeled_derived",
        "data_source": "NASA_POWER_DAILY_DELAYED",
        "is_degraded": is_degraded,
        "degraded_reasons": degraded_reasons,
        "substituted_fields": substituted,
        "observation_date": latest_date,
        "observation_date_iso": observation_date_iso,
        "observation_age_days": observation_age_days,
        "latency_days": observation_age_days,
        "latitude": valid_lat,
        "longitude": valid_lon,
        "elevation_m": elevation_m,
        "t_air": float(round(t_mean, 2)),
        "t_max": float(round(t_max, 2)),
        "t_min": float(round(t_min, 2)),
        "relative_humidity": float(round(rh / 100.0, 3)),
        "rh_pct": float(round(rh, 1)),
        "wind_speed_2m": float(round(ws, 2)),
        "solar_insolation_mj_m2": float(round(sw_mj, 2)),
        "precip_mm": float(round(precip, 2)),
        "raw_series_days_available": len(valid_dates),
        "retrieved_at": retrieved_iso,
        "from_cache": False,
        "provenance": _provenance(
            data_state="DEGRADED" if is_degraded else "DELAYED",
            quality_status="provisional" if is_degraded else "modeled_derived",
            observation_date_iso=observation_date_iso,
            retrieved_at=retrieved_iso,
            observation_age_days=observation_age_days,
            degraded_reasons=degraded_reasons,
            processing_method=(
                "NASA POWER daily point assimilation values as published; "
                "substituted fields (if any) are listed in substituted_fields."
            ),
        ),
    }

    bounded_cache_set(_POWER_CACHE, cache_key, copy.deepcopy(result),
                      _POWER_CACHE_MAX_ENTRIES)
    return result


def compute_live_biophysical_atmosphere(weather: Dict[str, Any]) -> Dict[str, Any]:
    """
    Derive FAO-56 atmospheric quantities from a weather observation.

    The historical function name is kept for caller compatibility. Outputs
    are modelled/derived from the input observation (whose own provenance
    and degradation state are carried through), never direct measurements.
    """
    def required(name: str) -> float:
        if name not in weather or weather[name] is None:
            raise ValueError(f"weather input missing required field: {name}")
        value = float(weather[name])
        if not math.isfinite(value):
            raise ValueError(f"weather field {name} is not finite: {value!r}")
        return value

    t_mean = required("t_air")
    t_max = required("t_max")
    t_min = required("t_min")
    rh = required("relative_humidity")
    rh_normalized_from_percent = False
    if 1.0 < rh <= 100.0:
        rh = rh / 100.0
        rh_normalized_from_percent = True
    if not 0.0 <= rh <= 1.0:
        raise ValueError(f"relative_humidity out of range [0, 1] (or %): {rh}")
    u2 = required("wind_speed_2m")
    if u2 < 0:
        raise ValueError(f"wind_speed_2m must be >= 0: {u2}")
    rs_mj = required("solar_insolation_mj_m2")
    if rs_mj < 0:
        raise ValueError(f"solar_insolation_mj_m2 must be >= 0: {rs_mj}")
    # No silent place defaults: radiation geometry needs the real latitude
    # and pressure needs elevation. Missing => error, not Cairo-by-default.
    if weather.get("elevation_m") is None or weather.get("latitude") is None:
        raise ValueError("weather input missing required field: elevation_m/latitude")
    elevation_m = float(weather["elevation_m"])
    latitude = weather["latitude"]
    validate_coordinates(latitude, weather.get("longitude", 0.0))

    # Saturation vapor pressure (FAO-56 Eq 11-12), actual vapor pressure
    # (Eq 17), VPD, slope Delta (Eq 13), pressure/gamma (Eq 7-8).
    e_tmax = 0.6108 * math.exp((17.27 * t_max) / (t_max + 237.3))
    e_tmin = 0.6108 * math.exp((17.27 * t_min) / (t_min + 237.3))
    es = (e_tmax + e_tmin) / 2.0
    # ea from mean RH is the FAO-56 fallback when RHmax/RHmin are absent
    # (Eq. 17 variant); it biases VPD when diurnal RH range is large.
    ea = es * rh
    vpd = max(0.0, es - ea)
    delta_slope = (
        4098.0 * (0.6108 * math.exp((17.27 * t_mean) / (t_mean + 237.3)))
    ) / ((t_mean + 237.3) ** 2)
    p_atm = 101.3 * math.pow((293.0 - 0.0065 * elevation_m) / 293.0, 5.26)
    gamma_psy = 0.000665 * p_atm

    # Net radiation (FAO-56 Eq 37-40).
    albedo = 0.23
    r_ns = (1.0 - albedo) * rs_mj
    sigma_sb = 4.903e-9
    t_max_k4 = (t_max + 273.16) ** 4
    t_min_k4 = (t_min + 273.16) ** 4
    lat_rad = math.radians(float(latitude))

    obs_raw = str(weather.get("observation_date_iso") or weather.get("observation_date") or "")
    obs_dt: Optional[datetime] = None
    for fmt in ("%Y-%m-%d", "%Y%m%d"):
        try:
            obs_dt = datetime.strptime(obs_raw, fmt).replace(tzinfo=timezone.utc)
            break
        except ValueError:
            continue
    observation_date_assumed = obs_dt is None
    if obs_dt is None:
        obs_dt = datetime.now(timezone.utc)
    doy = obs_dt.timetuple().tm_yday

    dr = 1.0 + 0.033 * math.cos(2.0 * math.pi * doy / 365.0)
    delta_dec = 0.409 * math.sin((2.0 * math.pi * doy / 365.0) - 1.39)
    omega_s = math.acos(
        max(-1.0, min(1.0, -math.tan(lat_rad) * math.tan(delta_dec)))
    )
    ra_mj = (24.0 * 60.0 / math.pi) * 0.0820 * dr * (
        omega_s * math.sin(lat_rad) * math.sin(delta_dec)
        + math.cos(lat_rad) * math.cos(delta_dec) * math.sin(omega_s)
    )
    r_so = (0.75 + 2e-5 * elevation_m) * ra_mj
    f_cloud = min(1.0, rs_mj / r_so) if r_so > 0 else 0.0  # FAO-56: Rs/Rso <= 1
    r_nl = sigma_sb * ((t_max_k4 + t_min_k4) / 2.0) * (
        0.34 - 0.14 * math.sqrt(max(0.0, ea))
    ) * (1.35 * f_cloud - 0.35)
    r_nl = max(0.0, r_nl)
    r_n_mj = r_ns - r_nl  # no invented 1 MJ floor; winter Rn can be small
    r_net_wm2 = (r_n_mj * 1e6) / 86400.0

    # Reference evapotranspiration ET0 (FAO-56 Penman-Monteith Eq 6).
    num_rad = 0.408 * delta_slope * r_n_mj
    num_aero = gamma_psy * (900.0 / (t_mean + 273.16)) * u2 * (es - ea)
    den = delta_slope + gamma_psy * (1.0 + 0.34 * u2)
    et0_mm_day = max(0.0, (num_rad + num_aero) / den)  # no invented 0.2 floor

    input_degraded = bool(weather.get("is_degraded"))
    degraded_reasons = list(weather.get("degraded_reasons") or [])
    if observation_date_assumed:
        degraded_reasons.append(
            "observation_date missing; day-of-year taken from retrieval date"
        )
    if rh_normalized_from_percent:
        degraded_reasons.append("relative_humidity supplied as percent; normalized to fraction")
    is_degraded = input_degraded or observation_date_assumed or rh_normalized_from_percent

    return {
        "es_kpa": float(round(es, 3)),
        "ea_kpa": float(round(ea, 3)),
        "vpd_kpa": float(round(vpd, 3)),
        "delta_kpa_c": float(round(delta_slope, 4)),
        "gamma_kpa_c": float(round(gamma_psy, 4)),
        "r_net_mj_m2_day": float(round(r_n_mj, 2)),
        "r_net_wm2": float(round(r_net_wm2, 1)),
        "et0_mm_day": float(round(et0_mm_day, 2)),
        "data_state": "DEGRADED" if is_degraded else "ESTIMATED",
        "quality_status": "provisional" if is_degraded else "modeled_derived",
        "is_degraded": is_degraded,
        "degraded_reasons": degraded_reasons,
        "derived_from": {
            "source_name": (weather.get("provenance") or {}).get("source_name")
            or weather.get("data_source"),
            "observation_date": weather.get("observation_date_iso")
            or weather.get("observation_date"),
            "observation_age_days": weather.get("observation_age_days"),
            "input_is_degraded": input_degraded,
        },
        "limitations": (
            "FAO-56 derived quantities computed from the input observation; "
            "accuracy is bounded by that observation's provenance and age."
        ),
    }


def verify_earthdata_token(timeout_sec: float = 8.0) -> Dict[str, Any]:
    """
    Report Earthdata configuration state without overstating what was checked.

    A CMR granule *metadata* search does not download or parse any satellite
    data, and CMR search can answer without proving the bearer token is valid
    for data download. So this returns an honest status:
    - no token  -> status "not_configured"
    - token set -> metadata search attempted; ingestion_verified stays False
      and token_valid stays None (unverified) until a real granule download
      and parse succeeds (see satellite_ingestion.py).
    The token value is never returned or logged.
    """
    token = _env("EARTHDATA_BEARER_TOKEN")
    if not token:
        return {
            "status": "not_configured",
            "authenticated": False,
            "status_code": 401,
            "token_present": False,
            "token_valid": None,
            "ingestion_verified": False,
            "check_scope": "none; EARTHDATA_BEARER_TOKEN is not configured",
            "message": (
                "EARTHDATA_BEARER_TOKEN environment variable is not configured; "
                "no SMAP/ECOSTRESS/HLS ingestion is available."
            ),
        }

    req = urllib.request.Request(
        f"{CMR_GRANULES_URL}?short_name=SPL4SMAU&page_size=1",
        headers={
            "Authorization": f"Bearer {token}",
            "User-Agent": "BlinkEngine-NASA-SpaceApps/3.5 (Earthdata Client)",
            "Accept": "application/json",
        },
    )
    base = {
        "token_present": True,
        "token_valid": None,
        "authenticated": False,
        "ingestion_verified": False,
        "provider": "NASA Earthdata Cloud (CMR)",
        "collection": "SMAP L4 Global 9km Surface/Root-Zone Soil Moisture (SPL4SMAU)",
        "check_scope": (
            "CMR granule metadata search only; no granule was downloaded or "
            "parsed and token validity for data download is unverified."
        ),
    }
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            body = json.loads(resp.read().decode("utf-8"))
            entries = (body.get("feed", {}) or {}).get("entry", []) or []
            return {
                **base,
                "status": "metadata_search_reachable_unverified",
                "status_code": resp.status,
                "metadata_search_reachable": resp.status == 200,
                "sample_granule_id": entries[0].get("id") if entries else None,
            }
    except urllib.error.HTTPError as he:
        return {
            **base,
            "status": "metadata_search_failed",
            "status_code": he.code,
            "metadata_search_reachable": False,
            "error": str(he),
        }
    except Exception as e:  # noqa: BLE001
        return {
            **base,
            "status": "metadata_search_failed",
            "metadata_search_reachable": False,
            "error": str(e),
        }
