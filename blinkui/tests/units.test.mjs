// Area-unit preference tests. Run: npm run test:units (compiles first)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AREA_UNIT_KEY,
  convertAreaFeddan,
  formatArea,
  formatAreaValue,
  readAreaUnit,
  writeAreaUnit,
} from '../.test-dist/units.js';

const fakeStorage = (initial = {}) => {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, v),
    map,
  };
};

test('conversion uses the geometry constant: 1 feddan = 4200.83 m² = 0.420083 ha', () => {
  assert.equal(convertAreaFeddan(1, 'feddan'), 1);
  assert.equal(convertAreaFeddan(1, 'sqm'), 4200.83);
  assert.ok(Math.abs(convertAreaFeddan(1, 'hectare') - 0.420083) < 1e-9);
  assert.ok(Math.abs(convertAreaFeddan(10, 'hectare') - 4.20083) < 1e-9);
});

test('null / non-finite areas stay null, never 0', () => {
  assert.equal(convertAreaFeddan(null, 'sqm'), null);
  assert.equal(convertAreaFeddan(undefined, 'hectare'), null);
  assert.equal(convertAreaFeddan(NaN, 'feddan'), null);
  assert.equal(formatAreaValue(null, 'feddan'), null);
  assert.equal(formatArea(null, 'sqm', true), null);
});

test('formatting: western digits, m² grouped without decimals', () => {
  assert.equal(formatAreaValue(2.5, 'feddan'), '2.50');
  assert.equal(formatAreaValue(2.5, 'hectare'), '1.05');
  assert.equal(formatAreaValue(2.5, 'sqm'), '10,502');
  assert.equal(formatArea(1, 'sqm', true), '4,201 م²');
  assert.equal(formatArea(1, 'hectare', false), '0.42 hectare');
});

test('preference persists and corrupt values fall back to feddan', () => {
  const storage = fakeStorage();
  assert.equal(readAreaUnit(storage), 'feddan');
  writeAreaUnit('hectare', storage);
  assert.equal(storage.map.get(AREA_UNIT_KEY), 'hectare');
  assert.equal(readAreaUnit(storage), 'hectare');
  writeAreaUnit('sqm', storage);
  assert.equal(readAreaUnit(storage), 'sqm');
  assert.equal(readAreaUnit(fakeStorage({ [AREA_UNIT_KEY]: 'acre' })), 'feddan');
  assert.equal(readAreaUnit(fakeStorage({ [AREA_UNIT_KEY]: '{broken' })), 'feddan');
  assert.equal(readAreaUnit(null), 'feddan');
});
