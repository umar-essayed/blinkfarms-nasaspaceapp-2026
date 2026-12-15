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

// --- r11: per-area derived quantities + input round-trip -------------------
import {
  areaInputValue,
  convertAreaToFeddan,
  convertPerArea,
  convertPerFeddan,
  formatPerArea,
  formatPerAreaValue,
  formatQuantity,
  perAreaLabel,
} from '../.test-dist/units.js';

test('per-area: m³/feddan becomes m³/hectare and m³/m² consistently', () => {
  // 500 m³/feddan = 500 * 10000/4200.83 = 1190.25 m³/ha = 0.119 m³/m²
  assert.ok(Math.abs(convertPerFeddan(500, 'hectare') - 1190.25) < 0.01);
  assert.ok(Math.abs(convertPerFeddan(500, 'sqm') - 0.11902) < 0.0001);
  assert.equal(convertPerFeddan(500, 'feddan'), 500);
  assert.equal(formatPerArea(500, 'feddan', true, 'م³', 'm³'), '500 م³/فدان');
  assert.equal(formatPerArea(500, 'hectare', true, 'م³', 'm³'), '1,190 م³/هكتار');
  assert.equal(formatPerArea(500, 'sqm', true, 'م³', 'm³'), '0.119 م³/م²');
  assert.equal(formatPerArea(500, 'hectare', false, 'م³', 'm³'), '1,190 m³/hectare');
});

test('per-area from hectare source (kg N/ha, m³/ha catalog values)', () => {
  assert.ok(Math.abs(convertPerArea(100, 'hectare', 'feddan') - 42.0083) < 1e-6);
  assert.equal(convertPerArea(100, 'hectare', 'hectare'), 100);
  assert.ok(Math.abs(convertPerArea(100, 'hectare', 'sqm') - 0.01) < 1e-9);
  assert.equal(perAreaLabel('كجم N', 'kg N', 'feddan', true), 'كجم N/فدان');
});

test('per-area money/bags: never collapses to 0, null stays null', () => {
  assert.equal(formatPerAreaValue(45000, 'hectare'), '107,122');
  assert.equal(formatPerAreaValue(45000, 'sqm'), '10.7');
  assert.equal(formatPerAreaValue(3, 'sqm'), '0.000714');
  assert.equal(formatPerAreaValue(null, 'hectare'), null);
  assert.equal(formatPerArea(undefined, 'sqm', true, 'جنيه', 'EGP'), null);
  assert.equal(formatQuantity(0), '0');
  assert.equal(formatQuantity(-2.5), '-2.5');
});

test('input round-trip: entered hectare/m² stores the same feddan', () => {
  assert.ok(Math.abs(convertAreaToFeddan(1, 'hectare') - 2.38048) < 1e-5);
  assert.ok(Math.abs(convertAreaToFeddan(4200.83, 'sqm') - 1) < 1e-9);
  assert.equal(convertAreaToFeddan(12.5, 'feddan'), 12.5);
  assert.equal(areaInputValue(12.5, 'feddan'), '12.5');
  assert.equal(areaInputValue(12.5, 'hectare'), '5.251');
  assert.equal(areaInputValue(12.5, 'sqm'), '52510');
  assert.equal(areaInputValue(null, 'hectare'), '');
  assert.equal(areaInputValue(0, 'feddan'), '');
  // Seed -> submit without touching returns ~the original area.
  const seed = Number(areaInputValue(12.5, 'hectare'));
  assert.ok(Math.abs(convertAreaToFeddan(seed, 'hectare') - 12.5) < 0.001);
});

test('same field, three units, one truth (dashboard = chat = fields)', () => {
  // 10 feddan everywhere: formatting is the single source.
  assert.equal(formatArea(10, 'feddan', true), '10.00 فدان');
  assert.equal(formatArea(10, 'hectare', true), '4.20 هكتار');
  assert.equal(formatArea(10, 'sqm', true), '42,008 م²');
  assert.equal(formatArea(10, 'hectare', false), '4.20 hectare');
});
