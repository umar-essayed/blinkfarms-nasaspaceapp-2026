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
