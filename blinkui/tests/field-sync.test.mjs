// Field identity/boot contract (r11). Pure resolver tests: the same
// decision dashboard, chat, fields, map and profile all consume.
// Run: npm run test:fields
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { resolveBootField, newestAccountField } =
  require('../.test-dist/fieldSync.js');
const { rotationWizardFieldKey } = require('../.test-dist/flow.js');
const { validatePolygonBoundary } = require('../.test-dist/fieldPresets.js');

const POLY = [[30.85, 31.05], [30.85, 31.06], [30.86, 31.06], [30.86, 31.05]];
const POLY2 = [[30.38, 30.52], [30.38, 30.53], [30.39, 30.53], [30.39, 30.52]];

const accountField = (id, updatedAt, polygon = POLY) => ({
  id, name: `field-${id}`, latitude: 30.85, longitude: 31.05,
  areaFeddan: 10, presetId: null, polygon, wizard: null,
  priorities: null, createdAt: '2026-01-01T00:00:00Z', updatedAt,
});
const device = (over = {}) => ({
  kind: 'none', ownerTag: null, accountFieldId: null, name: null,
  polygon: null, cropId: null, plantingDate: null, storedAreaFeddan: null,
  ...over,
});
const ownDevice = (over = {}) => device({
  kind: 'ok', ownerTag: 'id:me', name: 'mine', polygon: POLY, ...over,
});
const boot = (over = {}) => resolveBootField({
  device: device(), selectedPresetId: null, ownerKey: 'id:me',
  accountFields: [], allowSampleFallback: true, ...over,
});

test('no device + account fields: newest account field adopted, written', () => {
  const older = accountField('a', '2026-01-02T00:00:00Z');
  const newer = accountField('b', '2026-01-03T00:00:00Z', POLY2);
  const d = boot({ accountFields: [older, newer] });
  assert.equal(d.kind, 'account');
  assert.equal(d.field.id, 'b');
  assert.equal(d.writeDevice, true);
  assert.equal(newestAccountField([newer, older]).id, 'b');
});

test('sample only when confirmed field-less; unknown is not empty', () => {
  const confirmed = boot({ accountFields: [] });
  assert.equal(confirmed.kind, 'sample');
  assert.equal(confirmed.confirmedNoFields, true);
  const offline = boot({ accountFields: null });
  assert.equal(offline.kind, 'sample');
  assert.equal(offline.confirmedNoFields, false);
  const chat = boot({ accountFields: [], allowSampleFallback: false });
  assert.equal(chat.kind, 'none');
  assert.equal(chat.confirmedNoFields, true);
});

test('own device field refreshed from its server record by id', () => {
  const record = accountField('a', '2026-01-02T00:00:00Z', POLY2);
  const d = boot({
    device: ownDevice({ accountFieldId: 'a' }),
    selectedPresetId: 'custom',
    accountFields: [record],
  });
  assert.equal(d.kind, 'device');
  assert.equal(d.accountField.id, 'a');
  assert.equal(d.refreshDevice, true);
});

test('ghost: own device record deleted elsewhere is cleaned, next field adopted', () => {
  const other = accountField('b', '2026-01-03T00:00:00Z', POLY2);
  const d = boot({
    device: ownDevice({ accountFieldId: 'gone' }),
    selectedPresetId: 'custom',
    accountFields: [other],
  });
  assert.equal(d.kind, 'account');
  assert.equal(d.field.id, 'b');
  assert.equal(d.clearGhost, true);
  const empty = boot({
    device: ownDevice({ accountFieldId: 'gone' }),
    selectedPresetId: 'custom',
    accountFields: [],
  });
  assert.equal(empty.kind, 'sample');
  assert.equal(empty.clearGhost, true);
  assert.equal(empty.confirmedNoFields, true);
});

