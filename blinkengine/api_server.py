# ==============================================================================
# BlinkFarms — Python engine API (FastAPI)
#
# Honesty contract:
# - No invented measurements: soil moisture and canopy temperature are
#   null/unavailable unless supplied/fetched. NDVI comes from a real
#   satellite scene (polygon sample mean or labelled point pixel, scene
#   date/coverage declared) or the caller; ESI is a PT-JPL estimate from
#   that NDVI, unavailable when NDVI is missing/stale/extreme or at night.
# - Provenance always states the real source. There is NO SMAP/ECOSTRESS/HLS
#   ingestion in this service; satellite fields say so explicitly.
# - No guaranteed shock alert, no fabricated 45-day history, no fixed
#   last-updated timestamps, no hardpan diagnosis from invented deltas.
# - Telemetry never writes to field memory.
# Security:
# - Anonymous access is OFF by default. Set ENGINE_API_KEY and send it as
#   X-API-Key; or explicitly set ALLOW_ANONYMOUS=true for local development.
# - All POST endpoints and audit/field-memory reads require authorization.
# - field_id/run_id are sanitized against path traversal.
# - Simple in-memory per-IP rate limit (RATE_LIMIT_PER_MINUTE, default 120).
# ==============================================================================

import asyncio
import hmac
import json
import math
import os
import re
import sys
import time
from collections import defaultdict, deque
from datetime import datetime, timezone
from typing import List, Dict, Any, Optional

from fastapi import FastAPI, HTTPException, Header, Depends, Query, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from models import (
    calc_ndvi, calc_savi, calc_fc, calc_actual_eta, calc_esi,
    check_flash_drought_alert, calc_canopy_fever_anomaly,
    calc_prescriptive_irrigation, calc_closed_loop_soil_error,
    calc_pt_jpl_constraints, calc_pt_jpl_fluxes,
    FLASH_DROUGHT_DELTA_ESI_THRESHOLD, CANOPY_FEVER_ALERT_C, ESI_SEVERE_STRESS,
    UNSTRESSED_CANOPY_AIR_DELTA_C,
    calc_field_intelligence_score, calc_smart_irrigation_optimizer,
    calc_crop_decision_rationale,
)
from historical_validation import (
    run_ameriflux_us_ne1_benchmark,
    run_synthetic_stress_benchmark,
    run_regional_arid_benchmarks,
)
from nasa_client import (
    fetch_nasa_power_live,
    compute_live_biophysical_atmosphere,
    verify_earthdata_token,
    verify_nasa_power_connection,
)
from crop_rotation_engine import run_rotation_simulation
from master_crop_database import CATEGORIES, get_crop, filter_crops, strip_catalog_money
from field_memory_store import GLOBAL_FIELD_MEMORY_STORE
from audit_logger import sanitize_id, resolve_run_dir
from live_data import (SOURCE_REGISTRY, fetch_live_bundle, fetch_source,
                       fetch_stac_scene, validate_polygon as _validate_field_polygon)
from ndvi_series import fetch_ndvi_series
from live_inputs import collect_live_inputs
from live_engine import compute_live_recommendations
from agronomy import (
    MEASURED_IRRIGATION_MAX_MM, MEASURED_THETA_MAX,
    assess_soil_water, effective_root_depth_m, validate_field_measurement,
)

app = FastAPI(
    title="BlinkEngine API",
    version="3.6.0-honest",
    description="Engine API. Live data: Open-Meteo forecast, NASA POWER daily "
                "(delayed), SoilGrids, Sentinel-2/Landsat scenes + COG point NDVI, "
                "MODIS NDVI — each with provenance/degraded state. SMAP/ECOSTRESS/"
                "HLS need an Earthdata token and report not_configured without one.",
)

ALLOWED_ORIGINS = [
    orig.strip()
    for orig in os.environ.get(
        "ALLOWED_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000,http://localhost:3001,http://127.0.0.1:3001,https://blinkfarms.vercel.app",
    ).split(",")
    if orig.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    # Never combine wildcard origins with credentials.
    allow_credentials="*" not in ALLOWED_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "X-API-Key"],
)

# --- Authorization: anonymous OFF by default ---------------------------------
ENGINE_API_KEY = os.environ.get("ENGINE_API_KEY", "")
ALLOW_ANONYMOUS = os.environ.get("ALLOW_ANONYMOUS", "false").lower() in ("true", "1", "yes")


def verify_api_authorization(x_api_key: Optional[str] = Header(None)):
    if ALLOW_ANONYMOUS:
        return True
    if not ENGINE_API_KEY:
        raise HTTPException(
            status_code=503,
            detail="Engine locked: set ENGINE_API_KEY (and send X-API-Key) or explicitly ALLOW_ANONYMOUS=true for local development.",
        )
    if not x_api_key or not hmac.compare_digest(x_api_key, ENGINE_API_KEY):
        raise HTTPException(status_code=401, detail="Unauthorized: missing or invalid X-API-Key header.")
    return True


# --- Simple in-memory rate limit ---------------------------------------------
# Per-process only: N engine instances enforce N x the nominal limit and a
# restart resets every bucket (docs/ARCHITECTURE.md). Bounded key count:
# empty/expired buckets are pruned, then oldest-inserted — never clear()-all.
RATE_LIMIT_PER_MINUTE = int(os.environ.get("RATE_LIMIT_PER_MINUTE", "120"))
_RATE_BUCKETS_MAX_KEYS = 5000
_rate_buckets: Dict[str, deque] = defaultdict(deque)


@app.middleware("http")
async def rate_limit_middleware(request: Request, call_next):
    if RATE_LIMIT_PER_MINUTE > 0:
        client = request.client.host if request.client else "unknown"
        key = f"{client}:{request.url.path}"
        now = time.monotonic()
        if key not in _rate_buckets and len(_rate_buckets) >= _RATE_BUCKETS_MAX_KEYS:
            for stale in [k for k, b in _rate_buckets.items()
                          if not b or b[-1] <= now - 60.0]:
                del _rate_buckets[stale]
            while len(_rate_buckets) >= _RATE_BUCKETS_MAX_KEYS:
                oldest = next(iter(_rate_buckets), None)
                if oldest is None:
                    break
                del _rate_buckets[oldest]
        bucket = _rate_buckets[key]
        while bucket and bucket[0] <= now - 60.0:
            bucket.popleft()
        if len(bucket) >= RATE_LIMIT_PER_MINUTE:
            return JSONResponse(status_code=429, content={
                "success": False, "error": "rate_limited",
                "detail": "Rate limit exceeded; retry later."})
        bucket.append(now)
    return await call_next(request)


# --- Unified error taxonomy (r9 boundaries + tools; docs/ARCHITECTURE.md) ---
# Every engine error body is a superset both contracts agreed on:
# {success: false, status: "unavailable", error: <stable snake_case code>,
#  message: <human-readable>, detail: <legacy shape: message string, or the
#  validation field list>, errorDetail: {code, message, retryable, details?}}.
# Validation detail entries never echo caller input values.
_ERROR_CODES = {
    400: "invalid_input", 401: "unauthorized", 403: "forbidden",
    404: "not_found", 409: "conflict", 413: "payload_too_large",
    422: "validation_failed", 429: "rate_limited",
    502: "upstream_unavailable", 503: "service_unavailable",
    504: "engine_timeout",
}


def _error_response(status: int, message: str, details=None, detail=None) -> JSONResponse:
    code = _ERROR_CODES.get(status, "engine_error")
    error_detail = {
        "code": code,
        "message": str(message)[:500],
        "retryable": status in (429, 502, 503, 504),
    }
    if details:
        error_detail["details"] = details[:12]
    return JSONResponse(status_code=status, content={
        "success": False, "status": "unavailable", "error": code,
        "message": error_detail["message"],
        "detail": detail if detail is not None else error_detail["message"],
        "errorDetail": error_detail,
    })


@app.exception_handler(StarletteHTTPException)
async def _http_exception_handler(request: Request, exc: StarletteHTTPException):
    return _error_response(exc.status_code, exc.detail)


@app.exception_handler(RequestValidationError)
async def _validation_exception_handler(request: Request, exc: RequestValidationError):
    fields = [
        {"loc": list(e.get("loc", [])), "msg": e.get("msg", ""), "type": e.get("type", "")}
        for e in exc.errors()
    ]
    names = ", ".join(".".join(str(part) for part in f["loc"]) for f in fields)
    return _error_response(
        422,
        f"Request validation failed ({names}); nothing was executed.",
        details=[f"{'.'.join(str(part) for part in f['loc'])}: {f['msg']}" for f in fields],
        detail=fields,
    )


@app.exception_handler(Exception)
async def _unhandled_exception_handler(request: Request, exc: Exception):
    # Never leak internals (paths, SQL, upstream bodies) to callers.
    return _error_response(500, "Internal engine error.")


MAX_BODY_BYTES = int(os.environ.get("ENGINE_MAX_BODY_BYTES", str(256 * 1024)))
REQUEST_TIMEOUT_SEC = float(os.environ.get("ENGINE_REQUEST_TIMEOUT_SEC", "40"))


@app.middleware("http")
async def body_cap_and_timeout_middleware(request: Request, call_next):
    declared = request.headers.get("content-length")
    if declared is not None:
        try:
            if int(declared) > MAX_BODY_BYTES:
                return _error_response(413, f"Request body exceeds {MAX_BODY_BYTES} bytes.")
        except ValueError:
            return _error_response(400, "Invalid Content-Length header.")
    try:
        return await asyncio.wait_for(call_next(request), timeout=REQUEST_TIMEOUT_SEC)
    except asyncio.TimeoutError:
        return _error_response(
            504, f"Engine request timed out after {REQUEST_TIMEOUT_SEC:g}s; "
                 "no result was substituted.")


class StrictModel(BaseModel):
    """Unknown fields are rejected, never silently ignored (weak-model /
    invented-field safety). NaN/Infinity are not valid measurements."""
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


_ID_PATTERN = r"^[A-Za-z0-9_-]{1,64}$"
_LANG_PATTERN = r"^(ar|en)$"


def _validate_polygon(value, kind="polygon"):
    if value is None:
        return value
    if len(value) > 500:
        raise ValueError(f"{kind} exceeds 500 points")
    for point in value:
        if len(point) != 2:
            raise ValueError(f"{kind} points must be [lat, lon] pairs")
        lat, lon = point
        if not (math.isfinite(lat) and math.isfinite(lon)
                and -90.0 <= lat <= 90.0 and -180.0 <= lon <= 180.0):
            raise ValueError(f"{kind} point out of range: {point!r}")
    return value


