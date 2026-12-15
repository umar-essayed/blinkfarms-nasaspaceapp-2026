// R11: field measurement validation, owner scoping, cache isolation and
// range/calibration mapping. Run via `npm run test:decision`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  appendMeasurement,
  isMeasurementStale,
  latestMeasurement,
  measurementFingerprint,
  measurementForEngine,
  measurementStorageKey,
  parseStoredMeasurement,
  validateFieldMeasurement,
} from '../.test-dist/fieldMeasurement.js';
import { decisionCacheKey } from '../.test-dist/decisionCache.js';
import { mapLiveDecision } from '../.test-dist/liveDecision.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const fresh = {
  thetaM3m3: 0.26,
  thetaMeasuredAt: '2026-12-15',
  enteredAt: '2026-12-15T10:00:00Z',
};

test('valid measurement passes; impossible/future/undated rejected', () => {
  assert.equal(validateFieldMeasurement(fresh, NOW).ok, true);
  for (const bad of [
    { thetaM3m3: 0.9, thetaMeasuredAt: '2026-12-15' }, // above porosity
    { thetaM3m3: 0, thetaMeasuredAt: '2026-12-15' },
    { thetaM3m3: 0.26 }, // undated
    { thetaM3m3: 0.26, thetaMeasuredAt: '2026-12-20' }, // future
    { irrigationDepthMm: 500, irrigationAt: '2026-12-14' },
    { irrigationDepthMm: 40 }, // undated
    {},
    null,
    'x',
  ]) {
    assert.equal(validateFieldMeasurement(bad, NOW).ok, false, JSON.stringify(bad));
  }
});

test('stale past 14 days is labelled, not applied silently', () => {
  const old = { ...fresh, thetaMeasuredAt: '2026-11-20' };
  assert.equal(isMeasurementStale(old, NOW), true);
  assert.equal(isMeasurementStale(fresh, NOW), false);
});

test('stored list: latest wins, invalid dropped, capped', () => {
  const list = appendMeasurement(
    [{ thetaM3m3: 9, thetaMeasuredAt: '2026-12-01' }, fresh],
    { irrigationDepthMm: 40, irrigationAt: '2026-12-14', enteredAt: '2026-12-15T11:00:00Z' }
  );
  assert.equal(list.length, 2);
  assert.equal(latestMeasurement(list).irrigationDepthMm, 40);
  assert.equal(latestMeasurement('nope'), null);
});

test('owner scoping: device copy of another account is ignored', () => {
  const keyA = measurementStorageKey('user-a', 'preset:nile_delta');
  const keyB = measurementStorageKey('user-b', 'preset:nile_delta');
  assert.notEqual(keyA, keyB);
  const blob = JSON.stringify({ ownerId: 'user-a', measurements: [fresh] });
  assert.equal(parseStoredMeasurement(blob, 'user-a').thetaM3m3, 0.26);
  assert.equal(parseStoredMeasurement(blob, 'user-b'), null);
  assert.equal(parseStoredMeasurement('{broken', 'user-a'), null);
});

test('decision cache key isolates measurement-corrected decisions', () => {
  const base = { lat: 30.85, lon: 31.05, cropId: 'maize', areaFeddan: 5 };
  const plain = decisionCacheKey(base);
  const corrected = decisionCacheKey({
    ...base,
    measurementFingerprint: measurementFingerprint(fresh),
  });
  const other = decisionCacheKey({
    ...base,
    measurementFingerprint: measurementFingerprint({
      ...fresh,
      thetaM3m3: 0.2,
    }),
  });
  assert.notEqual(plain, corrected);
  assert.notEqual(corrected, other);
  assert.deepEqual(measurementForEngine(fresh), {
    theta_m3m3: 0.26,
    theta_measured_at: '2026-12-15',
  });
  assert.equal(measurementForEngine(null), undefined);
});

const rec = (value, extra = {}) => ({
  value, unit: 'x', status: 'degraded', limitations: [],
  missing_reason: null, ...extra,
});

function payload(irrExtra) {
  return {
    success: true,
    generated_at_utc: '2026-12-15T12:00:00Z',
    inputs: { t_air_c: { value: 19.4, observation_time: '2026-12-15T11:00:00Z' } },
    recommendations: {
      et0: rec(2.3),
      etc: rec(null, { kc: null, growth_stage: null, days_after_planting: null }),
      soil_water_status_rew: rec(0.23, {
        theta_root_m3m3: 0.2, theta_fc_m3m3: 0.323, theta_wp_m3m3: 0.163,
      }),
      irrigation: rec(71.3, {
        net_depth_mm: 71.3, gross_depth_mm: null,
        volume_per_feddan_m3: 299.5, volume_total_m3: 1497.5,
        urgency: 'irrigate_soon', urgency_basis_rew: 0.23,
        precip_forecast_next_24h_mm: 0, assumptions: [],
        depth_range_mm: {
          low_mm: 44.5, high_mm: 71.3,
          refill_low_mm: 56.8, refill_high_mm: 115.8,
          dose_range_capped_by_bound: false,
        },
        volume_range_per_feddan_m3: { low_m3: 186.9, high_m3: 299.5 },
        split_application: { first_dose_mm: 71.3, remainder_mm: 28.3 },
        saturation_warning: false,
        calibration: 'uncalibrated_model',
        field_measurement: null,
        ...irrExtra,
      }),
      esi: rec(null, { eta_mm_day: null }),
      spray: rec(true, { windows_next_48h: [] }),
    },
  };
}
const opts = { lat: 30.85, lon: 31.05, areaFeddan: 5, fieldName: 'حقل' };

test('range, volume range, split and uncalibrated label map through', () => {
  const m = mapLiveDecision(payload({}), opts);
  assert.deepEqual(m.depthRangeMm, {
    low: 44.5, high: 71.3, refillLow: 56.8, refillHigh: 115.8,
    cappedByBound: false,
  });
  assert.deepEqual(m.volumeRangePerFeddanM3, { low: 186.9, high: 299.5 });
  assert.equal(m.splitRemainderMm, 28.3);
  assert.equal(m.calibration, 'uncalibrated_model');
  assert.equal(m.measurementAgeDays, null);
});

test('applied measurement calibration + age map; malformed range dropped', () => {
  const m = mapLiveDecision(
    payload({
      calibration: 'field_measurement_applied',
      field_measurement: { theta_age_days: 0.25, theta_weight: 0.85 },
      depth_range_mm: { low_mm: 90, high_mm: 40 }, // inverted: drop
    }),
    opts
  );
  assert.equal(m.calibration, 'field_measurement_applied');
  assert.equal(m.measurementAgeDays, 0.25);
  assert.equal(m.depthRangeMm, null);
  assert.equal(m.volumeRangePerFeddanM3, null);
});
