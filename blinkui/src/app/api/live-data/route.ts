import { NextResponse } from 'next/server';
import { engineBaseUrl, engineHeaders } from '@/lib/pythonBridgeClient';
import { apiErrorBody } from '@/lib/server/proxyGuards';

export const dynamic = 'force-dynamic';

/**
 * GET /api/live-data?lat=<lat>&lon=<lon>[&source=<source>]
 *
 * Server-side proxy to the engine's live-data endpoints (weather model,
 * historical weather, soil map, crop-greenness scenes, soil-moisture status).
 * The engine API key stays on the server. Engine URL resolution is the
 * bridge client's single rule (engineBaseUrl) so sources cannot read
 * "not configured" while the decision works against a different engine.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const lat = searchParams.get('lat');
  const lon = searchParams.get('lon');
  const source = searchParams.get('source');
  if (!lat || !lon || Number.isNaN(Number(lat)) || Number.isNaN(Number(lon))) {
    return NextResponse.json(
      apiErrorBody('invalid_coordinates', 'lat and lon query parameters are required numbers.'),
      { status: 400 }
    );
  }
  const engineUrl = engineBaseUrl();
  const path = source ? `/api/v1/live-data/${encodeURIComponent(source)}` : '/api/v1/live-data';
  try {
    // Bounded wait: this route previously had no timeout at all, so a hung
    // engine hung the dashboard list forever. The engine bundle fetches
    // its sources in parallel with per-source timeouts; 25 s is headroom,
    // and a timeout is reported as 504, distinct from unreachable (502).
    const upstream = await fetch(`${engineUrl}${path}?lat=${lat}&lon=${lon}`, {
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
    return NextResponse.json(
      {
        ...apiErrorBody(
          timedOut ? 'engine_timeout' : 'engine_unreachable',
          timedOut ? 'Engine timed out after 25s.' : 'Engine unreachable.'
        ),
        status: 'unavailable',
      },
      { status: timedOut ? 504 : 502 }
    );
  }
}