def _clean_id(value: Optional[str], kind: str = "field_id") -> Optional[str]:
    if value is None:
        return None
    try:
        return sanitize_id(value, kind)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


# Declared texture-class assumptions (NOT field measurements). Used only for
# theta_fc/theta_wp/EC/Ksat when the caller does not supply them, and always
# echoed in provenance.assumptions.
# Midpoints of FAO-56 Table 19 texture ranges (clay FC 0.32-0.40/WP
# 0.20-0.24; loam FC 0.20-0.30/WP 0.07-0.17; sand FC 0.07-0.17/WP
# 0.02-0.07). Declared assumptions, echoed in provenance, not lab values.
SOIL_TEXTURE_ASSUMPTIONS = {
    "clay": {"theta_fc": 0.36, "theta_wp": 0.22, "ksat_cm_hr": 1.2, "eta_irr": 0.75, "ec_e_dsm": 1.8},
    "loam": {"theta_fc": 0.27, "theta_wp": 0.13, "ksat_cm_hr": 2.5, "eta_irr": 0.82, "ec_e_dsm": 2.2},
    "sand": {"theta_fc": 0.12, "theta_wp": 0.05, "ksat_cm_hr": 5.0, "eta_irr": 0.88, "ec_e_dsm": 3.2},
}
# Root depth comes from the crop catalog (root_depth_m, unverified
# estimate) for every catalog crop; this legacy map only covers names
# with no catalog entry. Effective depth grows with days after planting
# when a planting date is supplied (agronomy.effective_root_depth_m).
ROOT_DEPTH_ASSUMPTIONS_M = {"clover": 0.9, "berseem": 0.9}


def _catalog_root_depth(crop_id, days_after_planting=None):
    """(z_r_m, source) from catalog, legacy map, or (None, None)."""
    crop = get_crop(crop_id) if crop_id else None
    if crop is not None:
        info = effective_root_depth_m(crop, days_after_planting)
        return info["z_r_m"], f"{info['source']}:{crop['id']} (uncalibrated)"
    name = (crop_id or "").lower()
    for key, val in ROOT_DEPTH_ASSUMPTIONS_M.items():
        if key in name:
            return val, f"typical_root_depth_assumption:{key} (uncalibrated)"
    return None, None
# Uncalibrated spray heuristics (declared; no hourly forecast exists here).
SPRAY_MAX_WIND_MS = 4.2
SPRAY_MAX_TEMP_C = 34.0


class TelemetryRequest(StrictModel):
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    crop_id: Optional[str] = Field(None, pattern=_ID_PATTERN)
    soil_type: Optional[str] = Field(None, pattern=_ID_PATTERN)
    field_id: Optional[str] = Field(None, max_length=256)
    field_name_ar: Optional[str] = Field(None, max_length=120)
    field_name_en: Optional[str] = Field(None, max_length=120)
    area_feddan: Optional[float] = Field(None, gt=0, le=1_000_000)
    area_ha: Optional[float] = Field(None, gt=0, le=1_000_000)
    lang: Optional[str] = Field("ar", pattern=_LANG_PATTERN)
    # Weather overrides (caller-supplied). Missing pieces are fetched from
    # NASA POWER daily; if that fails they stay null (no synthetic weather).
    t_air: Optional[float] = Field(None, ge=-60.0, le=70.0)
    t_max: Optional[float] = Field(None, ge=-60.0, le=70.0)
    t_min: Optional[float] = Field(None, ge=-60.0, le=70.0)
    rh: Optional[float] = Field(None, ge=0.0, le=100.0)  # fraction 0-1 or percent
    r_net: Optional[float] = Field(None, ge=-500.0, le=1500.0)
    pet: Optional[float] = Field(None, gt=0, le=30.0)
    u_wind: Optional[float] = Field(None, ge=0, le=60.0)
    precip_mm: Optional[float] = Field(None, ge=0, le=1000.0)
    # Measured/supplied biophysical inputs. Absent => null/unavailable.
    ndvi: Optional[float] = Field(None, ge=-1.0, le=1.0)
    savi: Optional[float] = Field(None, ge=-1.0, le=1.0)
    rho_nir: Optional[float] = Field(None, ge=0.0, le=1.0)
    rho_red: Optional[float] = Field(None, ge=0.0, le=1.0)
    canopy_temp_c: Optional[float] = Field(None, ge=-60.0, le=80.0)
    theta_root_30m: Optional[float] = Field(None, ge=0.0, le=1.0)
    theta_fc: Optional[float] = Field(None, ge=0.0, le=1.0)
    theta_wp: Optional[float] = Field(None, ge=0.0, le=1.0)
    z_r: Optional[float] = Field(None, gt=0, le=3.0)
    t_opt: Optional[float] = Field(None, ge=-10.0, le=60.0)
    irrigation_efficiency: Optional[float] = Field(None, gt=0, le=1.0)
    ec_e_dsm: Optional[float] = Field(None, ge=0, le=30.0)
    # Alert inputs: prior ESI must be a real earlier observation/estimate.
    esi_prior_7d: Optional[float] = Field(None, ge=0.0, le=1.0)
    gdd_accum: Optional[float] = Field(None, ge=0, le=10000.0)
    gdd_maturity: Optional[float] = Field(None, gt=0, le=10000.0)
    # Soil-diagnostic inputs: observed post-irrigation delta-ESI.
    delta_esi_observed: Optional[float] = Field(None, ge=-1.0, le=1.0)
    delta_esi_predicted: Optional[float] = Field(None, gt=0, le=1.0)
    dissipation_rate_cm_hr: Optional[float] = Field(None, ge=0, le=100.0)
    ksat_cm_hr: Optional[float] = Field(None, gt=0, le=100.0)
    # Deprecated: previously manufactured a guaranteed shock alert. Now a
    # no-op that is reported back; it changes no numbers.
    simulate_shock: bool = False


class SimulationRequest(StrictModel):
    # Coordinates are required: the old Tanta-area defaults silently ran the
    # rotation for a place the caller never named.
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    priorities: Dict[str, float] = Field(
        default={
            "profitWeight": 0.25, "waterWeight": 0.35,
            "soilHealthWeight": 0.25, "climateRiskWeight": 0.15,
        }, max_length=8)
    field_memory: Optional[Dict[str, Any]] = None
    what_if_water_cut_percent: float = Field(0.0, ge=0.0, le=100.0)
    what_if_heatwave_c: float = Field(0.0, ge=-5.0, le=15.0)
    area_feddan: Optional[float] = Field(None, gt=0, le=1_000_000)
    polygon_boundary: Optional[List[List[float]]] = Field(None, max_length=500)
    sub_parcels: Optional[List[Dict[str, Any]]] = Field(None, max_length=64)
    lang: Optional[str] = Field("ar", pattern=_LANG_PATTERN)
    allowed_categories: Optional[List[str]] = Field(None, max_length=32)

    @field_validator("priorities")
    @classmethod
    def _priorities_bounded(cls, value):
        for key, weight in value.items():
            if not re.match(r"^[A-Za-z]{1,40}$", key):
                raise ValueError(f"invalid priority key: {key!r}")
            if not math.isfinite(weight) or not (0.0 <= weight <= 1.0):
                raise ValueError(f"priority {key} must be within [0, 1]")
        return value

    @field_validator("field_memory")
    @classmethod
    def _field_memory_bounded(cls, value):
        if value is not None and len(value) > 64:
            raise ValueError("field_memory exceeds 64 keys")
        return value

    @field_validator("polygon_boundary")
    @classmethod
    def _polygon_valid(cls, value):
        return _validate_polygon(value, "polygon_boundary")

    @field_validator("allowed_categories")
    @classmethod
    def _categories_bounded(cls, value):
        if value is not None:
            for item in value:
                if not re.match(_ID_PATTERN, item):
                    raise ValueError(f"invalid category: {item!r}")
        return value


@app.get("/api/v1/health")
def health_check():
    return {
        "status": "healthy",
        "engine": "BlinkEngine",
        "version": "3.6.0-honest",
        "data_sources": {
            "connected": [
                "Open-Meteo forecast (model, keyless)",
                "NASA POWER daily agroclimatology (gridded, delayed; not real-time, not a field sensor)",
                "SoilGrids v2.0 soil properties (static 250 m modelled map, keyless)",
                "Sentinel-2 L2A / Landsat C2 L2 scenes + COG point NDVI via Earth Search STAC (keyless)",
                "MODIS MOD13Q1 NDVI via ORNL DAAC subset (keyless, weeks of lag)",
            ],
            "not_ingested": ["SMAP", "ECOSTRESS", "HLS (Earthdata token required; metadata search only when configured)", "Sentinel-1 SAR", "GPM IMERG", "SRTM"],
            "live_data_endpoint": "/api/v1/live-data?lat=<lat>&lon=<lon>",
        },
        "anonymous_access": ALLOW_ANONYMOUS,
        "server_time_utc": datetime.now(timezone.utc).isoformat(),
    }


@app.get("/api/v1/auth/verify", dependencies=[Depends(verify_api_authorization)])
def verify_credentials():
    """Network probes. Earthdata check is metadata-only; it does not ingest data."""
    power_probe = verify_nasa_power_connection(timeout_sec=5.0)
    ed_status = verify_earthdata_token(timeout_sec=5.0)
    return {
        "success": power_probe.get("reachable", False),
        "nasa_power_api": power_probe,
        "nasa_earthdata_cloud": ed_status,
        "earthdata_note": "metadata/token probe only; no SMAP/ECOSTRESS data is ingested by this service",
        "checked_at_utc": datetime.now(timezone.utc).isoformat(),
    }


