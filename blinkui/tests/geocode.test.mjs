// Place-search parsing tests. Run: node --test tests/geocode.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePlaceResults, validPlaceQuery } from '../.test-dist/geocode.js';

test('real Nominatim shape parses to name/detail/coords', () => {
  const raw = [{
    name: 'طنطا',
    display_name: 'طنطا, محافظة الغربية, مصر',
    lat: '30.7833666',
    lon: '30.9982536',
  }];
  assert.deepEqual(parsePlaceResults(raw), [{
    name: 'طنطا',
    detail: 'طنطا, محافظة الغربية, مصر',
    lat: 30.7833666,
    lon: 30.9982536,
  }]);
});

test('garbage, out-of-range, and nameless results are dropped', () => {
  assert.deepEqual(parsePlaceResults(null), []);
  assert.deepEqual(parsePlaceResults('طنطا'), []);
  assert.deepEqual(parsePlaceResults([{ name: 'x', lat: '999', lon: '31' }]), []);
  assert.deepEqual(parsePlaceResults([{ lat: '30.8', lon: '31' }]), []);
  assert.deepEqual(parsePlaceResults([{ display_name: 'ميت غمر, مصر', lat: '30.7', lon: '31.2' }]),
    [{ name: 'ميت غمر', detail: 'ميت غمر, مصر', lat: 30.7, lon: 31.2 }]);
});

test('query validation trims and bounds length', () => {
  assert.equal(validPlaceQuery('  طنطا  '), 'طنطا');
  assert.equal(validPlaceQuery('ط'), null);
  assert.equal(validPlaceQuery(''), null);
  assert.equal(validPlaceQuery(null), null);
  assert.equal(validPlaceQuery('x'.repeat(81)), null);
});
