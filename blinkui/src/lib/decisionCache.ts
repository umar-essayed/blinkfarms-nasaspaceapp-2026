// Declared-TTL cache + in-flight dedupe for the live irrigation decision.
//
// Why: a cold decision waits on three upstreams through the engine
// (measured 2026-12-15: ~12-28 s depending on SoilGrids health), and the
// dashboard re-requested it on every mount/field-name/area change with no
// dedupe, so React remounts and retries each paid the full cold cost.
//
// Honesty rules:
// - Every served copy carries its age and TTL (`cache` meta); a cached
//   decision is never presented as freshly fetched.
// - A decision whose irrigation depth is unavailable (a source was down)
//   is cached only briefly, so recovery is not masked for long.
// - The key is coordinates (rounded to ~110 m, matching the engine's own
//   cache rounding) + crop + area. The decision payload is gridded
//   model/map data for a point — it contains no user identity, account
//   data, or field name — so sharing a copy across users of the same
//   point mixes no one's private data. Changing field changes the key.

export interface DecisionCacheMeta {
  hit: boolean;
  /** Seconds since the engine generated this copy. 0 on a fresh fetch. */
  age_sec: number;
  /** Declared TTL this copy is served under. */
  ttl_sec: number;
  /** ISO time the copy was stored. */
  stored_at: string;
  /**
   * r13 stale-while-revalidate: this copy is past its fresh TTL and a
   * background refresh is running. The age above is the real age; the
   * UI must say the copy is being updated, never present it as fresh.
   */
  stale?: boolean;
  refreshing?: boolean;
}

export const DECISION_CACHE_TTL_SEC = 600;
export const DECISION_UNAVAILABLE_CACHE_TTL_SEC = 60;
/**
 * How long past the fresh TTL a complete decision may still be served
 * instantly (declared stale, background refresh) instead of making the
 * farmer wait for the cold path again. Bounded well inside a day; the
 * key also carries the UTC day, so yesterday's copy is never served.
 * Unavailable decisions get no stale window: recovery must not be masked.
 */
export const DECISION_STALE_SERVE_MAX_SEC = 1800;

interface Entry<T> {
  value: T;
  storedAtMs: number;
  ttlSec: number;
}

export function decisionCacheKey(params: {
  lat: number;
  lon: number;
  cropId?: string;
  plantingDate?: string;
  areaFeddan?: number;
  polygonBoundary?: [number, number][];
  /** Fingerprint of the field measurement correcting this decision. */
  measurementFingerprint?: string;
  /** UTC day (YYYY-MM-DD); defaults to today. Injectable for tests. */
  day?: string;
  /** Fast weather-only partial copy; never served as the full decision. */
  fast?: boolean;
}): string {
  const lat = params.lat.toFixed(3);
  const lon = params.lon.toFixed(3);
  // No crop entered is its own key: it must never serve (or be served by)
  // a copy computed with some other field's crop/root depth.
  const crop = params.cropId || 'no-crop';
  const planted = params.plantingDate || 'no-date';
  const area =
    params.areaFeddan !== undefined && Number.isFinite(params.areaFeddan)
      ? params.areaFeddan.toFixed(2)
      : 'none';
  // Same centre, different boundary = different polygon NDVI/ESI: the
  // boundary (rounded ~1 m) is part of the key, never served across fields.
  const poly =
    params.polygonBoundary && params.polygonBoundary.length >= 3
      ? params.polygonBoundary
          .map(([a, b]) => `${a.toFixed(5)},${b.toFixed(5)}`)
          .join(';')
      : 'no-poly';
  // A measurement-corrected decision is personal to that reading: it must
  // never be served to a caller without it (or with a different one).
  const measurement = params.measurementFingerprint || 'no-measurement';
  // Day-scoped (r13): a decision is for today. Yesterday's copy — even
  // inside the stale-serve window — is a different key and never served
  // as today's. Fast/partial copies are their own key too.
  const day = (params.day ?? new Date().toISOString().slice(0, 10));
  const kind = params.fast ? 'fast' : 'full';
  return `decision:${kind}:${day}:${lat}:${lon}:${crop}:${planted}:${area}:${poly}:${measurement}`;
}

export const DECISION_CACHE_MAX_ENTRIES = 512;

export class TtlDedupeCache<T> {
  private entries = new Map<string, Entry<T>>();
  private inflight = new Map<string, Promise<T>>();

  constructor(
    private now: () => number = () => Date.now(),
    private maxEntries: number = DECISION_CACHE_MAX_ENTRIES,
  ) {}

