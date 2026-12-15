// Boundary/contract tests (r9). Run: node --test tests/boundaries.test.mjs
// (Node >= 22.6 strips the erasable types in the imported .ts modules; both
// modules under test are deliberately import-free.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveEngineBaseUrl,
  EngineBridgeError,
  bridgeFailure,
} from '../src/lib/engineContract.ts';
import {
  apiErrorBody,
  finiteNumberInRange,
  createRateLimiter,
} from '../src/lib/server/proxyGuards.ts';

const here = dirname(fileURLToPath(import.meta.url));
const srcRoot = join(here, '..', 'src');

test('engine address: server variables win on the server, public only in browser', () => {
  const env = {
    ENGINE_API_URL: 'http://engine.internal:8000/',
    PYTHON_ENGINE_URL: 'http://python.internal:8000',
    NEXT_PUBLIC_PYTHON_ENGINE_URL: 'https://engine.example.com',
  };
  assert.equal(resolveEngineBaseUrl(env, false), 'http://engine.internal:8000');
  assert.equal(resolveEngineBaseUrl(env, true), 'https://engine.example.com');
  assert.equal(
    resolveEngineBaseUrl({ PYTHON_ENGINE_URL: 'http://p:1', NEXT_PUBLIC_PYTHON_ENGINE_URL: 'https://x' }, false),
    'http://p:1',
  );
  assert.equal(resolveEngineBaseUrl({}, false), 'http://127.0.0.1:8000');
  assert.equal(resolveEngineBaseUrl({}, true), 'http://127.0.0.1:8000');
});

test('bridge failure taxonomy: timeout vs unreachable vs http, idempotent', () => {
  const abort = new Error('aborted'); abort.name = 'AbortError';
  const t = bridgeFailure('telemetry', abort, 5000);
  assert.equal(t.code, 'engine_timeout');
  assert.match(t.message, /timed out after 5000ms/);
  const u = bridgeFailure('telemetry', new Error('ECONNREFUSED'), 5000);
  assert.equal(u.code, 'engine_unreachable');
  const h = new EngineBridgeError('engine_http_error', 'x', 401);
  assert.equal(bridgeFailure('telemetry', h, 5000), h);
  assert.equal(h.status, 401);
});

test('apiErrorBody is the one first-party error shape', () => {
  assert.deepEqual(apiErrorBody('invalid_lat', 'bad'), {
    success: false, error: 'invalid_lat', message: 'bad',
  });
});

test('finiteNumberInRange never clips or defaults', () => {
  assert.equal(finiteNumberInRange(30.8, -90, 90), 30.8);
  assert.equal(finiteNumberInRange(91, -90, 90), null);
  assert.equal(finiteNumberInRange('30.8', -90, 90), null);
  assert.equal(finiteNumberInRange(Number.NaN, -90, 90), null);
  assert.equal(finiteNumberInRange(undefined, -90, 90), null);
});

test('rate limiter: per-IP, fixed window, instances do not share buckets', () => {
  let now = 1_000_000;
  const limited = createRateLimiter(2, () => now);
  const other = createRateLimiter(2, () => now);
  const req = (ip) => new Request('http://x/', { headers: { 'x-forwarded-for': ip } });
  assert.equal(limited(req('1.1.1.1')), false);
  assert.equal(limited(req('1.1.1.1')), false);
  assert.equal(limited(req('1.1.1.1')), true);
  assert.equal(limited(req('2.2.2.2')), false);
  assert.equal(other(req('1.1.1.1')), false);
  now += 60_001;
  assert.equal(limited(req('1.1.1.1')), false);
});

// --- Static boundary guards -------------------------------------------------
// These read source text; they exist so the r9 cleanups cannot silently
// regress (dead modules returning, a second engine-address rule, a bridge
// call without the auth header/timeout contract).

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const srcFiles = walk(srcRoot).filter((p) => /\.(ts|tsx)$/.test(p));
const read = (p) => readFileSync(p, 'utf8');

test('no dead lib/component modules: every file is imported by another', () => {
  // Deliberate exceptions, documented in docs/ARCHITECTURE.md: the design
  // system's React primitives (docs/DESIGN_SYSTEM.md names ui.tsx and
  // ProvenanceBadge as the standard wrappers) are not yet adopted by pages.
  // They are kept as the contract, not silently dead — anything else that
  // becomes unreferenced fails here.
  const allowlist = new Set(['components/ui.tsx', 'components/ProvenanceBadge.tsx']);
  const dead = [];
  for (const file of srcFiles) {
    if (!/\/(lib|components)\//.test(file)) continue; // app/ = Next entrypoints
    const base = file.split('/').pop().replace(/\.(ts|tsx)$/, '');
    const referenced = srcFiles.some(
      (other) => other !== file && read(other).includes(`/${base}'`) ||
        (other !== file && read(other).includes(`/${base}"`)),
    );
    const rel = file.slice(srcRoot.length + 1);
    if (!referenced && !allowlist.has(rel)) dead.push(rel);
  }
  assert.deepEqual(dead, []);
});

test('one engine-address rule: env vars read only in engineContract', () => {
  const offenders = srcFiles.filter((p) =>
    /process\.env\.(ENGINE_API_URL|PYTHON_ENGINE_URL|NEXT_PUBLIC_PYTHON_ENGINE_URL)/.test(read(p)),
  );
  // pythonBridgeClient passes process.env whole; no file indexes the vars.
  assert.deepEqual(offenders.map((p) => p.slice(srcRoot.length + 1)), []);
});

test('every bridge fetch carries a timeout signal', () => {
  const bridge = read(join(srcRoot, 'lib', 'pythonBridgeClient.ts'));
  const fetches = bridge.match(/await fetch\(/g) ?? [];
  const signals = bridge.match(/signal:/g) ?? [];
  assert.ok(fetches.length > 0);
  assert.equal(signals.length, fetches.length);
  assert.match(bridge, /engineHeaders\(\)/);
});

test('server-only modules are never imported by client components/pages', () => {
  const offenders = [];
  for (const file of srcFiles) {
    const text = read(file);
    if (text.includes("'use client'") && /from '@\/lib\/server\//.test(text)) {
      offenders.push(file.slice(srcRoot.length + 1));
    }
  }
  assert.deepEqual(offenders, []);
});

test('maps are full-bleed, never boxed (r15: عمور «الخريطه كامله مش ف بوكس»)', () => {
  const multi = read(join(srcRoot, 'components', 'MultiFieldOverview.tsx'));
  // The all-fields map element itself carries no radius/border box.
  assert.doesNotMatch(multi, /h-\[52dvh\][^"]*rounded/);
  assert.doesNotMatch(multi, /h-\[52dvh\][^"]*border/);
  // It renders outside the padded max-width <main> on /fields.
  const fields = read(join(srcRoot, 'app', 'fields', 'page.tsx'));
  assert.ok(fields.indexOf('</main>') < fields.indexOf('<MultiFieldOverview'));
  // /map main is full width; only its text column is constrained.
  const mapPage = read(join(srcRoot, 'app', 'map', 'page.tsx'));
  assert.match(mapPage, /<main className="w-full min-w-0/);
  // The shared GIS map root has no radius/border either.
  const gis = read(join(srcRoot, 'components', 'GisMap.tsx'));
  assert.doesNotMatch(gis, /relative w-full overflow-hidden[^`]*rounded/);
});
