import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/live-data?lat=<lat>&lon=<lon>[&source=<source>]
 *
 * Server-side proxy to the engine's live-data endpoints (Open-Meteo, NASA
 * POWER, SoilGrids, Sentinel-2/Landsat, MODIS NDVI, Earthdata status). The
 * engine API key stays on the server. Without ENGINE_API_URL configured this
 * returns an honest 503 not_configured instead of inventing data.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const lat = searchParams.get('lat');
  const lon = searchParams.get('lon');
  const source = searchParams.get('source');
  if (!lat || !lon || Number.isNaN(Number(lat)) || Number.isNaN(Number(lon))) {
    return NextResponse.json(
      { success: false, error: 'Query parameters lat and lon (numeric) are required' },
      { status: 400 }
    );
  }
  const engineUrl = (process.env.ENGINE_API_URL || process.env.PYTHON_ENGINE_URL || '').replace(/\/$/, '');
  if (!engineUrl) {
    return NextResponse.json(
      {
        success: false,
        status: 'not_configured',
        error: 'ENGINE_API_URL is not configured; live-data sources are unavailable',
      },
      { status: 503 }
    );
  }
  const path = source ? `/api/v1/live-data/${encodeURIComponent(source)}` : '/api/v1/live-data';
  try {
    const upstream = await fetch(`${engineUrl}${path}?lat=${lat}&lon=${lon}`, {
      headers: process.env.ENGINE_API_KEY ? { 'X-API-Key': process.env.ENGINE_API_KEY } : {},
      cache: 'no-store',
    });
    const body = await upstream.json().catch(() => null);
    return NextResponse.json(body ?? { success: false, error: 'Engine returned non-JSON' }, {
      status: upstream.status,
    });
  } catch (error: any) {
    return NextResponse.json(
      { success: false, status: 'unavailable', error: `Engine unreachable: ${error.message}` },
      { status: 502 }
    );
  }
}
