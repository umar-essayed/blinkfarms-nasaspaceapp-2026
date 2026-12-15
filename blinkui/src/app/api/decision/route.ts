// ==============================================================================
// BlinkFarms — Live Decision API Route
// Server-side proxy to the engine's POST /api/v1/telemetry/live (keyless live
// inputs: weather model + soil map + delayed historical weather). The engine
// API key stays on the server. Inputs are strictly validated; engine failures
// return 502 with an explicit error — no fabricated fallback decision.
// ==============================================================================

import { NextResponse } from 'next/server';
import { fetchLiveDecisionFromPython } from '@/lib/pythonBridgeClient';
import { parsePlantingDate } from '@/lib/flow';
import { validateFieldMeasurement } from '@/lib/fieldMeasurement';
import { apiErrorBody, createRateLimiter, finiteNumberInRange } from '@/lib/server/proxyGuards';
import { requireProxySession } from '@/lib/server/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 16 * 1024;
// Cold call (r13 budgets, measured): engine sources are hard-capped in
// parallel (weather 7 s, soil 3.5 s, delayed history 4 s) and NDVI may
// add at most a 2 s grace, so 10 s bounds the route with headroom; the
// fast weather-only bundle is bounded by 8 s. Repeat calls are served
// from the declared TTL cache in the bridge client (age/TTL/stale in
// the body's `cache` meta and X-Decision-Cache/Age headers).
const ENGINE_TIMEOUT_MS = 10_000;
const ENGINE_FAST_TIMEOUT_MS = 8_000;
const RATE_LIMIT_PER_MINUTE = 60;
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

// Shared proxy guards (rate limit / validation / error shape) live in
// lib/server/proxyGuards — one implementation, per-route limiter instance.
const isRateLimited = createRateLimiter(RATE_LIMIT_PER_MINUTE);

function badRequest(error: string, message: string) {
  return NextResponse.json(apiErrorBody(error, message), { status: 400 });
}

export async function POST(request: Request) {
  if (isRateLimited(request)) {
    return NextResponse.json(
      { success: false, error: 'rate_limited', message: 'Too many requests — retry in a minute.' },
      { status: 429 }
    );
  }
  const gate = await requireProxySession(request, true);
  if (!gate.ok) {
    return NextResponse.json(apiErrorBody(gate.error, gate.message), { status: gate.status });
  }
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return NextResponse.json(
      { success: false, error: 'payload_too_large', message: 'Request too large.' },
      { status: 413 }
    );
  }
  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return badRequest('invalid_body', 'Request body must be a JSON object.');
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return badRequest('invalid_json', 'Request body must be valid JSON.');
  }

  const lat = finiteNumberInRange(body.lat, -90, 90);
  if (lat === null) return badRequest('invalid_lat', 'lat is required and must be a number in [-90, 90].');
  const lon = finiteNumberInRange(body.lon, -180, 180);
  if (lon === null) return badRequest('invalid_lon', 'lon is required and must be a number in [-180, 180].');

  let areaFeddan: number | undefined;
  const areaRaw = body.area_feddan ?? body.areaFeddan;
  if (areaRaw !== undefined && areaRaw !== null) {
    const parsed = finiteNumberInRange(areaRaw, 0.01, 1_000_000);
    if (parsed === null) return badRequest('invalid_area', 'area_feddan must be a positive number.');
    areaFeddan = parsed;
  }

  let cropId: string | undefined;
  const cropRaw = body.crop_id ?? body.cropId;
  if (cropRaw !== undefined && cropRaw !== null && cropRaw !== '') {
    if (typeof cropRaw !== 'string' || !ID_PATTERN.test(cropRaw)) {
      return badRequest('invalid_crop_id', 'crop_id must be a simple identifier.');
    }
    cropId = cropRaw;
  }

  let plantingDate: string | undefined;
  const plantingRaw = body.planting_date ?? body.plantingDate;
  if (plantingRaw !== undefined && plantingRaw !== null && plantingRaw !== '') {
    const parsed = parsePlantingDate(plantingRaw);
    if (!parsed) {
      return badRequest(
        'invalid_planting_date',
        'planting_date must be a real ISO date, not in the future.'
      );
    }
    plantingDate = parsed;
  }

  // Field boundary [lat, lon] pairs (optional): strictly validated, never
  // repaired — a malformed polygon is 400, not a silent point fallback.
  let polygonBoundary: [number, number][] | undefined;
  const polyRaw = body.polygon_boundary ?? body.polygonBoundary;
  if (polyRaw !== undefined && polyRaw !== null) {
    if (!Array.isArray(polyRaw) || polyRaw.length < 3 || polyRaw.length > 500) {
      return badRequest('invalid_polygon', 'polygon_boundary must be 3-500 [lat, lon] pairs.');
    }
    polygonBoundary = [];
    for (const pair of polyRaw) {
      if (!Array.isArray(pair) || pair.length !== 2) {
        return badRequest('invalid_polygon', 'polygon_boundary points must be [lat, lon] pairs.');
      }
      const plat = finiteNumberInRange(pair[0], -90, 90);
      const plon = finiteNumberInRange(pair[1], -180, 180);
      if (plat === null || plon === null) {
        return badRequest('invalid_polygon', 'polygon_boundary point out of range.');
      }
      polygonBoundary.push([plat, plon]);
    }
  }

  // Optional dated field measurement (R11). Validated with the same
  // bounds as the engine; impossible/future/undated readings are 400,
  // never clipped into a plausible correction.
  let fieldMeasurement;
  const measurementRaw = body.field_measurement ?? body.fieldMeasurement;
  if (measurementRaw !== undefined && measurementRaw !== null) {
    const parsed = validateFieldMeasurement(measurementRaw);
    if (!parsed.ok) {
      return badRequest(
        'invalid_field_measurement',
        `field_measurement rejected: ${parsed.error}.`
      );
    }
    fieldMeasurement = parsed.value;
  }

  const fast = body.fast === true;
  try {
    const data = await fetchLiveDecisionFromPython({
      lat,
      lon,
      cropId,
      plantingDate,
      areaFeddan,
      polygonBoundary,
      fieldMeasurement,
      fast,
      // Explicit retry / declared auto-retry must really refetch past
      // the unavailable-copy TTL, not re-serve it.
      forceRefresh: body.force_refresh === true,
      timeoutMs: fast ? ENGINE_FAST_TIMEOUT_MS : ENGINE_TIMEOUT_MS,
      signal: request.signal,
    });
    return NextResponse.json(data, {
      headers: {
        'X-Decision-Cache': data.cache?.stale
          ? 'stale-refreshing'
          : data.cache?.hit
            ? 'hit'
            : 'miss',
        Age: String(Math.floor(data.cache?.age_sec ?? 0)),
        // Browsers/proxies must not keep their own silent copy; the only
        // cache is the declared one above.
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.warn(
      'Live decision engine request failed:',
      error instanceof Error ? error.message : 'unknown error'
    );
    return NextResponse.json(
      {
        success: false,
        error: 'engine_unavailable',
        message: 'Engine unavailable — no fallback substituted.',
      },
      { status: 502 }
    );
  }
}
