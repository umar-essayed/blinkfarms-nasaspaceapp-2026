// ==============================================================================
// BlinkFarms — Simulation API Route
// Proxies to the Python engine (FastAPI). Inputs are strictly validated:
// impossible coordinates/areas are rejected (400), never silently replaced
// with defaults. Engine failures return 502 with an explicit error — there
// is no fabricated fallback result.
// ==============================================================================

import { NextResponse } from 'next/server';
import { fetchSimulationFromPython } from '@/lib/pythonBridgeClient';
import { deriveFieldMemoryFromCoords, DEFAULT_PRIORITIES } from '@/lib/fieldPresets';
import type { FieldMemoryState, Language, UserPriorities } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 256 * 1024;
const ENGINE_TIMEOUT_MS = 15_000;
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

function parsePriorities(value: unknown): UserPriorities | null {
  if (value === undefined || value === null) return DEFAULT_PRIORITIES;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const result: Record<string, number> = { ...(DEFAULT_PRIORITIES as unknown as Record<string, number>) };
  for (const [key, weight] of Object.entries(input)) {
    const parsed = finiteNumberInRange(weight, 0, 1);
    if (parsed === null) return null;
    result[key] = parsed;
  }
  return result as unknown as UserPriorities;
}

export async function POST(request: Request) {
  if (isRateLimited(request)) {
    return NextResponse.json(
      { success: false, error: 'rate_limited', message: 'Too many simulation requests; retry in a minute.' },
      { status: 429 }
    );
  }

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return NextResponse.json(
      { success: false, error: 'payload_too_large', message: 'Request body exceeds the size limit.' },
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

  const priorities = parsePriorities(body.priorities);
  if (priorities === null) {
    return badRequest('invalid_priorities', 'priorities must be an object of weights in [0, 1].');
  }

  const whatIfWaterCutPercent = finiteNumberInRange(
    body.whatIfWaterCutPercent ?? body.what_if_water_cut_percent ?? 0,
    0,
    100
  );
  if (whatIfWaterCutPercent === null) {
    return badRequest('invalid_what_if_water_cut', 'whatIfWaterCutPercent must be a number in [0, 100].');
  }
  const whatIfHeatwaveC = finiteNumberInRange(body.whatIfHeatwaveC ?? body.what_if_heatwave_c ?? 0, -10, 15);
  if (whatIfHeatwaveC === null) {
    return badRequest('invalid_what_if_heatwave', 'whatIfHeatwaveC must be a number in [-10, 15].');
  }
  const areaFeddan = finiteNumberInRange(body.areaFeddan ?? body.area_feddan ?? 15, 0.01, 1_000_000);
  if (areaFeddan === null) {
    return badRequest('invalid_area', 'areaFeddan must be a positive number.');
  }

  const langRaw = body.lang ?? 'ar';
  if (langRaw !== 'ar' && langRaw !== 'en') {
    return badRequest('invalid_lang', "lang must be 'ar' or 'en'.");
  }
  const lang = langRaw as Language;

  const memoryRaw = body.memory ?? body.field_memory;
  if (memoryRaw !== undefined && (typeof memoryRaw !== 'object' || memoryRaw === null || Array.isArray(memoryRaw))) {
    return badRequest('invalid_memory', 'memory/field_memory must be an object when provided.');
  }
  const fieldMemory = (memoryRaw as FieldMemoryState | undefined) || deriveFieldMemoryFromCoords(lat, lon);

  try {
    const data = await fetchSimulationFromPython({
      lat,
      lon,
      priorities,
      fieldMemory,
      whatIfWaterCutPercent,
      whatIfHeatwaveC,
      areaFeddan,
      lang,
      timeoutMs: ENGINE_TIMEOUT_MS,
      signal: request.signal,
    });
    return NextResponse.json(data);
  } catch (error) {
    console.warn(
      'Simulation engine request failed:',
      error instanceof Error ? error.message : 'unknown error'
    );
    return NextResponse.json(
      {
        success: false,
        error: 'engine_unavailable',
        message: 'The simulation engine did not return a result. No fallback result was substituted.',
      },
      { status: 502 }
    );
  }
}
