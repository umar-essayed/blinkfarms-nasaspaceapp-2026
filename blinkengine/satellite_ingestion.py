# ==============================================================================
# BlinkEngine — Satellite ingestion structure (SMAP / ECOSTRESS / HLS)
#
# Honest state of this module:
# - It knows how to ask NASA CMR (Common Metadata Repository) which granules
#   exist for a point and date range, using an Earthdata bearer token from
#   the environment. That is a real, configurable metadata search.
# - It does NOT download granule files (HDF5/GeoTIFF), apply QA masks, or
#   extract pixel values. Until that stage is built and verified against a
#   real token, every result reports value=None and ingestion_stage=
#   "metadata_search_only" (or "not_configured" without a token).
# - It never invents NDVI / soil-moisture / canopy-temperature values and
#   never claims live satellite operation.
#
# Configuration (environment only, values never returned or logged):
#   EARTHDATA_BEARER_TOKEN          required for "configured" status
#   SMAP_COLLECTION_SHORT_NAME      optional CMR short_name override
#   ECOSTRESS_COLLECTION_SHORT_NAME optional CMR short_name override
#   HLS_COLLECTION_SHORT_NAME       optional CMR short_name override
# Collection short names below are defaults to verify against CMR for the
# deployment's Earthdata account; override them via env if CMR differs.
# ==============================================================================

import json
import math
import os
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Mapping, Optional

CMR_GRANULES_URL = "https://cmr.earthdata.nasa.gov/search/granules.json"
TOKEN_ENV_VAR = "EARTHDATA_BEARER_TOKEN"

PRODUCTS: Dict[str, Dict[str, Any]] = {
    "smap": {
        "display_name": "SMAP L4 surface/root-zone soil moisture",
        "default_short_name": "SPL4SMAU",
        "short_name_env_var": "SMAP_COLLECTION_SHORT_NAME",
        "variables": ["surface soil moisture", "root-zone soil moisture"],
        "nominal_spatial_resolution": "9 km grid (collection nominal)",
        "nominal_temporal_resolution": "3-hourly assimilation, multi-day latency",
        "limitations": (
            "Coarse 9 km assimilation grid; not a 30 m field measurement. "
            "Any downscaling is a model, not extra satellite information."
        ),
    },
    "ecostress": {
        "display_name": "ECOSTRESS land surface temperature / ET (ISS)",
        "default_short_name": "ECO2LSTE",
        "short_name_env_var": "ECOSTRESS_COLLECTION_SHORT_NAME",
        "variables": ["land surface temperature", "emissivity"],
        "nominal_spatial_resolution": "~70 m (collection nominal)",
        "nominal_temporal_resolution": "Irregular ISS overpasses; not daily, not live",
        "limitations": (
            "Irregular overpass times and cloud gaps; a granule existing in "
            "CMR does not mean a clear-sky value exists for this field/date."
        ),
    },
    "hls": {
        "display_name": "Harmonized Landsat Sentinel-2 (HLS) surface reflectance",
        "default_short_name": "HLSS30",
        "short_name_env_var": "HLS_COLLECTION_SHORT_NAME",
        "variables": ["surface reflectance bands (NDVI/SAVI derivable after QA masking)"],
        "nominal_spatial_resolution": "30 m (collection nominal)",
        "nominal_temporal_resolution": "~2-3 day revisit combined; cloud-dependent",
        "limitations": (
            "NDVI/SAVI exist only after granule download, cloud/QA masking "
            "and band extraction; none of that is claimed here."
        ),
    },
}


def _env(environ: Optional[Mapping[str, str]], name: str) -> str:
    source = os.environ if environ is None else environ
    return str(source.get(name, "") or "").strip()


def _validate_coordinates(lat: Any, lon: Any) -> tuple:
    if isinstance(lat, bool) or isinstance(lon, bool):
        raise ValueError(f"Invalid coordinates: lat={lat!r}, lon={lon!r}")
    try:
        lat_f, lon_f = float(lat), float(lon)
    except (TypeError, ValueError):
        raise ValueError(f"Invalid coordinates: lat={lat!r}, lon={lon!r}") from None
    if not (math.isfinite(lat_f) and math.isfinite(lon_f)):
        raise ValueError(f"Coordinates must be finite: lat={lat!r}, lon={lon!r}")
    if not -90.0 <= lat_f <= 90.0:
        raise ValueError(f"Latitude out of range [-90, 90]: {lat_f}")
    if not -180.0 <= lon_f <= 180.0:
        raise ValueError(f"Longitude out of range [-180, 180]: {lon_f}")
    return lat_f, lon_f


