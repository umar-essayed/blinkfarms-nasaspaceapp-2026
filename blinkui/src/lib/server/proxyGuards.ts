// ==============================================================================
// BlinkFarms — shared guards for the engine-proxy API routes (server-only)
//
// Boundary contract (docs/ARCHITECTURE.md): /api/decision, /api/telemetry and
// /api/simulate are thin, validating proxies to the Python engine. They share
// exactly three behaviours, which used to be copy-pasted per route and could
// drift: per-IP rate limiting, finite-number range validation, and the
// { success: false, error: <snake_case code>, message } error body. Each
// route keeps its OWN limiter instance and its own limits — sharing the code
// must not merge the buckets.
// Framework-free and import-free on purpose: routes wrap these in
// NextResponse themselves, and tests import this module directly.
// ==============================================================================

export interface ApiErrorBody {
  success: false;
  error: string;
  message: string;
}

/** The one error shape first-party API routes return (see ARCHITECTURE.md). */
export function apiErrorBody(error: string, message: string): ApiErrorBody {
  return { success: false, error, message };
}

/** Finite number inside [min, max], else null. Never clips or defaults. */
export function finiteNumberInRange(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

export function clientIp(request: Request): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown'
  );
}

// ---------------------------------------------------------------------------
// In-process rate limiters. Honest limits (docs/ARCHITECTURE.md): state lives
// in this process's memory, so N instances enforce N× the nominal limit and
// a restart resets every bucket. That is an abuse brake for a single
// instance, NOT a distributed quota; a multi-instance deployment needs a
// shared limiter (edge/Redis) before relying on these numbers. What is
// fixed here is memory: bucket maps are bounded, and eviction removes
// expired/oldest buckets — never clear()-all, which would reset every
// attacker's count at once and turn the cap into a bypass.
// ---------------------------------------------------------------------------

export const RATE_LIMITER_MAX_BUCKETS = 5_000;

function evictBuckets<V extends { resetAt: number }>(
  buckets: Map<string, V>,
  maxBuckets: number,
  t: number,
): void {
  if (buckets.size < maxBuckets) return;
  buckets.forEach((bucket, ip) => {
    if (bucket.resetAt <= t) buckets.delete(ip);
  });
  // Still full of live buckets: drop oldest-inserted until there is room.
  // Those IPs simply start a fresh window; everyone else keeps their count.
  while (buckets.size >= maxBuckets) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) break;
    buckets.delete(oldest);
  }
}

/**
 * Fixed-window per-IP limiter. In-memory and per-process by design (see
 * above). `now` is injectable for tests.
 */
export function createRateLimiter(
  limitPerMinute: number,
  now: () => number = Date.now,
  maxBuckets: number = RATE_LIMITER_MAX_BUCKETS,
): (request: Request) => boolean {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (request: Request): boolean => {
    const ip = clientIp(request);
    const t = now();
    const bucket = buckets.get(ip);
    if (!bucket || bucket.resetAt <= t) {
      if (!bucket) evictBuckets(buckets, maxBuckets, t);
      buckets.set(ip, { count: 1, resetAt: t + 60_000 });
      return false;
    }
    bucket.count += 1;
    return bucket.count > limitPerMinute;
  };
}

/**
 * Sliding-window per-IP limiter (timestamps of recent hits), for the
 * chat/voice routes whose limits were always sliding. Same in-process
 * honesty and bounded-memory rules as createRateLimiter.
 */
export function createSlidingWindowLimiter(
  limit: number,
  windowMs: number,
  now: () => number = Date.now,
  maxBuckets: number = RATE_LIMITER_MAX_BUCKETS,
): (request: Request) => boolean {
  const buckets = new Map<string, number[]>();
  return (request: Request): boolean => {
    const ip = clientIp(request);
    const t = now();
    const hits = (buckets.get(ip) || []).filter((hit) => t - hit < windowMs);
    if (hits.length >= limit) {
      buckets.set(ip, hits);
      return true;
    }
    if (!buckets.has(ip) && buckets.size >= maxBuckets) {
      // Prune fully-expired buckets first, then oldest-inserted.
      buckets.forEach((otherHits, other) => {
        if (otherHits.every((hit: number) => t - hit >= windowMs)) buckets.delete(other);
      });
      while (buckets.size >= maxBuckets) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
    }
    hits.push(t);
    buckets.set(ip, hits);
    return false;
  };
}

// ---------------------------------------------------------------------------
// Idempotency-Key header (creation routes). Same shape the engine's audit
// endpoint accepts. Absent header = legacy behaviour (no dedupe, declared);
// present but malformed = 400, never silently ignored — a client that thinks
// it is protected must not quietly lose that protection.
// ---------------------------------------------------------------------------

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export type IdempotencyKeyParse =
  | { ok: true; key: string | null }
  | { ok: false; error: 'invalid_idempotency_key' };

export function parseIdempotencyKey(request: Request): IdempotencyKeyParse {
  const raw = request.headers.get('idempotency-key');
  if (raw === null || raw.trim() === '') return { ok: true, key: null };
  const key = raw.trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    return { ok: false, error: 'invalid_idempotency_key' };
  }
  return { ok: true, key };
}
