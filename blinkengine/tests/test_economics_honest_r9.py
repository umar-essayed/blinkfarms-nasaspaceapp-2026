"""R9 honest economics: unverified catalog profit never ranks or displays.

Catalog prices/costs are unverified estimates (source=unknown, as_of=null).
These tests prove: (1) profit weight is excluded from generation + TOPSIS,
(2) mutating every catalog price/cost cannot change the ranking or the
recommended rotation, (3) no numeric profit appears in the outputs, and
(4) the declared assumptions are surfaced instead.
"""
import copy
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from crop_rotation_engine import (  # noqa: E402
    ROTATION_CROPS,
    economics_unavailable,
    normalize_priorities,
    run_rotation_simulation,
)
import master_crop_database  # noqa: E402

PRIORITIES = {"profitWeight": 0.25, "waterWeight": 0.35,
              "soilHealthWeight": 0.25, "climateRiskWeight": 0.15}
MEMORY = {"previousCropId": "maize"}


def _simulate(priorities=PRIORITIES):
    return run_rotation_simulation(
        30.85, 31.05, priorities=priorities,
        field_memory=dict(MEMORY), area_feddan=5.0)


def test_profit_weight_excluded_and_disclosed():
    prio = normalize_priorities(PRIORITIES)
    assert prio["weights"]["profit"] == 0.0
    assert abs(sum(prio["weights"].values()) - 1.0) < 1e-9
    assert prio["requested_weights"]["profit"] == 0.25
    assert prio["profit_excluded"] is True
    assert "unverified" in prio["profit_exclusion_reason"]


def test_profit_only_request_falls_back_to_non_financial_defaults():
    prio = normalize_priorities({"profit": 1})
    assert prio["weights"]["profit"] == 0.0
    assert prio["weights"]["water"] > 0
    assert prio["source"].startswith("user_profit_only_unverified")


def test_no_numeric_profit_anywhere_in_rotation_output():
    res = _simulate()
    assert res["topsis"]["criteria"] == [
        "waterSavedPercent (+)", "soilHealthProxy (+)",
        "failureRiskPercent (-)"]
    assert res["topsis"]["excludedCriteria"][0]["criterion"] == "netProfitUsdHa"
    assert res["prioritiesUsed"]["weights"]["profit"] == 0.0
    assert res["prioritiesUsed"]["profitExcluded"] is True
    for entry in res["topsis"]["ranking"]:
        assert entry["totalNetProfitUsdHa"] is None
    for strategy in res["strategies"]:
        assert strategy["totalNetProfitUsdHa"] is None
        assert strategy["net_profit_usd_ha"] is None
        assert strategy["totalFertilizerSavingsEgp"] is None
        assert strategy["isLoss"] is None
        assert strategy["economics"]["status"] == "unavailable_no_user_inputs"
        assert strategy["economics"]["cumulative_net_profit_usd_ha"] is None
        assert "غير مالية" in strategy["titleAr"] or strategy["id"] != "balanced"
        assert "ربح تقديري" not in strategy["verdictAr"]
        assert "خسارة تقديرية" not in strategy["verdictAr"]
        for season in strategy["seasons"]:
            assert season["netIncomeUsdHa"] is None
            assert season["economics"]["status"] == "unavailable_no_user_inputs"
            for money_key in ("net_profit_per_feddan_egp",
                              "gross_revenue_per_feddan_egp",
                              "water_pumping_savings_egp"):
                assert money_key not in season["economics"]
            for money_key in ("avgRevenuePerHa", "avgCostPerHa",
                              "avgCostEgpPerFeddan"):
                assert money_key not in season["crop"]
        for year in strategy["years"]:
            assert year["netIncomeUsdHa"] is None
    balanced = res["strategies"][0]
    assert balanced["id"] == "balanced"
    assert "حسب أولوياتك" not in balanced["titleAr"]
    assert "الربح غير متاح" in balanced["verdictAr"]


def test_assumptions_surfaced_with_unknown_source_and_no_date():
    # r11: no catalog assumption values surface at all — only the
    # user inputs that would have to be entered for a profit to exist.
    block = economics_unavailable()
    assert block["source"] == "none"
    assert block["as_of"] is None
    assert block["quality"] == "unavailable"
    assert block["profitIncludedInRanking"] is False
    assert block["excludedCosts"]
    assert "assumptions" not in block
    assert block["requiredUserInputs"] == [
        "price_egp_ton", "baseline_cost_egp_feddan",
        "potential_yield_ton_feddan"]
    res = _simulate()
    assert res["assumptions"][0]["code"] == "economics_unavailable_no_user_inputs"
    assert res["economics"]["status"] == "unavailable_no_user_inputs"


def test_catalog_price_mutation_cannot_change_ranking_or_recommendation():
    before = _simulate()
    # Mutate every catalog price/cost the economics path could read.
    saved_rotation = {}
    for cid, crop in ROTATION_CROPS.items():
        saved_rotation[cid] = {k: crop.get(k) for k in (
            "avgCostEgpPerFeddan", "avgRevenueEgpPerFeddanAtPotentialYield",
            "avgCostPerHa", "avgRevenuePerHa", "price_egp_ton",
            "baseline_cost_egp_feddan")}
        for key in saved_rotation[cid]:
            if isinstance(crop.get(key), (int, float)):
                crop[key] = crop[key] * 50 + 12345
    saved_catalog = {}
    for cid, crop in master_crop_database.CROPS_BY_ID.items():
        saved_catalog[cid] = (crop.get("price_egp_ton"),
                              crop.get("baseline_cost_egp_feddan"))
        if isinstance(crop.get("price_egp_ton"), (int, float)):
            crop["price_egp_ton"] = crop["price_egp_ton"] * 50 + 999
        if isinstance(crop.get("baseline_cost_egp_feddan"), (int, float)):
            crop["baseline_cost_egp_feddan"] = (
                crop["baseline_cost_egp_feddan"] * 0.01)
    try:
        after = _simulate()
    finally:
        for cid, values in saved_rotation.items():
            ROTATION_CROPS[cid].update(
                {k: v for k, v in values.items() if v is not None})
        for cid, (price, cost) in saved_catalog.items():
            master_crop_database.CROPS_BY_ID[cid]["price_egp_ton"] = price
            master_crop_database.CROPS_BY_ID[cid][
                "baseline_cost_egp_feddan"] = cost
    assert [s["crops"] for s in after["strategies"]] == \
        [s["crops"] for s in before["strategies"]]
    assert [r["crops"] for r in after["topsis"]["ranking"]] == \
        [r["crops"] for r in before["topsis"]["ranking"]]
    assert [r["topsisCloseness"] for r in after["topsis"]["ranking"]] == \
        [r["topsisCloseness"] for r in before["topsis"]["ranking"]]
    assert after["strategies"][0]["totalNetProfitUsdHa"] is None


def test_profit_priority_value_cannot_change_ranking():
    low = _simulate({"profitWeight": 0.0, "waterWeight": 0.35,
                     "soilHealthWeight": 0.25, "climateRiskWeight": 0.15})
    high = _simulate({"profitWeight": 0.95, "waterWeight": 0.35,
                      "soilHealthWeight": 0.25, "climateRiskWeight": 0.15})
    assert [s["crops"] for s in high["strategies"]] == \
        [s["crops"] for s in low["strategies"]]
    assert copy.deepcopy(high["topsis"]["ranking"]) == \
        copy.deepcopy(low["topsis"]["ranking"])
