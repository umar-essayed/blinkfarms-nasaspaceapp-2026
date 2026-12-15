import { NextResponse } from 'next/server';
import { TILE_SOURCES, parseTileRequest, tileUpstreamUrl } from '@/lib/gis';

export const dynamic = 'force-dynamic';

/**
 * GET /api/tiles/{source}/{z}/{x}/{y}[?item=S2...]
 *
 * Same-origin tile proxy. The browser only ever requests tiles from this
 * origin (so the map renders even where direct tile-host access fails);
 * the server fetches from the fixed allowlist in lib/gis.ts.
 *
 * Security boundary: source is an enum, z/x/y are bounded integers with
 * x,y < 2^z, and the only query parameter accepted is a regex-validated
 * Sentinel-2 scene id for the NDVI source. No caller input can choose a
 * host, path, or URL — this cannot be used as an open proxy/SSRF.
 *
 * Behaviour: 8 s upstream timeout, image content-type allowlist, 2 MB size
 * cap, in-memory cache (bounded entries) plus declared HTTP cache headers.
 * Upstream failure is a plain 502; the map declares it and falls back to
 * another basemap instead of showing silent grey.
 */

const UPSTREAM_TIMEOUT_MS = 8_000;
const MAX_TILE_BYTES = 2 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 600;
const ALLOWED_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

interface CachedTile {
  body: ArrayBuffer;
  contentType: string;
  expiresAt: number;
}

// Process-local cache; entries expire per-source (declared in TILE_SOURCES).
const cache = new Map<string, CachedTile>();

function cacheGet(key: string): CachedTile | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  // Refresh recency for the bounded eviction below.
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function cacheSet(key: string, tile: CachedTile): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, tile);
}

function tileResponse(
  body: ArrayBuffer,
  contentType: string,
  source: keyof typeof TILE_SOURCES,
  cacheState: 'hit' | 'miss',
): NextResponse {
  const maxAge = TILE_SOURCES[source].cacheMaxAgeSec;
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': `public, max-age=${maxAge}, stale-while-revalidate=${maxAge}`,
      'X-Tile-Source': source,
      'X-Tile-Cache': cacheState,
    },
  });
}

export async function GET(
  request: Request,
  { params }: { params: { source: string; z: string; x: string; y: string } },
) {
  const url = new URL(request.url);
  // Only ?item= is meaningful, and only for NDVI. Anything else is rejected
  // rather than silently forwarded.
  for (const key of Array.from(url.searchParams.keys())) {
    if (key !== 'item') {
      return NextResponse.json({ error: 'unexpected_query' }, { status: 400 });
    }
  }
  const parsed = parseTileRequest(
    params.source,
    params.z,
    params.x,
    params.y,
    url.searchParams.get('item') ?? undefined,
  );
  if (!parsed.ok) {
    return NextResponse.json({ success: false, error: parsed.error }, { status: 400 });
  }
  const tile = parsed.tile;
  const cacheKey = `${tile.source}/${tile.z}/${tile.x}/${tile.y}/${tile.item ?? ''}`;
  const hit = cacheGet(cacheKey);
  if (hit) return tileResponse(hit.body, hit.contentType, tile.source, 'hit');

  let upstream: Response;
  try {
    upstream = await fetch(tileUpstreamUrl(tile), {
      headers: {
        // Identify ourselves to tile providers (OSM policy requires a valid
        // UA; the cache above keeps request volume neighbourly).
        'User-Agent': 'BlinkFarms/1.0 (field map tile proxy; cached)',
        Accept: 'image/png,image/jpeg,image/webp',
      },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    return NextResponse.json(
      { success: false, error: 'tile_upstream_unreachable', source: tile.source },
      { status: 502 },
    );
  }
  if (!upstream.ok) {
    return NextResponse.json(
      { success: false, error: 'tile_upstream_error', source: tile.source, upstreamStatus: upstream.status },
      { status: 502 },
    );
  }
  const contentType = (upstream.headers.get('content-type') ?? '').split(';')[0].trim();
  if (!ALLOWED_CONTENT_TYPES.includes(contentType)) {
    return NextResponse.json(
      { success: false, error: 'tile_bad_content_type', source: tile.source },
      { status: 502 },
    );
  }
  const declaredLength = Number(upstream.headers.get('content-length') ?? '0');
  if (declaredLength > MAX_TILE_BYTES) {
    return NextResponse.json({ success: false, error: 'tile_too_large', source: tile.source }, { status: 502 });
  }
  const body = await upstream.arrayBuffer().catch(() => null);
  if (!body || body.byteLength === 0 || body.byteLength > MAX_TILE_BYTES) {
    return NextResponse.json({ success: false, error: 'tile_bad_body', source: tile.source }, { status: 502 });
  }
  cacheSet(cacheKey, {
    body,
    contentType,
    expiresAt: Date.now() + TILE_SOURCES[tile.source].cacheMaxAgeSec * 1000,
  });
  return tileResponse(body, contentType, tile.source, 'miss');
}
