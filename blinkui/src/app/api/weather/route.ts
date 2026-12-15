import { NextResponse } from 'next/server';
import { fetchNasaPowerDaily, validateCoordinates } from '@/lib/nasaPowerAdapter';
import { apiErrorBody } from '@/lib/server/proxyGuards';

export const dynamic = 'force-dynamic';

/**
 * GET /api/weather?lat=<lat>&lon=<lon>
 *
 * Coordinates are required and validated: missing, non-numeric, or
 * impossible values return 400 instead of silently using a default place
 * or clipping to a different location. The weather payload carries its own
 * provenance (observation date, age, degradation state); NASA POWER daily
 * data is delayed, and a local-estimate fallback is labelled as such.
 */
const RATE_LIMIT_PER_MINUTE = 60;
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();
function isRateLimited(request: Request): boolean {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') || 'unknown';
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

export async function GET(request: Request) {
  if (isRateLimited(request)) {
    return NextResponse.json(
      { success: false, error: 'rate_limited', errorDetail: { code: 'rate_limited', message: 'Too many requests — retry in a minute.', retryable: true } },
      { status: 429 }
    );
  }
  const { searchParams } = new URL(request.url);
  const latStr = searchParams.get('lat');
  const lonStr = searchParams.get('lon');

  if (latStr === null || lonStr === null || latStr.trim() === '' || lonStr.trim() === '') {
    return NextResponse.json(
      apiErrorBody('invalid_coordinates', 'lat and lon query parameters are required.'),
      { status: 400 }
    );
  }

  const lat = Number(latStr);
  const lon = Number(lonStr);
  try {
    validateCoordinates(lat, lon);
  } catch (error: any) {
    return NextResponse.json(
      apiErrorBody('invalid_coordinates', error.message || 'Invalid coordinates.'),
      { status: 400 }
    );
  }

  try {
    const weather = await fetchNasaPowerDaily(lat, lon);
    return NextResponse.json({
      success: true,
      coordinates: { lat, lon },
      weather,
    });
  } catch (error: any) {
    console.error('Weather API Error:', error);
    return NextResponse.json(
      apiErrorBody('weather_unavailable', 'Historical weather unavailable.'),
      { status: 500 }
    );
  }
}