@app.post("/api/v1/telemetry", dependencies=[Depends(verify_api_authorization)])
def compute_telemetry(req: TelemetryRequest):
    """
    Honest telemetry: computes only what the supplied inputs support.
    Missing NDVI/soil-moisture/canopy inputs => null + unavailable reasons.
    Weather comes from caller overrides or NASA POWER daily; on fetch
    failure weather stays null (no synthetic fallback weather).
    Never writes to field memory.
    """
    field_id = _clean_id(req.field_id) if req.field_id else None
    assumptions: List[Dict[str, Any]] = []
    unavailable: List[Dict[str, str]] = []

    # --- soil texture assumptions (declared, not measured) ---
    soil = (req.soil_type or "").lower()
    texture_key = "clay" if ("clay" in soil or "alluvial" in soil) else (
        "loam" if ("loam" in soil or "reclaimed" in soil) else (
            "sand" if ("sand" in soil or "desert" in soil) else None))
    texture = SOIL_TEXTURE_ASSUMPTIONS.get(texture_key) if texture_key else None
    theta_fc = req.theta_fc if req.theta_fc is not None else (texture["theta_fc"] if texture else None)
    theta_wp = req.theta_wp if req.theta_wp is not None else (texture["theta_wp"] if texture else None)
    if req.theta_fc is None and texture:
        assumptions.append({"name": "theta_fc", "value": theta_fc, "source": f"texture_class_assumption:{texture_key}", "calibrated": False})
    if req.theta_wp is None and texture:
        assumptions.append({"name": "theta_wp", "value": theta_wp, "source": f"texture_class_assumption:{texture_key}", "calibrated": False})
    if theta_fc is None or theta_wp is None:
        unavailable.append({"item": "theta_fc/theta_wp", "reason": "not supplied and soil_type does not match a declared texture class"})

    z_r = req.z_r
    if z_r is None:
        z_r, z_src = _catalog_root_depth(req.crop_id)
        if z_r is not None:
            assumptions.append({"name": "z_r_m", "value": z_r, "source": z_src, "calibrated": False})
    if z_r is None:
        unavailable.append({"item": "z_r", "reason": "root depth not supplied and crop has no declared typical value"})

    area_ha = req.area_ha if req.area_ha is not None else (
        req.area_feddan * 0.420083 if req.area_feddan is not None else None)
    area_feddan = req.area_feddan if req.area_feddan is not None else (
        round(req.area_ha / 0.420083, 1) if req.area_ha is not None else None)

    # --- weather: overrides first, NASA POWER daily for the rest ---
    t_air, t_max, t_min = req.t_air, req.t_max, req.t_min
    rh = None
    if req.rh is not None:
        rh = req.rh if req.rh <= 1.0 else req.rh / 100.0
    u_wind, r_net, pet, precip = req.u_wind, req.r_net, req.pet, req.precip_mm
    obs_date = None
    weather_source = "client_supplied"
    weather_warning = None

    if t_air is None or pet is None or r_net is None:
        try:
            live_obs = fetch_nasa_power_live(req.lat, req.lon)
            atmo = compute_live_biophysical_atmosphere(live_obs)
            obs_date = live_obs.get("observation_date")
            if t_air is None:
                t_air = live_obs.get("t_air")
            if t_max is None:
                t_max = live_obs.get("t_max")
            if t_min is None:
                t_min = live_obs.get("t_min")
            if rh is None and live_obs.get("rh_pct") is not None:
                rh = live_obs["rh_pct"] / 100.0
            if u_wind is None:
                u_wind = live_obs.get("wind_speed_2m")
            if r_net is None:
                r_net = atmo.get("r_net_wm2")
            if pet is None:
                pet = atmo.get("et0_mm_day")
            if precip is None:
                precip = live_obs.get("precip_mm")
            weather_source = "nasa_power_daily"
        except Exception as e:
            weather_source = "unavailable"
            weather_warning = f"NASA POWER fetch failed ({e}); weather values not invented."
            unavailable.append({"item": "weather", "reason": weather_warning})

    # --- vegetation indices: supplied only ---
    ndvi, savi = req.ndvi, req.savi
    if ndvi is None and req.rho_nir is not None and req.rho_red is not None:
        ndvi = calc_ndvi(req.rho_nir, req.rho_red)
    if savi is None and req.rho_nir is not None and req.rho_red is not None:
        savi = calc_savi(req.rho_nir, req.rho_red)
    fc = calc_fc(ndvi=ndvi, savi=savi) if ndvi is not None else None
    if ndvi is None:
        unavailable.append({"item": "ndvi/savi/fc", "reason": "no NDVI or NIR/Red reflectances supplied; no HLS/Sentinel ingestion connected"})

    # --- soil moisture: supplied only ---
    theta_root = req.theta_root_30m
    if theta_root is None:
        unavailable.append({"item": "theta_root", "reason": "soil moisture not supplied; no SMAP ingestion and no moisture invented from precipitation"})

    # --- PT-JPL ETa / ESI: only with all required inputs ---
    eta = esi = None
    t_opt = req.t_opt if req.t_opt is not None else 26.0
    if req.t_opt is None:
        assumptions.append({"name": "t_opt_c", "value": t_opt, "source": "declared_assumption", "calibrated": False})
    missing_for_esi = [n for n, v in [("ndvi", ndvi), ("theta_root", theta_root),
                                      ("t_air", t_air), ("rh", rh), ("r_net", r_net), ("pet", pet),
                                      ("theta_fc", theta_fc), ("theta_wp", theta_wp)] if v is None]
    if not missing_for_esi:
        assumptions.append({"name": "f_apar_equals_ndvi", "value": True,
                            "source": "declared_approximation", "calibrated": False})
        constraints = calc_pt_jpl_constraints(
            t_air=t_air, rh=rh, f_apar=ndvi, f_ipar=min(1.0, ndvi * 1.05) if ndvi > 0 else ndvi,
            t_opt=t_opt, theta_root=theta_root, theta_fc=theta_fc, theta_wp=theta_wp,
        ) if ndvi > 0 else None
        if constraints is not None:
            fluxes = calc_pt_jpl_fluxes(r_net=r_net, fc=fc, constraints=constraints)
            _, eta = calc_actual_eta(fluxes["le_c"], le_soil=fluxes["le_s"])
            esi = calc_esi(eta, pet)
        else:
            unavailable.append({"item": "eta/esi", "reason": "NDVI <= 0; PT-JPL vegetation constraints not applicable"})
    else:
        unavailable.append({"item": "eta/esi", "reason": f"missing inputs: {', '.join(missing_for_esi)}"})

    # --- alert: only from a real prior ESI + GDD inputs; never guaranteed ---
    is_alert = None
    delta_7d = None
    alert_status = "unavailable"
    if esi is not None and req.esi_prior_7d is not None and req.gdd_accum is not None and req.gdd_maturity is not None:
        is_alert, delta_7d = check_flash_drought_alert(
            esi, req.esi_prior_7d, gdd_accum=req.gdd_accum, gdd_maturity=req.gdd_maturity)
        alert_status = "alert_threshold_crossed" if is_alert else "below_alert_threshold"
    else:
        unavailable.append({"item": "flash_drought_alert",
                            "reason": "requires current ESI, a real prior ESI from 7 days ago, and GDD inputs; none invented"})

    # --- canopy: supplied only ---
    canopy_temp_c = req.canopy_temp_c
    canopy_fever_c = None
    if canopy_temp_c is not None and t_air is not None:
        canopy_fever_c = calc_canopy_fever_anomaly(canopy_temp_c, t_air)
        assumptions.append({"name": "unstressed_canopy_air_delta_c", "value": UNSTRESSED_CANOPY_AIR_DELTA_C,
                            "source": "declared_assumption", "calibrated": False})
    elif canopy_temp_c is None:
        unavailable.append({"item": "canopy_temp", "reason": "not supplied; no ECOSTRESS ingestion and canopy temperature is not derived from ESI"})

    # --- irrigation: net depth from supplied moisture; gross needs efficiency ---
    depth_net_mm = depth_gross_mm = vol_m3_ha = None
    irr_assess = None
    if theta_root is not None and theta_fc is not None and theta_wp is not None and z_r is not None:
        # Bounded by RAW/TAW; severe moisture-vs-limits conflict issues no
        # depth (urgency/decision only), never an unbounded refill number.
        _crop = get_crop(req.crop_id) if req.crop_id else None
        irr_assess = assess_soil_water(
            theta_root, theta_fc, theta_wp, z_r,
            p_table=_crop["depletion_p"] if _crop else None,
            efficiency=req.irrigation_efficiency)
        depth_net_mm = irr_assess["recommended_net_mm"]
        depth_gross_mm = irr_assess["recommended_gross_mm"]
        shown = depth_gross_mm if depth_gross_mm is not None else depth_net_mm
        vol_m3_ha = shown * 10.0 if shown is not None else None
        if depth_net_mm is None:
            unavailable.append({"item": "irrigation_prescription",
                                "reason": "; ".join(irr_assess["conflict_reasons"])})
        elif req.irrigation_efficiency is None:
            unavailable.append({"item": "gross_irrigation_depth",
                                "reason": "application efficiency not supplied; net depth only (excludes leaching/forecast)"})
    else:
        unavailable.append({"item": "irrigation_prescription",
                            "reason": "requires supplied theta_root, theta_fc, theta_wp and root depth"})

    # --- soil diagnostic: only from observed delta-ESI ---
    if req.delta_esi_observed is not None:
        ec = req.ec_e_dsm if req.ec_e_dsm is not None else (texture["ec_e_dsm"] if texture else 1.8)
        if req.ec_e_dsm is None:
            assumptions.append({"name": "ec_e_dsm", "value": ec, "source": "declared_assumption", "calibrated": False})
        soil_diag = calc_closed_loop_soil_error(
            delta_esi_observed=req.delta_esi_observed,
            delta_esi_predicted=req.delta_esi_predicted if req.delta_esi_predicted is not None else 0.25,
            dissipation_rate_cm_hr=req.dissipation_rate_cm_hr,
            normal_ksat_cm_hr=req.ksat_cm_hr if req.ksat_cm_hr is not None else (texture["ksat_cm_hr"] if texture else 2.5),
            ec_e_dsm=ec,
            root_zone_depth_cm=(z_r * 100.0) if z_r else 120.0,
        )
    else:
        soil_diag = calc_closed_loop_soil_error()  # unavailable form

    # --- spray: instantaneous heuristic only, no invented future slot ---
    spray_safe = None
    if u_wind is not None and t_air is not None:
        spray_safe = bool(u_wind <= SPRAY_MAX_WIND_MS and t_air <= SPRAY_MAX_TEMP_C)
        assumptions.append({"name": "spray_thresholds", "value": {"max_wind_ms": SPRAY_MAX_WIND_MS, "max_temp_c": SPRAY_MAX_TEMP_C},
                            "source": "uncalibrated_heuristic", "calibrated": False})

    root_moisture_mm = round(theta_root * z_r * 1000.0, 1) if (theta_root is not None and z_r) else None
    root_moisture_pct = None
    if theta_root is not None and theta_fc is not None and theta_wp is not None and theta_fc > theta_wp:
        root_moisture_pct = round(float(np.clip((theta_root - theta_wp) / (theta_fc - theta_wp), 0, 1)) * 100.0, 1)

    if is_alert is True:
        headline_ar = "تنبيه: هبوط ESI خلال 7 أيام تجاوز العتبة المعلنة (غير المعايرة)"
        headline_en = "Alert: 7-day ESI drop crossed the declared (uncalibrated) threshold"
    elif is_alert is False:
        headline_ar = "هبوط ESI خلال 7 أيام لم يتجاوز العتبة المعلنة"
        headline_en = "7-day ESI drop did not cross the declared threshold"
    else:
        headline_ar = "حالة الإنذار غير متاحة: لا توجد سلسلة ESI سابقة حقيقية"
        headline_en = "Alert status unavailable: no real prior ESI series"

    now_iso = datetime.now(timezone.utc).isoformat()
    telemetry_obj = {
        "fieldId": field_id,
        "fieldNameAr": req.field_name_ar,
        "fieldNameEn": req.field_name_en,
        "coordinates": [req.lat, req.lon],
        "currentDate": obs_date,
        "canopyTempC": canopy_temp_c,
        "airTempC": t_air,
        "canopyTempAnomalyC": canopy_fever_c,
        "currentESI": round(esi, 3) if esi is not None else None,
        "deltaESI7d": round(delta_7d, 3) if delta_7d is not None else None,
        "currentNDVI": round(ndvi, 3) if ndvi is not None else None,
        "rootZoneMoistureMm": root_moisture_mm,
        "prescribedIrrigationMm": round(depth_gross_mm if depth_gross_mm is not None else depth_net_mm, 1)
            if depth_net_mm is not None else None,
        "prescribedVolumeM3Ha": round(vol_m3_ha, 0) if vol_m3_ha is not None else None,
        "isFlashDroughtAlert": is_alert,
        "alertStatus": alert_status,
        "alertHeadlineAr": headline_ar,
        "alertHeadlineEn": headline_en,
        "historyDays": [],
        "dailyTrajectory45d": [],
        "historyStatus": "unavailable_no_time_series_ingested",
    }

    unified_vitals = {
        "fieldId": field_id,
        "fieldNameAr": req.field_name_ar,
        "fieldNameEn": req.field_name_en,
        "coordinates": [req.lat, req.lon],
        "areaFeddan": area_feddan,
        "lastUpdatedIso": now_iso,
        "observationDate": obs_date,
        "temperature": {
            "ambientAirC": t_air,
            "ambientMaxC": t_max,
            "ambientMinC": t_min,
            "canopyTempC": canopy_temp_c,
            "deltaTC": canopy_fever_c,
            "thermodynamicState": (
                "unavailable" if canopy_fever_c is None else
                "fever_above_declared_threshold" if canopy_fever_c > CANOPY_FEVER_ALERT_C else
                "within_declared_threshold"),
        },
        "hydrology": {
            "evaporativeStressIndex": round(esi, 3) if esi is not None else None,
            "deltaESI7d": round(delta_7d, 3) if delta_7d is not None else None,
            "rootZoneMoistureMm": root_moisture_mm,
            "rootZoneMoisturePercent": root_moisture_pct,
            "subsoilStatus": "unavailable" if esi is None else (
                "severe_stress_band" if esi < ESI_SEVERE_STRESS else "above_severe_band"),
        },
        "irrigationPrescription": {
            "netDepthMm": round(depth_net_mm, 1) if depth_net_mm is not None else None,
            "grossDepthMm": round(depth_gross_mm, 1) if depth_gross_mm is not None else None,
            "depthMm": telemetry_obj["prescribedIrrigationMm"],
            "volumePerFeddanM3": round(telemetry_obj["prescribedIrrigationMm"] * 4.20083, 1)
                if telemetry_obj["prescribedIrrigationMm"] is not None else None,
            "volumeTotalFieldM3": round(telemetry_obj["prescribedIrrigationMm"] * 4.20083 * area_feddan, 0)
                if (telemetry_obj["prescribedIrrigationMm"] is not None and area_feddan) else None,
            "urgencyLevel": "emergency" if is_alert else (
                irr_assess["urgency"] if irr_assess else "unavailable"),
            "tawMm": irr_assess["taw_mm"] if irr_assess else None,
            "rawMm": irr_assess["raw_mm"] if irr_assess else None,
            "refillToFcMm": irr_assess["refill_to_fc_mm"] if irr_assess else None,
            "cappedByRaw": irr_assess["capped_by_raw"] if irr_assess else False,
            "conflictLevel": irr_assess["conflict_level"] if irr_assess else None,
            "decision": irr_assess["decision"] if irr_assess else None,
            "depthRangeMm": irr_assess["depth_range_mm"] if irr_assess else None,
            "splitApplication": irr_assess["split_application"] if irr_assess else None,
            "saturationWarning": irr_assess["saturation_warning"] if irr_assess else False,
            "optimalWindowAr": None,
            "optimalWindowEn": None,
            "windowNote": "unavailable: no hourly forecast input",
        },
        "sprayWindow": {
            "isSafeToSpray": spray_safe,
            "windSpeedKmH": round(u_wind * 3.6, 1) if u_wind is not None else None,
            "relativeHumidityPct": round(rh * 100.0, 1) if rh is not None else None,
            "rainMm": precip,
            "fungalSporeRisk": None,
            "recommendedTimeSlotAr": None,
            "recommendedTimeSlotEn": None,
            "note": "instantaneous uncalibrated heuristic only; no future slot without an hourly forecast",
        },
        "flashDroughtThreat": {
            "level": None if is_alert is None else (3 if is_alert else 1),
            "isAlert": is_alert,
            "alertStatus": alert_status,
            "daysToIrreversibleBrowning": None,
            "currentNDVI": telemetry_obj["currentNDVI"],
            "note": "no validated browning lead time; synthetic simulations do not establish one",
        },
    }

    metrics = {
        "ndvi": round(ndvi, 3) if ndvi is not None else None,
        "savi": round(savi, 3) if savi is not None else None,
        "fc": round(fc, 3) if fc is not None else None,
        "canopy_temp_c": canopy_temp_c,
        "ambient_air_c": t_air,
        "canopy_fever_c": canopy_fever_c,
        "eta_mm_day": round(eta, 2) if eta is not None else None,
        "pet_mm_day": round(pet, 2) if pet is not None else None,
        "esi": round(esi, 3) if esi is not None else None,
        "delta_esi_7d": round(delta_7d, 3) if delta_7d is not None else None,
        "is_flash_drought_alert": is_alert,
        "alert_status": alert_status,
        "theta_root": theta_root,
        "theta_fc": theta_fc,
        "theta_wp": theta_wp,
        "prescribed_irrigation_net_mm": round(depth_net_mm, 1) if depth_net_mm is not None else None,
        "prescribed_irrigation_gross_mm": round(depth_gross_mm, 1) if depth_gross_mm is not None else None,
    }

    # Field memory: READ-ONLY here. Telemetry must not pollute it with
    # synthetic state.
    existing_record = GLOBAL_FIELD_MEMORY_STORE.get_field(field_id) if field_id else None
    field_memory = {
        "status": "not_updated_by_telemetry",
        "record_found": existing_record is not None,
        "state_vector_16d": existing_record.get("state_vector_16d") if existing_record else None,
    }

    return {
        "success": True,
        "coordinates": [req.lat, req.lon],
        "crop_id": req.crop_id,
        "soil_type": req.soil_type,
        "metrics": metrics,
        "soil_diagnostic": soil_diag,
        "dailyTrajectory45d": [],
        "historyDays": [],
        "telemetry": telemetry_obj,
        "unifiedVitals": unified_vitals,
        "field_memory": field_memory,
        "unavailable": unavailable,
        "simulate_shock_note": ("simulate_shock is deprecated and changed no numbers; "
                                "no guaranteed shock alert exists") if req.simulate_shock else None,
        "provenance": {
            "weather_source": weather_source,
            "weather_warning": weather_warning,
            "nasa_observation_date": obs_date,
            "generated_at_utc": now_iso,
            "satellite_inputs": {
                "smap": "not_ingested",
                "ecostress": "not_ingested",
                "hls_sentinel_landsat": "not_ingested",
                "sentinel1_sar": "not_ingested",
            },
            "earthdata_collection": None,
            "api_authenticated": False,
            "alert_thresholds": {
                "delta_esi_7d": FLASH_DROUGHT_DELTA_ESI_THRESHOLD,
                "canopy_fever_c": CANOPY_FEVER_ALERT_C,
                "esi_severe": ESI_SEVERE_STRESS,
                "calibrated": False,
            },
            "assumptions": assumptions,
        },
    }




