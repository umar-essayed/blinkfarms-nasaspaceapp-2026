"""R11 economics/sources/perf contracts.

Economics: catalog profit/revenue/cost never surfaces on any engine
surface, labelled or not. Profit exists only from user-entered
price/cost/expected-yield, with the inputs echoed. A grep guard keeps
the removed catalog-money paths from creeping back.

Perf: declared per-source budgets are total deadlines (retries share
them), SoilGrids foreground budget is 6 s with a background warm retry
filling the declared cache.
"""
import importlib
import os
import re
import sys
import time

import pytest

ENGINE_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
REPO_ROOT = os.path.abspath(os.path.join(ENGINE_ROOT, ".."))
if ENGINE_ROOT not in sys.path:
    sys.path.insert(0, ENGINE_ROOT)

KEY = "r11-test-engine-key"
AUTH = {"X-API-Key": KEY}


@pytest.fixture()
def client():
    import api_server
    saved = {k: os.environ.get(k) for k in
             ("ENGINE_API_KEY", "ALLOW_ANONYMOUS", "RATE_LIMIT_PER_MINUTE")}
    os.environ.update({"ENGINE_API_KEY": KEY, "ALLOW_ANONYMOUS": "false",
                       "RATE_LIMIT_PER_MINUTE": "1000"})
    importlib.reload(api_server)
    from fastapi.testclient import TestClient
    yield TestClient(api_server.app, raise_server_exceptions=False), api_server
    for k, v in saved.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v
    importlib.reload(api_server)


def _numeric_money_keys(obj, path=""):
    """Yield paths of numeric profit/revenue/cost/income values."""
    if isinstance(obj, dict):
        for k, v in obj.items():
            if (isinstance(v, (int, float)) and not isinstance(v, bool)
                    and re.search(r"profit|revenue|income", k, re.I)):
                yield f"{path}.{k}={v}"
            yield from _numeric_money_keys(v, f"{path}.{k}")
    elif isinstance(obj, list):
        for i, v in enumerate(obj):
            yield from _numeric_money_keys(v, f"{path}[{i}]")


# --- economics: user inputs only -------------------------------------------

def test_economics_without_user_inputs_raises():
    from economic_engine import calc_single_crop_economics
    with pytest.raises(ValueError, match="user-entered"):
        calc_single_crop_economics(crop_id="wheat", yield_ratio_ya_ym=0.9)
    with pytest.raises(ValueError, match="baseline_cost_egp_feddan"):
        calc_single_crop_economics(
            crop_id="wheat", yield_ratio_ya_ym=0.9, price_egp_ton=10000.0)


def test_economics_from_user_inputs_echoes_inputs_and_can_lose():
    from economic_engine import calc_single_crop_economics
    econ = calc_single_crop_economics(
        crop_id="wheat", yield_ratio_ya_ym=0.5, area_feddan=2.0,
        price_egp_ton=10000.0, baseline_cost_egp_feddan=20000.0,
        potential_yield_ton_feddan=2.0)
    assert econ["inputs"]["source"] == "user_entered"
    assert econ["inputs"]["price_egp_ton"] == 10000.0
    assert econ["net_profit_per_feddan_egp"] == 0.5 * 2.0 * 10000.0 - 20000.0
    assert econ["is_loss"] is True
    # Savings without a user-entered unit price stay unpriced (null).
    econ2 = calc_single_crop_economics(
        crop_id="wheat", yield_ratio_ya_ym=0.9,
        urea_bags_saved_per_feddan=2.0,
        price_egp_ton=10000.0, baseline_cost_egp_feddan=10000.0,
        potential_yield_ton_feddan=2.0)
    assert econ2["fertilizer_savings_egp"] is None
    assert econ2["urea_bags_saved_per_feddan"] == 2.0


def test_what_if_no_user_inputs_no_profit_number(client):
    c, _ = client
    r = c.post("/api/v1/simulate/what-if",
               json={"base_crop_id": "wheat", "water_cut_percent": 20,
                     "area_feddan": 5},
               headers=AUTH)
    assert r.status_code == 200, r.text
    body = r.json()
    assert list(_numeric_money_keys(body)) == []
    assert body["baseline"]["economics"]["status"] == "unavailable_no_user_inputs"
    assert body["delta"]["profit_diff_egp_feddan"] is None
    assert body["delta"]["yield_ratio_diff"] < 0


def test_what_if_user_inputs_transparent_profit(client):
    c, _ = client
    r = c.post("/api/v1/simulate/what-if",
               json={"base_crop_id": "wheat", "water_cut_percent": 0,
                     "heatwave_c": 0, "area_feddan": 2,
                     "user_price_egp_ton": 10000,
                     "user_cost_egp_feddan": 15000,
                     "user_expected_yield_ton_feddan": 2.0},
               headers=AUTH)
    assert r.status_code == 200, r.text
    body = r.json()
    econ = body["simulated"]["economics"]
    assert econ["status"] == "computed_from_user_inputs"
    assert econ["inputs"]["price_egp_ton"] == 10000
    # base ratio 0.95: 0.95*2*10000 - 15000 = 4000
    assert econ["net_profit_egp_feddan"] == 4000.0
    assert body["delta"]["profit_diff_egp_feddan"] == 0.0


