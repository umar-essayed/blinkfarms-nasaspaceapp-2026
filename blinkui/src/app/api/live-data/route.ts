import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/live-data?lat=<lat>&lon=<lon>[&source=<source>]
 *
 * Server-side proxy to the engine's live-data endpoints (weather model,
 * historical weather, soil map, crop-greenness scenes, soil-moisture status).
 * The engine API key stays on the server. Engine URL resolution matches the
 * telemetry/decision routes (ENGINE_API_URL, else PYTHON_ENGINE_URL, else
 * local default) so sources do not read "not configured" while the decision
 * works against the same engine.
 *
 * Contract (r9 tools): coordinates are required, numeric and in range —
 * impossible values are 400, never forwarded or clamped. `source` is an
 * allowlisted identifier, so it cannot traverse to another engine path.
 * Upstream query is built with URLSearchParams from parsed numbers only.
 * Per-IP rate limit bounds upstream quota spend; timeout is 504, distinct
 * from unreachable (502). Errors use the unified {code,message,retryable}
 * shape alongside the legacy string field.
 */

const SOURCE_PATTERN = /^[a-z0-9_-]{1,48}$/;
const RATE_LIMIT_PER_MINUTE = 60;
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

function isRateLimited(request: Request): boolean {
  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown';
  const now = Date.now();
  const bucket = rateLimitBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    if (rateLimitBuckets.size > 5000) rateLimitBuckets.clear();
    rateLimitBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT_PER_MINUTE;
}

function structuredError(code: string, message: string, status: number, retryable = false) {
  return NextResponse.json(
    { success: false, status: 'unavailable', error: message, errorDetail: { code, message, retryable } },
    { status }
  );
}

export async function GET(request: Request) {
  if (isRateLimited(request)) {
    return structuredError('rate_limited', 'Too many requests — retry in a minute.', 429, true);
  }
  const { searchParams } = new URL(request.url);
  const latRaw = searchParams.get('lat');
  const lonRaw = searchParams.get('lon');
  const source = searchParams.get('source');
  const lat = latRaw === null || latRaw.trim() === '' ? NaN : Number(latRaw);
  const lon = lonRaw === null || lonRaw.trim() === '' ? NaN : Number(lonRaw);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
      !Number.isFinite(lon) || lon < -180 || lon > 180) {
    return structuredError(
      'invalid_coordinates',
      'lat/lon are required and must be numbers in [-90,90] / [-180,180].',
      400
    );
  }
  if (source !== null && !SOURCE_PATTERN.test(source)) {
    return structuredError('invalid_source', 'source must be a simple identifier.', 400);
  }
  const engineUrl = (
    process.env.ENGINE_API_URL ||
    process.env.PYTHON_ENGINE_URL ||
    'http://127.0.0.1:8000'
  ).replace(/\/$/, '');
  let parsedEngine: URL;
  try {
    parsedEngine = new URL(engineUrl);
  } catch {
    return structuredError('engine_not_configured', 'Engine URL is not configured.', 503);
  }
  if (parsedEngine.protocol !== 'http:' && parsedEngine.protocol !== 'https:') {
    return structuredError('engine_not_configured', 'Engine URL must be http(s).', 503);
  }
  const path = source ? `/api/v1/live-data/${encodeURIComponent(source)}` : '/api/v1/live-data';
  const query = new URLSearchParams({ lat: String(lat), lon: String(lon) });
  try {
    // Bounded wait: the engine bundle fetches its sources in parallel with
    // per-source timeouts; 25 s is headroom, and a timeout is reported as
    // 504, distinct from unreachable (502).
    const upstream = await fetch(`${engineUrl}${path}?${query.toString()}`, {
      headers: process.env.ENGINE_API_KEY ? { 'X-API-Key': process.env.ENGINE_API_KEY } : {},
      cache: 'no-store',
      signal: AbortSignal.timeout(25_000),
    });
    const body = await upstream.json().catch(() => null);
    return NextResponse.json(body ?? { success: false, error: 'Engine error' }, {
      status: upstream.status,
    });
  } catch (error: any) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return structuredError(
      timedOut ? 'engine_timeout' : 'engine_unreachable',
      timedOut ? 'Engine timed out after 25s' : 'Engine unreachable',
      timedOut ? 504 : 502,
      true
    );
  }
}
