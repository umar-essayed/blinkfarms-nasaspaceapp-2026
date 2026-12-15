// Scouting-pin pure contract tests. Run: npm run test:scouting
// (compiles lib/scoutingPins.ts first). Server/ownership behaviour is
// proven against a real server by scripts/e2e-scouting-pins.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyPinPosition,
  parseScoutingPinInput,
  pointInPolygon,
  sniffPhotoType,
  SCOUTING_NOTE_MAX_CHARS,
} from '../.test-dist/scoutingPins.js';

const NOW = Date.UTC(2026, 11, 15, 12, 0, 0);
const RING = [[30.85, 31.05], [30.85, 31.06], [30.86, 31.06], [30.86, 31.05]];
const FIELD = { latitude: 30.855, longitude: 31.055, areaFeddan: 253, polygon: RING };

test('create: valid pin parses, note trimmed, date-only anchored at noon UTC', () => {
  const r = parseScoutingPinInput(
    { latitude: 30.855, longitude: 31.055, note: '  اصفرار في الركن  ', observedAt: '2026-12-14' },
    false, NOW);
  assert.equal(r.ok, true);
  assert.equal(r.value.note, 'اصفرار في الركن');
  assert.equal(r.value.observedAt, '2026-12-14T12:00:00.000Z');
});

test('create: omitted note/date default to empty note and server-now (null)', () => {
  const r = parseScoutingPinInput({ latitude: 30.855, longitude: 31.055 }, false, NOW);
  assert.equal(r.ok, true);
  assert.equal(r.value.note, '');
  assert.equal(r.value.observedAt, null);
});

test('impossible coordinates are rejected, never clipped', () => {
  for (const body of [
    { latitude: 91, longitude: 31 },
    { latitude: 30, longitude: 181 },
    { latitude: Number.NaN, longitude: 31 },
    { latitude: '30.85', longitude: 31.05 },
    { latitude: 0, longitude: 0 },
    { longitude: 31.05 },
    { latitude: 30.85 },
  ]) {
    const r = parseScoutingPinInput(body, false, NOW);
    assert.equal(r.ok, false, JSON.stringify(body));
    assert.equal(r.error, 'invalid_coordinates');
  }
});

test('note limits: over-length and control characters rejected', () => {
  const long = parseScoutingPinInput(
    { latitude: 30.855, longitude: 31.055, note: 'x'.repeat(SCOUTING_NOTE_MAX_CHARS + 1) },
    false, NOW);
  assert.equal(long.ok, false);
  assert.equal(long.error, 'note_too_long');
  const ctrl = parseScoutingPinInput(
    { latitude: 30.855, longitude: 31.055, note: 'bad\u0000note' }, false, NOW);
  assert.equal(ctrl.ok, false);
  assert.equal(ctrl.error, 'invalid_note');
  const notString = parseScoutingPinInput(
    { latitude: 30.855, longitude: 31.055, note: 42 }, false, NOW);
  assert.equal(notString.ok, false);
});

test('observedAt: future and pre-2000 dates rejected, today accepted', () => {
  for (const observedAt of ['2027-06-01', '1999-12-31', 'not-a-date', '2026-13-40']) {
    const r = parseScoutingPinInput(
      { latitude: 30.855, longitude: 31.055, observedAt }, false, NOW);
    assert.equal(r.ok, false, observedAt);
    assert.equal(r.error, 'invalid_observed_at');
  }
  const today = parseScoutingPinInput(
    { latitude: 30.855, longitude: 31.055, observedAt: '2026-12-15' }, false, NOW);
  assert.equal(today.ok, true);
});

test('patch: one-axis move and empty patch rejected', () => {
  assert.equal(parseScoutingPinInput({ latitude: 30.9 }, true, NOW).ok, false);
  assert.equal(parseScoutingPinInput({}, true, NOW).error, 'empty_patch');
  const noteOnly = parseScoutingPinInput({ note: 'تحديث' }, true, NOW);
  assert.equal(noteOnly.ok, true);
  assert.equal(noteOnly.value.note, 'تحديث');
});

test('pointInPolygon: centre inside, far point outside', () => {
  assert.equal(pointInPolygon([30.855, 31.055], RING), true);
  assert.equal(pointInPolygon([30.9, 31.055], RING), false);
  assert.equal(pointInPolygon([30.855, 31.0], RING), false);
});

test('classify: inside boundary is inside with distance 0', () => {
  const p = classifyPinPosition(30.855, 31.055, FIELD);
  assert.deepEqual(p, { insideField: true, distanceToFieldM: 0, allowed: true });
});

test('classify: just outside boundary is allowed but declared outside', () => {
  // ~110 m north of the top edge (0.001 deg lat).
  const p = classifyPinPosition(30.861, 31.055, FIELD);
  assert.equal(p.insideField, false);
  assert.ok(p.distanceToFieldM > 50 && p.distanceToFieldM < 200, `d=${p.distanceToFieldM}`);
  assert.equal(p.allowed, true);
});

test('classify: kilometres away is refused', () => {
  const p = classifyPinPosition(30.95, 31.055, FIELD); // ~10 km north
  assert.equal(p.insideField, false);
  assert.ok(p.distanceToFieldM > 5000, `d=${p.distanceToFieldM}`);
  assert.equal(p.allowed, false);
});

test('classify: no boundary judges against centre, inside unknown (null)', () => {
  const noPoly = { latitude: 30.855, longitude: 31.055, areaFeddan: null, polygon: null };
  const near = classifyPinPosition(30.856, 31.055, noPoly); // ~110 m
  assert.equal(near.insideField, null);
  assert.equal(near.allowed, true);
  const far = classifyPinPosition(30.9, 31.055, noPoly); // ~5 km
  assert.equal(far.insideField, null);
  assert.equal(far.allowed, false);
});

test('classify: malformed stored polygon falls back to centre, never crashes', () => {
  const bad = { latitude: 30.855, longitude: 31.055, areaFeddan: 10, polygon: [['x', 1]] };
  const p = classifyPinPosition(30.855, 31.055, bad);
  assert.equal(p.insideField, null);
  assert.equal(p.allowed, true);
});

test('sniffPhotoType: magic bytes decide', () => {
  assert.equal(sniffPhotoType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0])), 'jpeg');
  assert.equal(
    sniffPhotoType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    'png');
  assert.equal(
    sniffPhotoType(new Uint8Array([
      0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
    ])),
    'webp');
  // HTML/script disguised as an image, empty, and truncated headers.
  assert.equal(sniffPhotoType(new TextEncoder().encode('<script>alert(1)')), null);
  assert.equal(sniffPhotoType(new Uint8Array([])), null);
  assert.equal(sniffPhotoType(new Uint8Array([0xff, 0xd8])), null);
  assert.equal(
    sniffPhotoType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45])),
    null, 'RIFF/WAVE is audio, not a photo');
});