# Satellite NDVI for the live decision's ESI: polygon sample mean when the
# caller sends the field boundary, centre-point pixel otherwise (labelled).
# Fetched in parallel with the weather/soil bundle under a declared
# deadline; a slow/failed scene degrades ESI to unavailable with the
# reason, it never blocks or fabricates the rest of the decision.
# r13: the old code started a fresh 14 s deadline AFTER the bundle
# finished and then waited for the pool to shut down anyway, so a cold
# decision measured 10.9-13.1 s (2026-12-15) of which ~5 s was waiting
# on ESI alone — at night, when ESI cannot compute at all. Now the
# deadline is absolute from request start, NDVI may extend the bundle
# by at most the grace below, the pool never waits for a late scene
# (the thread finishes into the scene cache for the next call), and at
# night (no shortwave radiation) we do not wait at all.
NDVI_ESI_DEADLINE_SEC = 8.0
NDVI_ESI_GRACE_AFTER_BUNDLE_SEC = 2.0
# Below this shortwave radiation (W/m2) PT-JPL ESI is not computable;
# waiting for NDVI would only delay the decision for nothing.
ESI_MIN_SHORTWAVE_WM2 = 20.0


def _ndvi_wait_budget_sec(started_at: float, bundle_done_at: float,
                          shortwave_wm2) -> float:
    """Seconds the decision may still wait for the NDVI scene.

    Pure function of the two monotonic timestamps so the deadline rule
    is unit-testable without network. 0 means: do not wait (ESI
    unavailable with a declared reason; the fetch continues into the
    scene cache in the background).
    """
    if isinstance(shortwave_wm2, (int, float)) and shortwave_wm2 < ESI_MIN_SHORTWAVE_WM2:
        return 0.0
    deadline = min(started_at + NDVI_ESI_DEADLINE_SEC,
                   bundle_done_at + NDVI_ESI_GRACE_AFTER_BUNDLE_SEC)
    return max(0.0, deadline - bundle_done_at)


