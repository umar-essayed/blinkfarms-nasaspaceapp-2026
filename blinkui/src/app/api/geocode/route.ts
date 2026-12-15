// Place search for the draw-your-field page: "طنطا", "ميت غمر", a village
// name — so a farmer whose land is not near the map's starting point does
// not have to pan across Egypt by finger. Server-side proxy to
// OpenStreetMap Nominatim (Egypt only), session-gated, cached briefly,
// honest failure: no results or an unreachable service is said plainly,
// never replaced with a guessed location.

import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/server/auth';
import { parsePlaceResults, validPlaceQuery, type PlaceResult } from '@/lib/geocode';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const cache = new Map<string, { at: number; results: PlaceResult[] }>();
const CACHE_MS = 10 * 60 * 1000;

export async function GET(request: Request) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;

  const url = new URL(request.url);
  const q = validPlaceQuery(url.searchParams.get('q'));
  if (!q) {
    return NextResponse.json({ success: false, error: 'invalid_query' }, { status: 400 });
  }
  const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'ar';
  const key = `${lang}:${q.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) {
    return NextResponse.json({ success: true, results: hit.results, source: 'OpenStreetMap' });
  }

  const params = new URLSearchParams({
    format: 'jsonv2',
    limit: '5',
    countrycodes: 'eg',
    'accept-language': lang === 'ar' ? 'ar,en' : 'en,ar',
    q,
  });
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
      headers: {
        // Nominatim usage policy: identify the application.
        'User-Agent': 'BlinkFarms/0.1 (place search for field drawing)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw new Error(`nominatim ${res.status}`);
    const results = parsePlaceResults(await res.json().catch(() => null));
    cache.set(key, { at: Date.now(), results });
    if (cache.size > 200) cache.clear();
    return NextResponse.json({ success: true, results, source: 'OpenStreetMap' });
  } catch {
    return NextResponse.json(
      { success: false, error: 'geocode_unavailable' },
      { status: 502 }
    );
  }
}
