// R9 honest economics (local fallback mirror of the Python engine):
// unverified catalog profit never ranks, never displays as a number, and
// mutating catalog revenue/cost cannot change the recommendation.
// Run: npm run test:economics
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePriorities,
  simulateRotationStrategies,
} from '../.test-dist/fieldShiftEngine.js';
import { CROP_DATABASE } from '../.test-dist/cropDatabase.js';

const MEMORY = {
  carryoverWaterFraction: 0.5,
  stressFrequency36m: 0.2,
  accumulatedHeatLoad: 100,
  soilErrorIndex: 1,
  previousCropId: 'maize',
  hardpanDetected: false,
  salinityRiskLevel: 'normal',
};
const PRIORITIES = {
  profitWeight: 0.25, waterWeight: 0.35,
  soilHealthWeight: 0.25, climateRiskWeight: 0.15,
};

test('profit weight is excluded and disclosed', () => {
  const r = normalizePriorities(PRIORITIES);
  assert.equal(r.weights.profit, 0);
  assert.equal(r.requestedWeights.profit, 0.25);
  assert.equal(r.profitExcluded, true);
  assert.match(r.profitExclusionReason, /unverified/);
  const sum = r.weights.water + r.weights.soil + r.weights.risk;
  assert.ok(Math.abs(sum - 1) < 1e-9);
});

test('profit-only request falls back to non-financial defaults', () => {
  const r = normalizePriorities({ profitWeight: 1 });
  assert.equal(r.weights.profit, 0);
  assert.ok(r.weights.water > 0);
  assert.match(r.source, /profit_only_unverified/);
});

test('no numeric profit in local strategies; title is non-financial', () => {
  const strategies = simulateRotationStrategies(MEMORY, PRIORITIES, 30.85, 31.05, 0, 0);
  assert.equal(strategies.length, 3);
  assert.match(strategies[0].titleAr, /غير مالية/);
  assert.doesNotMatch(strategies[0].titleAr, /حسب أولوياتك/);
  for (const s of strategies) {
    assert.equal(s.totalNetProfitUsdHa, null);
    assert.equal(s.totalFertilizerSavingsEgp, null);
    assert.equal(s.isLoss, null);
    assert.doesNotMatch(s.verdictAr, /ربح تقديري|خسارة تقديرية/);
    assert.match(s.verdictAr, /الربح غير متاح/);
    assert.equal(s.assumptions[0].code, 'economics_unavailable_no_user_inputs');
    for (const season of s.seasons) assert.equal(season.netIncomeUsdHa, null);
    for (const year of s.years) assert.equal(year.netIncomeUsdHa, null);
  }
});

test('catalog revenue/cost mutation cannot change the recommendation', () => {
  const before = simulateRotationStrategies(MEMORY, PRIORITIES, 30.85, 31.05, 0, 0);
  const saved = Object.values(CROP_DATABASE).map((c) => [
    c, c.avgRevenuePerHa, c.avgCostPerHa,
    c.avgRevenueEgpPerFeddanAtPotentialYield, c.avgCostEgpPerFeddan,
  ]);
  for (const [c] of saved) {
    c.avgRevenuePerHa = c.avgRevenuePerHa * 50 + 12345;
    c.avgCostPerHa = c.avgCostPerHa * 0.01;
    c.avgRevenueEgpPerFeddanAtPotentialYield *= 50;
    c.avgCostEgpPerFeddan *= 0.01;
  }
  try {
    const after = simulateRotationStrategies(MEMORY, PRIORITIES, 30.85, 31.05, 0, 0);
    const ids = (list) => list.map((s) => s.seasons.map((x) => x.crop.id).join(','));
    assert.deepEqual(ids(after), ids(before));
    assert.deepEqual(
      after.map((s) => s.topsisRank), before.map((s) => s.topsisRank));
  } finally {
    for (const [c, rev, cost, revEgp, costEgp] of saved) {
      c.avgRevenuePerHa = rev;
      c.avgCostPerHa = cost;
      c.avgRevenueEgpPerFeddanAtPotentialYield = revEgp;
      c.avgCostEgpPerFeddan = costEgp;
    }
  }
});
