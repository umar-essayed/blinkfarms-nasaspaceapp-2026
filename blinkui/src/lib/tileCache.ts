// Bounded in-memory map-tile cache (r11).
//
// Bounds are declared and enforced on BOTH axes: entry count and total
// bytes (the old cache bounded entries only — 600 tiles x 2 MB cap could
// pin ~1.2 GB). Every hit reports its age so the route can send an honest
// Age header; entries expire per-source TTL and are never served stale.
// Concurrent misses for the same tile share one upstream fetch.

export const TILE_CACHE_MAX_ENTRIES = 600;
export const TILE_CACHE_MAX_BYTES = 64 * 1024 * 1024; // 64 MB

export interface CachedTile {
  body: ArrayBuffer;
  contentType: string;
  storedAtMs: number;
  expiresAtMs: number;
}

export class TileCache {
  private entries = new Map<string, CachedTile>();
  private inflight = new Map<string, Promise<CachedTile>>();
  private totalBytes = 0;

  constructor(
    private maxEntries: number = TILE_CACHE_MAX_ENTRIES,
    private maxBytes: number = TILE_CACHE_MAX_BYTES,
    private now: () => number = () => Date.now()
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalBytes;
  }

  /** Fresh hit (recency refreshed) with its age, or null. Expired = miss. */
  get(key: string): { tile: CachedTile; ageSec: number } | null {
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (hit.expiresAtMs <= this.now()) {
      this.delete(key);
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, hit);
    return { tile: hit, ageSec: Math.max(0, (this.now() - hit.storedAtMs) / 1000) };
  }

  set(key: string, tile: CachedTile): void {
    if (tile.body.byteLength > this.maxBytes) return; // never pin oversize
    this.delete(key);
    this.entries.set(key, tile);
    this.totalBytes += tile.body.byteLength;
    // Evict least-recently-used until both bounds hold.
    while (
      this.entries.size > this.maxEntries ||
      this.totalBytes > this.maxBytes
    ) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.delete(oldest);
    }
  }

  private delete(key: string): void {
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.body.byteLength;
      this.entries.delete(key);
    }
  }

  /**
   * Hit, join an in-flight fetch for the same tile, or fetch once.
   * `fetched` is false only for a true cache hit; joined callers report
   * as misses with age 0 (they waited on the upstream like the first).
   */
  async getOrFetch(
    key: string,
    ttlSec: number,
    producer: () => Promise<{ body: ArrayBuffer; contentType: string }>
  ): Promise<{ tile: CachedTile; ageSec: number; hit: boolean }> {
    const cached = this.get(key);
    if (cached) return { tile: cached.tile, ageSec: cached.ageSec, hit: true };
    const pending = this.inflight.get(key);
    if (pending) {
      const tile = await pending;
      return { tile, ageSec: 0, hit: false };
    }
    const promise = (async (): Promise<CachedTile> => {
      const { body, contentType } = await producer();
      const storedAtMs = this.now();
      const tile: CachedTile = {
        body,
        contentType,
        storedAtMs,
        expiresAtMs: storedAtMs + ttlSec * 1000,
      };
      this.set(key, tile);
      return tile;
    })();
    this.inflight.set(key, promise);
    try {
      const tile = await promise;
      return { tile, ageSec: 0, hit: false };
    } finally {
      if (this.inflight.get(key) === promise) this.inflight.delete(key);
    }
  }
}
