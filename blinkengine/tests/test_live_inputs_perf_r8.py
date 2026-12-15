"""R8 perf/honesty tests for the live-input fetch layer. No network.

Covers: parallel source collection, declared per-source timeouts, cache
age/TTL in source_status, negative (failure) cache, stale-if-error with
declared age, and NASA from_cache propagation. Equations are untouched
by this slice and are covered by test_live_engine_contracts.py.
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
from live_inputs import clear_caches, collect_live_inputs

try:
    from tests.test_live_engine_contracts import fake_fetch, fake_nasa
except ImportError:  # direct module run without package context
    sys.path.insert(0, CURRENT_DIR)
    from test_live_engine_contracts import fake_fetch, fake_nasa

NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc)


def test_sources_run_in_parallel_not_sequentially():
    # Each fake source sleeps 0.4 s; sequential would take >=1.2 s.
    base_fetch = fake_fetch()

    def slow_fetch(url, timeout):
        time.sleep(0.4)
        return base_fetch(url, timeout)

    def slow_nasa(lat, lon):
        time.sleep(0.4)
        return fake_nasa(lat, lon)

    t0 = time.perf_counter()
    b = collect_live_inputs(30.85, 31.05, fetch_json=slow_fetch,
                            nasa_fetcher=slow_nasa, now=NOW)
    elapsed = time.perf_counter() - t0
    assert elapsed < 0.9, f"sources look sequential: {elapsed:.2f}s"
    for key in ("open_meteo", "soilgrids", "nasa_power"):
        st = b["source_status"][key]
        assert st["elapsed_ms"] >= 350, (key, st)
        assert st["from_cache"] is False
        assert st["cache_age_sec"] == 0.0
        assert st["stale"] is False
    assert b["source_status"]["open_meteo"]["cache_ttl_sec"] == 600.0
    assert b["source_status"]["soilgrids"]["cache_ttl_sec"] == 86400.0


def test_declared_timeouts_bound_the_worst_case():
    # Parallel worst case is the slowest single timeout, not the sum.
    assert live_inputs.OPEN_METEO_TIMEOUT_SEC == 7.0  # r13 measured budget
    assert live_inputs.SOILGRIDS_TIMEOUT_SEC == 3.5  # r13: cold SG answers 8.7-12.5s; bg warm fills cache
    assert live_inputs.NASA_POWER_TIMEOUT_SEC == 4.0  # r13 measured budget
    assert live_inputs.FAILURE_CACHE_TTL_SEC == 60.0


def test_failure_is_negative_cached_with_declared_age(monkeypatch):
    # r11 background warm would add its own calls; this test counts
    # foreground calls only (warm behaviour is covered in r11 tests).
    monkeypatch.setenv("BLINK_DISABLE_BG_WARM", "1")
    clear_caches()
    calls = {"n": 0}

    def dead(url, timeout):
        calls["n"] += 1
        raise TimeoutError("The read operation timed out")

    monkeypatch.setattr(live_inputs, "_default_fetch_json", dead)
    for _ in range(2):
        try:
            live_inputs.fetch_soilgrids(29.0, 31.0)
            raise AssertionError("expected failure")
        except Exception as e:
            assert "timed out" in str(e)
    # First call = attempt + one retry bounded by the declared timeout;
    # second call must not repay the fetch: failure served from cache.
    assert calls["n"] == 2
    try:
        live_inputs.fetch_soilgrids(29.0, 31.0)
    except Exception as e:
        assert "failure cached" in str(e) and "next retry in" in str(e)
    clear_caches()


def test_stale_copy_served_only_marked_and_aged(monkeypatch):
    clear_caches()
    ok_fetch = fake_fetch()

    def good(url, timeout):
        return ok_fetch(url, timeout)

    monkeypatch.setattr(live_inputs, "_default_fetch_json", good)
    fresh = live_inputs.fetch_soilgrids(29.0, 31.0)
    assert fresh["from_cache"] is False and fresh["stale"] is False

    # Expire the fresh TTL but stay inside the stale cap, then kill source.
    key = "sg:29.000:31.000"
    stored_at, result = live_inputs._CACHE[key]
    live_inputs._CACHE[key] = (stored_at - 90000.0, result)

    def dead(url, timeout):
        raise TimeoutError("down")

    monkeypatch.setattr(live_inputs, "_default_fetch_json", dead)
    stale = live_inputs.fetch_soilgrids(29.0, 31.0)
    assert stale["from_cache"] is True
    assert stale["stale"] is True
    assert stale["cache_age_sec"] >= 90000.0
    rec = stale["inputs"]["theta_fc_soilgrids_m3m3"]
    assert rec["value"] is not None
    assert rec["is_degraded"] is True
    assert any("serving cached copy aged" in r for r in rec["degraded_reasons"])
    clear_caches()


def test_fresh_cache_hit_declares_age_and_is_isolated(monkeypatch):
    clear_caches()
    ok_fetch = fake_fetch()
    monkeypatch.setattr(live_inputs, "_default_fetch_json",
                        lambda url, timeout: ok_fetch(url, timeout))
    live_inputs.fetch_open_meteo(29.0, 31.0)
    hit = live_inputs.fetch_open_meteo(29.0, 31.0)
    assert hit["from_cache"] is True
    assert 0.0 <= hit["cache_age_sec"] < 5.0
    assert hit["cache_ttl_sec"] == 600.0
    # Mutating the served copy must not poison the stored one.
    hit["inputs"]["t_air_c"]["value"] = -999.0
    again = live_inputs.fetch_open_meteo(29.0, 31.0)
    assert again["inputs"]["t_air_c"]["value"] != -999.0
    clear_caches()


def test_nasa_from_cache_is_propagated():
    def cached_nasa(lat, lon):
        obs = fake_nasa(lat, lon)
        obs["from_cache"] = True
        obs["retrieved_at"] = "2026-12-15T11:00:00+00:00"
        return obs

    r = live_inputs.fetch_nasa_power_inputs(30.85, 31.05,
                                            nasa_fetcher=cached_nasa, now=NOW)
    assert r["from_cache"] is True
    assert r["cache_age_sec"] == 3600.0
    assert r["stale"] is False
