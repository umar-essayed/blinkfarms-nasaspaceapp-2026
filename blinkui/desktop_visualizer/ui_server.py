# BlinkFarms desktop visualizer — local-only HTTP server.
#
# Serves the reference graph (equations/missions as documentation, each
# annotated with its real ingestion status) and a bridge endpoint that
# either returns the engine response verbatim or "unavailable".
# It never computes or simulates field values.
#
# Note: there is no bundled GUI asset bundle in this repo (the old server
# pointed at a missing assets/ directory and served a directory listing).
# GET / therefore returns an honest status page listing the JSON endpoints
# instead of pretending a GUI exists.

import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn
from typing import Tuple

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
if CURRENT_DIR not in sys.path:
    sys.path.insert(0, CURRENT_DIR)

from pipeline_graph import (  # noqa: E402
    DAG_COLUMNS, DAG_NODES, DAG_EDGES, EQUATIONS_REGISTRY, validate_dag_integrity,
    NASA_DATA_MISSIONS, NASA_LINEAGE_NODES, NASA_LINEAGE_EDGES,
    validate_nasa_lineage_integrity, REFERENCE_ONLY_NOTICE,
)
from engine_bridge import execute_pipeline, PARCEL_PRESETS, SAMPLE_INPUT_NOTICE  # noqa: E402

MAX_BODY_BYTES = 16 * 1024

INDEX_HTML = """<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>BlinkFarms desktop visualizer — status</title></head>
<body>
<h1>BlinkFarms desktop visualizer</h1>
<p><strong>No GUI bundle is shipped in this repository.</strong>
This local server exposes JSON only; it does not simulate field data.</p>
<ul>
  <li><code>GET /api/health</code> — server status</li>
  <li><code>GET /api/graph</code> — reference equations/missions with
      per-source ingestion status (reference only unless stated)</li>
  <li><code>GET /api/presets</code> — sample input coordinates
      (not fields, not measurements)</li>
  <li><code>POST /api/execute</code> — {"preset": "nile_delta_sample"}
      returns the engine response verbatim, or status "unavailable"
      with no values when the engine is not reachable</li>
</ul>
<p>See <code>docs/PROOF_LIMITS.md</code> for what this product does not claim.</p>
</body></html>
"""


class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class VisualizerHTTPHandler(BaseHTTPRequestHandler):
    # Localhost tool: no CORS wildcard. Same-origin only.
    def _send_json(self, status: int, payload) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/":
            body = INDEX_HTML.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/api/graph":
            self._send_json(200, {
                "notice": REFERENCE_ONLY_NOTICE,
                "columns": DAG_COLUMNS,
                "nodes": DAG_NODES,
                "edges": DAG_EDGES,
                "equations": EQUATIONS_REGISTRY,
                "nasa_missions": NASA_DATA_MISSIONS,
                "nasa_lineage_nodes": NASA_LINEAGE_NODES,
                "nasa_lineage_edges": NASA_LINEAGE_EDGES,
            })
        elif path == "/api/presets":
            self._send_json(200, {
                "notice": SAMPLE_INPUT_NOTICE,
                "presets": list(PARCEL_PRESETS.values()),
            })
        elif path == "/api/health":
            self._send_json(200, {
                "status": "ok",
                "service": "blinkfarms-desktop-visualizer",
                "gui_bundle": "not_shipped",
                "simulates_data": False,
                "dag": validate_dag_integrity(),
                "lineage": validate_nasa_lineage_integrity(),
            })
        else:
            self._send_json(404, {"status": "not_found", "path": path})

    def do_POST(self):
        path = self.path.split("?")[0]
        if path != "/api/execute":
            self._send_json(404, {"status": "not_found", "path": path})
            return
        try:
            content_length = int(self.headers.get("Content-Length", 0))
        except ValueError:
            content_length = 0
        if content_length > MAX_BODY_BYTES:
            self._send_json(413, {"status": "unavailable", "reason": "body_too_large"})
            return
        raw = self.rfile.read(content_length) if content_length > 0 else b"{}"
        try:
            data = json.loads(raw.decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("body must be an object")
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
            self._send_json(400, {"status": "unavailable", "reason": "invalid_json_body"})
            return

        result = execute_pipeline(
            preset_key=str(data.get("preset", "nile_delta_sample")),
            simulate_shock=bool(data.get("simulate_shock", False)),
            lat=data.get("lat") if isinstance(data.get("lat"), (int, float)) else None,
            lon=data.get("lon") if isinstance(data.get("lon"), (int, float)) else None,
        )
        self._send_json(200 if result["status"] != "unavailable" else 503, result)

    def log_message(self, format, *args):  # keep local tool quiet
        pass


def start_server_in_thread(host: str = "127.0.0.1", port: int = 8765) -> Tuple[ThreadedHTTPServer, threading.Thread, int]:
    if host not in ("127.0.0.1", "localhost"):
        raise ValueError("desktop visualizer binds to localhost only")
    server = None
    for candidate in range(port, port + 10):
        try:
            server = ThreadedHTTPServer((host, candidate), VisualizerHTTPHandler)
            port = candidate
            break
        except OSError:
            continue
    if server is None:
        raise RuntimeError(f"Could not bind server to {host} near port {port}")
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, thread, port


if __name__ == "__main__":
    _server, _thread, _port = start_server_in_thread()
    print(f"Visualizer (JSON only, no GUI bundle) at http://127.0.0.1:{_port}/")
    try:
        _thread.join()
    except KeyboardInterrupt:
        _server.shutdown()