def _fetch_ndvi_for_esi(lat, lon, polygon_boundary):
    """Returns (ndvi|None, ndvi_meta|None, unavailable_reason|None)."""
    if os.environ.get("BLINKFARMS_NDVI_ESI", "").strip() == "0":
        return None, None, "satellite NDVI fetch disabled by BLINKFARMS_NDVI_ESI=0"
    result = fetch_stac_scene("sentinel2", lat, lon, polygon=polygon_boundary)
    data = result.get("data") or {}
    detail = data.get("ndvi_detail") or {}
    poly = detail.get("polygon") or {}
    meta = {
        "basis": detail.get("basis"),
        "source": "sentinel2_live_data",
        "scene_datetime": detail.get("scene_datetime"),
        "age_days": result["provenance"].get("observation_age_days"),
        "coverage_pct": poly.get("coverage_pct"),
        "samples_valid": poly.get("samples_valid"),
        "samples_requested": poly.get("samples_requested"),
        "scene_cloud_cover_pct": detail.get("scene_cloud_cover_pct"),
        "status": result["status"],
    }
    if data.get("ndvi") is None:
        reasons = result["provenance"].get("degraded_reasons") or []
        return None, meta, ("satellite NDVI unavailable: "
                            + ("; ".join(reasons) if reasons else result["status"]))
    return data["ndvi"], meta, None

class FieldMeasurementInput(StrictModel):
    """User-entered field measurement (R11): measured soil moisture and/or
    last actual irrigation depth, each with its own date. Bounds mirror
    agronomy.validate_field_measurement; impossible values are 422, never
    clipped into a plausible-looking correction."""
    theta_m3m3: Optional[float] = Field(None, gt=0, le=MEASURED_THETA_MAX)
    theta_measured_at: Optional[str] = Field(None, max_length=40)
    # R14: declared reading accuracy for Kalman assimilation (optional).
    theta_sigma_m3m3: Optional[float] = Field(None, gt=0, le=0.15)
    irrigation_depth_mm: Optional[float] = Field(
        None, gt=0, le=MEASURED_IRRIGATION_MAX_MM)
    irrigation_at: Optional[str] = Field(None, max_length=40)

    @model_validator(mode="after")
    def _dated_and_not_future(self):
        # Raises ValueError -> 422 for undated/future/impossible entries.
        validate_field_measurement(self.model_dump(exclude_none=True))
        return self


class LiveTelemetryRequest(StrictModel):
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    crop_id: Optional[str] = Field(None, pattern=_ID_PATTERN)
    area_feddan: Optional[float] = Field(None, gt=0, le=1_000_000)
    ndvi: Optional[float] = Field(None, ge=-1.0, le=1.0)
    kc: Optional[float] = Field(None, gt=0, le=2.0)
    z_r_m: Optional[float] = Field(None, gt=0, le=3.0)
    irrigation_efficiency: Optional[float] = Field(None, gt=0, le=1.0)
    esi_prior_7d: Optional[float] = Field(None, ge=0.0, le=1.0)
    gdd_accum: Optional[float] = Field(None, ge=0, le=10000.0)
    gdd_maturity: Optional[float] = Field(None, gt=0, le=10000.0)
    t_opt_c: Optional[float] = Field(None, ge=-10.0, le=60.0)
    planting_date: Optional[str] = Field(None, max_length=32)  # ISO date; enables Kc stage + ETc
    days_after_planting: Optional[float] = Field(None, ge=0, le=1000.0)
    include_nasa_power: bool = True
    # r13 progressive path: weather-only bundle (temperature/ET0/theta/
    # spray inputs) so first useful numbers render while the full
    # decision is still fetching soil/satellite. The response is
    # declared partial=true; depth/ESI stay unavailable in it, never
    # estimated from the partial bundle.
    fast: bool = False
    # Field boundary [lat, lon] pairs: enables polygon-mean NDVI for ESI.
    polygon_boundary: Optional[List[List[float]]] = Field(None, max_length=500)

    @field_validator("polygon_boundary")
    @classmethod
    def _polygon_valid(cls, value):
        if value is not None:
            _validate_field_polygon(value)  # >=3 pts, area, span bounds
        return value
    # Optional dated field measurement correcting modelled theta (R11).
    field_measurement: Optional[FieldMeasurementInput] = None


@app.post("/api/v1/telemetry/live", dependencies=[Depends(verify_api_authorization)])
def compute_live_telemetry(req: LiveTelemetryRequest):
    """
    Engine equations on keyless live inputs (Open-Meteo + SoilGrids +
    delayed NASA POWER). Every input/recommendation carries provenance,
    degraded state and limitations; missing pieces are null with a reason.
    Contract: docs/LIVE_DATA_CONTRACT.md. Never writes to field memory.
    """
    dap = req.days_after_planting
    if dap is None and req.planting_date:
        try:
            dap = (datetime.now(timezone.utc).date()
                   - datetime.fromisoformat(req.planting_date).date()).days
        except ValueError:
            raise HTTPException(status_code=422,
                                detail="planting_date must be an ISO date")
        if dap < 0:
            # Future planting date: negative days-after-planting would
            # crash root-depth growth / invent a growth stage.
            raise HTTPException(status_code=422,
                                detail="planting_date must not be in the future")
    z_r, z_r_source = req.z_r_m, "caller_supplied"
    if z_r is None and req.crop_id:
        z_r, z_r_source = _catalog_root_depth(req.crop_id, dap)
    # Weather/soil bundle and satellite NDVI in parallel; NDVI has a
    # declared absolute deadline (r13, see _ndvi_wait_budget_sec) so a
    # slow scene cannot sink or stall the decision. Fast mode skips
    # soil/satellite entirely and declares itself partial.
    from concurrent.futures import ThreadPoolExecutor, TimeoutError as _FuturesTimeout
    started_at = time.monotonic()
    ndvi_value, ndvi_meta, ndvi_reason = req.ndvi, None, None
    ndvi_wait_ms = 0
    pool = ThreadPoolExecutor(max_workers=2)
    try:
        bundle_future = pool.submit(
            collect_live_inputs, req.lat, req.lon,
            include_nasa_power=req.include_nasa_power and not req.fast,
            sources=("open_meteo",) if req.fast else None)
        ndvi_future = (pool.submit(_fetch_ndvi_for_esi, req.lat, req.lon,
                                   req.polygon_boundary)
                       if req.ndvi is None and not req.fast else None)
        bundle = bundle_future.result()
        bundle_done_at = time.monotonic()
        if req.fast:
            ndvi_reason = "fast partial bundle: satellite NDVI not requested"
        elif ndvi_future is not None:
            shortwave = (bundle.get("inputs", {})
                         .get("shortwave_radiation_wm2") or {}).get("value")
            budget = _ndvi_wait_budget_sec(started_at, bundle_done_at, shortwave)
            wait_started = time.monotonic()
            try:
                ndvi_value, ndvi_meta, ndvi_reason = ndvi_future.result(
                    timeout=budget)
            except _FuturesTimeout:
                if isinstance(shortwave, (int, float)) and shortwave < ESI_MIN_SHORTWAVE_WM2:
                    ndvi_reason = (
                        "night: shortwave radiation too low for ESI, "
                        "satellite NDVI not awaited (scene cache still warms)")
                else:
                    ndvi_reason = (
                        "satellite NDVI not ready within the decision deadline "
                        f"({NDVI_ESI_DEADLINE_SEC:.0f}s from start, "
                        f"+{NDVI_ESI_GRACE_AFTER_BUNDLE_SEC:.0f}s after sources); "
                        "ESI unavailable this call (scene cache may serve the "
                        "next one)")
            except Exception as exc:  # noqa: BLE001 - degrade ESI only
                ndvi_reason = f"satellite NDVI fetch failed: {exc}"
            ndvi_wait_ms = round((time.monotonic() - wait_started) * 1000)
    finally:
        # Never wait for a late scene: it finishes into the scene cache.
        pool.shutdown(wait=False, cancel_futures=False)
    bundle_ms = round((bundle_done_at - started_at) * 1000)
    result = compute_live_recommendations(bundle, {
        "ndvi": ndvi_value, "ndvi_meta": ndvi_meta,
        "ndvi_unavailable_reason": ndvi_reason,
        "kc": req.kc, "z_r_m": z_r, "z_r_source": z_r_source,
        "crop_id": req.crop_id, "planting_date": req.planting_date,
        "days_after_planting": dap,
        "irrigation_efficiency": req.irrigation_efficiency,
        "area_feddan": req.area_feddan, "esi_prior_7d": req.esi_prior_7d,
        "gdd_accum": req.gdd_accum, "gdd_maturity": req.gdd_maturity,
        "t_opt_c": req.t_opt_c,
        "field_measurement": (req.field_measurement.model_dump(exclude_none=True)
                              if req.field_measurement else None),
    })
    result["success"] = True
    result["crop_id"] = req.crop_id
    result["ndvi_source"] = ndvi_meta
    # Declared timing breakdown (r13): where the cold wait actually went,
    # so the UI/API never has to guess. partial=true only for fast mode.
    result["partial"] = bool(req.fast)
    result["timings_ms"] = {
        "sources_bundle": bundle_ms,
        "ndvi_wait": ndvi_wait_ms,
        "total": round((time.monotonic() - started_at) * 1000),
    }
    return result


@app.post("/api/v1/simulate", dependencies=[Depends(verify_api_authorization)])
def compute_rotation_simulation(req: SimulationRequest):
    """Crop-rotation simulation (engine-owned logic; inputs echoed by engine)."""
    return run_rotation_simulation(
        lat=req.lat, lon=req.lon, priorities=req.priorities,
        field_memory=req.field_memory,
        what_if_water_cut_pct=req.what_if_water_cut_percent,
        what_if_heatwave_c=req.what_if_heatwave_c,
        area_feddan=req.area_feddan,
        polygon_boundary=req.polygon_boundary,
        sub_parcels=req.sub_parcels, lang=req.lang,
        allowed_categories=req.allowed_categories,
    )


@app.get("/api/v1/categories")
def get_categories_endpoint():
    return {"success": True, "total": len(CATEGORIES), "categories": CATEGORIES}


@app.get("/api/v1/crops")
def get_crops_endpoint(
        category: Optional[str] = Query(None, pattern=_ID_PATTERN),
        season: Optional[str] = Query(None, pattern=_ID_PATTERN),
        max_salinity: Optional[float] = Query(None, ge=0.0, le=30.0)):
    results = filter_crops(category=category, season=season, max_salinity_ec=max_salinity)
    # Catalog money fields never leave the engine (r11): no price/cost/
    # revenue number on any surface, labelled or not.
    return {"success": True, "total": len(results),
            "crops": [strip_catalog_money(c) for c in results]}


