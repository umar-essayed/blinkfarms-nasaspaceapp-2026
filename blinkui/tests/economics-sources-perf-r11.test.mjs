// R11: descriptive source names (no numbered placeholders, no agency
// names), degraded-reason wording, and the byte-bounded tile cache.
// Run: npm run test:r11
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SOURCE_NAMES,
  sourceName,
  degradedReasonText,
  observationDateText,
  ageText,
  cacheAgeText,
} from '../.test-dist/sourceNames.js';
import { TileCache, TILE_CACHE_MAX_BYTES, TILE_CACHE_MAX_ENTRIES } from '../.test-dist/tileCache.js';

test('source names are descriptive, distinct, agency-free', () => {
  const arNames = Object.values(SOURCE_NAMES).map((n) => n.ar);
  const enNames = Object.values(SOURCE_NAMES).map((n) => n.en);
  assert.equal(new Set(arNames).size, arNames.length);
  assert.equal(new Set(enNames).size, enNames.length);
  for (const name of [...arNames, ...enNames]) {
    assert.doesNotMatch(name, /مصدر \d|source \d/i);
    assert.doesNotMatch(name, /nasa|space apps|ناسا/i);
  }
  // The three greenness sources are told apart by real resolution/cadence.
  assert.match(sourceName('sentinel2', true), /10م/);
  assert.match(sourceName('landsat', true), /30م/);
  assert.match(sourceName('modis_ndvi', true), /16 يوم/);
  assert.match(sourceName('open_meteo', true), /تنبؤي/);
  assert.match(sourceName('soilgrids', false), /250 m/);
});

test('degraded reasons are plain language ar/en', () => {
  assert.equal(degradedReasonText([], 'ok', true), null);
  assert.match(degradedReasonText(['source fetch failed; serving cached copy aged 900s'], 'degraded', true), /نسخة قديمة/);
  assert.match(degradedReasonText(['cloud contamination at the pixel'], 'degraded', false), /Cloud/);
  assert.match(degradedReasonText(['TimeoutError: read timed out'], 'unavailable', true), /واقع/);
  assert.match(degradedReasonText([], 'not_configured', true), /غير موصولة/);
  assert.match(degradedReasonText(['something odd'], 'degraded', true), /ناقصة/);
});

test('date/age/cache-age wording never invents freshness', () => {
  assert.equal(observationDateText('2026-12-10T00:00:00Z'), '2026-12-10');
  assert.equal(observationDateText(null), null);
  assert.equal(ageText('nasa_power', 0, true), 'النهاردة');
  assert.equal(ageText('nasa_power', 4, true), 'منذ 4 أيام');
  assert.equal(ageText('nasa_power', null, true), 'بدون تاريخ رصد');
  assert.equal(ageText('soilgrids', null, false), 'Static map');
  assert.equal(cacheAgeText(false, 500, true), null);
  assert.match(cacheAgeText(true, 300, true), /5 د/);
});

const tile = (bytes) => ({ body: new ArrayBuffer(bytes), contentType: 'image/png' });

test('tile cache enforces byte bound with LRU eviction', async () => {
  let now = 1_000_000;
  const cache = new TileCache(100, 1000, () => now);
  await cache.getOrFetch('a', 60, async () => tile(400));
  await cache.getOrFetch('b', 60, async () => tile(400));
  await cache.getOrFetch('c', 60, async () => tile(400)); // evicts a
  assert.ok(cache.bytes <= 1000);
  assert.equal(cache.get('a'), null);
  assert.ok(cache.get('c'));
  // Recency: touching b protects it from the next eviction.
  cache.get('b');
  await cache.getOrFetch('d', 60, async () => tile(400));
  assert.ok(cache.get('b'));
  assert.equal(cache.get('c'), null);
});

test('tile cache enforces entry bound, TTL expiry, and age', async () => {
  let now = 0;
  const cache = new TileCache(2, TILE_CACHE_MAX_BYTES, () => now);
  await cache.getOrFetch('a', 10, async () => tile(10));
  await cache.getOrFetch('b', 10, async () => tile(10));
  await cache.getOrFetch('c', 10, async () => tile(10));
  assert.equal(cache.size, 2);
  now = 5_000;
  const hit = cache.get('c');
  assert.equal(hit.ageSec, 5);
  now = 11_000; // past the 10 s TTL: expired, never served stale
  assert.equal(cache.get('c'), null);
  assert.ok(TILE_CACHE_MAX_ENTRIES > 0 && TILE_CACHE_MAX_BYTES > 0);
});

test('tile cache dedupes concurrent misses into one upstream fetch', async () => {
  const cache = new TileCache();
  let calls = 0;
  const producer = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return tile(10);
  };
  const [r1, r2] = await Promise.all([
    cache.getOrFetch('x', 60, producer),
    cache.getOrFetch('x', 60, producer),
  ]);
  assert.equal(calls, 1);
  assert.equal(r1.hit, false);
  assert.equal(r2.hit, false);
  const r3 = await cache.getOrFetch('x', 60, producer);
  assert.equal(r3.hit, true);
  assert.equal(calls, 1);
});
