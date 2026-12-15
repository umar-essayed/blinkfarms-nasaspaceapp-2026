import { NextResponse } from 'next/server';
import { TILE_SOURCES, parseTileRequest, tileUpstreamUrl } from '@/lib/gis';
import { TileCache } from '@/lib/tileCache';
import { createRateLimiter } from '@/lib/server/proxyGuards';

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
 * cap, in-memory cache bounded by entries AND bytes (lib/tileCache) with
 * in-flight dedupe, declared HTTP cache headers and an honest Age.
 * Upstream failure is a plain 502; the map declares it and falls back to
 * another basemap instead of showing silent grey.
 *
 * Auth decision (docs/ARCHITECTURE.md): tiles stay PUBLIC, unlike the data
 * proxies. They serve public basemap/NDVI imagery, are HTTP-cacheable, and
 * gating them would grey the map mid-session when a cookie expires.
 * The abuse cost is upstream fetches, so cache MISSES are rate-limited per
 * IP (300/min — far above a human pan/zoom); cache hits are not counted.
 */

const UPSTREAM_TIMEOUT_MS = 8_000;
const MAX_TILE_BYTES = 2 * 1024 * 1024;
const ALLOWED_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

// Process-local cache; entries expire per-source (declared in TILE_SOURCES),
// bounded by entry count and total bytes, LRU-evicted (lib/tileCache).
const cache = new TileCache();
const MAX_CACHE_ENTRIES = 600;
// 600 entries × 2 MB cap would be 1.2 GB worst-case; bytes are the real bound.
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const isMissRateLimited = createRateLimiter(300);
const ALLOWED_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

interface CachedTile {
  body: ArrayBuffer;
  contentType: string;
  expiresAt: number;
}

// Process-local cache; entries expire per-source (declared in TILE_SOURCES).
const cache = new Map<string, CachedTile>();
let cacheBytes = 0;

function cacheDelete(key: string): void {
  const hit = cache.get(key);
  if (hit) cacheBytes -= hit.body.byteLength;
  cache.delete(key);
}

function cacheGet(key: string): CachedTile | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    cacheDelete(key);
    return null;
  }
  // Refresh recency for the bounded eviction below.
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function cacheSet(key: string, tile: CachedTile): void {
  cacheDelete(key);
  while (
    cache.size >= MAX_CACHE_ENTRIES ||
    (cache.size > 0 && cacheBytes + tile.body.byteLength > MAX_CACHE_BYTES)
  ) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cacheDelete(oldest);
  }
  cache.set(key, tile);
  cacheBytes += tile.body.byteLength;
}

function tileResponse(
  body: ArrayBuffer,
  contentType: string,
  source: keyof typeof TILE_SOURCES,
  cacheState: 'hit' | 'miss',
  ageSec: number,
): NextResponse {
  const maxAge = TILE_SOURCES[source].cacheMaxAgeSec;
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': `public, max-age=${maxAge}, stale-while-revalidate=${maxAge}`,
      'X-Tile-Source': source,
      'X-Tile-Cache': cacheState,
      // Age of the served copy; 0 on a fresh upstream fetch.
      Age: String(Math.floor(ageSec)),
    },
  });
}

class TileUpstreamError extends Error {
  constructor(public payload: Record<string, unknown>) {
    super('tile upstream error');
  }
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
  const peek = cache.get(cacheKey);
  if (peek) {
    return tileResponse(peek.tile.body, peek.tile.contentType,
                        tile.source, 'hit', peek.ageSec);
  }
  if (isMissRateLimited(request)) {
    return NextResponse.json(
      { success: false, error: 'rate_limited', source: tile.source },
      { status: 429, headers: { 'Retry-After': '60' } },
    );
  }
  try {
    const { tile: cached, ageSec, hit } = await cache.getOrFetch(
      cacheKey,
      TILE_SOURCES[tile.source].cacheMaxAgeSec,
      async () => {
        let upstream: Response;
        try {
          upstream = await fetch(tileUpstreamUrl(tile), {
            headers: {
              // Identify ourselves to tile providers (OSM policy requires a
              // valid UA; the cache above keeps request volume neighbourly).
              'User-Agent': 'BlinkFarms/1.0 (field map tile proxy; cached)',
              Accept: 'image/png,image/jpeg,image/webp',
            },
            signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
            cache: 'no-store',
          });
        } catch {
          throw new TileUpstreamError({
            success: false, error: 'tile_upstream_unreachable', source: tile.source,
          });
        }
        if (!upstream.ok) {
          throw new TileUpstreamError({
            success: false, error: 'tile_upstream_error', source: tile.source,
            upstreamStatus: upstream.status,
          });
        }
        const contentType = (upstream.headers.get('content-type') ?? '').split(';')[0].trim();
        if (!ALLOWED_CONTENT_TYPES.includes(contentType)) {
          throw new TileUpstreamError({
            success: false, error: 'tile_bad_content_type', source: tile.source,
          });
        }
        const declaredLength = Number(upstream.headers.get('content-length') ?? '0');
        if (declaredLength > MAX_TILE_BYTES) {
          throw new TileUpstreamError({
            success: false, error: 'tile_too_large', source: tile.source,
          });
        }
        const body = await upstream.arrayBuffer().catch(() => null);
        if (!body || body.byteLength === 0 || body.byteLength > MAX_TILE_BYTES) {
          throw new TileUpstreamError({
            success: false, error: 'tile_bad_body', source: tile.source,
          });
        }
        return { body, contentType };
      },
    );
    return tileResponse(cached.body, cached.contentType, tile.source,
                        hit ? 'hit' : 'miss', ageSec);
  } catch (err) {
    if (err instanceof TileUpstreamError) {
      return NextResponse.json(err.payload, { status: 502 });
    }
    return NextResponse.json(
      { success: false, error: 'tile_upstream_unreachable', source: tile.source },
      { status: 502 },
    );
  }
}