@app.get("/api/v1/crops/{crop_id}")
def get_crop_detail_endpoint(crop_id: str):
    crop = get_crop(crop_id)
    if not crop:
        raise HTTPException(status_code=404, detail=f"Crop '{crop_id}' not found.")
    return {"success": True, "crop": strip_catalog_money(crop)}


@app.get("/api/v1/benchmark")
def get_ameriflux_benchmark():
    """Hand-written illustrative rows only; NOT ground-truth validation."""
    return {
        "success": True,
        "label": "unverified_handwritten_illustrative_rows",
        "ground_truth": False,
        "results": run_ameriflux_us_ne1_benchmark(),
    }


@app.get("/api/v1/validation/synthetic")
def get_synthetic_validation():
    """Synthetic simulation with assumed slopes; lead time is built in."""
    return {"success": True, "ground_truth": False, "benchmark": run_synthetic_stress_benchmark()}


@app.get("/api/v1/regional_benchmarks")
def get_regional_benchmarks():
    """Hand-set input scenarios; not field benchmarks."""
    return {"success": True, "ground_truth": False, "parcels": run_regional_arid_benchmarks()}


class FieldRegisterRequest(StrictModel):
    # Soil numbers have no invented defaults at the API boundary: omitted
    # optionals resolve inside the store to labelled assumptions, and the
    # response declares them. Values that are supplied must be possible.
    field_id: str = Field(..., max_length=256)
    polygon_coords: List[List[float]] = Field(..., max_length=500)
    area_feddan: float = Field(..., gt=0, le=1_000_000)
    soil_type: Optional[str] = Field(None, pattern=_ID_PATTERN)
    sand_pct: Optional[float] = Field(None, ge=0.0, le=100.0)
    clay_pct: Optional[float] = Field(None, ge=0.0, le=100.0)
    soc_g_kg: Optional[float] = Field(None, ge=0.0, le=200.0)
    current_ec_dsm: Optional[float] = Field(None, ge=0.0, le=30.0)
    srtm_slope_pct: Optional[float] = Field(None, ge=0.0, le=100.0)
    twi: Optional[float] = Field(None, ge=-5.0, le=30.0)
    grace_anomaly_cm_yr: Optional[float] = Field(None, ge=-20.0, le=20.0)
    theta_carryover_frac: Optional[float] = Field(None, ge=0.0, le=1.0)
    flash_drought_count_3yr: Optional[int] = Field(None, ge=0, le=100)
    gdd_seasonal_sum: Optional[float] = Field(None, ge=0.0, le=10000.0)
    residual_n_kg_ha: Optional[float] = Field(None, ge=0.0, le=1000.0)

    @field_validator("polygon_coords")
    @classmethod
    def _polygon_valid(cls, value):
        return _validate_polygon(value, "polygon_coords")

    @model_validator(mode="after")
    def _texture_possible(self):
        if (self.sand_pct is not None and self.clay_pct is not None
                and self.sand_pct + self.clay_pct > 100.0):
            raise ValueError("sand_pct + clay_pct cannot exceed 100")
        return self


class AnalogueSearchRequest(StrictModel):
    vector: List[float] = Field(..., min_length=16, max_length=16)
    k: int = Field(3, ge=1, le=50)

    @field_validator("vector")
    @classmethod
    def _vector_finite(cls, value):
        if any(not math.isfinite(v) or abs(v) > 1e6 for v in value):
            raise ValueError("vector values must be finite and bounded")
        return value


@app.post("/api/v1/field-memory/register", dependencies=[Depends(verify_api_authorization)])
def register_field_endpoint(req: FieldRegisterRequest):
    field_id = _clean_id(req.field_id)
    record = GLOBAL_FIELD_MEMORY_STORE.register_or_update_field(
        field_id=field_id, polygon_coords=req.polygon_coords,
        area_feddan=req.area_feddan, soil_type=req.soil_type,
        sand_pct=req.sand_pct, clay_pct=req.clay_pct, soc_g_kg=req.soc_g_kg,
        current_ec_dsm=req.current_ec_dsm, srtm_slope_pct=req.srtm_slope_pct,
        twi=req.twi, grace_anomaly_cm_yr=req.grace_anomaly_cm_yr,
        theta_carryover_frac=req.theta_carryover_frac,
        flash_drought_count_3yr=req.flash_drought_count_3yr,
        gdd_seasonal_sum=req.gdd_seasonal_sum,
        residual_n_kg_ha=req.residual_n_kg_ha,
    )
    query_vec = np.array(record["state_vector_16d"], dtype=np.float64)
    analogues = GLOBAL_FIELD_MEMORY_STORE.find_top_k_analogues(query_vec, k=3)
    return {"success": True, "field_id": field_id, "record": record, "top_analogues": analogues}


@app.get("/api/v1/field-memory/{field_id}", dependencies=[Depends(verify_api_authorization)])
def get_field_memory_endpoint(field_id: str):
    field_id = _clean_id(field_id)
    field_data = GLOBAL_FIELD_MEMORY_STORE.get_field(field_id)
    if not field_data:
        raise HTTPException(status_code=404, detail=f"Field '{field_id}' not found in FieldMemoryStore.")
    query_vec = np.array(field_data["state_vector_16d"], dtype=np.float64)
    analogues = GLOBAL_FIELD_MEMORY_STORE.find_top_k_analogues(query_vec, k=3)
    return {"success": True, "field_id": field_id, "record": field_data, "top_analogues": analogues}


class FieldMemory5YrIngestRequest(StrictModel):
    # No planted coordinates/area/preferences: history for a place the
    # caller never named is fabrication. Missing pieces are a 422 from the
    # endpoint (after auth), not a silent default field.
    field_id: str = Field(..., max_length=256)
    lat: Optional[float] = Field(None, ge=-90.0, le=90.0)
    lon: Optional[float] = Field(None, ge=-180.0, le=180.0)
    polygon_boundary: Optional[List[List[float]]] = Field(None, max_length=500)
    area_feddan: Optional[float] = Field(None, gt=0, le=1_000_000)
    soil_type: Optional[str] = Field(None, pattern=_ID_PATTERN)
    irrigation_system: Optional[str] = Field(None, pattern=_ID_PATTERN)
    crop_category_preference: Optional[str] = Field(None, pattern=_ID_PATTERN)
    primary_priority: Optional[str] = Field(None, pattern=_ID_PATTERN)

    @field_validator("polygon_boundary")
    @classmethod
    def _polygon_valid(cls, value):
        return _validate_polygon(value, "polygon_boundary")


@app.post("/api/v1/field-memory/ingest-5yr-history", dependencies=[Depends(verify_api_authorization)])
def ingest_5yr_history_endpoint(req: FieldMemory5YrIngestRequest):
    """Authorized write; history generation itself is owned by field-memory module."""
    field_id = _clean_id(req.field_id)
    missing = [name for name in ("lat", "lon", "area_feddan")
               if getattr(req, name) is None]
    if missing:
        raise HTTPException(
            status_code=422,
            detail=f"Missing required field(s): {', '.join(missing)}; "
                   "no default field is substituted.")
    return GLOBAL_FIELD_MEMORY_STORE.ingest_5year_history(
        field_id=field_id, center_lat=req.lat, center_lon=req.lon,
        polygon_coords=req.polygon_boundary, area_feddan=req.area_feddan,
        soil_type=req.soil_type, irrigation_type=req.irrigation_system,
        crop_category_preference=req.crop_category_preference,
        primary_priority=req.primary_priority,
    )


class WhatIfRequest(StrictModel):
    # Coordinates are echoed context only; they are never defaulted to a
    # planted location. Economics exists ONLY from user-entered price/
    # cost/expected-yield (r11): without them profit is unavailable and
    # no catalog price is substituted. Area absent => per-feddan basis
    # only, total-farm delta is null instead of assuming 15 feddan.
    lat: Optional[float] = Field(None, ge=-90.0, le=90.0)
    lon: Optional[float] = Field(None, ge=-180.0, le=180.0)
    base_crop_id: str = Field(..., pattern=_ID_PATTERN)
    alternate_crop_id: Optional[str] = Field(None, pattern=_ID_PATTERN)
    water_cut_percent: float = Field(0.0, ge=0.0, le=100.0)
    heatwave_c: float = Field(0.0, ge=-5.0, le=15.0)
    area_feddan: Optional[float] = Field(None, gt=0, le=1_000_000)
    soil_type: Optional[str] = Field(None, pattern=_ID_PATTERN)
    base_yield_ratio: float = Field(0.95, ge=0.0, le=1.0)
    # User-entered economics for the evaluated crop (all three or none
    # are used; a partial set stays unavailable and names what is missing).
    user_price_egp_ton: Optional[float] = Field(None, ge=0, le=10_000_000)
    user_cost_egp_feddan: Optional[float] = Field(None, ge=0, le=100_000_000)
    user_expected_yield_ton_feddan: Optional[float] = Field(None, ge=0, le=10_000)
    # User-entered economics for the base crop when it differs from the
    # evaluated one; absent => baseline economics unavailable.
    base_user_price_egp_ton: Optional[float] = Field(None, ge=0, le=10_000_000)
    base_user_cost_egp_feddan: Optional[float] = Field(None, ge=0, le=100_000_000)
    base_user_expected_yield_ton_feddan: Optional[float] = Field(None, ge=0, le=10_000)


def _what_if_economics(crop_id, yield_ratio, area_feddan, price, cost, expected_yield):
    """User-input economics or the shared unavailable block (never catalog)."""
    from economic_engine import calc_single_crop_economics, economics_unavailable
    entered = {"price_egp_ton": price, "baseline_cost_egp_feddan": cost,
               "potential_yield_ton_feddan": expected_yield}
    missing = [name for name, value in entered.items() if value is None]
    if missing:
        block = economics_unavailable()
        block["missingUserInputs"] = missing
        return block
    econ = calc_single_crop_economics(
        crop_id=crop_id, yield_ratio_ya_ym=yield_ratio, area_feddan=area_feddan,
        price_egp_ton=price, baseline_cost_egp_feddan=cost,
        potential_yield_ton_feddan=expected_yield)
    return {
        "status": "computed_from_user_inputs",
        "inputs": econ["inputs"],
        "yield_ton_feddan": econ["actual_yield_ya_ton_feddan"],
        "gross_revenue_egp_feddan": econ["gross_revenue_per_feddan_egp"],
        "total_cost_egp_feddan": econ["total_cost_per_feddan_egp"],
        "net_profit_egp_feddan": econ["net_profit_per_feddan_egp"],
        "is_loss": econ["is_loss"],
        "excluded_costs": econ["excluded_costs"],
        "risk_disclosure": econ["risk_disclosure"],
    }


