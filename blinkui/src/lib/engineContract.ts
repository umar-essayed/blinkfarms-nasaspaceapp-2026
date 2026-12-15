// ==============================================================================
// BlinkFarms — UI <-> engine contract primitives (docs/ARCHITECTURE.md)
//
// Deliberately import-free so the contract is unit-testable without the
// bridge's dependency graph, and so every caller (bridge client, live-data
// proxy route, future tools) resolves the engine address and classifies
// failures the same way.
// ==============================================================================

/**
 * The ONE engine-address resolution rule. Server-side variables win on the
 * server — NEXT_PUBLIC_* is the browser-facing address and must not shadow
 * a private server address; in the browser only the public variable exists.
 * (Previously the bridge preferred NEXT_PUBLIC_* while /api/live-data
 * preferred ENGINE_API_URL, so two routes could talk to two different
 * engines in one deployment.)
 */
export function resolveEngineBaseUrl(
  env: Record<string, string | undefined>,
  isBrowser: boolean,
): string {
  const raw = isBrowser
    ? env.NEXT_PUBLIC_PYTHON_ENGINE_URL
    : env.ENGINE_API_URL || env.PYTHON_ENGINE_URL || env.NEXT_PUBLIC_PYTHON_ENGINE_URL;
  return (raw || 'http://127.0.0.1:8000').replace(/\/$/, '');
}

/**
 * Bridge failure taxonomy. `code` is stable for callers/tests; `message`
 * stays human-readable and keeps the historical "[PythonBridge] ..." shape.
 * No automatic retries anywhere in the bridge: several engine POSTs are
 * not idempotent (field-memory ingest/register), so retrying is the
 * caller's explicit decision, never a silent default.
 */
export type EngineBridgeErrorCode =
  | 'engine_timeout'
  | 'engine_unreachable'
  | 'engine_http_error';

export class EngineBridgeError extends Error {
  readonly code: EngineBridgeErrorCode;
  readonly status?: number;
  constructor(code: EngineBridgeErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'EngineBridgeError';
    this.code = code;
    this.status = status;
  }
}

/** Classify a thrown fetch failure into the taxonomy (idempotent). */
export function bridgeFailure(
  label: string,
  err: unknown,
  timeoutMs: number,
): EngineBridgeError {
  if (err instanceof EngineBridgeError) return err;
  const name = (err as { name?: string })?.name;
  if (name === 'AbortError' || name === 'TimeoutError') {
    return new EngineBridgeError(
      'engine_timeout',
      `[PythonBridge] Failed to fetch ${label}: Request timed out after ${timeoutMs}ms`,
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  return new EngineBridgeError(
    'engine_unreachable',
    `[PythonBridge] Failed to fetch ${label}: ${message}`,
  );
}
