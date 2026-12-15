// ==============================================================================
// BlinkFarms — scouting pins (نقاط المعاينة): pure validation + geometry.
//
// A scouting pin is the farmer's own dated observation at a spot in their
// field ("اصفرار هنا", "دودة في الركن ده") with an optional photo. This
// module is framework-free so the server gate, the client, and unit tests
// share exactly one definition of what a valid pin is. Persistence and
// ownership live in lib/server/scoutingStore.ts; nothing here trusts the
// client — the server re-runs every check in this file.
// ==============================================================================

export const SCOUTING_NOTE_MAX_CHARS = 500;
export const SCOUTING_MAX_PINS_PER_FIELD = 500;
/** A pin farther than this from the boundary is not this field's pin. */
export const SCOUTING_MAX_DISTANCE_FROM_BOUNDARY_M = 2_000;
/** Raw photo cap. The client downscales to <=1280px JPEG first, so a real
 *  phone photo lands far below this; the cap is the abuse/storage brake. */
export const SCOUTING_PHOTO_MAX_BYTES = 1.5 * 1024 * 1024;

export interface ScoutingPin {
  id: string;
  fieldId: string;
  latitude: number;
  longitude: number;
  note: string;
  /** ISO timestamp of the observation (farmer-chosen date, default now). */
  observedAt: string;
  /** true/false when the field has a boundary; null when it has none —
   *  never guessed. Computed against the CURRENT boundary on read. */
  insideField: boolean | null;
  /** Metres from the boundary (0 inside), or from the field centre when
   *  the field has no boundary. */
  distanceToFieldM: number;
  hasPhoto: boolean;
  photoUpdatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScoutingPinInput {
  latitude: number;
  longitude: number;
  note: string;
  /** Normalised ISO, or null = server stamps "now" at insert. */
  observedAt: string | null;
}

const OBSERVED_MIN_MS = Date.UTC(2000, 0, 1);
/** Clock/timezone slack: a farmer in Cairo picking "today" must not be
 *  rejected because the server clock sits in another timezone. */
const OBSERVED_FUTURE_SLACK_MS = 36 * 60 * 60 * 1000;

function parseCoordinate(value: unknown, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > max) {
    return null;
  }
  return value;
}

/**
 * Validate a create (partial=false) or patch (partial=true) payload.
 * Returns snake_case error codes, matching the rest of the account API.
 * Unknown keys are ignored, like parseFieldInput; known keys with
 * impossible values are rejected, never clipped or defaulted.
 */
