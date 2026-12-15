// Field measurement (R11): a dated, user-entered soil-moisture reading
// and/or last actual irrigation depth for one field. Stored in the field
// record's wizard.fieldMeasurements (owner-scoped server row) when the
// field has an account record; otherwise device-local under an
// owner+field scoped key and labelled device-only. Bounds mirror the
// engine (agronomy.validate_field_measurement): impossible values are
// rejected here, at the API proxy, and again in the engine.

export interface FieldMeasurement {
  /** Volumetric soil moisture, m3/m3 in (0, 0.65]. */
  thetaM3m3?: number;
  /** ISO date/datetime of the moisture reading. */
  thetaMeasuredAt?: string;
  /** Last actual irrigation depth, mm in (0, 300]. */
  irrigationDepthMm?: number;
  /** ISO date/datetime of that irrigation. */
  irrigationAt?: string;
  /** When the user entered it (ISO). */
  enteredAt: string;
}

export const MEASURED_THETA_MAX = 0.65;
export const MEASURED_IRRIGATION_MAX_MM = 300;
export const MEASUREMENT_MAX_AGE_DAYS = 14;
export const MAX_STORED_MEASUREMENTS = 20;

const isIsoDate = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length >= 10 &&
  v.length <= 40 &&
  !Number.isNaN(Date.parse(v));

/**
 * Validate one measurement. Returns the cleaned value or an error code.
 * Future dates are rejected (a reading from tomorrow is a typo, and the
 * engine would 422 it anyway); old readings are kept but labelled stale
 * by age, never silently applied.
 */
export function validateFieldMeasurement(
  raw: unknown,
  nowMs: number = Date.now()
): { ok: true; value: FieldMeasurement } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'invalid_measurement' };
  }
  const m = raw as Record<string, unknown>;
  const out: FieldMeasurement = {
    enteredAt: isIsoDate(m.enteredAt) ? m.enteredAt : new Date(nowMs).toISOString(),
  };
  const theta = m.thetaM3m3 ?? m.theta_m3m3;
  const thetaAt = m.thetaMeasuredAt ?? m.theta_measured_at;
  const irr = m.irrigationDepthMm ?? m.irrigation_depth_mm;
  const irrAt = m.irrigationAt ?? m.irrigation_at;
  if (theta === undefined && irr === undefined) {
    return { ok: false, error: 'measurement_empty' };
  }
  if (theta !== undefined && theta !== null) {
    if (
      typeof theta !== 'number' ||
      !Number.isFinite(theta) ||
      theta <= 0 ||
      theta > MEASURED_THETA_MAX
    ) {
      return { ok: false, error: 'invalid_theta' };
    }
    if (!isIsoDate(thetaAt)) return { ok: false, error: 'theta_date_required' };
    if (Date.parse(thetaAt) > nowMs) return { ok: false, error: 'theta_date_future' };
    out.thetaM3m3 = theta;
    out.thetaMeasuredAt = thetaAt;
  }
  if (irr !== undefined && irr !== null) {
    if (
      typeof irr !== 'number' ||
      !Number.isFinite(irr) ||
      irr <= 0 ||
      irr > MEASURED_IRRIGATION_MAX_MM
    ) {
      return { ok: false, error: 'invalid_irrigation_depth' };
    }
    if (!isIsoDate(irrAt)) return { ok: false, error: 'irrigation_date_required' };
    if (Date.parse(irrAt) > nowMs) {
      return { ok: false, error: 'irrigation_date_future' };
    }
    out.irrigationDepthMm = irr;
    out.irrigationAt = irrAt;
  }
  if (out.thetaM3m3 === undefined && out.irrigationDepthMm === undefined) {
    return { ok: false, error: 'measurement_empty' };
  }
  return { ok: true, value: out };
}

/** Engine wire shape (snake_case), or undefined when nothing to send. */
export function measurementForEngine(m: FieldMeasurement | null | undefined) {
  if (!m) return undefined;
  const out: Record<string, number | string> = {};
  if (m.thetaM3m3 !== undefined && m.thetaMeasuredAt) {
    out.theta_m3m3 = m.thetaM3m3;
    out.theta_measured_at = m.thetaMeasuredAt;
  }
  if (m.irrigationDepthMm !== undefined && m.irrigationAt) {
    out.irrigation_depth_mm = m.irrigationDepthMm;
    out.irrigation_at = m.irrigationAt;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Cache fingerprint: a decision corrected by one user's measurement must
 * never be served to another user/field from the shared decision cache.
 * The measurement values themselves are the key material (no identity).
 */
export function measurementFingerprint(
  m: FieldMeasurement | null | undefined
): string {
  const wire = measurementForEngine(m);
  if (!wire) return 'no-measurement';
  return [
    wire.theta_m3m3 ?? '',
    wire.theta_measured_at ?? '',
    wire.irrigation_depth_mm ?? '',
    wire.irrigation_at ?? '',
  ].join(':');
}

/** Latest valid measurement from a stored list (wizard.fieldMeasurements). */
export function latestMeasurement(raw: unknown): FieldMeasurement | null {
  if (!Array.isArray(raw)) return null;
  let best: FieldMeasurement | null = null;
  let bestMs = -Infinity;
  for (const item of raw.slice(-MAX_STORED_MEASUREMENTS)) {
    const v = validateFieldMeasurement(item);
    if (!v.ok) continue;
    const ms = Date.parse(v.value.enteredAt);
    if (ms >= bestMs) {
      bestMs = ms;
      best = v.value;
    }
  }
  return best;
}

/** Append to a stored list, capped; invalid entries dropped, not kept. */
export function appendMeasurement(
  raw: unknown,
  next: FieldMeasurement
): FieldMeasurement[] {
  const kept = (Array.isArray(raw) ? raw : [])
    .map((item) => validateFieldMeasurement(item))
    .filter((v): v is { ok: true; value: FieldMeasurement } => v.ok)
    .map((v) => v.value);
  return [...kept, next].slice(-MAX_STORED_MEASUREMENTS);
}

/** Age in days of the newest dated part; null when undated. */
export function measurementAgeDays(
  m: FieldMeasurement | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (!m) return null;
  const dates = [m.thetaMeasuredAt, m.irrigationAt]
    .filter((d): d is string => Boolean(d))
    .map((d) => Date.parse(d))
    .filter((ms) => Number.isFinite(ms));
  if (!dates.length) return null;
  return Math.max(0, (nowMs - Math.max(...dates)) / 86_400_000);
}

export function isMeasurementStale(
  m: FieldMeasurement | null | undefined,
  nowMs: number = Date.now()
): boolean {
  const age = measurementAgeDays(m, nowMs);
  return age !== null && age > MEASUREMENT_MAX_AGE_DAYS;
}

/**
 * Device-local fallback key, scoped by owner id + field identity so a
 * different account on the same device never reads another's readings.
 */
export function measurementStorageKey(ownerId: string, fieldKey: string): string {
  return `blinkfarms_field_measurement:${ownerId}:${fieldKey}`;
}

export function parseStoredMeasurement(
  raw: string | null,
  ownerId: string
): FieldMeasurement | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    // Owner tag inside the payload too: a copied/legacy blob belonging to
    // another account is ignored, not applied.
    if (!parsed || parsed.ownerId !== ownerId) return null;
    return latestMeasurement(parsed.measurements);
  } catch {
    return null;
  }
}
