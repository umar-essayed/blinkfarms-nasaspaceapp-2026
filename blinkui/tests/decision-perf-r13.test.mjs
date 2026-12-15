// R13 first-decision speed: stale-while-revalidate with declared age,
// instant peek, day/fast-scoped keys. Run via `npm run test:perf-r13`.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TtlDedupeCache,
  decisionCacheKey,
} from '../.test-dist/decisionCache.js';

test('key is day-scoped and fast copies never mix with full', () => {
  const base = { lat: 30.851, lon: 31.051, areaFeddan: 5.23, cropId: 'wheat' };
  const today = decisionCacheKey({ ...base, day: '2026-12-15' });
  const tomorrow = decisionCacheKey({ ...base, day: '2026-12-16' });
  const fast = decisionCacheKey({ ...base, day: '2026-12-15', fast: true });
  assert.notEqual(today, tomorrow);
  assert.notEqual(today, fast);
});

test('stale copy serves instantly, declared, while one refresh runs', async () => {
  let now = 1_000_000;
  const cache = new TtlDedupeCache(() => now);
  let calls = 0;
  let release;
  const producer = () => {
    calls += 1;
    if (calls === 1) return Promise.resolve({ depth: 70 });
    return new Promise((r) => { release = () => r({ depth: 65 }); });
  };
  const opts = { staleServeMaxSec: () => 1800 };
  const first = await cache.getOrFetch('k', producer, () => 600, opts);
  assert.equal(first.meta.hit, false);

  now += 700_000; // past the 600 s fresh TTL, inside the stale window
  const t0 = Date.now();
  const stale = await cache.getOrFetch('k', producer, () => 600, opts);
  assert.ok(Date.now() - t0 < 50, 'stale serve must not wait for refresh');
  assert.equal(stale.value.depth, 70);
  assert.equal(stale.meta.stale, true);
  assert.equal(stale.meta.refreshing, true);
  assert.equal(stale.meta.age_sec, 700);
  assert.equal(calls, 2, 'exactly one background refresh');

  // A second caller during refresh also gets the stale copy, no new call.
  const again = await cache.getOrFetch('k', producer, () => 600, opts);
  assert.equal(again.meta.stale, true);
  assert.equal(calls, 2);

  release();
  await new Promise((r) => setTimeout(r, 10));
  const fresh = await cache.getOrFetch('k', producer, () => 600, opts);
  assert.equal(fresh.value.depth, 65);
  assert.equal(fresh.meta.stale, undefined);
  assert.equal(calls, 2);
});

test('unavailable decisions get no stale window (recovery not masked)', async () => {
  let now = 1_000_000;
  const cache = new TtlDedupeCache(() => now);
  let calls = 0;
  const producer = async () => ({ depth: ++calls === 1 ? null : 70 });
  const ttlFor = (v) => (v.depth != null ? 600 : 60);
  const opts = { staleServeMaxSec: (v) => (v.depth != null ? 1800 : 0) };
  await cache.getOrFetch('k', producer, ttlFor, opts);
  now += 70_000; // past the 60 s unavailable TTL
  const second = await cache.getOrFetch('k', producer, ttlFor, opts);
  assert.equal(second.value.depth, 70, 'must refetch, not serve stale null');
  assert.equal(second.meta.hit, false);
});

test('peek paints instantly with real age, expires past the window', async () => {
  let now = 1_000_000;
  const cache = new TtlDedupeCache(() => now);
  await cache.getOrFetch('k', async () => ({ depth: 70 }), () => 600);
  now += 300_000;
  const fresh = cache.peek('k', 1800);
  assert.equal(fresh.value.depth, 70);
  assert.equal(fresh.meta.age_sec, 300);
  assert.equal(fresh.meta.stale, false);
  now += 400_000; // age 700: stale but paintable, declared
  const stale = cache.peek('k', 1800);
  assert.equal(stale.meta.stale, true);
  assert.equal(stale.meta.refreshing, true);
  assert.equal(stale.meta.age_sec, 700);
  now += 1_800_000; // past TTL + stale window
  assert.equal(cache.peek('k', 1800), null);
  assert.equal(cache.peek('missing', 1800), null);
});

test('failed background refresh keeps stale copy, never marks it fresh', async () => {
  let now = 1_000_000;
  const cache = new TtlDedupeCache(() => now);
  let calls = 0;
  const producer = async () => {
    calls += 1;
    if (calls === 1) return { depth: 70 };
    throw new Error('engine down');
  };
  const opts = { staleServeMaxSec: () => 1800 };
  await cache.getOrFetch('k', producer, () => 600, opts);
  now += 700_000;
  const stale = await cache.getOrFetch('k', producer, () => 600, opts);
  assert.equal(stale.meta.stale, true);
  await new Promise((r) => setTimeout(r, 10));
  const still = cache.peek('k', 1800);
  assert.equal(still.value.depth, 70);
  assert.equal(still.meta.stale, true);
  assert.ok(still.meta.age_sec >= 700);
});
