// In-field greenness zoning contract tests (r14).
// Run: npm run test:gis (compiles lib/zoning.ts first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ZONE_CLASSES,
  ZONE_LOW_MAX,
  ZONE_MID_MAX,
  clipPolygonHalf,
  compassLabel,
  countsFromHistogram,
  dominantCompass,
  recommendationText,
  ringMidlines,
  zoneColormapJson,
  zoneExpression,
  zonesFromCounts,
  zoningUnavailableText,
} from '../.test-dist/zoning.js';

test('thresholds are the declared absolute cuts, classes cover the scale', () => {
  assert.equal(ZONE_LOW_MAX, 0.2);
  assert.equal(ZONE_MID_MAX, 0.4);
  assert.deepEqual(ZONE_CLASSES.map((c) => c.id), ['low', 'mid', 'high']);
  assert.deepEqual(ZONE_CLASSES.map((c) => c.code), [1, 2, 3]);
  // Expression encodes the same cuts and the SCL mask, in asset order
  // nir/red/scl (b1/b2/b3).
  const expr = zoneExpression();
  assert.match(expr, /\(b1-b2\)\/\(b1\+b2\)/);
  assert.match(expr, /<0\.2\)\*1/);
  assert.match(expr, />=0\.4\)\*3/);
  for (const bad of [0, 1, 3, 6, 8, 9, 10, 11]) assert.match(expr, new RegExp(`b3!=${bad}`));
  const cmap = JSON.parse(zoneColormapJson());
  assert.deepEqual(Object.keys(cmap).sort(), ['1', '2', '3']);
});

test('categorical histogram parsing is strict', () => {
  const counts = countsFromHistogram([[29, 393, 580], [1, 2, 3]]);
  assert.equal(counts.get(1), 29);
  assert.equal(counts.get(3), 580);
  assert.equal(countsFromHistogram([[1002], [0]]).get(0), 1002);
  for (const bad of [
    null, [], [[1, 2]], [[1], [1, 2]], [[-1], [1]], [[1], [7]],
    [[1], [1.5]], [['x'], [1]], [[], []],
  ]) {
    assert.equal(countsFromHistogram(bad), null, JSON.stringify(bad));
  }
});

test('zones from real-shaped counts: shares, areas, no recommendation', () => {
  // Live-measured 2026-12-15, Tanta sample polygon, scene 2026-12-13.
  const out = zonesFromCounts(new Map([[1, 29], [2, 393], [3, 580]]));
  assert.equal(out.ok, true);
  assert.equal(out.validPixels, 1002);
  assert.equal(out.coveragePct, 100);
  const low = out.zones.find((z) => z.id === 'low');
  assert.equal(low.sharePct, 2.9);
  assert.equal(low.areaFeddan, 0.69); // 29 px * 100 m2 / 4200.83
  const shareSum = out.zones.reduce((a, z) => a + z.sharePct, 0);
  assert.ok(Math.abs(shareSum - 100) < 0.2, shareSum);
  assert.equal(out.recommendation, 'none');
});

test('weak zone earns inspect_weak, mostly-low field earns inspect_whole', () => {
  const weak = zonesFromCounts(new Map([[0, 50], [1, 200], [2, 300], [3, 500]]));
  assert.equal(weak.ok, true);
  assert.equal(weak.coveragePct, 95.2);
  assert.equal(weak.recommendation, 'inspect_weak');
  const whole = zonesFromCounts(new Map([[1, 600], [2, 300], [3, 100]]));
  assert.equal(whole.recommendation, 'inspect_whole');
  // Just under the declared 15% weak bound: no recommendation invented.
  const borderline = zonesFromCounts(new Map([[1, 149], [2, 351], [3, 500]]));
  assert.equal(borderline.recommendation, 'none');
});

test('failure gates: cloudy scene and tiny field are unavailable, no numbers', () => {
  const cloudy = zonesFromCounts(new Map([[0, 1002]]));
  assert.equal(cloudy.ok, false);
  assert.equal(cloudy.reason, 'cloud_masked');
  assert.equal(cloudy.coveragePct, 0);
  const halfCloud = zonesFromCounts(new Map([[0, 600], [1, 100], [2, 200], [3, 100]]));
  assert.equal(halfCloud.ok, false);
  assert.equal(halfCloud.reason, 'cloud_masked');
  const tiny = zonesFromCounts(new Map([[1, 5], [2, 10], [3, 14]]));
  assert.equal(tiny.ok, false);
  assert.equal(tiny.reason, 'too_small');
  assert.equal(zonesFromCounts(new Map()).ok, false);
});

test('compass location only when a half dominates', () => {
  assert.equal(dominantCompass(80, 20, 50, 50), 'north');
  assert.equal(dominantCompass(20, 80, 10, 90), 'south_west');
  assert.equal(dominantCompass(50, 50, 50, 50), null);
  assert.equal(dominantCompass(0, 0, 0, 0), null);
  assert.match(compassLabel('north_west', true), /الشمال الغربي/);
  assert.match(compassLabel('east', false), /east/);
});

test('recommendation text never names a cause', () => {
  const ar = recommendationText('inspect_weak', 'north', true);
  assert.match(ar, /افحص المنطقة الضعيفة/);
  assert.match(ar, /شمال الحقل/);
  assert.doesNotMatch(ar, /مرض|نقص|آفة|سماد/);
  assert.match(recommendationText('inspect_whole', null, true), /الحقل كله/);
  assert.equal(recommendationText('none', null, true), null);
  assert.match(recommendationText('inspect_weak', null, false), /Inspect the weak zone/);
});

test('polygon halves clip on bbox midlines and partition the ring', () => {
  const square = [[30.80, 31.00], [30.80, 31.01], [30.81, 31.01], [30.81, 31.00]];
  const mid = ringMidlines(square);
  assert.ok(Math.abs(mid.midLat - 30.805) < 1e-9);
  const north = clipPolygonHalf(square, 'lat', 'above', mid.midLat);
  const south = clipPolygonHalf(square, 'lat', 'below', mid.midLat);
  assert.ok(north.length >= 3 && south.length >= 3);
  assert.ok(north.every(([la]) => la >= mid.midLat - 1e-12));
  assert.ok(south.every(([la]) => la <= mid.midLat + 1e-12));
  assert.deepEqual(clipPolygonHalf(square, 'lat', 'above', 31.5), []);
  assert.deepEqual(clipPolygonHalf([[30.8, 31.0]], 'lat', 'above', 30.8), []);
});

test('unavailable reasons are plain-language in both languages', () => {
  for (const reason of ['field_not_saved', 'no_boundary', 'too_small', 'cloud_masked', 'no_scene_45d']) {
    assert.match(zoningUnavailableText(reason, true), /غير متاح/);
    assert.match(zoningUnavailableText(reason, false), /Unavailable/);
  }
});
