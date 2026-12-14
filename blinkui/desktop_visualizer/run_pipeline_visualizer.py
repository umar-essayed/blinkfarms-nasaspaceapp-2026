#!/usr/bin/env python3
"""BlinkFarms desktop visualizer entry point.

What this is: a local reference inspector (equations + candidate data
sources, each annotated with real ingestion status) plus a bridge that
returns the engine response verbatim or "unavailable".

What this is not: a live telemetry display. It contains no simulated
field values, no shock scenarios presented as state, and no bundled GUI
assets (GET / serves an honest status page). See docs/PROOF_LIMITS.md.
"""

import argparse
import os
import sys
import time
import webbrowser

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.abspath(os.path.join(CURRENT_DIR, "..", ".."))
for _path in (PROJECT_ROOT, CURRENT_DIR):
    if _path not in sys.path:
        sys.path.insert(0, _path)

from pipeline_graph import (  # noqa: E402
    DAG_NODES, EQUATIONS_REGISTRY, NASA_DATA_MISSIONS, REFERENCE_ONLY_NOTICE,
    validate_dag_integrity, validate_nasa_lineage_integrity,
)
from engine_bridge import execute_pipeline, PARCEL_PRESETS  # noqa: E402
from ui_server import start_server_in_thread  # noqa: E402


def run_headless_self_test() -> int:
    """Structure + honesty checks only. Passing proves nothing about
    agronomic accuracy or live satellite ingestion."""
    print("BlinkFarms desktop visualizer — headless honesty checks")
    print(REFERENCE_ONLY_NOTICE)

    dag = validate_dag_integrity()
    assert dag["total_nodes"] == len(DAG_NODES)
    assert len(EQUATIONS_REGISTRY) == 23
    print(f"  DAG structure ok: {dag['total_nodes']} nodes, {dag['total_edges']} edges")

    lineage = validate_nasa_lineage_integrity()
    statuses = {m["id"]: m["ingestion_status"] for m in NASA_DATA_MISSIONS}
    assert statuses["nasa_power_atmo"].startswith("implemented_in_engine")
    assert all(
        status == "reference_only_not_ingested"
        for mission_id, status in statuses.items() if mission_id != "nasa_power_atmo"
    ), statuses
    print(f"  Mission ingestion status annotated: {statuses}")
    print(f"  Lineage nodes: {lineage['total_nasa_nodes']} (reference graph)")

    for preset in PARCEL_PRESETS.values():
        assert preset["input_kind"] == "sample_input_not_measurement"
        assert "base_weather" not in preset and "soil_hydraulics" not in preset
    print("  Presets are sample coordinates only (no invented weather/soil)")

    # Engine unreachable => unavailable with NO numbers. Port 9 (discard)
    # on localhost is used as a guaranteed-dead endpoint.
    dead = execute_pipeline(
        preset_key="nile_delta_sample",
        api_endpoint="http://127.0.0.1:9",
        timeout_sec=1.0,
    )
    assert dead["status"] == "unavailable", dead
    assert dead["engine_response"] is None and dead["metrics_summary"] is None
    print(f"  Dead engine => unavailable, no values ({dead['reason']})")

    shock = execute_pipeline(preset_key="nile_delta_sample", simulate_shock=True)
    assert shock["status"] == "unavailable" and "simulation_refused" in shock["reason"]
    assert shock["metrics_summary"] is None
    print("  Shock simulation refused, not rendered as field state")

    unknown = execute_pipeline(preset_key="nope")
    assert unknown["status"] == "unavailable" and unknown["preset"] is None
    print("  Unknown preset => unavailable (no silent default field)")

    print("Headless checks passed. This does NOT prove live ingestion, "
          "field accuracy, or deployment readiness.")
    return 0


def launch_desktop_gui(port: int = 8765, engine_preference: str = "auto"):
    server, _thread, actual_port = start_server_in_thread(port=port)
    app_url = f"http://127.0.0.1:{actual_port}/"
    print(f"Desktop visualizer status page: {app_url}")
    print("No GUI bundle is shipped; the page lists the JSON endpoints.")

    engine_to_use = engine_preference.lower()
    if engine_to_use in ("auto", "pyqt"):
        try:
            from PyQt6.QtWidgets import QApplication, QMainWindow
            from PyQt6.QtWebEngineWidgets import QWebEngineView
            from PyQt6.QtCore import QUrl

            app = QApplication.instance() or QApplication(sys.argv)
            window = QMainWindow()
            window.setWindowTitle("BlinkFarms reference inspector (not live telemetry)")
            window.resize(1200, 800)
            browser = QWebEngineView()
            browser.setUrl(QUrl(app_url))
            window.setCentralWidget(browser)
            window.show()
            sys.exit(app.exec())
        except Exception as exc:
            print(f"PyQt6 unavailable ({exc}); trying pywebview/browser.")

    if engine_to_use in ("auto", "webview"):
        try:
            import webview

            webview.create_window(
                title="BlinkFarms reference inspector (not live telemetry)",
                url=app_url, width=1200, height=800,
            )
            webview.start()
            return
        except Exception as exc:
            print(f"pywebview unavailable ({exc}); opening system browser.")

    webbrowser.open(app_url)
    print("Press Ctrl+C to stop the embedded server.")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        server.shutdown()


def main():
    parser = argparse.ArgumentParser(
        description="BlinkFarms desktop reference inspector (not live telemetry)"
    )
    parser.add_argument("--headless-test", action="store_true",
                        help="Run structure + honesty checks (no GUI, no engine needed)")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--engine", type=str, default="auto",
                        choices=["auto", "pyqt", "webview", "browser"])
    args = parser.parse_args()
    if args.headless_test:
        sys.exit(run_headless_self_test())
    launch_desktop_gui(port=args.port, engine_preference=args.engine)


if __name__ == "__main__":
    main()
