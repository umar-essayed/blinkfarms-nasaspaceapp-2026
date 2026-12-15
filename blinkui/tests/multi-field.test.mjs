// r14 multi-field overview: status classification from the real decision,
// priority order, bounded fetching with per-field failure isolation, and
// declared paging. Run via `npm run test:multifield`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OVERVIEW_CONCURRENCY,
  OVERVIEW_PAGE_SIZE,
  boundsOf,
  compareByPriority,
  nextPageRange,
  runBounded,
  summarizeDecision,
  unavailableSummary,
} from '../.test-dist/multiField.js';

const rec = (value, extra = {}) => ({
  value,
  unit: 'x',
  status: value === null ? 'unavailable' : 'ok',
  limitations: [],
  missing_reason: null,
  ...extra,
});

function payload({ depth = 42, urgency = 'irrigate_soon', missing = null, ndvi = 0.61 } = {}) {
  return {
    success: true,
    generated_at_utc: '2026-12-15T12:00:00Z',
    cache: { hit: true, age_sec: 240, ttl_sec: 600, stored_at: '2026-12-15T11:56:00Z' },
    inputs: { t_air_c: { value: 19.4, observation_time: '2026-12-15T11:00:00Z' } },
    recommendations: {
      et0: rec(2.3),
      etc: rec(null, { kc: null, growth_stage: null, days_after_planting: null }),
      soil_water_status_rew: rec(0.4, {
        theta_root_m3m3: 0.22, theta_fc_m3m3: 0.34, theta_wp_m3m3: 0.18,
      }),
      irrigation: rec(depth, {
        net_depth_mm: depth,
        gross_depth_mm: null,
        volume_per_feddan_m3: depth === null ? null : depth * 4.20083,
        volume_total_m3: depth === null ? null : depth * 4.20083 * 5,
        urgency,
        urgency_basis_rew: 0.4,
        precip_forecast_next_24h_mm: 0,
        assumptions: [{ name: 'z_r_m', value: 0.6, source: 'crop' }],
        missing_reason: missing,
      }),
      esi: rec(0.5, {
        eta_mm_day: 2,
        ndvi_used: ndvi,
        ndvi_basis: ndvi === null ? null : 'polygon_mean',
        ndvi_scene_datetime: ndvi === null ? null : '2026-12-10T08:30:00Z',
        ndvi_age_days: ndvi === null ? null : 5,
        ndvi_coverage_pct: 90,
        ndvi_samples_valid: 18,
      }),
      spray: rec(true, { windows_next_48h: [] }),
    },
  };
}
const opts = { lat: 30.85, lon: 31.05, areaFeddan: 5, fieldName: 'حقل' };

test('status follows the real urgency; NDVI carries scene date + age', () => {
  const s = summarizeDecision(payload(), opts);
  assert.equal(s.status, 'irrigate_soon');
  assert.equal(s.depthMm, 42);
  assert.equal(s.ndvi.value, 0.61);
  assert.equal(s.ndvi.basis, 'polygon_mean');
  assert.equal(s.ndvi.sceneAt, '2026-12-10T08:30:00Z');
  assert.equal(s.ndvi.ageDays, 5);
  assert.equal(s.generatedAtUtc, '2026-12-15T12:00:00Z');
  assert.equal(s.cacheAgeSec, 240); // declared age, never reset to fresh
});

test('depth unavailable => unavailable with per-field reason, urgency hint ignored', () => {
  const noCrop = summarizeDecision(
    payload({ depth: null, urgency: 'irrigate_soon', missing: 'missing inputs: z_r_m' }),
    opts
  );
  assert.equal(noCrop.status, 'unavailable');
  assert.equal(noCrop.reason, 'no_crop');
  assert.equal(noCrop.depthMm, null);

  const soil = summarizeDecision(
    payload({ depth: null, missing: 'missing inputs: theta_fc, theta_wp' }),
    opts
  );
  assert.equal(soil.status, 'unavailable');
  assert.equal(soil.reason, 'soil_source');
});

test('missing NDVI stays null (never filled from another metric)', () => {
  const s = summarizeDecision(payload({ ndvi: null }), opts);
  assert.equal(s.ndvi, null);
  assert.equal(s.status, 'irrigate_soon');
});

test('no/garbage response is engine-unavailable, not a guessed status', () => {
  assert.equal(summarizeDecision(null, opts).reason, 'engine');
  assert.equal(summarizeDecision({ success: false }, opts).status, 'unavailable');
});

test('priority: soon, plan, unavailable, on-schedule; deeper dose first', () => {
  const mk = (name, status, depthMm = null) => ({
    name,
    summary: { ...unavailableSummary('other'), status, depthMm },
  });
  const rows = [
    mk('on', 'on_schedule', 10),
    mk('pending', 'pending'),
    mk('unavail', 'unavailable'),
    mk('plan-shallow', 'plan_irrigation', 20),
    mk('soon', 'irrigate_soon', 30),
    mk('plan-deep', 'plan_irrigation', 55),
  ].sort(compareByPriority);
  assert.deepEqual(
    rows.map((r) => r.name),
    ['soon', 'plan-deep', 'plan-shallow', 'unavail', 'on', 'pending']
  );
});

test('bounded runner: concurrency cap holds, one failure drops nobody', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const settled = [];
  const items = Array.from({ length: 10 }, (_, i) => i);
  const results = await runBounded(
    items,
    OVERVIEW_CONCURRENCY,
    async (i) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      if (i === 4) throw new Error('engine down for this field');
      return i * 2;
    },
    (index) => settled.push(index)
  );
  assert.ok(maxInFlight <= OVERVIEW_CONCURRENCY, `max ${maxInFlight}`);
  assert.equal(results.length, 10);
  assert.equal(results[4].ok, false);
  assert.equal(results.filter((r) => r.ok).length, 9);
  assert.equal(results[9].value, 18);
  assert.equal(settled.length, 10); // every field reported as it landed
});

test('paging is declared: first page, then the rest, never all at once', () => {
  assert.deepEqual(nextPageRange(30, 0), {
    start: 0, end: OVERVIEW_PAGE_SIZE, remaining: 30 - OVERVIEW_PAGE_SIZE,
  });
  assert.deepEqual(nextPageRange(30, OVERVIEW_PAGE_SIZE), {
    start: OVERVIEW_PAGE_SIZE,
    end: OVERVIEW_PAGE_SIZE * 2,
    remaining: 30 - OVERVIEW_PAGE_SIZE * 2,
  });
  assert.deepEqual(nextPageRange(3, 0), { start: 0, end: 3, remaining: 0 });
  assert.deepEqual(nextPageRange(30, 30), { start: 30, end: 30, remaining: 0 });
});

test('bounds frame every field and flag far-apart fields', () => {
  const near = boundsOf([[30.85, 31.05], [30.86, 31.06]]);
  assert.equal(near.wide, false);
  assert.equal(near.south, 30.85);
  assert.equal(near.east, 31.06);
  const far = boundsOf([[30.85, 31.05], [24.1, 32.9]]); // Delta vs Aswan
  assert.equal(far.wide, true);
  assert.equal(boundsOf([]), null);
  assert.equal(boundsOf([[Number.NaN, 31]]), null);
});