  /** Bounded memory: evict expired, then oldest-inserted. Per-process/tab. */
  private setEntry(key: string, entry: Entry<T>): void {
    this.entries.delete(key);
    if (this.entries.size >= this.maxEntries) {
      const t = this.now();
      this.entries.forEach((v, k) => {
        if ((t - v.storedAtMs) / 1000 >= v.ttlSec) this.entries.delete(k);
      });
      while (this.entries.size >= this.maxEntries) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.entries.delete(oldest);
      }
    }
    this.entries.set(key, entry);
  }

  clear(): void {
    this.entries.clear();
  }

  /**
   * Instant copy for first paint (r13 progressive): returns the stored
   * value with its real age if it is inside the stale-serve window,
   * without fetching. Null when there is nothing honest to show yet.
   * The caller still runs getOrFetch for the fresh decision.
   */
  peek(
    key: string,
    staleServeMaxSec: number
  ): { value: T; meta: DecisionCacheMeta } | null {
    const hit = this.entries.get(key);
    if (!hit) return null;
    const ageSec = (this.now() - hit.storedAtMs) / 1000;
    if (ageSec >= hit.ttlSec + staleServeMaxSec) return null;
    return {
      value: hit.value,
      meta: {
        hit: true,
        age_sec: Math.round(ageSec * 10) / 10,
        ttl_sec: hit.ttlSec,
        stored_at: new Date(hit.storedAtMs).toISOString(),
        stale: ageSec >= hit.ttlSec,
        refreshing: ageSec >= hit.ttlSec,
      },
    };
  }

  /**
   * Return a fresh-enough copy, join an identical in-flight fetch, or run
   * `producer` once for all concurrent callers with the same key.
   * `ttlFor` decides how long the produced value may be served.
   * Producer failures are never cached.
   */
  async getOrFetch(
    key: string,
    producer: () => Promise<T>,
    ttlFor: (value: T) => number,
    opts?: {
      forceRefresh?: boolean;
      /**
       * Stale-while-revalidate window past the fresh TTL, per value
       * (0 = never serve stale, e.g. unavailable decisions). A stale
       * copy returns immediately with stale/refreshing declared while
       * one background refresh replaces it.
       */
      staleServeMaxSec?: number | ((value: T) => number);
    }
  ): Promise<{ value: T; meta: DecisionCacheMeta }> {
    const nowMs = this.now();
    if (!opts?.forceRefresh) {
      const hit = this.entries.get(key);
      if (hit) {
        const ageSec = (nowMs - hit.storedAtMs) / 1000;
        if (ageSec < hit.ttlSec) {
          return {
            value: hit.value,
            meta: {
              hit: true,
              age_sec: Math.round(ageSec * 10) / 10,
              ttl_sec: hit.ttlSec,
              stored_at: new Date(hit.storedAtMs).toISOString(),
            },
          };
        }
        const staleMax =
          typeof opts?.staleServeMaxSec === 'function'
            ? opts.staleServeMaxSec(hit.value)
            : (opts?.staleServeMaxSec ?? 0);
        if (staleMax > 0 && ageSec < hit.ttlSec + staleMax) {
          // Serve the declared-stale copy now; refresh once in the
          // background (joined via inflight, failures keep the stale
          // copy until its window ends — never cached as fresh).
          if (!this.inflight.has(key)) {
            const refresh = (async () => {
              const value = await producer();
              const ttlSec = ttlFor(value);
              if (ttlSec > 0) {
                this.setEntry(key, { value, storedAtMs: this.now(), ttlSec });
              }
              return value;
            })();
            this.inflight.set(key, refresh);
            const done = () => {
              if (this.inflight.get(key) === refresh) this.inflight.delete(key);
            };
            refresh.then(done, done);
          }
          return {
            value: hit.value,
            meta: {
              hit: true,
              age_sec: Math.round(ageSec * 10) / 10,
              ttl_sec: hit.ttlSec,
              stored_at: new Date(hit.storedAtMs).toISOString(),
              stale: true,
              refreshing: true,
            },
          };
        }
        this.entries.delete(key);
      }
      const pending = this.inflight.get(key);
      if (pending) {
        const value = await pending;
        const stored = this.entries.get(key);
        return {
          value,
          meta: {
            hit: true,
            age_sec: stored
              ? Math.round(((this.now() - stored.storedAtMs) / 1000) * 10) / 10
              : 0,
            ttl_sec: stored?.ttlSec ?? ttlFor(value),
            stored_at: stored
              ? new Date(stored.storedAtMs).toISOString()
              : new Date(this.now()).toISOString(),
          },
        };
      }
    }

    const promise = (async () => {
      const value = await producer();
      const ttlSec = ttlFor(value);
      if (ttlSec > 0) {
        this.setEntry(key, { value, storedAtMs: this.now(), ttlSec });
      }
      return value;
    })();
    this.inflight.set(key, promise);
    try {
      const value = await promise;
      const stored = this.entries.get(key);
      return {
        value,
        meta: {
          hit: false,
          age_sec: 0,
          ttl_sec: stored?.ttlSec ?? ttlFor(value),
          stored_at: stored
            ? new Date(stored.storedAtMs).toISOString()
            : new Date(this.now()).toISOString(),
        },
      };
    } finally {
      if (this.inflight.get(key) === promise) this.inflight.delete(key);
    }
  }
}
