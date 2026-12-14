import { NextResponse } from 'next/server';
import { fetchNasaPowerDaily, validateCoordinates } from '@/lib/nasaPowerAdapter';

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
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const latStr = searchParams.get('lat');
  const lonStr = searchParams.get('lon');

  if (latStr === null || lonStr === null || latStr.trim() === '' || lonStr.trim() === '') {
    return NextResponse.json(
      {
        success: false,
        error: 'Query parameters lat and lon are required',
      },
      { status: 400 }
    );
  }

  const lat = Number(latStr);
  const lon = Number(lonStr);
  try {
    validateCoordinates(lat, lon);
  } catch (error: any) {
    return NextResponse.json(
      {
        success: false,
        error: error.message || 'Invalid coordinates',
      },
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
      {
        success: false,
        error: error.message || 'Failed to fetch NASA POWER observation',
      },
      { status: 500 }
    );
  }
}
