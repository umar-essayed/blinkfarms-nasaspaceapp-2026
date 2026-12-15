import { NextResponse } from 'next/server';
import { engineBaseUrl, engineHeaders } from '@/lib/pythonBridgeClient';
import { apiErrorBody, createRateLimiter } from '@/lib/server/proxyGuards';
import { requireProxySession } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/live-data?lat=<lat>&lon=<lon>[&source=<source>]
 *
 * Server-side proxy to the engine's live-data endpoints. The engine API key
 * stays on the server; engine URL resolution is the bridge client's single
 * rule (engineBaseUrl). Coordinates are required, numeric and in range —
 * impossible values are 400, never forwarded or clamped. `source` is an
 * allowlisted identifier so it cannot traverse to another engine path; the
 * upstream query is built with URLSearchParams from parsed numbers only.
 * Per-IP rate limit bounds upstream quota spend; timeout is 504, distinct
 * from unreachable (502). Errors use the unified taxonomy
 * {success:false, error:<code>, message, errorDetail:{code,message,retryable}}.
 */

const SOURCE_PATTERN = /^[a-z0-9_-]{1,48}$/;
const isRateLimited = createRateLimiter(60);

function structuredError(code: string, message: string, status: number, retryable = false) {
  return NextResponse.json(
    {
      ...apiErrorBody(code, message),
      status: 'unavailable',
      errorDetail: { code, message, retryable },
    },
    { status }
  );
}

export async function GET(request: Request) {
  if (isRateLimited(request)) {
    return structuredError('rate_limited', 'Too many requests — retry in a minute.', 429, true);
  }
  const gate = await requireProxySession(request, false);
  if (!gate.ok) return structuredError(gate.error, gate.message, gate.status);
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
  const path = source ? `/api/v1/live-data/${encodeURIComponent(source)}` : '/api/v1/live-data';
  const query = new URLSearchParams({ lat: String(lat), lon: String(lon) });
  try {
    // Bounded wait: the engine bundle fetches its sources in parallel with
    // per-source timeouts; 25 s is headroom, and a timeout is reported as
    // 504, distinct from unreachable (502).
    const upstream = await fetch(`${engineBaseUrl()}${path}?${query.toString()}`, {
      headers: engineHeaders(),
      cache: 'no-store',
      signal: AbortSignal.timeout(25_000),
    });
    const body = await upstream.json().catch(() => null);
    return NextResponse.json(body ?? apiErrorBody('engine_error', 'Engine returned no readable body.'), {
      status: upstream.status,
    });
  } catch (error: any) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return structuredError(
      timedOut ? 'engine_timeout' : 'engine_unreachable',
      timedOut ? 'Engine timed out after 25s.' : 'Engine unreachable.',
      timedOut ? 504 : 502,
      true
    );
  }
}

/**
 * POST /api/live-data {lat, lon, polygon_boundary?}
 * Same bundle, but sentinel2/landsat NDVI becomes the zonal sample mean
 * inside the field polygon (basis/coverage declared in ndvi_detail).
 * Polygon is strictly validated; malformed is 400, never point fallback.
 */
export async function POST(request: Request) {
  if (isRateLimited(request)) {
    return structuredError('rate_limited', 'Too many requests — retry in a minute.', 429, true);
  }
  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return structuredError('invalid_body', 'Request body must be a JSON object.', 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return structuredError('invalid_json', 'Request body must be valid JSON.', 400);
  }
  const lat = typeof body.lat === 'number' && Number.isFinite(body.lat) ? body.lat : NaN;
  const lon = typeof body.lon === 'number' && Number.isFinite(body.lon) ? body.lon : NaN;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180 || Number.isNaN(lat) || Number.isNaN(lon)) {
    return structuredError('invalid_coordinates', 'lat/lon are required and must be in range.', 400);
  }
  let polygon: [number, number][] | undefined;
  const polyRaw = body.polygon_boundary ?? body.polygonBoundary;
  if (polyRaw !== undefined && polyRaw !== null) {
    if (!Array.isArray(polyRaw) || polyRaw.length < 3 || polyRaw.length > 500) {
      return structuredError('invalid_polygon', 'polygon_boundary must be 3-500 [lat, lon] pairs.', 400);
    }
    polygon = [];
    for (const pair of polyRaw) {
      if (!Array.isArray(pair) || pair.length !== 2 ||
          typeof pair[0] !== 'number' || typeof pair[1] !== 'number' ||
          !Number.isFinite(pair[0]) || !Number.isFinite(pair[1]) ||
          pair[0] < -90 || pair[0] > 90 || pair[1] < -180 || pair[1] > 180) {
        return structuredError('invalid_polygon', 'polygon_boundary point out of range.', 400);
      }
      polygon.push([pair[0], pair[1]]);
    }
  }
  try {
    const upstream = await fetch(`${engineBaseUrl()}/api/v1/live-data`, {
      method: 'POST',
      headers: { ...engineHeaders(), 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ lat, lon, polygon_boundary: polygon }),
      signal: AbortSignal.timeout(40_000),
    });
    const upstreamBody = await upstream.json().catch(() => null);
    return NextResponse.json(
      upstreamBody ?? apiErrorBody('engine_error', 'Engine returned no readable body.'),
      { status: upstream.status }
    );
  } catch (error: any) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return structuredError(
      timedOut ? 'engine_timeout' : 'engine_unreachable',
      timedOut ? 'Engine timed out after 40s.' : 'Engine unreachable.',
      timedOut ? 504 : 502,
      true
    );
  }
}
