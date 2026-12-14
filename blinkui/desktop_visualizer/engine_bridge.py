# BlinkFarms desktop visualizer — engine bridge.
#
# Honesty contract (see docs/PROOF_LIMITS.md):
# - This module contains NO local biophysical computation and NO simulated
#   telemetry. It either returns the engine's response verbatim, or an
#   explicit "unavailable" result with no numbers at all.
# - Presets below are SAMPLE INPUT coordinates for trying the API. They are
#   not fields, not measurements, and carry no weather/soil/crop values.
# - A successful HTTP response is not proof that the values inside it are
#   measured satellite data; callers must read the provenance fields the
#   engine itself returns. If the response has no provenance, this bridge
#   labels it "unverified_engine_response" instead of upgrading it.

import json
import os
import urllib.error
import urllib.request
from typing import Any, Dict, Optional

DEFAULT_ENGINE_BASE_URL = "http://127.0.0.1:8000"

SAMPLE_INPUT_NOTICE = (
    "Sample input coordinates only — not a real field and not a measurement."
)
UNAVAILABLE_NOTICE = (
    "Engine unavailable: no values are shown because this visualizer does "
    "not simulate or invent telemetry."
)

# Sample coordinates (input examples only). No weather, soil, crop, area or
# polygon values are attached: inventing those was the old behaviour and it
# presented simulation as live data.
PARCEL_PRESETS: Dict[str, Dict[str, Any]] = {
    "toshka_sample": {
        "id": "toshka_sample",
        "name": "Sample point — Toshka area",
        "region": "Egypt (sample coordinates)",
        "lat": 22.684,
        "lon": 31.543,
        "input_kind": "sample_input_not_measurement",
    },
    "nile_delta_sample": {
        "id": "nile_delta_sample",
        "name": "Sample point — Nile Delta area",
        "region": "Egypt (sample coordinates)",
        "lat": 30.850,
        "lon": 31.050,
        "input_kind": "sample_input_not_measurement",
    },
}


def _engine_base_url(api_endpoint: Optional[str]) -> str:
    if api_endpoint:
        # Accept either a base URL or the full telemetry endpoint.
        return api_endpoint.removesuffix("/api/v1/telemetry").rstrip("/")
    return os.environ.get("BLINKFARMS_ENGINE_URL", DEFAULT_ENGINE_BASE_URL).rstrip("/")


def _unavailable(reason: str, preset: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    return {
        "status": "unavailable",
        "data_status": "unavailable_no_values",
        "execution_source": "none",
        "preset": preset,
        "input_notice": SAMPLE_INPUT_NOTICE,
        "notice": UNAVAILABLE_NOTICE,
        "reason": reason,
        "engine_response": None,
        "metrics_summary": None,
    }


def execute_pipeline(
    preset_key: str = "nile_delta_sample",
    simulate_shock: bool = False,
    api_endpoint: Optional[str] = None,
    timeout_sec: float = 3.0,
    lat: Optional[float] = None,
    lon: Optional[float] = None,
) -> Dict[str, Any]:
    """Ask the real engine for telemetry, or report unavailable.

    There is deliberately no local fallback computation. ``simulate_shock``
    is refused rather than executed: a synthetic shock scenario must never
    be rendered as field state.
    """
    if lat is not None and lon is not None:
        preset = {
            "id": "custom_coordinates",
            "name": "Custom coordinates",
            "region": "user supplied",
            "lat": lat,
            "lon": lon,
            "input_kind": "user_supplied_coordinates",
        }
    elif preset_key in PARCEL_PRESETS:
        preset = dict(PARCEL_PRESETS[preset_key])
    else:
        return _unavailable(f"unknown_preset:{preset_key}", None)

    if not (-90.0 <= float(preset["lat"]) <= 90.0 and -180.0 <= float(preset["lon"]) <= 180.0):
        return _unavailable("coordinates_out_of_range", preset)

    if simulate_shock:
        return _unavailable(
            "simulation_refused: shock scenarios are not presented as field state",
            preset,
        )

    url = f"{_engine_base_url(api_endpoint)}/api/v1/telemetry"
    # Current engine contract (blinkengine/api_server.py TelemetryRequest):
    # lat, lon, optional polygon_boundary/sub_parcels/lang/allowed_categories.
    payload = {"lat": preset["lat"], "lon": preset["lon"], "lang": "ar"}
    headers = {"Content-Type": "application/json"}
    engine_key = os.environ.get("ENGINE_API_KEY", "")
    if engine_key:
        headers["X-API-Key"] = engine_key

    request = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST"
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout_sec) as response:
            body = response.read().decode("utf-8")
            if response.status != 200:
                return _unavailable(f"engine_http_{response.status}", preset)
            engine_response = json.loads(body)
    except urllib.error.HTTPError as exc:
        return _unavailable(f"engine_http_{exc.code}", preset)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return _unavailable(f"engine_unreachable:{type(exc).__name__}", preset)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return _unavailable("engine_response_not_json", preset)

    if not isinstance(engine_response, dict):
        return _unavailable("engine_response_not_an_object", preset)

    provenance = engine_response.get("provenance") or engine_response.get("data_provenance")
    return {
        "status": "engine_response_received",
        # Never upgrade the engine's own claim. Without provenance fields the
        # response is unverified, however plausible its numbers look.
        "data_status": "engine_provenance_attached" if provenance else "unverified_engine_response",
        "execution_source": "blinkengine_http_api",
        "preset": preset,
        "input_notice": SAMPLE_INPUT_NOTICE,
        "notice": (
            "Values below are the engine response verbatim. Their meaning is "
            "whatever the engine's provenance fields say; this visualizer "
            "adds no measurements and no interpretation."
        ),
        "engine_response": engine_response,
        "metrics_summary": None,
    }