@app.post("/api/v1/simulate/what-if", dependencies=[Depends(verify_api_authorization)])
def simulate_what_if_endpoint(req: WhatIfRequest):
    """
    Scenario arithmetic with declared uncalibrated assumptions
    (base yield ratio, 4% yield loss per +1C). Yield is reported as a
    ratio; tonnes and profit exist only from user-entered expected
    yield/price/cost. Unknown crops are 404, never silently wheat.
    """
    target_crop = req.alternate_crop_id or req.base_crop_id
    crop_info = get_crop(target_crop)
    if not crop_info:
        raise HTTPException(status_code=404, detail=f"Crop '{target_crop}' not found.")
    if not get_crop(req.base_crop_id):
        raise HTTPException(status_code=404, detail=f"Crop '{req.base_crop_id}' not found.")

    ky = crop_info.get("ky", 1.05)
    water_cut_frac = req.water_cut_percent / 100.0
    yield_loss_water = water_cut_frac * ky
    yield_loss_heat = (req.heatwave_c * 0.04) if req.heatwave_c > 0 else 0.0
    sim_yield_ratio = float(np.clip(req.base_yield_ratio - yield_loss_water - yield_loss_heat, 0.0, 1.0))

    econ_area = req.area_feddan if req.area_feddan is not None else 1.0
    same_crop = target_crop == req.base_crop_id
    baseline_econ = _what_if_economics(
        req.base_crop_id, req.base_yield_ratio, econ_area,
        req.user_price_egp_ton if same_crop else req.base_user_price_egp_ton,
        req.user_cost_egp_feddan if same_crop else req.base_user_cost_egp_feddan,
        req.user_expected_yield_ton_feddan if same_crop
        else req.base_user_expected_yield_ton_feddan)
    simulated_econ = _what_if_economics(
        target_crop, sim_yield_ratio, econ_area,
        req.user_price_egp_ton, req.user_cost_egp_feddan,
        req.user_expected_yield_ton_feddan)

    both_computed = (baseline_econ["status"] == "computed_from_user_inputs"
                     and simulated_econ["status"] == "computed_from_user_inputs")
    profit_diff = (simulated_econ["net_profit_egp_feddan"]
                   - baseline_econ["net_profit_egp_feddan"]) if both_computed else None
    yield_diff_ton = (simulated_econ["yield_ton_feddan"]
                      - baseline_econ["yield_ton_feddan"]) if both_computed else None
    return {
        "success": True,
        "scenario_type": "declared_assumption_arithmetic",
        "calibrated": False,
        "assumptions": {
            "base_yield_ratio": req.base_yield_ratio,
            "heat_yield_loss_per_c": 0.04,
            "ky_source": "crop catalog value",
            "economics_source": "user_entered_only" if both_computed else "unavailable_no_user_inputs",
        },
        "base_crop": req.base_crop_id,
        "evaluated_crop": target_crop,
        "applied_shocks": {"water_cut_percent": req.water_cut_percent, "heatwave_c": req.heatwave_c},
        "baseline": {"yield_ratio": req.base_yield_ratio, "economics": baseline_econ},
        "simulated": {"yield_ratio": float(round(sim_yield_ratio, 4)),
                      "economics": simulated_econ},
        "delta": {
            "yield_ratio_diff": float(round(sim_yield_ratio - req.base_yield_ratio, 4)),
            "yield_diff_ton_feddan": (float(round(yield_diff_ton, 4))
                                      if yield_diff_ton is not None else None),
            "profit_diff_egp_feddan": (float(round(profit_diff, 2))
                                       if profit_diff is not None else None),
            "total_farm_profit_diff_egp": (
                float(round(profit_diff * req.area_feddan, 2))
                if profit_diff is not None and req.area_feddan is not None else None),
        },
        "area_basis": ("caller_supplied" if req.area_feddan is not None
                       else "per_feddan_only_area_not_supplied"),
        "units": {"yield_ratio": "ratio",
                  "yield_diff_ton_feddan": "ton/feddan",
                  "profit_diff_egp_feddan": "EGP/feddan",
                  "total_farm_profit_diff_egp": "EGP"},
    }


class IrrigationOptimizeRequest(StrictModel):
    theta_fc: float = Field(..., ge=0.0, le=1.0)
    theta_current: float = Field(..., ge=0.0, le=1.0)
    theta_wp: float = Field(..., ge=0.0, le=1.0)
    z_r_m: float = Field(..., gt=0, le=3.0)
    area_feddan: float = Field(..., gt=0, le=1_000_000)
    # No default system: efficiency assumptions differ per system, so the
    # caller must state it (or supply application_efficiency directly).
    irrigation_system: Optional[str] = Field(None, max_length=40)
    pumping_cost_egp_m3: Optional[float] = Field(None, ge=0, le=1000.0)
    baseline_volume_m3_feddan: Optional[float] = Field(None, gt=0, le=100000.0)
    application_efficiency: Optional[float] = Field(None, gt=0, le=1.0)
    p_depletion: Optional[float] = Field(None, gt=0, lt=1.0)
    etc_mm_day: Optional[float] = Field(None, ge=0, le=30.0)
    ec_water_ds_m: Optional[float] = Field(None, ge=0, le=30.0)
    ec_threshold_ds_m: Optional[float] = Field(None, gt=0, le=30.0)

    @model_validator(mode="after")
    def _moisture_possible(self):
        if self.theta_wp >= self.theta_fc:
            raise ValueError("theta_wp must be below theta_fc")
        if self.irrigation_system is None and self.application_efficiency is None:
            raise ValueError(
                "irrigation_system or application_efficiency is required; "
                "no default system is assumed")
        return self


@app.post("/api/v1/irrigation/optimize", dependencies=[Depends(verify_api_authorization)])
def irrigation_optimizer_endpoint(req: IrrigationOptimizeRequest):
    """Depth from supplied moisture; savings only vs a supplied baseline."""
    try:
        res = calc_smart_irrigation_optimizer(
            theta_fc=req.theta_fc, theta_current=req.theta_current,
            theta_wp=req.theta_wp, z_r_m=req.z_r_m,
            area_feddan=req.area_feddan, irrigation_system=req.irrigation_system,
            pumping_energy_cost_per_m3=req.pumping_cost_egp_m3,
            baseline_volume_m3_feddan=req.baseline_volume_m3_feddan,
            application_efficiency=req.application_efficiency,
            p_depletion=req.p_depletion, etc_mm_day=req.etc_mm_day,
            ec_water_ds_m=req.ec_water_ds_m,
            ec_threshold_ds_m=req.ec_threshold_ds_m)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, "prescription": res}


class FieldIntelligenceRequest(StrictModel):
    # All inputs optional at the schema level; missing => score unavailable.
    # Supplied inputs must be physically possible.
    ndvi: Optional[float] = Field(None, ge=-1.0, le=1.0)
    savi: Optional[float] = Field(None, ge=-1.0, le=1.0)
    fc: Optional[float] = Field(None, ge=0.0, le=1.0)
    esi: Optional[float] = Field(None, ge=0.0, le=1.0)
    canopy_fever_c: Optional[float] = Field(None, ge=-30.0, le=30.0)
    theta_root_m3_m3: Optional[float] = Field(None, ge=0.0, le=1.0)
    theta_fc: Optional[float] = Field(None, ge=0.0, le=1.0)
    theta_wp: Optional[float] = Field(None, ge=0.0, le=1.0)
    ec_salinity_dsm: Optional[float] = Field(None, ge=0.0, le=30.0)
    hardpan_detected: Optional[bool] = None
    soc_g_kg: Optional[float] = Field(None, ge=0.0, le=200.0)
    flash_drought_count_3yr: Optional[int] = Field(None, ge=0, le=100)
    mean_temp_anomaly_c: Optional[float] = Field(None, ge=-30.0, le=30.0)


@app.post("/api/v1/field-intelligence", dependencies=[Depends(verify_api_authorization)])
def field_intelligence_endpoint(req: FieldIntelligenceRequest):
    """Uncalibrated heuristic index; unavailable unless every input is supplied."""
    data = req.model_dump()
    missing = [k for k, v in data.items() if v is None]
    if missing:
        return {"success": True, "intelligence": {
            "overall_score": None, "index_type": "uncalibrated_heuristic",
            "calibrated": False, "status": "unavailable",
            "missing_inputs": missing}}
    return {"success": True, "intelligence": calc_field_intelligence_score(**data)}


@app.get("/api/v1/xai/rationale/{crop_id}", dependencies=[Depends(verify_api_authorization)])
def get_xai_rationale_endpoint(
        crop_id: str,
        soil: Optional[str] = Query(None, pattern=_ID_PATTERN),
        ec: Optional[float] = Query(None, ge=0.0, le=30.0),
        crop_salinity_threshold_dsm: Optional[float] = Query(None, gt=0.0, le=30.0)):
    """Template restatement of inputs; not causal XAI, no tolerance claim without a threshold."""
    crop = get_crop(crop_id)
    if not crop:
        raise HTTPException(status_code=404, detail=f"Crop '{crop_id}' not found.")
    rationale = calc_crop_decision_rationale(
        crop_id=crop_id, crop_name_ar=crop.get("name_ar", crop_id),
        soil_type=soil or "unspecified", salinity_ec_dsm=ec,
        priorities={"water": 0.55, "soil": 0.45},
        crop_salinity_threshold_dsm=crop_salinity_threshold_dsm)
    rationale["priorities_source"] = "endpoint_default_assumption"
    rationale["soil_source"] = "caller_supplied" if soil else "not_supplied"
    return {"success": True, "rationale": rationale}


@app.post("/api/v1/field-memory/analogues", dependencies=[Depends(verify_api_authorization)])
def search_field_analogues_endpoint(req: AnalogueSearchRequest):
    if len(req.vector) != 16:
        raise HTTPException(status_code=400, detail="Query vector must be 16-dimensional.")
    query_vec = np.array(req.vector, dtype=np.float64)
    return {"success": True,
            "top_analogues": GLOBAL_FIELD_MEMORY_STORE.find_top_k_analogues(query_vec, k=req.k)}


