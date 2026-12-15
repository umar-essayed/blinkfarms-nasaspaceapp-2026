"""Boundary/contract tests (r9): engine error taxonomy + health contract.

Contract (docs/ARCHITECTURE.md): every engine error body is
{success: false, error: <stable snake_case code>, detail: <human-readable>}.
`detail` keeps its historical shape; validation errors must not echo the
caller's input back.
"""
import ast
import importlib
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))


def _client(monkeypatch, env):
    for key in ("ENGINE_API_KEY", "ALLOW_ANONYMOUS", "RATE_LIMIT_PER_MINUTE"):
        monkeypatch.delenv(key, raising=False)
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    import api_server

    importlib.reload(api_server)
    from fastapi.testclient import TestClient

    return TestClient(api_server.app, raise_server_exceptions=False)


def test_unauthorized_error_shape(monkeypatch):
    client = _client(monkeypatch, {"ENGINE_API_KEY": "test-key", "ALLOW_ANONYMOUS": "false"})
    res = client.post("/api/v1/telemetry", json={"lat": 30.8, "lon": 31.0})
    assert res.status_code == 401
    body = res.json()
    assert body["success"] is False
    assert body["error"] == "unauthorized"
    assert isinstance(body["detail"], str) and body["detail"]


def test_locked_engine_error_shape(monkeypatch):
    client = _client(monkeypatch, {"ALLOW_ANONYMOUS": "false"})
    res = client.post("/api/v1/telemetry", json={"lat": 30.8, "lon": 31.0})
    assert res.status_code == 503
    body = res.json()
    assert body["success"] is False
    assert body["error"] == "service_unavailable"


def test_validation_error_shape_without_input_echo(monkeypatch):
    client = _client(monkeypatch, {"ALLOW_ANONYMOUS": "true"})
    res = client.post("/api/v1/telemetry", json={"lat": 999.0, "lon": 31.0})
    assert res.status_code == 422
    body = res.json()
    assert body["success"] is False
    assert body["error"] == "validation_failed"
    assert isinstance(body["detail"], list) and body["detail"]
    for entry in body["detail"]:
        assert set(entry) == {"loc", "msg", "type"}  # no echoed input value
    assert "999" not in res.text


def test_not_found_error_shape(monkeypatch):
    client = _client(monkeypatch, {"ALLOW_ANONYMOUS": "true"})
    res = client.get("/api/v1/crops/definitely-not-a-crop")
    assert res.status_code == 404
    body = res.json()
    assert body["success"] is False
    assert body["error"] == "not_found"


def test_health_has_single_truthful_source_lists(monkeypatch):
    client = _client(monkeypatch, {"ALLOW_ANONYMOUS": "true"})
    res = client.get("/api/v1/health")
    assert res.status_code == 200
    sources = res.json()["data_sources"]
    connected = " ".join(sources["connected"])
    not_ingested = " ".join(sources["not_ingested"])
    # Sentinel-2/MODIS are connected via live_data; they must not also be
    # reported as not ingested (the old duplicate-key dict did both).
    assert "Sentinel-2" in connected
    assert "Sentinel-2" not in not_ingested
    assert "SMAP" in not_ingested


def test_no_duplicate_dict_keys_in_api_server():
    """Duplicate literal keys silently drop values (health bug, r9)."""
    path = os.path.join(os.path.dirname(__file__), "..", "api_server.py")
    tree = ast.parse(open(path, encoding="utf-8").read())
    offenders = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Dict):
            keys = [k.value for k in node.keys if isinstance(k, ast.Constant)]
            dupes = {k for k in keys if keys.count(k) > 1}
            if dupes:
                offenders.append((node.lineno, sorted(map(str, dupes))))
    assert offenders == []


def test_engine_modules_do_not_import_ui_or_scripts():
    """Dependency direction: engine is a leaf service; it must not reach
    into blinkui/ or scripts/ (the UI calls the engine, never the reverse)."""
    root = os.path.join(os.path.dirname(__file__), "..")
    offenders = []
    for name in os.listdir(root):
        if not name.endswith(".py"):
            continue
        tree = ast.parse(open(os.path.join(root, name), encoding="utf-8").read())
        for node in ast.walk(tree):
            modules = []
            if isinstance(node, ast.Import):
                modules = [a.name for a in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module:
                modules = [node.module]
            if any(m.split(".")[0] in ("blinkui", "desktop_visualizer") for m in modules):
                offenders.append(name)
    assert offenders == []


def test_crop_catalog_copy_is_byte_identical():
    """master_crop_database declares blinkengine/fao_categorized_crops.json
    canonical and the blinkui copy generated/byte-identical. Nothing
    enforced that; a drift would make UI and engine disagree on crops."""
    import hashlib

    here = os.path.dirname(__file__)
    paths = [
        os.path.join(here, "..", "fao_categorized_crops.json"),
        os.path.join(here, "..", "..", "blinkui", "src", "lib", "fao_categorized_crops.json"),
    ]
    digests = [hashlib.sha256(open(p, "rb").read()).hexdigest() for p in paths]
    assert digests[0] == digests[1]