test("another user's device field: never shown, never overwritten", () => {
  const theirs = ownDevice({ ownerTag: 'id:them', accountFieldId: 'x' });
  const mine = accountField('b', '2026-01-03T00:00:00Z', POLY2);
  const d = boot({
    device: theirs, selectedPresetId: 'custom', accountFields: [mine],
  });
  assert.equal(d.kind, 'account');
  assert.equal(d.field.id, 'b');
  assert.equal(d.writeDevice, false);
  assert.equal(d.clearGhost, false);
  const none = boot({
    device: theirs, selectedPresetId: 'custom', accountFields: [],
  });
  assert.equal(none.kind, 'sample');
  assert.equal(none.clearGhost, false);
});

test('explicit sample respected only with own device field present', () => {
  const deliberate = boot({
    device: ownDevice({ accountFieldId: 'a' }),
    selectedPresetId: 'nile_delta',
    accountFields: [accountField('a', '2026-01-02T00:00:00Z')],
  });
  assert.equal(deliberate.kind, 'sample');
  assert.equal(deliberate.presetId, 'nile_delta');
  // Leftover sample selection, no own field: account field wins.
  const leftover = boot({
    selectedPresetId: 'nile_delta',
    accountFields: [accountField('a', '2026-01-02T00:00:00Z')],
  });
  assert.equal(leftover.kind, 'account');
});

test('legacy untagged: claimed on match / confirmed-empty, untouched when unmatched', () => {
  const legacy = ownDevice({ ownerTag: null });
  const match = boot({
    device: legacy, selectedPresetId: 'custom',
    accountFields: [accountField('a', '2026-01-02T00:00:00Z')],
  });
  assert.equal(match.kind, 'device');
  assert.equal(match.accountField.id, 'a');
  assert.equal(match.refreshDevice, true);

  const unmatched = boot({
    device: legacy, selectedPresetId: 'custom',
    accountFields: [accountField('b', '2026-01-02T00:00:00Z', POLY2)],
  });
  assert.equal(unmatched.kind, 'account');
  assert.equal(unmatched.writeDevice, false);

  const claim = boot({
    device: legacy, selectedPresetId: 'custom', accountFields: [],
  });
  assert.equal(claim.kind, 'device');
  assert.equal(claim.refreshDevice, true);

  const offline = boot({
    device: legacy, selectedPresetId: 'custom', accountFields: null,
  });
  assert.equal(offline.kind, 'device');
  assert.equal(offline.refreshDevice, false);
});

test('own device-only field kept while account has other fields', () => {
  const d = boot({
    device: ownDevice(),
    selectedPresetId: 'custom',
    accountFields: [accountField('b', '2026-01-02T00:00:00Z', POLY2)],
  });
  assert.equal(d.kind, 'device');
  assert.equal(d.accountField, null);
});

test('corrupt own device data is cleaned, then account/sample', () => {
  const d = boot({
    device: device({ kind: 'corrupt', ownerTag: 'id:me' }),
    selectedPresetId: 'custom',
    accountFields: [accountField('a', '2026-01-02T00:00:00Z')],
  });
  assert.equal(d.kind, 'account');
  assert.equal(d.clearGhost, true);
});

test('wizard key is the account id: stable across rename + boundary edit', () => {
  const before = rotationWizardFieldKey({
    accountFieldId: 'a', name: 'old', polygon: POLY,
  });
  const after = rotationWizardFieldKey({
    accountFieldId: 'a', name: 'renamed', polygon: POLY2,
  });
  assert.equal(before, 'account:a');
  assert.equal(before, after);
  // Legacy keys still differ by boundary (migration source only).
  assert.notEqual(
    rotationWizardFieldKey({ name: 'x', polygon: POLY }),
    rotationWizardFieldKey({ name: 'x', polygon: POLY2 }));
});

test('bowtie boundary rejected client-side; real ring accepted', () => {
  const bowtie = [[30.85, 31.05], [30.86, 31.06], [30.85, 31.06], [30.86, 31.05]];
  const bad = validatePolygonBoundary(bowtie);
  assert.equal(bad.valid, false);
  assert.equal(bad.error, 'self_intersecting');
  const good = validatePolygonBoundary(POLY);
  assert.equal(good.valid, true);
  assert.ok(good.areaFeddan > 0);
});
