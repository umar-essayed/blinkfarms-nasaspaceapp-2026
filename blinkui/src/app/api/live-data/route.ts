import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/live-data?lat=<lat>&lon=<lon>[&source=<source>]
 *
 * Server-side proxy to the engine's live-data endpoints (weather model,
 * historical weather, soil map, crop-greenness scenes, soil-moisture status).
 * The engine API key stays on the server. Engine URL resolution matches the
 * telemetry/decision routes (ENGINE_API_URL, else PYTHON_ENGINE_URL, else
 * local default) so sources do not read "not configured" while the decision
 * works against the same engine.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const lat = searchParams.get('lat');
  const lon = searchParams.get('lon');
  const source = searchParams.get('source');
  if (!lat || !lon || Number.isNaN(Number(lat)) || Number.isNaN(Number(lon))) {
    return NextResponse.json(
      { success: false, error: 'lat/lon required' },
      { status: 400 }
    );
  }
  const engineUrl = (
    process.env.ENGINE_API_URL ||
    process.env.PYTHON_ENGINE_URL ||
    'http://127.0.0.1:8000'
  ).replace(/\/$/, '');
  const path = source ? `/api/v1/live-data/${encodeURIComponent(source)}` : '/api/v1/live-data';
  try {
    // Bounded wait: this route previously had no timeout at all, so a hung
    // engine hung the dashboard list forever. The engine bundle fetches
    // its sources in parallel with per-source timeouts; 25 s is headroom,
    // and a timeout is reported as 504, distinct from unreachable (502).
    const upstream = await fetch(`${engineUrl}${path}?lat=${lat}&lon=${lon}`, {
      headers: process.env.ENGINE_API_KEY ? { 'X-API-Key': process.env.ENGINE_API_KEY } : {},
      cache: 'no-store',
      signal: AbortSignal.timeout(25_000),
    });
    const body = await upstream.json().catch(() => null);
    return NextResponse.json(body ?? { success: false, error: 'Engine error' }, {
      status: upstream.status,
    });
  } catch (error: any) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return NextResponse.json(
      {
        success: false,
        status: 'unavailable',
        error: timedOut ? 'Engine timed out after 25s' : 'Engine unreachable',
      },
      { status: timedOut ? 504 : 502 }
    );
  }
}
