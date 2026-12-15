"""R13 first-decision speed: NDVI deadline, fast bundle, hard source cap.

No network. Measured basis (2026-12-15 evening, Tanta area): cold full
decision 10.9-13.1 s, of which ~5 s was waiting on NDVI/ESI after the
sources finished — at night, when ESI cannot compute. These tests pin
the deadline rule so that wait cannot come back.
"""
import os
import sys
import time
from datetime import datetime, timezone

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
ENGINE_ROOT = os.path.abspath(os.path.join(CURRENT_DIR, ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

import live_inputs
from live_inputs import collect_live_inputs

try:
    from tests.test_live_engine_contracts import fake_fetch, fake_nasa
except ImportError:
    sys.path.insert(0, CURRENT_DIR)
    from test_live_engine_contracts import fake_fetch, fake_nasa

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)


def test_ndvi_wait_budget_is_absolute_not_restarted():
    import api_server
    budget = api_server._ndvi_wait_budget_sec
    # Bundle done at t=6.5 (slow soil timeout): NDVI may add at most the
    # 2 s grace, and never past the 8 s absolute deadline.
    assert budget(0.0, 6.5, 300.0) == 1.5
    # Fast bundle at t=1.0: grace caps the wait at 2 s, not 7 s.
    assert budget(0.0, 1.0, 300.0) == 2.0
    # Bundle itself overran the deadline: no NDVI wait at all.
    assert budget(0.0, 9.0, 300.0) == 0.0
    # Night: ESI cannot compute, never wait for the scene.
    assert budget(0.0, 1.0, 0.0) == 0.0
    assert budget(0.0, 1.0, 5.0) == 0.0
    # Unknown radiation: grace rule still applies.
    assert budget(0.0, 1.0, None) == 2.0


def test_fast_bundle_is_weather_only_and_declared_partial():
    b = collect_live_inputs(
        30.85, 31.05, sources=("open_meteo",),
        fetch_json=fake_fetch(), nasa_fetcher=fake_nasa, now=NOW)
    assert b["source_status"]["open_meteo"]["status"] in ("ok", "degraded")
    for key in ("soilgrids", "nasa_power"):
        st = b["source_status"][key]
        assert st["status"] == "not_requested", (key, st)
        assert st["elapsed_ms"] == 0
    # Soil inputs are null with a reason, never estimated.
    theta_fc = b["inputs"]["theta_fc_soilgrids_m3m3"]
    assert theta_fc["value"] is None
    assert "not requested" in theta_fc["missing_reason"]
    # Weather numbers are real from the fake payload.
    assert b["inputs"]["t_air_c"]["value"] is not None


def test_hard_deadline_caps_slow_drip_source(monkeypatch):
    # urllib timeouts are per socket operation; a slow-drip source can
    # exceed its budget (measured Open-Meteo 8.1 s under a 6 s timeout).
    # The bundle must declare it unavailable at the budget instead.
    monkeypatch.setattr(live_inputs, "SOILGRIDS_TIMEOUT_SEC", 0.3)
    base_fetch = fake_fetch()

    def drip_fetch(url, timeout):
        if "soilgrids" in url or "rest.isric" in url:
            time.sleep(2.0)
        return base_fetch(url, timeout)

    t0 = time.perf_counter()
    b = collect_live_inputs(30.85, 31.05, fetch_json=drip_fetch,
                            nasa_fetcher=fake_nasa, now=NOW)
    elapsed = time.perf_counter() - t0
    assert elapsed < 1.5, f"bundle escaped the hard deadline: {elapsed:.2f}s"
    st = b["source_status"]["soilgrids"]
    assert st["status"] == "unavailable"
    assert "budget" in st["error"]
    # The other sources still delivered.
    assert b["inputs"]["t_air_c"]["value"] is not None


def test_declared_r13_budgets():
    assert live_inputs.OPEN_METEO_TIMEOUT_SEC == 7.0
    assert live_inputs.SOILGRIDS_TIMEOUT_SEC == 3.5
    assert live_inputs.SOILGRIDS_WARM_TIMEOUT_SEC == 30.0
    assert live_inputs.NASA_POWER_TIMEOUT_SEC == 4.0