export function parseScoutingPinInput(
  body: Record<string, unknown> | null,
  partial: boolean,
  nowMs: number = Date.now(),
):
  | { ok: true; value: Partial<ScoutingPinInput> }
  | { ok: false; error: string } {
  if (!body) return { ok: false, error: 'invalid_json' };
  const out: Partial<ScoutingPinInput> = {};

  const hasLat = body.latitude !== undefined;
  const hasLon = body.longitude !== undefined;
  if (!partial && (!hasLat || !hasLon)) {
    return { ok: false, error: 'invalid_coordinates' };
  }
  // Coordinates move together: a patch with only one axis would silently
  // relocate the pin along the other axis's old value.
  if (partial && hasLat !== hasLon) {
    return { ok: false, error: 'invalid_coordinates' };
  }
  if (hasLat && hasLon) {
    const latitude = parseCoordinate(body.latitude, 90);
    const longitude = parseCoordinate(body.longitude, 180);
    // (0,0) is the null-island placeholder every broken client sends;
    // no field this product serves sits in the Gulf of Guinea.
    if (latitude === null || longitude === null || (latitude === 0 && longitude === 0)) {
      return { ok: false, error: 'invalid_coordinates' };
    }
    out.latitude = latitude;
    out.longitude = longitude;
  }

  if (body.note !== undefined || !partial) {
    const raw = body.note === undefined ? '' : body.note;
    if (typeof raw !== 'string' || raw.length > SCOUTING_NOTE_MAX_CHARS * 2) {
      return { ok: false, error: 'invalid_note' };
    }
    // Control characters (except newline/tab) have no place in a note and
    // break rendering/exports downstream; reject rather than store them.
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(raw)) {
      return { ok: false, error: 'invalid_note' };
    }
    const note = raw.trim();
    if (note.length > SCOUTING_NOTE_MAX_CHARS) {
      return { ok: false, error: 'note_too_long' };
    }
    out.note = note;
  }

  if (body.observedAt !== undefined) {
    const raw = body.observedAt;
    if (raw === null) {
      if (!partial) out.observedAt = null;
    } else if (typeof raw !== 'string' || raw.length > 40) {
      return { ok: false, error: 'invalid_observed_at' };
    } else {
      // Date-only (the <input type="date"> shape) is anchored at noon UTC
      // so the calendar day the farmer picked survives timezone display.
      const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T12:00:00.000Z` : raw;
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms) || ms < OBSERVED_MIN_MS || ms > nowMs + OBSERVED_FUTURE_SLACK_MS) {
        return { ok: false, error: 'invalid_observed_at' };
      }
      out.observedAt = new Date(ms).toISOString();
    }
  } else if (!partial) {
    out.observedAt = null;
  }

  if (partial && Object.keys(out).length === 0) {
    return { ok: false, error: 'empty_patch' };
  }
  return { ok: true, value: out };
}

// --- geometry ----------------------------------------------------------------

export type LatLonPair = [number, number];

const EARTH_R_M = 6_371_000;
const toRad = (deg: number) => (deg * Math.PI) / 180;

export function haversineM(a: LatLonPair, b: LatLonPair): number {
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Ray casting on the [lat, lon] ring (x = lon, y = lat). */
export function pointInPolygon(point: LatLonPair, ring: LatLonPair[]): boolean {
  const [lat, lon] = point;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [latI, lonI] = ring[i];
    const [latJ, lonJ] = ring[j];
    const crosses =
      latI > lat !== latJ > lat &&
      lon < ((lonJ - lonI) * (lat - latI)) / (latJ - latI) + lonI;
    if (crosses) inside = !inside;
  }
  return inside;
}

/** Point-to-segment distance in metres (local equirectangular approx —
 *  exact enough at field scale, where segments are tens of metres). */
function distanceToSegmentM(p: LatLonPair, a: LatLonPair, b: LatLonPair): number {
  const kx = toRad(1) * EARTH_R_M * Math.cos(toRad(p[0]));
  const ky = toRad(1) * EARTH_R_M;
  const px = p[1] * kx;
  const py = p[0] * ky;
  const ax = a[1] * kx;
  const ay = a[0] * ky;
  const bx = b[1] * kx;
  const by = b[0] * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}

export interface FieldShape {
  latitude: number;
  longitude: number;
  areaFeddan: number | null;
  polygon: unknown;
}

/** A stored polygon is only trusted as a ring of finite in-range pairs. */
export function asRing(polygon: unknown): LatLonPair[] | null {
  if (!Array.isArray(polygon) || polygon.length < 3 || polygon.length > 500) return null;
  const ring: LatLonPair[] = [];
  for (const pt of polygon) {
    if (
      !Array.isArray(pt) || pt.length !== 2 ||
      typeof pt[0] !== 'number' || !Number.isFinite(pt[0]) || Math.abs(pt[0]) > 90 ||
      typeof pt[1] !== 'number' || !Number.isFinite(pt[1]) || Math.abs(pt[1]) > 180
    ) {
      return null;
    }
    ring.push([pt[0], pt[1]]);
  }
  return ring;
}

export interface PinPosition {
  insideField: boolean | null;
  distanceToFieldM: number;
  /** False = too far to belong to this field; the server rejects it. */
  allowed: boolean;
}

export function classifyPinPosition(
  latitude: number,
  longitude: number,
  field: FieldShape,
): PinPosition {
  const point: LatLonPair = [latitude, longitude];
  const ring = asRing(field.polygon);
  if (ring) {
    if (pointInPolygon(point, ring)) {
      return { insideField: true, distanceToFieldM: 0, allowed: true };
    }
    let nearest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < ring.length; i += 1) {
      nearest = Math.min(nearest, distanceToSegmentM(point, ring[i], ring[(i + 1) % ring.length]));
    }
    const distance = Math.round(nearest);
    return {
      insideField: false,
      distanceToFieldM: distance,
      allowed: distance <= SCOUTING_MAX_DISTANCE_FROM_BOUNDARY_M,
    };
  }
  // No boundary: judge against the field centre, with a radius derived
  // from the declared area when there is one (a 100-feddan field is
  // legitimately ~370 m across; a point-only field gets a 1 km leash).
  const distance = Math.round(haversineM(point, [field.latitude, field.longitude]));
  const areaM2 = field.areaFeddan && field.areaFeddan > 0 ? field.areaFeddan * 4200.83 : 0;
  const radiusM = areaM2 > 0 ? Math.sqrt(areaM2 / Math.PI) : 0;
  const allowedRadiusM = Math.min(10_000, Math.max(1_000, radiusM * 2 + 500));
  return { insideField: null, distanceToFieldM: distance, allowed: distance <= allowedRadiusM };
}

// --- photo sniffing (same discipline as voice: never trust declared type) ---

export type ScoutingPhotoKind = 'jpeg' | 'png' | 'webp';

export const SCOUTING_PHOTO_MIME: Record<ScoutingPhotoKind, string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/** Magic-byte sniff of the first bytes; null = not an allowed photo. */
export function sniffPhotoType(head: Uint8Array): ScoutingPhotoKind | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return 'jpeg';
  }
  if (
    head.length >= 8 &&
    head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47 &&
    head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    head.length >= 12 &&
    head[0] === 0x52 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x46 && // RIFF
    head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50 // WEBP
  ) {
    return 'webp';
  }
  return null;
}
