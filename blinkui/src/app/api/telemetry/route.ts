// ==============================================================================
// BlinkFarms — Telemetry API Route
// Proxies to the Python engine (FastAPI). Inputs are strictly validated:
// impossible coordinates/areas are rejected (400), never silently replaced
// with defaults. Engine failures return 502 with an explicit error — there
// is no fabricated fallback telemetry.
// ==============================================================================

import { NextResponse } from 'next/server';
import { fetchTelemetryFromPython } from '@/lib/pythonBridgeClient';
import type { Language } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 64 * 1024;
const ENGINE_TIMEOUT_MS = 10_000;
const RATE_LIMIT_PER_MINUTE = 120;
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_NAME_LENGTH = 120;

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

function optionalId(value: unknown, fallback: string): string | null {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) return null;
  return value;
}

function optionalName(value: unknown): string | undefined | null {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > MAX_NAME_LENGTH) return null;
  return value;
}

interface TelemetryInput {
  lat: number;
  lon: number;
  cropId?: string;
  soilType: string;
  fieldNameAr?: string;
  fieldNameEn?: string;
  areaFeddan?: number;
  areaHa?: number;
  lang: Language;
  simulateShock: boolean;
}

function validateInput(raw: Record<string, unknown>): TelemetryInput | NextResponse {
  const lat = finiteNumberInRange(raw.lat, -90, 90);
  if (lat === null) return badRequest('invalid_lat', 'lat is required and must be a number in [-90, 90].');
  const lon = finiteNumberInRange(raw.lon, -180, 180);
  if (lon === null) return badRequest('invalid_lon', 'lon is required and must be a number in [-180, 180].');

  // No default crop: 'wheat_giza171' is not an engine catalog id and
  // silently nulled root depth. Absent crop stays absent.
  const cropRaw = raw.cropId ?? raw.crop_id;
  const cropId = cropRaw === undefined || cropRaw === null || cropRaw === ''
    ? undefined
    : optionalId(cropRaw, '');
  if (cropId === null) return badRequest('invalid_crop_id', 'cropId must be a simple identifier.');
  const soilType = optionalId(raw.soilType ?? raw.soil_type, 'alluvial_clay');
  if (soilType === null) return badRequest('invalid_soil_type', 'soilType must be a simple identifier.');

  const fieldNameAr = optionalName(raw.nameAr ?? raw.fieldNameAr ?? raw.field_name_ar);
  if (fieldNameAr === null) return badRequest('invalid_field_name', 'Field name is too long or not a string.');
  const fieldNameEn = optionalName(raw.nameEn ?? raw.fieldNameEn ?? raw.field_name_en);
  if (fieldNameEn === null) return badRequest('invalid_field_name', 'Field name is too long or not a string.');

  let areaFeddan: number | undefined;
  const areaFeddanRaw = raw.areaFeddan ?? raw.area_feddan;
  if (areaFeddanRaw !== undefined && areaFeddanRaw !== null) {
    const parsed = finiteNumberInRange(areaFeddanRaw, 0.01, 1_000_000);
    if (parsed === null) return badRequest('invalid_area', 'areaFeddan must be a positive number.');
    areaFeddan = parsed;
  }
  let areaHa: number | undefined;
  const areaHaRaw = raw.areaHa ?? raw.area_ha;
  if (areaHaRaw !== undefined && areaHaRaw !== null) {
    const parsed = finiteNumberInRange(areaHaRaw, 0.01, 1_000_000);
    if (parsed === null) return badRequest('invalid_area', 'areaHa must be a positive number.');
    areaHa = parsed;
  }

  const langRaw = raw.lang ?? 'ar';
  if (langRaw !== 'ar' && langRaw !== 'en') {
    return badRequest('invalid_lang', "lang must be 'ar' or 'en'.");
  }

  const shockRaw = raw.simulate_shock ?? raw.shock ?? raw.simulateShock ?? false;
  if (typeof shockRaw !== 'boolean') {
    return badRequest('invalid_shock', 'shock/simulate_shock must be a boolean when provided.');
  }

  return {
    lat,
    lon,
    cropId,
    soilType,
    fieldNameAr,
    fieldNameEn,
    areaFeddan,
    areaHa,
    lang: langRaw as Language,
    simulateShock: shockRaw,
  };
}

async function runTelemetry(request: Request, input: TelemetryInput) {
  try {
    const data = await fetchTelemetryFromPython({
      ...input,
      timeoutMs: ENGINE_TIMEOUT_MS,
      signal: request.signal,
    });
    return NextResponse.json(data);
  } catch (error) {
    console.warn(
      'Telemetry engine request failed:',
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

export async function GET(request: Request) {
  if (isRateLimited(request)) {
    return NextResponse.json(
      { success: false, error: 'rate_limited', message: 'Too many requests — retry in a minute.' },
      { status: 429 }
    );
  }
  const { searchParams } = new URL(request.url);
  const latParam = searchParams.get('lat');
  const lonParam = searchParams.get('lon');
  const shockParam = searchParams.get('shock') ?? searchParams.get('simulate_shock');
  const input = validateInput({
    lat: latParam === null ? undefined : Number(latParam),
    lon: lonParam === null ? undefined : Number(lonParam),
    cropId: searchParams.get('cropId') ?? searchParams.get('crop_id') ?? undefined,
    soilType: searchParams.get('soilType') ?? searchParams.get('soil_type') ?? undefined,
    nameAr: searchParams.get('nameAr') ?? searchParams.get('fieldNameAr') ?? undefined,
    nameEn: searchParams.get('nameEn') ?? searchParams.get('fieldNameEn') ?? undefined,
    lang: searchParams.get('lang') ?? undefined,
    shock: shockParam === null ? undefined : shockParam === 'true' ? true : shockParam === 'false' ? false : shockParam,
  });
  if (input instanceof NextResponse) return input;
  return runTelemetry(request, input);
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
  const input = validateInput(body);
  if (input instanceof NextResponse) return input;
  return runTelemetry(request, input);
}
