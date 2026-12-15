import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import { getField } from '@/lib/server/store';
import { apiErrorBody, createRateLimiter } from '@/lib/server/proxyGuards';
import { engineBaseUrl, engineHeaders } from '@/lib/pythonBridgeClient';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/ndvi-series { fieldId }
 *
 * Season NDVI series for ONE of the signed-in user's own fields. Ownership
 * is resolved on the server: the client sends only the field id, and the
 * boundary + centre sent to the engine come from the stored record owned
 * by the session user (getField filters by owner_id) — a client-supplied
 * polygon is never accepted here, so nobody can spend upstream quota on
 * arbitrary land or read another account's field. A field without a saved
 * boundary is 422 with a declared reason, not a silent point fallback.
 * Engine parameters are fixed server-side (180 days, <=30% cloud, <=12
 * points); the client cannot widen the upstream budget.
 */

const FIELD_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
// A cold series costs ~200 bounded upstream reads; 10/min/IP is generous
// for a human tapping an expandable section and hard on quota abuse.
const isRateLimited = createRateLimiter(10);

function structuredError(code: string, message: string, status: number, retryable = false) {
  return NextResponse.json(
    { ...apiErrorBody(code, message), status: 'unavailable',
      errorDetail: { code, message, retryable } },
    { status }
  );
}

function validPolygon(value: unknown): [number, number][] | null {
  if (!Array.isArray(value) || value.length < 3 || value.length > 500) return null;
  const polygon: [number, number][] = [];
  for (const pair of value) {
    if (!Array.isArray(pair) || pair.length !== 2 ||
        typeof pair[0] !== 'number' || typeof pair[1] !== 'number' ||
        !Number.isFinite(pair[0]) || !Number.isFinite(pair[1]) ||
        pair[0] < -90 || pair[0] > 90 || pair[1] < -180 || pair[1] > 180) {
      return null;
    }
    polygon.push([pair[0], pair[1]]);
  }
  return polygon;
}

export async function POST(request: Request) {
  if (isRateLimited(request)) {
    return structuredError('rate_limited', 'Too many requests — retry in a minute.', 429, true);
  }
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request, 16 * 1024);
  const fieldId = body && typeof body.fieldId === 'string' ? body.fieldId : '';
  if (!FIELD_ID_PATTERN.test(fieldId)) {
    return structuredError('invalid_field_id', 'fieldId must be a simple identifier.', 400);
  }
  const field = await getField(guard.session.user.id, fieldId);
  if (!field) {
    // Same answer for missing and someone else's field: no existence leak.
    return structuredError('field_not_found', 'Field not found.', 404);
  }
  const polygon = validPolygon(field.polygon);
  if (!polygon) {
    return structuredError(
      'field_boundary_missing',
      'This field has no saved boundary; draw and save it to get a season series.',
      422
    );
  }
  const lat = field.latitude;
  const lon = field.longitude;
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
      !Number.isFinite(lon) || lon < -180 || lon > 180) {
    return structuredError('field_coordinates_invalid', 'Stored field coordinates are invalid.', 422);
  }
  try {
    // Cold series measured ~20 s live (12 scenes x bounded sample reads);
    // 90 s is headroom over the engine's own 75 s deadline, and a timeout
    // is 504, distinct from unreachable (502).
    const upstream = await fetch(`${engineBaseUrl()}/api/v1/ndvi-series`, {
      method: 'POST',
      headers: { ...engineHeaders(), 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({
        lat, lon, polygon_boundary: polygon,
        days_back: 180, max_cloud_cover: 30, max_points: 12,
      }),
      signal: AbortSignal.timeout(90_000),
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
      timedOut ? 'Engine timed out after 90s.' : 'Engine unreachable.',
      timedOut ? 504 : 502,
      true
    );
  }
}
