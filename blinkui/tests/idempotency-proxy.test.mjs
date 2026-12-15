// Round 11 safety slice: idempotency-key parsing, bounded in-process
// limiters, bounded decision cache. Run via `npm run test:safety`
// (compiles decisionCache.ts to .test-dist first, like test:decision;
// proxyGuards.ts is import-free and type-stripped directly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createRateLimiter,
  createSlidingWindowLimiter,
  parseIdempotencyKey,
} from '../src/lib/server/proxyGuards.ts';
import { TtlDedupeCache } from '../.test-dist/decisionCache.js';

const req = (ip, headers = {}) =>
  new Request('http://x/', { headers: { 'x-forwarded-for': ip, ...headers } });

test('parseIdempotencyKey: absent is legacy-null, malformed is rejected, valid passes', () => {
  assert.deepEqual(parseIdempotencyKey(req('1.1.1.1')), { ok: true, key: null });
  assert.deepEqual(
    parseIdempotencyKey(req('1.1.1.1', { 'idempotency-key': '  ' })),
    { ok: true, key: null },
  );
  assert.equal(
    parseIdempotencyKey(req('1.1.1.1', { 'idempotency-key': 'short' })).ok, false);
  assert.equal(
    parseIdempotencyKey(req('1.1.1.1', { 'idempotency-key': '../bad key!' })).ok, false);
  assert.equal(
    parseIdempotencyKey(req('1.1.1.1', { 'idempotency-key': 'x'.repeat(129) })).ok, false);
  assert.deepEqual(
    parseIdempotencyKey(req('1.1.1.1', { 'idempotency-key': '  abc-123_XYZ  ' })),
    { ok: true, key: 'abc-123_XYZ' },
  );
});

test('fixed-window limiter: bucket map is bounded, eviction is not clear-all', () => {
  let now = 1_000_000;
  const limited = createRateLimiter(1, () => now, 3);
  assert.equal(limited(req('10.0.0.1')), false);
  assert.equal(limited(req('10.0.0.1')), true); // over limit
  assert.equal(limited(req('10.0.0.2')), false);
  assert.equal(limited(req('10.0.0.3')), false);
  // Fourth distinct IP forces eviction of the oldest bucket only.
  assert.equal(limited(req('10.0.0.4')), false);
  // 10.0.0.2 kept its count (clear-all would have reset it): still limited.
  assert.equal(limited(req('10.0.0.2')), true);
  // 10.0.0.1 was evicted, so it starts a fresh window.
  assert.equal(limited(req('10.0.0.1')), false);
  now += 60_001;
  assert.equal(limited(req('10.0.0.2')), false); // window expired
});

test('sliding-window limiter: same limit semantics, bounded buckets', () => {
  let now = 5_000_000;
  const limited = createSlidingWindowLimiter(2, 60_000, () => now, 2);
  assert.equal(limited(req('10.0.1.1')), false);
  assert.equal(limited(req('10.0.1.1')), false);
  assert.equal(limited(req('10.0.1.1')), true);
  assert.equal(limited(req('10.0.1.2')), false);
  assert.equal(limited(req('10.0.1.2')), false);
  // Third IP evicts the oldest bucket (10.0.1.1), not everyone's.
  assert.equal(limited(req('10.0.1.3')), false);
  assert.equal(limited(req('10.0.1.2')), true); // count survived eviction
  now += 60_001;
  assert.equal(limited(req('10.0.1.2')), false); // hits aged out
});

test('decision cache: entries bounded, oldest evicted, hits still dedupe', async () => {
  const cache = new TtlDedupeCache(() => 1_000_000, 2);
  let produced = 0;
  const producer = (v) => async () => { produced += 1; return v; };
  const ttl = () => 600;
  await cache.getOrFetch('a', producer('A'), ttl);
  await cache.getOrFetch('b', producer('B'), ttl);
  const hitB = await cache.getOrFetch('b', producer('B2'), ttl);
  assert.equal(hitB.meta.hit, true);
  assert.equal(hitB.value, 'B');
  await cache.getOrFetch('c', producer('C'), ttl); // evicts 'a' (oldest)
  const againA = await cache.getOrFetch('a', producer('A2'), ttl);
  assert.equal(againA.meta.hit, false);
  assert.equal(againA.value, 'A2');
  assert.equal(produced, 4);
});
