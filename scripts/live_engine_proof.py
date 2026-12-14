#!/usr/bin/env python3
"""Live proof: keyless Open-Meteo + SoilGrids + delayed NASA POWER -> engine.

Usage: python3 scripts/live_engine_proof.py [lat lon]
Prints a compact JSON summary (values exactly as returned/computed).
The default point is the engine's existing Delta test coordinate, not a
real farmer field. No keys are used or needed.
"""
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "blinkengine"))
from live_inputs import collect_live_inputs  # noqa: E402
from live_engine import compute_live_recommendations  # noqa: E402


def main():
    lat = float(sys.argv[1]) if len(sys.argv) > 1 else 30.85
    lon = float(sys.argv[2]) if len(sys.argv) > 2 else 31.05
    bundle = collect_live_inputs(lat, lon)
    result = compute_live_recommendations(
        bundle, {"z_r_m": 1.2, "z_r_source": "proof_script_declared_assumption",
                 "area_feddan": 1.0})
    summary = {
        "coordinates": result["coordinates"],
        "generated_at_utc": result["generated_at_utc"],
        "source_status": result["source_status"],
        "grid": result["grid"],
        "nasa_observation": result["nasa_observation"],
        "inputs": {k: {"value": v["value"], "unit": v["unit"],
                       "data_state": v["data_state"],
                       "observation_time": v["observation_time"],
                       "is_degraded": v["is_degraded"],
                       "missing_reason": v["missing_reason"]}
                   for k, v in result["inputs"].items()},
        "recommendations": result["recommendations"],
        "alerts": result["alerts"],
        "unavailable": result["unavailable"],
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