def _product_config(product: str, environ: Optional[Mapping[str, str]]) -> Dict[str, Any]:
    key = str(product or "").strip().lower()
    if key not in PRODUCTS:
        raise ValueError(
            f"Unknown satellite product {product!r}; expected one of {sorted(PRODUCTS)}"
        )
    cfg = dict(PRODUCTS[key])
    cfg["product"] = key
    cfg["collection_short_name"] = (
        _env(environ, cfg["short_name_env_var"]) or cfg["default_short_name"]
    )
    cfg["collection_overridden_by_env"] = bool(_env(environ, cfg["short_name_env_var"]))
    return cfg


def _provenance(cfg: Dict[str, Any], status: str, retrieved_at: str) -> Dict[str, Any]:
    configured = status != "not_configured"
    return {
        "source_name": "NASA Earthdata CMR",
        "source_product": f"{cfg['display_name']} ({cfg['collection_short_name']})",
        "source_url": "https://cmr.earthdata.nasa.gov/search/",
        "data_state": "NOT_CONFIGURED" if not configured else "UNAVAILABLE",
        "quality_status": "not_configured" if not configured else "unavailable",
        "observation_time": None,
        "retrieved_at": retrieved_at,
        "observation_age_days": None,
        "latency_days": None,
        "is_degraded": True,
        "degraded_reasons": [
            "No satellite value was downloaded or extracted; "
            "this is configuration/metadata state only."
        ],
        "spatial_resolution": cfg["nominal_spatial_resolution"],
        "temporal_resolution": cfg["nominal_temporal_resolution"],
        "processing_method": "CMR granule metadata search only; no download/parse/QA stage yet",
        "limitations": cfg["limitations"],
    }


def get_satellite_ingestion_status(
    environ: Optional[Mapping[str, str]] = None,
) -> Dict[str, Any]:
    """
    Configuration status per product. No network call, no token value exposed,
    no claim that any satellite data is flowing.
    """
    token_present = bool(_env(environ, TOKEN_ENV_VAR))
    retrieved_at = datetime.now(timezone.utc).isoformat()
    products = {}
    for key in PRODUCTS:
        cfg = _product_config(key, environ)
        status = "configured_unverified" if token_present else "not_configured"
        products[key] = {
            "product": key,
            "display_name": cfg["display_name"],
            "collection_short_name": cfg["collection_short_name"],
            "collection_overridden_by_env": cfg["collection_overridden_by_env"],
            "status": status,
            "configured": token_present,
            "required_env_vars": [TOKEN_ENV_VAR],
            "optional_env_vars": [cfg["short_name_env_var"]],
            "variables": cfg["variables"],
            "nominal_spatial_resolution": cfg["nominal_spatial_resolution"],
            "nominal_temporal_resolution": cfg["nominal_temporal_resolution"],
            "data_available": False,
            "live": False,
            "ingestion_stage": "not_configured" if not token_present else "metadata_search_only",
            "limitations": cfg["limitations"],
            "provenance": _provenance(
                cfg, "not_configured" if not token_present else "configured", retrieved_at
            ),
        }
    return {
        "status": "configured_unverified" if token_present else "not_configured",
        "token_present": token_present,
        "token_env_var": TOKEN_ENV_VAR,
        "live": False,
        "data_available": False,
        "note": (
            "Configured means a token is present for CMR metadata search. "
            "Granule download, QA masking and value extraction are not "
            "implemented/verified yet, so no satellite values are available."
            if token_present
            else "Set EARTHDATA_BEARER_TOKEN to enable CMR metadata search. "
            "No satellite values are available until download/parse is verified."
        ),
        "products": products,
        "checked_at": retrieved_at,
    }


