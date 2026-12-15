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
// Framework-free on purpose: routes wrap these in NextResponse themselves.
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

/**
 * Fixed-window per-IP limiter. In-memory and per-process by design: it is a
 * abuse brake for a single instance, not a distributed quota (documented in
 * ARCHITECTURE.md). `now` is injectable for tests.
 */
export function createRateLimiter(
  limitPerMinute: number,
  now: () => number = Date.now,
): (request: Request) => boolean {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (request: Request): boolean => {
    const ip = clientIp(request);
    const t = now();
    const bucket = buckets.get(ip);
    if (!bucket || bucket.resetAt <= t) {
      buckets.set(ip, { count: 1, resetAt: t + 60_000 });
      return false;
    }
    bucket.count += 1;
    return bucket.count > limitPerMinute;
  };
}
