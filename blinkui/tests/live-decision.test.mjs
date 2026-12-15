// R8 close: a missing irrigation depth must not wipe the honest metrics
// that do exist (temperature, ET0, spray, REW), and the reason must be
// classified for one UI line. Run via `npm run test:decision`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLiveDecision } from '../.test-dist/liveDecision.js';

const rec = (value, extra = {}) => ({
  value, unit: 'x', status: value === null ? 'unavailable' : 'degraded',
  limitations: [], missing_reason: null, ...extra,
});

function payload(irrExtra) {
  return {
    success: true,
    generated_at_utc: '2026-12-15T12:00:00Z',
    inputs: {
      t_air_c: { value: 19.4, observation_time: '2026-12-15T11:00:00Z' },
      rh_pct: { value: 52 },
      wind_speed_10m_ms: { value: 3.1 },
      precip_forecast_next_24h_mm: { value: 0 },
    },
    recommendations: {
      et0: rec(2.3),
      etc: rec(null, { kc: null, growth_stage: null, days_after_planting: null }),
      soil_water_status_rew: rec(0.62, {
        theta_root_m3m3: 0.27, theta_fc_m3m3: 0.34, theta_wp_m3m3: 0.18,
      }),
      irrigation: rec(null, {
        net_depth_mm: null, gross_depth_mm: null,
        volume_per_feddan_m3: null, volume_total_m3: null,
        urgency: 'on_schedule', urgency_basis_rew: 0.62,
        precip_forecast_next_24h_mm: 0, assumptions: [],
        ...irrExtra,
      }),
      esi: rec(null, { eta_mm_day: null }),
      spray: rec(true, { windows_next_48h: [] }),
    },
  };
}
const opts = { lat: 30.85, lon: 31.05, areaFeddan: 5, fieldName: 'حقل' };

test('no crop: depth unavailable but temperature/ET0/spray/REW survive', () => {
  const m = mapLiveDecision(
    payload({ missing_reason: 'missing inputs: z_r_m' }), opts);
  assert.ok(m);
  assert.equal(m.vitals.irrigationPrescription.depthMm, null);
  assert.equal(m.depthUnavailable, 'no_crop');
  assert.equal(m.hasAnyMetric, true);
  assert.equal(m.vitals.temperature.ambientAirC, 19.4);
  assert.equal(m.et0MmDay, 2.3);
  assert.equal(m.etcMmDay, null); // no planting date -> no invented ETc
  assert.equal(m.vitals.sprayWindow.isSafeToSpray, true);
  assert.equal(m.vitals.hydrology.rootZoneMoisturePercent, 62);
});

test('soil source down is classified separately from no-crop', () => {
  const m = mapLiveDecision(
    payload({ missing_reason: 'missing inputs: theta_fc, theta_wp' }), opts);
  assert.equal(m.depthUnavailable, 'soil_source');
  assert.equal(m.hasAnyMetric, true);
});

test('ETc/Kc pass through when crop + planting date were supplied', () => {
  const p = payload({ missing_reason: 'missing inputs: z_r_m' });
  p.recommendations.etc = rec(2.53, {
    kc: 1.1, growth_stage: 'mid_season', days_after_planting: 60,
  });
  const m = mapLiveDecision(p, opts);
  assert.equal(m.etcMmDay, 2.53);
  assert.equal(m.kc, 1.1);
  assert.equal(m.growthStage, 'mid_season');
});
