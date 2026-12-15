// r13-polish contract tests: Arabic display dates, term explanations,
// keyboard coordinate parsing. Run: npm run test:polish
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtDisplayDate } from '../.test-dist/i18n.js';
import { CONCEPTS, conceptShort, parseCoordinatePair } from '../.test-dist/gis.js';

test('planting date renders with an Arabic month in the Arabic UI', () => {
  assert.equal(fmtDisplayDate('2026-11-03', 'ar'), '3 نوفمبر 2026');
  assert.equal(fmtDisplayDate('2026-01-15', 'ar'), '15 يناير 2026');
  assert.equal(fmtDisplayDate('2026-11-03', 'en'), '3 Nov 2026');
});

test('display date never invents: invalid input is null', () => {
  assert.equal(fmtDisplayDate(null, 'ar'), null);
  assert.equal(fmtDisplayDate(undefined, 'ar'), null);
  assert.equal(fmtDisplayDate('not-a-date', 'ar'), null);
  assert.equal(fmtDisplayDate('2026-02-31', 'ar'), null);
});

test('NDVI/ESI/Kc/ET0/ETc have a short first-appearance explanation', () => {
  for (const id of ['ndvi', 'esi', 'kc', 'et0', 'etc']) {
    assert.ok(CONCEPTS[id].shortAr?.length > 10, id);
    assert.ok(CONCEPTS[id].shortEn?.length > 10, id);
    assert.equal(conceptShort(id, true), CONCEPTS[id].shortAr);
  }
  assert.match(conceptShort('esi', true), /0\.5/);
  assert.match(conceptShort('kc', true), /Kc/);
});

test('keyboard coordinates: plain, Arabic digits, decimal comma', () => {
  assert.deepEqual(parseCoordinatePair('30.850650', '31.051078'), {
    ok: true, point: [30.85065, 31.051078],
  });
  assert.deepEqual(parseCoordinatePair('٣٠٫٨٥', '٣١٫٠٥'), {
    ok: true, point: [30.85, 31.05],
  });
  assert.deepEqual(parseCoordinatePair('30,85', '31,05'), {
    ok: true, point: [30.85, 31.05],
  });
});

test('keyboard coordinates: empty / garbage / out of range rejected', () => {
  assert.deepEqual(parseCoordinatePair('', '31'), { ok: false, error: 'empty' });
  assert.deepEqual(parseCoordinatePair('abc', '31'), { ok: false, error: 'not_a_number' });
  assert.deepEqual(parseCoordinatePair('30.85;31', '31'), { ok: false, error: 'not_a_number' });
  assert.deepEqual(parseCoordinatePair('91', '31'), { ok: false, error: 'out_of_range' });
  assert.deepEqual(parseCoordinatePair('30', '181'), { ok: false, error: 'out_of_range' });
});
