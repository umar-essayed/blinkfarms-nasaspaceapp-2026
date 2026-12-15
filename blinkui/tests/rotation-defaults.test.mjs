// r13 value-first rotation: declared assumptions, inline edits, wizard
// answers keep working, profit never ranked. Node strips types from the
// imported .ts (its only import is `import type`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRIORITY_WEIGHTS,
  hasInlineOverrides,
  inlineOverridesStorageKey,
  memoryPatchForInputs,
  parseInlineOverrides,
  prioritiesForInputs,
  resolveRotationInputs,
} from '../src/lib/rotationDefaults.ts';

const baseMemory = {
  carryoverWaterFraction: 0.65,
  stressFrequency36m: 0.15,
  accumulatedHeatLoad: 1100,
  soilErrorIndex: 0.88,
  previousCropId: 'berseem',
  hardpanDetected: false,
  salinityRiskLevel: 'normal',
};
const wizardAnswers = {
  cropCategory: 'legumes',
  primaryPriority: 'water',
  previousCrop: 'maize',
  soilType: 'sandy',
  irrigationType: 'drip',
  subsoilIssue: 'salinity',
  areaFeddan: 12,
  marketTarget: 'local',
};
const fallback = { profitWeight: 0, waterWeight: 0.47, soilHealthWeight: 0.33, climateRiskWeight: 0.2 };

test('first visit: value from declared assumptions, nothing faked as answered', () => {
  const inputs = resolveRotationInputs({
    wizardAnswers: null, overrides: {}, baseMemory,
  });
  assert.equal(inputs.goal.value, null);
  assert.equal(inputs.goal.source, 'default');
  assert.equal(inputs.previousCrop.value, 'berseem');
  assert.equal(inputs.previousCrop.source, 'assumption');
  assert.equal(inputs.irrigationType.value, null);
  assert.equal(inputs.soilType.value, null);
  assert.equal(inputs.subsoilIssue.value, 'none');
  assert.equal(inputs.subsoilIssue.source, 'assumption');
  assert.equal(inputs.cropCategory.value, 'all');
  assert.equal(inputs.hasAssumptions, true);
  // No stated goal -> balanced fallback weights, profit still 0.
  assert.deepEqual(prioritiesForInputs(inputs, fallback), fallback);
  // Assumptions add no memory patch: the labelled base stands as-is.
  assert.deepEqual(memoryPatchForInputs(inputs), {});
});

test('saved wizard answers drive everything, labelled as the user answer', () => {
  const inputs = resolveRotationInputs({
    wizardAnswers, overrides: {}, baseMemory,
  });
  for (const key of ['goal', 'previousCrop', 'irrigationType', 'soilType', 'subsoilIssue', 'cropCategory']) {
    assert.equal(inputs[key].source, 'wizard', key);
  }
  assert.equal(inputs.hasAssumptions, false);
  assert.deepEqual(prioritiesForInputs(inputs, fallback), PRIORITY_WEIGHTS.water);
  const patch = memoryPatchForInputs(inputs);
  assert.equal(patch.previousCropId, 'maize');
  assert.equal(patch.soilType, 'sandy');
  assert.equal(patch.carryoverWaterFraction, 0.7);
  assert.equal(patch.salinityRiskLevel, 'moderate');
});

test('inline edit wins over wizard and assumption, per key only', () => {
  const inputs = resolveRotationInputs({
    wizardAnswers,
    overrides: { goal: 'soil', previousCrop: 'unknown' },
    baseMemory,
  });
  assert.equal(inputs.goal.value, 'soil');
  assert.equal(inputs.goal.source, 'inline');
  assert.deepEqual(prioritiesForInputs(inputs, fallback), PRIORITY_WEIGHTS.soil);
  // "Not sure" clears the assumed predecessor instead of keeping it.
  assert.equal(memoryPatchForInputs(inputs).previousCropId, 'unknown');
  // Untouched keys still come from the wizard.
  assert.equal(inputs.irrigationType.source, 'wizard');
});

test('inline-only first visit: stated keys patch memory, rest stay assumptions', () => {
  const inputs = resolveRotationInputs({
    wizardAnswers: null,
    overrides: { irrigationType: 'flood', soilType: 'heavy_clay', subsoilIssue: 'hardpan' },
    baseMemory,
  });
  const patch = memoryPatchForInputs(inputs);
  assert.equal(patch.carryoverWaterFraction, 0.45);
  assert.equal(patch.soilType, 'heavy_clay');
  assert.equal(patch.hardpanDetected, true);
  assert.equal(patch.previousCropId, undefined);
  assert.equal(inputs.previousCrop.source, 'assumption');
});

test('unknown/other statements invent no efficiency, soil, or diagnosis', () => {
  const inputs = resolveRotationInputs({
    wizardAnswers: null,
    overrides: { irrigationType: 'unknown', soilType: 'unknown', subsoilIssue: 'unknown' },
    baseMemory,
  });
  assert.deepEqual(memoryPatchForInputs(inputs), {});
});

test('profit weight is 0 for every goal, including the profit goal', () => {
  for (const goal of Object.keys(PRIORITY_WEIGHTS)) {
    assert.equal(PRIORITY_WEIGHTS[goal].profitWeight, 0, goal);
    const sum = Object.values(PRIORITY_WEIGHTS[goal]).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `${goal} weights sum to 1`);
  }
});

test('stored inline overrides parse strictly; garbage drops out', () => {
  assert.deepEqual(parseInlineOverrides(null), {});
  assert.deepEqual(parseInlineOverrides('not json'), {});
  assert.deepEqual(parseInlineOverrides('{"goal":"water","soilType":"lava","x":1}'),
    { goal: 'water' });
  assert.deepEqual(
    parseInlineOverrides(JSON.stringify({ previousCrop: 'wheat', cropCategory: 'cereals' })),
    { previousCrop: 'wheat', cropCategory: 'cereals' });
  assert.equal(hasInlineOverrides({}), false);
  assert.equal(hasInlineOverrides({ goal: 'water' }), true);
  assert.match(inlineOverridesStorageKey('account:abc'), /account:abc$/);
});

test('regional hardpan/salinity assumptions are declared, not hidden', () => {
  const hardpan = resolveRotationInputs({
    wizardAnswers: null, overrides: {},
    baseMemory: { ...baseMemory, hardpanDetected: true },
  });
  assert.equal(hardpan.subsoilIssue.value, 'hardpan');
  assert.equal(hardpan.subsoilIssue.source, 'assumption');
  const saline = resolveRotationInputs({
    wizardAnswers: null, overrides: {},
    baseMemory: { ...baseMemory, salinityRiskLevel: 'moderate' },
  });
  assert.equal(saline.subsoilIssue.value, 'salinity');
  assert.equal(saline.subsoilIssue.source, 'assumption');
});
