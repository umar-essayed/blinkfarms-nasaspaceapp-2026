"""Honest-contract tests: the product must not present invented data as fact.

These tests encode the acceptance criteria from the 132-item audit. They are
expected to fail on the pre-fix base (d8cfd16) and pass once the fix slices
are merged. No network, no disk pollution outside tmp_path.
"""
import os
import re
import sys

import pytest

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
ENGINE_ROOT = os.path.abspath(os.path.join(CURRENT_DIR, ".."))
REPO_ROOT = os.path.abspath(os.path.join(ENGINE_ROOT, ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

TEXT_SUFFIXES = {".py", ".ts", ".tsx", ".js", ".mjs", ".md", ".json", ".srt", ".sql"}
SKIP_DIRS = {"node_modules", ".next", ".git", "__pycache__", ".venv-test", "tests"}
NEGATIONS = ("not ", "no ", "never", "without", "غير", "ليس", "لا ", "مش ", "بدون", "unproven", "غير مثبت")

FORBIDDEN_CLAIMS = [
    "Global Finalist",
    "ZERO MOCK",
    "Zero Synthetic",
    "Pareto-optimal",
    "Official ARC certified",
    "100% REAL NASA",
    "14–28 Days",
    "14-28 Days",
]


def _iter_text_files():
    for root, dirs, files in os.walk(REPO_ROOT):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            if os.path.splitext(name)[1] in TEXT_SUFFIXES:
                yield os.path.join(root, name)


def test_no_unproven_marketing_claims():
    offenders = []
    for path in _iter_text_files():
        if path.endswith("REAUDIT_132.md"):
            continue
        with open(path, encoding="utf-8", errors="ignore") as fh:
            for lineno, line in enumerate(fh, 1):
                for claim in FORBIDDEN_CLAIMS:
                    if claim in line and not any(n in line.lower() for n in NEGATIONS):
                        offenders.append(f"{os.path.relpath(path, REPO_ROOT)}:{lineno}: {claim}")
    assert offenders == [], "Unproven claims still present:\n" + "\n".join(offenders)


def test_no_literal_api_keys_in_source():
    # Patterns only; never print matched values.
    patterns = [
        re.compile(r"""(?i)(api[_-]?key|bearer[_-]?token|secret)\s*[:=]\s*['"][A-Za-z0-9_\-]{24,}['"]"""),
        re.compile(r"eyJ[A-Za-z0-9_\-]{40,}\.[A-Za-z0-9_\-]{20,}"),
    ]
    offenders = []
    for path in _iter_text_files():
        if path.endswith((".env.example", "package-lock.json")):
            continue
        with open(path, encoding="utf-8", errors="ignore") as fh:
            text = fh.read()
        for pat in patterns:
            if pat.search(text):
                offenders.append(os.path.relpath(path, REPO_ROOT))
                break
    assert offenders == [], f"Literal credential-like values in: {offenders}"


def test_unknown_crop_does_not_silently_become_wheat():
    from economic_engine import calc_single_crop_economics

    try:
        result = calc_single_crop_economics(
            crop_id="definitely_not_a_crop_xyz",
            yield_ratio_ya_ym=0.9,
            area_feddan=1.0,
        )
    except Exception:
        return  # explicit error is the honest behaviour
    assert isinstance(result, dict)
    assert result.get("error") or result.get("status") in {"error", "unknown_crop", "not_available"}, (
        "Unknown crop silently returned economics (probably wheat fallback)"
    )


def test_economics_can_show_a_loss_or_discloses_floor():
    from economic_engine import calc_single_crop_economics

    result = calc_single_crop_economics(
        crop_id="wheat", yield_ratio_ya_ym=0.01, area_feddan=1.0,
        price_egp_ton=10000.0, baseline_cost_egp_feddan=14500.0,
        potential_yield_ton_feddan=2.5,
    )
    profit_keys = [k for k in result if "profit" in k.lower() and isinstance(result[k], (int, float))]
    assert profit_keys, f"No numeric profit field in economics result: {sorted(result)}"
    if all(result[k] >= 0 for k in profit_keys):
        blob = str(result).lower()
        assert any(w in blob for w in ("floor", "assumption", "estimate", "تقدير", "افتراض")), (
            "Profit is floored at >=0 without disclosing the assumption"
        )


def test_historical_benchmarks_are_labelled_unproven():
    from historical_validation import run_ameriflux_us_ne1_benchmark, run_synthetic_stress_benchmark

    for res in (run_ameriflux_us_ne1_benchmark(), run_synthetic_stress_benchmark()):
        blob = str(res).lower()
        labelled = (
            res.get("is_synthetic") is True
            or any(w in blob for w in ("synthetic", "unproven", "hand-written", "hand written", "غير مثبت", "محاكاة"))
        )
        assert labelled, f"Benchmark presented as proven ground truth: {sorted(res)}"


def test_api_writes_require_auth_and_reject_traversal(monkeypatch):
    monkeypatch.setenv("ALLOW_ANONYMOUS", "false")
    monkeypatch.setenv("ENGINE_API_KEY", "test-key-for-contract-test")
    for mod in list(sys.modules):
        if mod in {"api_server"}:
            del sys.modules[mod]
    import api_server
    from fastapi.testclient import TestClient

    client = TestClient(api_server.app, raise_server_exceptions=False)
    for path, payload in [
        ("/api/v1/telemetry", {"lat": 30.0, "lon": 31.0}),
        ("/api/v1/field-memory/ingest-5yr-history", {"field_id": "x"}),
        ("/api/v1/audit/execute", {"field_id": "x"}),
    ]:
        resp = client.post(path, json=payload)
        assert resp.status_code in {401, 403}, f"{path} accepted anonymous write: {resp.status_code}"

    resp = client.get("/api/v1/audit/runs/..%2F..%2Fetc%2Fpasswd")
    assert resp.status_code in {400, 401, 403, 404, 422}, f"Traversal not rejected: {resp.status_code}"


def test_impossible_coordinates_are_rejected_not_clamped():
    for mod in list(sys.modules):
        if mod in {"api_server"}:
            del sys.modules[mod]
    os.environ.setdefault("ALLOW_ANONYMOUS", "true")
    import api_server
    from fastapi.testclient import TestClient

    client = TestClient(api_server.app, raise_server_exceptions=False)
    resp = client.post(
        "/api/v1/telemetry",
        json={"lat": 999, "lon": 999, "crop_id": "wheat"},
        headers={"X-API-Key": os.environ.get("ENGINE_API_KEY", "")},
    )
    assert resp.status_code in {400, 401, 403, 422}, (
        f"Impossible coordinates accepted/clamped silently: {resp.status_code}"
    )