class AuditExecuteRequest(StrictModel):
    field_id: str = Field(..., max_length=256)
    farm_name: str = Field(..., min_length=1, max_length=120)
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    boundary_polygon: Optional[List[List[float]]] = Field(None, max_length=500)
    area_feddan: Optional[float] = Field(None, gt=0, le=1_000_000)
    soil_type: Optional[str] = Field(None, pattern=_ID_PATTERN)
    irrigation_system: Optional[str] = Field(None, pattern=_ID_PATTERN)
    baseline_crop: Optional[str] = Field(None, pattern=_ID_PATTERN)
    candidate_crops: Optional[List[str]] = Field(None, max_length=50)
    priorities: Optional[Dict[str, float]] = Field(None, max_length=8)
    rho_nir: Optional[float] = Field(None, ge=0.0, le=1.0)
    rho_red: Optional[float] = Field(None, ge=0.0, le=1.0)
    theta_current: Optional[float] = Field(None, ge=0.0, le=1.0)
    theta_fc: Optional[float] = Field(None, ge=0.0, le=1.0)
    theta_wp: Optional[float] = Field(None, ge=0.0, le=1.0)
    z_r_m: Optional[float] = Field(None, gt=0, le=3.0)
    canopy_temp_c: Optional[float] = Field(None, ge=-60.0, le=80.0)

    @field_validator("boundary_polygon")
    @classmethod
    def _polygon_valid(cls, value):
        return _validate_polygon(value, "boundary_polygon")

    @field_validator("candidate_crops")
    @classmethod
    def _candidates_bounded(cls, value):
        if value is not None:
            for item in value:
                if not re.match(_ID_PATTERN, item):
                    raise ValueError(f"invalid candidate crop id: {item!r}")
        return value

    @field_validator("priorities")
    @classmethod
    def _priorities_bounded(cls, value):
        if value is not None:
            for key, weight in value.items():
                if not re.match(r"^[A-Za-z]{1,40}$", key):
                    raise ValueError(f"invalid priority key: {key!r}")
                if not math.isfinite(weight) or not (0.0 <= weight <= 1.0):
                    raise ValueError(f"priority {key} must be within [0, 1]")
        return value


# In-process only: a restart or a second engine instance forgets keys, so a
# replay landing elsewhere re-runs the audit (declared; the UI-side creation
# idempotency is DB-backed, this engine cache is not). Bounded: 256 entries,
# 24 h TTL, oldest-first eviction — never clear()-all.
_audit_idempotency_cache: Dict[str, Any] = {}
_AUDIT_IDEMPOTENCY_MAX_ENTRIES = 256
_AUDIT_IDEMPOTENCY_TTL_SEC = 24 * 3600.0


@app.post("/api/v1/audit/execute", dependencies=[Depends(verify_api_authorization)])
def execute_audited_field_analysis_endpoint(
        req: AuditExecuteRequest,
        idempotency_key: Optional[str] = Header(None, alias="Idempotency-Key")):
    """Honest audit: computes from fetched weather + supplied inputs only.

    Idempotency: repeating the same Idempotency-Key for the same field
    replays the first result instead of writing a second audit run
    (in-process cache, bounded; a restart forgets keys). Without a key
    each call is a new run, declared in the response.
    """
    from audit_logger import run_audited_field_pipeline
    field_id = _clean_id(req.field_id)
    cache_key = None
    if idempotency_key is not None:
        if not re.match(r"^[A-Za-z0-9_-]{8,128}$", idempotency_key):
            raise HTTPException(
                status_code=422,
                detail="Idempotency-Key must match [A-Za-z0-9_-]{8,128}.")
        cache_key = f"{field_id}:{idempotency_key}"
        hit = _audit_idempotency_cache.get(cache_key)
        if hit is not None:
            stored_at, stored_result = hit
            if time.monotonic() - stored_at < _AUDIT_IDEMPOTENCY_TTL_SEC:
                replay = dict(stored_result)
                replay["idempotent_replay"] = True
                return replay
            del _audit_idempotency_cache[cache_key]
    result = run_audited_field_pipeline(
        field_id=field_id, farm_name=req.farm_name,
        center_lat=req.lat, center_lon=req.lon,
        boundary_polygon=req.boundary_polygon,
        area_feddan=req.area_feddan, soil_type=req.soil_type,
        irrigation_system=req.irrigation_system,
        baseline_crop=req.baseline_crop,
        candidate_crops=req.candidate_crops, priorities=req.priorities,
        rho_nir=req.rho_nir, rho_red=req.rho_red,
        theta_current=req.theta_current, theta_fc=req.theta_fc,
        theta_wp=req.theta_wp, z_r_m=req.z_r_m,
        canopy_temp_c=req.canopy_temp_c)
    if isinstance(result, dict):
        result = {**result, "idempotent_replay": False}
        if cache_key is not None:
            _audit_idempotency_cache.pop(cache_key, None)
            while len(_audit_idempotency_cache) >= _AUDIT_IDEMPOTENCY_MAX_ENTRIES:
                oldest = next(iter(_audit_idempotency_cache), None)
                if oldest is None:
                    break
                del _audit_idempotency_cache[oldest]
            _audit_idempotency_cache[cache_key] = (time.monotonic(), result)
    return result


@app.get("/api/v1/audit/latest", dependencies=[Depends(verify_api_authorization)])
def get_latest_audit_endpoint():
    from audit_logger import get_latest_audit_run
    latest = get_latest_audit_run()
    if not latest:
        raise HTTPException(status_code=404, detail="No audit runs recorded yet.")
    return {"success": True, "latest": latest}


@app.get("/api/v1/audit/runs", dependencies=[Depends(verify_api_authorization)])
def list_audit_runs_endpoint(limit: int = Query(20, ge=1, le=100)):
    from audit_logger import list_audit_runs
    runs = list_audit_runs(limit=limit)
    return {"success": True, "count": len(runs), "runs": runs}


@app.get("/api/v1/audit/runs/{run_id}", dependencies=[Depends(verify_api_authorization)])
def get_specific_audit_run_endpoint(run_id: str):
    try:
        run_dir = resolve_run_dir(run_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    trace_file = os.path.join(run_dir, "execution_trace.json")
    report_file = os.path.join(run_dir, "audit_report.md")
    if not os.path.exists(trace_file) or not os.path.exists(report_file):
        raise HTTPException(status_code=404, detail=f"Audit run '{run_id}' not found.")
    with open(trace_file, "r", encoding="utf-8") as f:
        trace_data = json.load(f)
    with open(report_file, "r", encoding="utf-8") as f:
        report_md = f.read()
    return {
        "success": True,
        "run_id": run_id,
        "metadata": trace_data.get("metadata", {}),
        "trace": trace_data,
        "report_markdown": report_md,
    }


# --- Live data sources ---------------------------------------------------------
# Real external sources, each returning the live_data envelope (status, data,
# provenance with retrieved_at / observation age / degraded reasons). Auth is
# required: these endpoints spend upstream quota and TiTiler reads.

@app.get("/api/v1/live-data/sources", dependencies=[Depends(verify_api_authorization)])
def live_data_sources_endpoint():
    return {"success": True, "sources": SOURCE_REGISTRY}


@app.get("/api/v1/live-data", dependencies=[Depends(verify_api_authorization)])
def live_data_bundle_endpoint(
        lat: float = Query(..., ge=-90.0, le=90.0),
        lon: float = Query(..., ge=-180.0, le=180.0),
        sources: Optional[str] = Query(None, max_length=256)):
    wanted = [s.strip() for s in sources.split(",") if s.strip()] if sources else None
    if wanted is not None and (len(wanted) > 16
                               or any(not re.match(r"^[a-z0-9_-]{1,48}$", w) for w in wanted)):
        raise HTTPException(status_code=422, detail="Invalid source identifier in sources list.")
    try:
        bundle = fetch_live_bundle(lat, lon, wanted)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, **bundle}


class LiveDataRequest(StrictModel):
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    sources: Optional[List[str]] = Field(None, max_length=16)
    polygon_boundary: Optional[List[List[float]]] = Field(None, max_length=500)

    @field_validator("polygon_boundary")
    @classmethod
    def _polygon_valid(cls, value):
        if value is not None:
            _validate_field_polygon(value)  # >=3 pts, area, span bounds
        return value


@app.post("/api/v1/live-data", dependencies=[Depends(verify_api_authorization)])
def live_data_bundle_post_endpoint(req: LiveDataRequest):
    """Bundle with optional field polygon: sentinel2/landsat NDVI becomes
    the zonal sample mean inside it (basis/coverage in ndvi_detail)."""
    wanted = req.sources or None
    if wanted is not None and any(
            not re.match(r"^[a-z0-9_-]{1,48}$", w) for w in wanted):
        raise HTTPException(status_code=422, detail="Invalid source identifier in sources list.")
    try:
        bundle = fetch_live_bundle(req.lat, req.lon, wanted,
                                   polygon=req.polygon_boundary)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": True, **bundle}


class NdviSeriesRequest(StrictModel):
    lat: float = Field(..., ge=-90.0, le=90.0)
    lon: float = Field(..., ge=-180.0, le=180.0)
    polygon_boundary: Optional[List[List[float]]] = Field(None, max_length=500)
    days_back: int = Field(180, ge=30, le=365)
    max_cloud_cover: float = Field(30.0, ge=0.0, le=80.0)
    max_points: int = Field(12, ge=4, le=16)

    @field_validator("polygon_boundary")
    @classmethod
    def _polygon_valid(cls, value):
        if value is not None:
            _validate_field_polygon(value)  # >=3 pts, area, span bounds
        return value


@app.post("/api/v1/ndvi-series", dependencies=[Depends(verify_api_authorization)])
def ndvi_series_endpoint(req: NdviSeriesRequest):
    """Season NDVI series: one real scene value per date (polygon sample
    mean or labelled point), cloud-excluded dates announced, failed dates
    carry reasons, no interpolation. Auth required: it spends upstream
    catalogue + COG-read quota (bounded, cached 6 h when complete)."""
    try:
        result = fetch_ndvi_series(
            req.lat, req.lon, polygon=req.polygon_boundary,
            days_back=req.days_back, max_cloud_cover=req.max_cloud_cover,
            max_points=req.max_points)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": result["status"] != "unavailable", **result}


@app.get("/api/v1/live-data/{source}", dependencies=[Depends(verify_api_authorization)])
def live_data_source_endpoint(
        source: str,
        lat: float = Query(..., ge=-90.0, le=90.0),
        lon: float = Query(..., ge=-180.0, le=180.0)):
    if not re.match(r"^[a-z0-9_-]{1,48}$", source):
        raise HTTPException(status_code=422, detail="Invalid source identifier.")
    try:
        result = fetch_source(source, lat, lon)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"success": result["status"] != "unavailable", **result}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("api_server:app", host="127.0.0.1", port=8000, reload=False)
