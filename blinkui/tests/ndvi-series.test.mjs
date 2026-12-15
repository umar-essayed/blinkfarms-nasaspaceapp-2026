// NDVI season series contract tests (r14).
// Run: npm run test:ndvi-series (compiles lib/ndviSeries.ts first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNdviChart,
  ndviDateLabel,
  parseNdviSeriesPayload,
} from '../.test-dist/ndviSeries.js';

function payload(overrides = {}) {
  return {
    success: true,
    source: 'sentinel2',
    status: 'degraded',
    data: {
      points: [
        { date: '2026-11-23', ndvi: 0.5, cloud_cover_pct: 2, coverage_pct: 100,
          samples_valid: 6, samples_requested: 6, low_coverage: false,
          status: 'ok', reason: null },
        { date: '2026-12-03', ndvi: null, cloud_cover_pct: 10, coverage_pct: null,
          samples_valid: null, samples_requested: null, low_coverage: false,
          status: 'failed', reason: 'read_failed' },
        { date: '2026-12-13', ndvi: 0.36, cloud_cover_pct: 0, coverage_pct: 83.3,
          samples_valid: 5, samples_requested: 6, low_coverage: false,
          status: 'ok', reason: null },
      ],
      excluded_cloud: [
        { date: '2026-12-08', cloud_cover_pct: 55.2, reason: 'cloud_above_threshold' },
      ],
      alerts: [
        { from_date: '2026-11-23', to_date: '2026-12-13', from_ndvi: 0.5,
          to_ndvi: 0.36, drop: 0.14, gap_days: 20 },
      ],
      summary: {
        eligible_dates: 20, thinned_out_dates: 17, valid_points: 2,
        failed_points: 1, latest: { date: '2026-12-13', ndvi: 0.36 },
        series_mean: 0.43, latest_vs_series_mean: null,
      },
      method: { cloud_threshold_pct: 30, window_days_back: 180,
                samples_per_scene_max: 9 },
    },
    provenance: { cache_hit: true, cache_age_sec: 600 },
    ...overrides,
  };
}

test('parse keeps failed + cloud-excluded dates announced, never filled', () => {
  const data = parseNdviSeriesPayload(payload());
  assert.equal(data.status, 'degraded');
  assert.equal(data.points.length, 3);
  assert.equal(data.validPoints, 2);
  assert.equal(data.failedPoints, 1);
  assert.equal(data.points[1].failed, true);
  assert.equal(data.excludedCloud.length, 1);
  assert.equal(data.excludedCloud[0].cloudCoverPct, 55.2);
  assert.equal(data.alerts.length, 1);
  assert.equal(data.latest.ndvi, 0.36);
  assert.equal(data.cacheHit, true);
  assert.equal(data.cacheAgeSec, 600);
});

test('parse rejects garbage instead of inventing a series', () => {
  assert.equal(parseNdviSeriesPayload(null), null);
  assert.equal(parseNdviSeriesPayload({ status: 'weird' }), null);
  const data = parseNdviSeriesPayload({
    status: 'ok',
    data: { points: [
      { date: 'not-a-date', ndvi: 0.5 },
      { date: '2026-12-13', ndvi: 7 }, // out of NDVI range -> failed, not clamped
    ] },
  });
  assert.equal(data.points.length, 1);
  assert.equal(data.points[0].ndvi, null);
  assert.equal(data.validPoints, 0);
});

test('chart breaks the line across a failed date (no bridging)', () => {
  const data = parseNdviSeriesPayload(payload());
  const chart = buildNdviChart(data, { rtl: false });
  assert.equal(chart.dots.length, 2);
  // Two isolated dots with a failed date between: no segment may connect
  // across the gap.
  assert.equal(chart.segments.length, 0);
  assert.ok(chart.yMin < 0.36 && chart.yMax > 0.5);
  assert.equal(chart.meanY, null); // mean line needs >= 3 valid points
});

test('chart mirrors time for RTL and connects consecutive valid points', () => {
  const p = payload();
  p.data.points[1] = { ...p.data.points[1], ndvi: 0.44, status: 'ok', reason: null };
  const data = parseNdviSeriesPayload(p);
  const ltr = buildNdviChart(data, { rtl: false });
  const rtl = buildNdviChart(data, { rtl: true });
  assert.equal(ltr.segments.length, 1);
  assert.ok(ltr.dots[0].x < ltr.dots[2].x, 'LTR: oldest left');
  assert.ok(rtl.dots[0].x > rtl.dots[2].x, 'RTL: oldest right');
  assert.ok(rtl.meanY !== null);
});

test('date labels are bilingual and honest on bad input', () => {
  assert.match(ndviDateLabel('2026-12-13', false), /13/);
  assert.match(ndviDateLabel('2026-12-13', true), /13|١٣/);
  assert.equal(ndviDateLabel('garbage', true), 'garbage');
});
