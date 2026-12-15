// ==============================================================================
// BlinkFarms — Live Decision API Route
// Server-side proxy to the engine's POST /api/v1/telemetry/live (keyless live
// inputs: weather model + soil map + delayed historical weather). The engine
// API key stays on the server. Inputs are strictly validated; engine failures
// return 502 with an explicit error — no fabricated fallback decision.
// ==============================================================================

import { NextResponse } from 'next/server';
import { fetchLiveDecisionFromPython } from '@/lib/pythonBridgeClient';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 16 * 1024;
// First uncached live call fetches three upstreams; when SoilGrids times
// out inside the engine the honest partial answer takes ~25s (measured
// r8 E2E: engine 25.16s vs the old 25s proxy timeout -> 502, and the
// dashboard showed an error instead of the partial data). The proxy must
// outlast the engine's own upstream timeouts; cached calls are ~ms.
const ENGINE_TIMEOUT_MS = 45_000;
const RATE_LIMIT_PER_MINUTE = 60;
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

function isRateLimited(request: Request): boolean {
  const ip =
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown';
  const now = Date.now();
  const bucket = rateLimitBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT_PER_MINUTE;
}

function badRequest(error: string, message: string) {
  return NextResponse.json({ success: false, error, message }, { status: 400 });
}

function finiteNumberInRange(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

export async function POST(request: Request) {
  if (isRateLimited(request)) {
    return NextResponse.json(
      { success: false, error: 'rate_limited', message: 'Too many requests — retry in a minute.' },
      { status: 429 }
    );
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

  try {
    const data = await fetchLiveDecisionFromPython({
      lat,
      lon,
      cropId,
      areaFeddan,
      timeoutMs: ENGINE_TIMEOUT_MS,
      signal: request.signal,
    });
    return NextResponse.json(data);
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
