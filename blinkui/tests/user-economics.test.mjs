import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { parseUserEconomicsInputs, computeUserEconomics } =
  require('../.test-dist/userEconomics.js');

test('all three user inputs compute revenue/profit with inputs echoed', () => {
  const inputs = parseUserEconomicsInputs('20000', '30000', '2.5');
  assert.deepEqual(inputs, {
    priceEgpPerTon: 20000, costEgpPerFeddan: 30000, expectedYieldTonPerFeddan: 2.5,
  });
  const r = computeUserEconomics(inputs, 4);
  assert.equal(r.revenueEgpPerFeddan, 50000);
  assert.equal(r.profitEgpPerFeddan, 20000);
  assert.equal(r.profitTotalEgp, 80000);
  assert.equal(r.source, 'user_entered_only');
  assert.deepEqual(r.inputs, inputs);
});

test('missing/impossible input is unavailable, never substituted', () => {
  assert.equal(parseUserEconomicsInputs('', '30000', '2.5'), null);
  assert.equal(parseUserEconomicsInputs('20000', '', '2.5'), null);
  assert.equal(parseUserEconomicsInputs('20000', '30000', ''), null);
  assert.equal(parseUserEconomicsInputs('abc', '30000', '2.5'), null);
  assert.equal(parseUserEconomicsInputs('-1', '30000', '2.5'), null);
  assert.equal(parseUserEconomicsInputs('0', '30000', '2.5'), null);
  assert.equal(parseUserEconomicsInputs('20000', '30000', '0'), null);
  assert.equal(parseUserEconomicsInputs('99999999', '30000', '2.5'), null);
});

test('explicit zero cost and unknown area stay honest', () => {
  const inputs = parseUserEconomicsInputs('10000', '0', '1');
  const r = computeUserEconomics(inputs, null);
  assert.equal(r.profitEgpPerFeddan, 10000);
  assert.equal(r.profitTotalEgp, null);
  const loss = computeUserEconomics(
    parseUserEconomicsInputs('10000', '50000', '1'), 2);
  assert.equal(loss.profitEgpPerFeddan, -40000);
  assert.equal(loss.profitTotalEgp, -80000);
});
