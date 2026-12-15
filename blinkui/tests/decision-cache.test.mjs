// R8: declared-TTL decision cache + in-flight dedupe.
// Run via `npm run test:decision` (compiles decisionCache.ts first).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TtlDedupeCache,
  decisionCacheKey,
} from '../.test-dist/decisionCache.js';

test('key carries field coordinates, crop and area', () => {
  const a = decisionCacheKey({ lat: 30.851, lon: 31.051, areaFeddan: 10 });
  const otherField = decisionCacheKey({ lat: 22.684, lon: 31.543, areaFeddan: 10 });
  const otherArea = decisionCacheKey({ lat: 30.851, lon: 31.051, areaFeddan: 20 });
  const jitter = decisionCacheKey({ lat: 30.8512, lon: 31.0508, areaFeddan: 10 });
  assert.notEqual(a, otherField);
  assert.notEqual(a, otherArea);
  assert.equal(a, jitter); // ~110 m rounding, same as engine cache
});

test('hit declares age and TTL; expiry refetches', async () => {
  let now = 1_000_000;
  const cache = new TtlDedupeCache(() => now);
  let calls = 0;
  const producer = async () => ({ n: ++calls });

  const first = await cache.getOrFetch('k', producer, () => 600);
  assert.equal(first.meta.hit, false);
  assert.equal(first.meta.age_sec, 0);
  assert.equal(first.meta.ttl_sec, 600);

  now += 120_000;
  const second = await cache.getOrFetch('k', producer, () => 600);
  assert.equal(second.meta.hit, true);
  assert.equal(second.meta.age_sec, 120);
  assert.equal(calls, 1);

  now += 600_000;
  const third = await cache.getOrFetch('k', producer, () => 600);
  assert.equal(third.meta.hit, false);
  assert.equal(calls, 2);
});

test('concurrent identical requests share one producer call', async () => {
  const cache = new TtlDedupeCache();
  let calls = 0;
  const producer = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 50));
    return { ok: true };
  };
  const [a, b, c] = await Promise.all([
    cache.getOrFetch('k', producer, () => 600),
    cache.getOrFetch('k', producer, () => 600),
    cache.getOrFetch('k', producer, () => 600),
  ]);
  assert.equal(calls, 1);
  assert.equal(a.meta.hit, false);
  assert.equal(b.meta.hit, true);
  assert.equal(c.meta.hit, true);
});

test('producer failure is never cached; forceRefresh bypasses', async () => {
  const cache = new TtlDedupeCache();
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls === 1) throw new Error('engine down');
    return { n: calls };
  };
  await assert.rejects(cache.getOrFetch('k', flaky, () => 600));
  const ok = await cache.getOrFetch('k', flaky, () => 600);
  assert.equal(ok.value.n, 2);
  const forced = await cache.getOrFetch('k', flaky, () => 600, {
    forceRefresh: true,
  });
  assert.equal(forced.meta.hit, false);
  assert.equal(calls, 3);
});

test('short TTL for unavailable decisions expires sooner', async () => {
  let now = 0;
  const cache = new TtlDedupeCache(() => now);
  let calls = 0;
  const producer = async () => ({ n: ++calls });
  await cache.getOrFetch('k', producer, () => 60);
  now += 61_000;
  const again = await cache.getOrFetch('k', producer, () => 60);
  assert.equal(again.meta.hit, false);
  assert.equal(calls, 2);
});

test('no-crop and crop+date decisions never share a cache key', () => {
  const base = { lat: 30.851, lon: 31.051, areaFeddan: 10 };
  const noCrop = decisionCacheKey(base);
  const wheat = decisionCacheKey({ ...base, cropId: 'wheat' });
  const wheatDated = decisionCacheKey(
    { ...base, cropId: 'wheat', plantingDate: '2026-11-20' });
  assert.notEqual(noCrop, wheat);
  assert.notEqual(wheat, wheatDated);
  assert.ok(!noCrop.includes('wheat'));
});