def test_what_if_partial_user_inputs_stays_unavailable(client):
    c, _ = client
    r = c.post("/api/v1/simulate/what-if",
               json={"base_crop_id": "wheat", "user_price_egp_ton": 10000},
               headers=AUTH)
    assert r.status_code == 200, r.text
    econ = r.json()["simulated"]["economics"]
    assert econ["status"] == "unavailable_no_user_inputs"
    assert "baseline_cost_egp_feddan" in econ["missingUserInputs"]


def test_xai_rationale_has_no_invented_profit_priority(client):
    c, _ = client
    r = c.get("/api/v1/xai/rationale/wheat?soil=clay&ec=1.5", headers=AUTH)
    assert r.status_code == 200, r.text
    blob = r.text
    assert "وزن الربح" not in blob
    assert "profit priority" not in blob.lower()
    assert list(_numeric_money_keys(r.json())) == []


def test_crops_endpoints_strip_catalog_money(client):
    c, _ = client
    for path in ("/api/v1/crops", "/api/v1/crops/wheat"):
        r = c.get(path, headers=AUTH)
        assert r.status_code == 200, r.text
        for money in ("price_egp_ton", "baseline_cost_egp_feddan",
                      "market_suitability", "avgRevenue", "avgCost"):
            assert money not in r.text, f"{money} leaked via {path}"


def test_no_catalog_money_paths_in_engine_or_ui_source():
    """Grep guard: removed catalog-economics paths must not return."""
    banned = [
        r"economicsEgpEstimate", r"netProfitPerFeddanEgp",
        r"expectedRevenuePerFeddanEgp", r"avgRevenueEgp",
        r"avgRevenuePerHa", r"marketPricePerUnit",
        r"CROP_ECONOMIC_PROFILES", r"get_crop_economic_profile",
        r"DEFAULT_ECONOMIC_ASSUMPTIONS", r"LEGACY_EGP_PER_USD",
        r"profitK", r"مصدر 1", r"مصدر 2", r"مصدر 3",
        r"source 1['\"]", r"source 2['\"]", r"source 3['\"]",
    ]
    roots = [os.path.join(REPO_ROOT, "blinkengine"),
             os.path.join(REPO_ROOT, "blinkui", "src")]
    offenders = []
    for root in roots:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames
                           if d not in ("__pycache__", "node_modules", "tests")]
            for name in filenames:
                if not name.endswith((".py", ".ts", ".tsx")):
                    continue
                path = os.path.join(dirpath, name)
                if name == "master_crop_database.py":
                    continue  # CATALOG_MONEY_FIELDS strip-list itself
                text = open(path, encoding="utf-8", errors="ignore").read()
                for pattern in banned:
                    if re.search(pattern, text):
                        offenders.append(f"{os.path.relpath(path, REPO_ROOT)}: {pattern}")
    assert offenders == [], "catalog-money/source-number paths returned:\n" + "\n".join(offenders)


# --- perf budgets ------------------------------------------------------------

def test_declared_source_budgets():
    import live_data
    import live_inputs
    assert live_inputs.SOILGRIDS_TIMEOUT_SEC == 3.5  # r13 tightened, bg warm unchanged
    assert live_inputs.SOILGRIDS_WARM_TIMEOUT_SEC == 30.0
    assert live_data.SOILGRIDS_TIMEOUT_SEC == 8.0
    assert live_data.MODIS_TIMEOUT_SEC == 12.0
    assert live_data.STAC_TIMEOUT_SEC == 8.0
    assert live_data.TITILER_TIMEOUT_SEC == 6.0


def test_bundle_fetch_deadline_bounds_retries():
    """A hanging upstream costs the declared budget once, not per attempt."""
    import live_data

    def hanging_opener(req, timeout=None):
        time.sleep(timeout)  # socket that only answers at its timeout
        raise TimeoutError("simulated hang")

    t0 = time.monotonic()
    with pytest.raises(live_data.LiveDataError):
        live_data._fetch_json("https://example.invalid/x", timeout=0.6,
                              opener=hanging_opener, sleep=lambda s: None)
    elapsed = time.monotonic() - t0
    assert elapsed < 1.2, f"retries escaped the deadline: {elapsed:.2f}s"


def test_background_warm_fills_cache_after_timeout(monkeypatch):
    import live_inputs
    live_inputs.clear_caches()
    monkeypatch.delenv("BLINK_DISABLE_BG_WARM", raising=False)
    calls = {"n": 0}
    good_payload = {"properties": {"layers": []}}

    def fake_retry(url, timeout_sec):
        calls["n"] += 1
        if timeout_sec <= live_inputs.SOILGRIDS_TIMEOUT_SEC:
            raise TimeoutError("foreground budget exceeded")
        return good_payload

    monkeypatch.setattr(live_inputs, "_fetch_with_retry", fake_retry)
    monkeypatch.setattr(live_inputs, "parse_soilgrids",
                        lambda payload, ts: {"inputs": {}, "soil_profile": {}})
    with pytest.raises(TimeoutError):
        live_inputs.fetch_soilgrids(30.8, 31.0)
    # Warm thread retries with the long budget and stores the result.
    deadline = time.monotonic() + 5
    hit = None
    while time.monotonic() < deadline:
        hit = live_inputs._cached_result("sg:30.800:31.000",
                                         live_inputs.SOILGRIDS_CACHE_TTL_SEC)
        if hit is not None:
            break
        time.sleep(0.05)
    assert hit is not None, "background warm never filled the cache"
    assert hit["from_cache"] is True
    assert hit["cache_ttl_sec"] == live_inputs.SOILGRIDS_CACHE_TTL_SEC
    live_inputs.clear_caches()