def search_satellite_granules(
    product: str,
    lat: float,
    lon: float,
    start_date: str,
    end_date: str,
    timeout_sec: float = 10.0,
    environ: Optional[Mapping[str, str]] = None,
    opener: Optional[Callable[..., Any]] = None,
    page_size: int = 10,
) -> Dict[str, Any]:
    """
    Search CMR for granules covering a point in [start_date, end_date]
    (ISO yyyy-mm-dd). Returns granule metadata only; `value` is always None
    because no granule is downloaded or parsed by this stage.

    Without a token: returns status "not_configured" and makes no network
    call. Raises ValueError for unknown product / impossible coordinates /
    invalid or reversed dates.
    """
    cfg = _product_config(product, environ)
    valid_lat, valid_lon = _validate_coordinates(lat, lon)
    try:
        start_dt = datetime.strptime(str(start_date), "%Y-%m-%d").replace(
            tzinfo=timezone.utc
        )
        end_dt = datetime.strptime(str(end_date), "%Y-%m-%d").replace(
            tzinfo=timezone.utc
        )
    except (TypeError, ValueError):
        raise ValueError(
            f"start_date/end_date must be ISO yyyy-mm-dd: {start_date!r}, {end_date!r}"
        ) from None
    if start_dt > end_dt:
        raise ValueError(f"start_date {start_date} is after end_date {end_date}")

    retrieved_at = datetime.now(timezone.utc).isoformat()
    base = {
        "product": cfg["product"],
        "display_name": cfg["display_name"],
        "collection_short_name": cfg["collection_short_name"],
        "latitude": valid_lat,
        "longitude": valid_lon,
        "start_date": str(start_date),
        "end_date": str(end_date),
        "value": None,
        "live": False,
        "data_available": False,
        "retrieved_at": retrieved_at,
    }

    token = _env(environ, TOKEN_ENV_VAR)
    if not token:
        return {
            **base,
            "status": "not_configured",
            "configured": False,
            "ingestion_stage": "not_configured",
            "granules": [],
            "message": (
                f"{TOKEN_ENV_VAR} is not configured; no CMR search was made "
                "and no satellite value exists."
            ),
            "provenance": _provenance(cfg, "not_configured", retrieved_at),
        }

    # Small bounding box around the point; CMR order is W,S,E,N.
    delta = 0.05
    bbox = ",".join(
        f"{v:.4f}"
        for v in (
            max(-180.0, valid_lon - delta),
            max(-90.0, valid_lat - delta),
            min(180.0, valid_lon + delta),
            min(90.0, valid_lat + delta),
        )
    )
    query = urllib.parse.urlencode(
        {
            "short_name": cfg["collection_short_name"],
            "bounding_box": bbox,
            "temporal": f"{start_date}T00:00:00Z,{end_date}T23:59:59Z",
            "page_size": max(1, min(int(page_size), 50)),
            "sort_key": "-start_date",
        }
    )
    req = urllib.request.Request(
        f"{CMR_GRANULES_URL}?{query}",
        headers={
            "Authorization": f"Bearer {token}",
            "User-Agent": "BlinkEngine-NASA-SpaceApps/3.5 (Satellite Ingestion)",
            "Accept": "application/json",
        },
    )
    open_fn = opener or urllib.request.urlopen
    try:
        with open_fn(req, timeout=timeout_sec) as resp:
            status_code = getattr(resp, "status", 200)
            body = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as he:
        return {
            **base,
            "status": "metadata_search_failed",
            "configured": True,
            "ingestion_stage": "metadata_search_only",
            "granules": [],
            "status_code": he.code,
            "error": str(he),
            "provenance": _provenance(cfg, "configured", retrieved_at),
        }
    except Exception as e:  # noqa: BLE001 - report, do not invent data
        return {
            **base,
            "status": "metadata_search_failed",
            "configured": True,
            "ingestion_stage": "metadata_search_only",
            "granules": [],
            "error": str(e),
            "provenance": _provenance(cfg, "configured", retrieved_at),
        }

    entries = (body.get("feed", {}) or {}).get("entry", []) or []
    granules = []
    for entry in entries:
        data_links = [
            link.get("href")
            for link in (entry.get("links") or [])
            if isinstance(link, dict)
            and link.get("href")
            and "data#" in str(link.get("rel", ""))
        ]
        granules.append(
            {
                "granule_id": entry.get("id"),
                "title": entry.get("title"),
                "time_start": entry.get("time_start"),
                "time_end": entry.get("time_end"),
                "data_links": data_links,
                "downloaded": False,
                "parsed": False,
            }
        )

    return {
        **base,
        "status": "granules_found_not_downloaded" if granules else "no_granules_found",
        "configured": True,
        "ingestion_stage": "metadata_search_only",
        "status_code": status_code,
        "granules": granules,
        "message": (
            "CMR metadata only: granules were not downloaded, QA-masked, or "
            "parsed, so no satellite value is available from this result."
        ),
        "provenance": _provenance(cfg, "configured", retrieved_at),
    }


def fetch_satellite_observation(
    product: str,
    lat: float,
    lon: float,
    start_date: str,
    end_date: str,
    **kwargs: Any,
) -> Dict[str, Any]:
    """
    Observation entry point for callers. Currently delegates to the metadata
    search and therefore always returns value=None with an explicit status;
    it will only return a value once download/parse/QA is implemented and
    verified against a real Earthdata account.
    """
    return search_satellite_granules(product, lat, lon, start_date, end_date, **kwargs)
