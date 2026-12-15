// Owner-scoped scouting-pin persistence (r14). Same discipline as
// store.ts: every read/write filters on owner_id, so another account's
// field or pin id behaves exactly like a missing row (404) and leaks
// nothing — not even whether the row exists. Creation reuses the shared
// DB-backed idempotency claim (scope 'scouting_pin.create').
import { getDb, type Db, type Row } from './db';
import { newId, nowIso } from './auth';
import { idempotentCreate, type IdempotentOutcome } from './store';
import {
  classifyPinPosition,
  SCOUTING_MAX_PINS_PER_FIELD,
  type FieldShape,
  type ScoutingPin,
  type ScoutingPinInput,
} from '../scoutingPins';

type QueryFn = Pick<Db, 'query'>['query'];

const parseJson = (v: unknown) => {
  if (typeof v !== 'string' || !v) return null;
  try { return JSON.parse(v); } catch { return null; }
};

interface OwnedField extends FieldShape { id: string }

async function ownedField(
  query: QueryFn, ownerId: string, fieldId: string
): Promise<OwnedField | null> {
  const rows = await query(
    `SELECT id, latitude, longitude, area_feddan, polygon_json
     FROM fields WHERE id = $1 AND owner_id = $2`,
    [fieldId, ownerId]);
  if (!rows[0]) return null;
  return {
    id: String(rows[0].id),
    latitude: Number(rows[0].latitude),
    longitude: Number(rows[0].longitude),
    areaFeddan:
      rows[0].area_feddan === null || rows[0].area_feddan === undefined
        ? null
        : Number(rows[0].area_feddan),
    polygon: parseJson(rows[0].polygon_json),
  };
}

function pinOut(r: Row, field: FieldShape): ScoutingPin {
  const latitude = Number(r.latitude);
  const longitude = Number(r.longitude);
  // Inside/outside is judged against the boundary as it stands NOW: if
  // the farmer redraws the field, old pins are re-judged, not frozen
  // with a stale flag.
  const position = classifyPinPosition(latitude, longitude, field);
  return {
    id: String(r.id),
    fieldId: String(r.field_id),
    latitude,
    longitude,
    note: String(r.note || ''),
    observedAt: String(r.observed_at),
    insideField: position.insideField,
    distanceToFieldM: position.distanceToFieldM,
    hasPhoto: Boolean(r.photo_updated_at),
    photoUpdatedAt: r.photo_updated_at ? String(r.photo_updated_at) : null,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

const PIN_SELECT = `SELECT p.*, ph.updated_at AS photo_updated_at
  FROM scouting_pins p
  LEFT JOIN scouting_pin_photos ph ON ph.pin_id = p.id`;

/** Null = field missing or another account's (indistinguishable). */
export async function listScoutingPins(
  ownerId: string, fieldId: string
): Promise<ScoutingPin[] | null> {
  const db = await getDb();
  const field = await ownedField(db.query, ownerId, fieldId);
  if (!field) return null;
  const rows = await db.query(
    `${PIN_SELECT}
     WHERE p.field_id = $1 AND p.owner_id = $2
     ORDER BY p.observed_at DESC, p.created_at DESC, p.id DESC
     LIMIT ${SCOUTING_MAX_PINS_PER_FIELD}`,
    [fieldId, ownerId]);
  return rows.map((r) => pinOut(r, field));
}

export async function getScoutingPin(
  ownerId: string, fieldId: string, pinId: string
): Promise<ScoutingPin | null> {
  const db = await getDb();
  const field = await ownedField(db.query, ownerId, fieldId);
  if (!field) return null;
  const rows = await db.query(
    `${PIN_SELECT} WHERE p.id = $1 AND p.field_id = $2 AND p.owner_id = $3`,
    [pinId, fieldId, ownerId]);
  return rows[0] ? pinOut(rows[0], field) : null;
}

export type CreatePinOutcome =
  | { outcome: 'created' | 'replayed'; pin: ScoutingPin }
  | { outcome: 'field_not_found' }
  | { outcome: 'too_far'; distanceToFieldM: number }
  | { outcome: 'limit_reached' }
  | { outcome: 'conflict' | 'gone' };

async function insertPin(
  query: QueryFn, ownerId: string, fieldId: string, input: ScoutingPinInput
): Promise<{ id: string; value: ScoutingPin } | null> {
  const field = await ownedField(query, ownerId, fieldId);
  if (!field) return null;
  const position = classifyPinPosition(input.latitude, input.longitude, field);
  if (!position.allowed) {
    // Marker errors: the idempotent wrapper only distinguishes
    // field_not_found, so the other refusals ride exceptions that the
    // caller maps back — and the claim transaction rolls back with them.
    throw Object.assign(new Error('pin_too_far'), {
      distanceToFieldM: position.distanceToFieldM,
    });
  }
  const count = await query(
    'SELECT COUNT(*) AS n FROM scouting_pins WHERE field_id = $1 AND owner_id = $2',
    [fieldId, ownerId]);
  if (Number(count[0]?.n || 0) >= SCOUTING_MAX_PINS_PER_FIELD) {
    throw new Error('pin_limit_reached');
  }
  const id = newId();
  const now = nowIso();
  await query(
    `INSERT INTO scouting_pins
       (id, owner_id, field_id, latitude, longitude, note, observed_at, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [id, ownerId, fieldId, input.latitude, input.longitude, input.note,
     input.observedAt ?? now, now, now]);
  const rows = await query(
    `${PIN_SELECT} WHERE p.id = $1 AND p.owner_id = $2`, [id, ownerId]);
  return { id, value: pinOut(rows[0], field) };
}

function mapCreateError(err: unknown): CreatePinOutcome | null {
  if (err instanceof Error && err.message === 'pin_too_far') {
    return {
      outcome: 'too_far',
      distanceToFieldM: Number(
        (err as Error & { distanceToFieldM?: number }).distanceToFieldM || 0),
    };
  }
  if (err instanceof Error && err.message === 'pin_limit_reached') {
    return { outcome: 'limit_reached' };
  }
  return null;
}

export async function createScoutingPin(
  ownerId: string, fieldId: string, input: ScoutingPinInput
): Promise<CreatePinOutcome> {
  const db = await getDb();
  try {
    const inserted = await insertPin(db.query, ownerId, fieldId, input);
    return inserted
      ? { outcome: 'created', pin: inserted.value }
      : { outcome: 'field_not_found' };
  } catch (err) {
    const mapped = mapCreateError(err);
    if (mapped) return mapped;
    throw err;
  }
}

export async function createScoutingPinIdempotent(
  ownerId: string, fieldId: string, input: ScoutingPinInput, key: string
): Promise<CreatePinOutcome> {
  try {
    const result: IdempotentOutcome<ScoutingPin> = await idempotentCreate({
      ownerId,
      scope: 'scouting_pin.create',
      key,
      // observedAt stays as-sent (null = "now"): a retry after a lost
      // response hashes identically and replays the first pin instead of
      // conflicting on a fresh server timestamp.
      payload: { fieldId, ...input },
      insert: (query) => insertPin(query, ownerId, fieldId, input),
      load: (id) => getScoutingPin(ownerId, fieldId, id),
    });
    if (result.outcome === 'created' || result.outcome === 'replayed') {
      return { outcome: result.outcome, pin: result.value };
    }
    return { outcome: result.outcome };
  } catch (err) {
    const mapped = mapCreateError(err);
    if (mapped) return mapped;
    throw err;
  }
}

export type UpdatePinOutcome =
  | { outcome: 'updated'; pin: ScoutingPin }
  | { outcome: 'not_found' }
  | { outcome: 'too_far'; distanceToFieldM: number };

export async function updateScoutingPin(
  ownerId: string, fieldId: string, pinId: string,
  patch: Partial<ScoutingPinInput>
): Promise<UpdatePinOutcome> {
  const db = await getDb();
  const field = await ownedField(db.query, ownerId, fieldId);
  if (!field) return { outcome: 'not_found' };
  const existing = await getScoutingPin(ownerId, fieldId, pinId);
  if (!existing) return { outcome: 'not_found' };
  const latitude = patch.latitude ?? existing.latitude;
  const longitude = patch.longitude ?? existing.longitude;
  if (patch.latitude !== undefined) {
    const position = classifyPinPosition(latitude, longitude, field);
    if (!position.allowed) {
      return { outcome: 'too_far', distanceToFieldM: position.distanceToFieldM };
    }
  }
  await db.query(
    `UPDATE scouting_pins
     SET latitude = $1, longitude = $2, note = $3, observed_at = $4, updated_at = $5
     WHERE id = $6 AND field_id = $7 AND owner_id = $8`,
    [latitude, longitude, patch.note ?? existing.note,
     patch.observedAt ?? existing.observedAt, nowIso(), pinId, fieldId, ownerId]);
  const pin = await getScoutingPin(ownerId, fieldId, pinId);
  return pin ? { outcome: 'updated', pin } : { outcome: 'not_found' };
}

/** True only when the owner's own pin was deleted. */
export async function deleteScoutingPin(
  ownerId: string, fieldId: string, pinId: string
): Promise<boolean> {
  const db = await getDb();
  const rows = await db.query(
    'SELECT id FROM scouting_pins WHERE id = $1 AND field_id = $2 AND owner_id = $3',
    [pinId, fieldId, ownerId]);
  if (!rows.length) return false;
  await db.transaction(async (tx) => {
    // Explicit photo delete first: identical behaviour even if a
    // deployment somehow runs with FK enforcement off.
    await tx.query(
      'DELETE FROM scouting_pin_photos WHERE pin_id = $1 AND owner_id = $2',
      [pinId, ownerId]);
    await tx.query(
      'DELETE FROM scouting_pins WHERE id = $1 AND field_id = $2 AND owner_id = $3',
      [pinId, fieldId, ownerId]);
  });
  return true;
}

// --- photo (one per pin, replaceable) -----------------------------------------

async function ownedPinId(
  query: QueryFn, ownerId: string, fieldId: string, pinId: string
): Promise<boolean> {
  const rows = await query(
    'SELECT id FROM scouting_pins WHERE id = $1 AND field_id = $2 AND owner_id = $3',
    [pinId, fieldId, ownerId]);
  return rows.length > 0;
}

/** Null = pin missing or another account's. Returns the updated pin. */
export async function setScoutingPinPhoto(
  ownerId: string, fieldId: string, pinId: string,
  photo: { mime: string; byteSize: number; dataB64: string }
): Promise<ScoutingPin | null> {
  const db = await getDb();
  if (!(await ownedPinId(db.query, ownerId, fieldId, pinId))) return null;
  const now = nowIso();
  await db.transaction(async (tx) => {
    await tx.query(
      'DELETE FROM scouting_pin_photos WHERE pin_id = $1 AND owner_id = $2',
      [pinId, ownerId]);
    await tx.query(
      `INSERT INTO scouting_pin_photos
         (pin_id, owner_id, mime, byte_size, data_b64, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [pinId, ownerId, photo.mime, photo.byteSize, photo.dataB64, now, now]);
    await tx.query(
      'UPDATE scouting_pins SET updated_at = $1 WHERE id = $2 AND owner_id = $3',
      [now, pinId, ownerId]);
  });
  return getScoutingPin(ownerId, fieldId, pinId);
}

export async function getScoutingPinPhoto(
  ownerId: string, fieldId: string, pinId: string
): Promise<{ mime: string; dataB64: string; updatedAt: string } | null> {
  const db = await getDb();
  const rows = await db.query(
    `SELECT ph.mime, ph.data_b64, ph.updated_at
     FROM scouting_pin_photos ph
     JOIN scouting_pins p ON p.id = ph.pin_id
     WHERE ph.pin_id = $1 AND p.field_id = $2 AND ph.owner_id = $3 AND p.owner_id = $4`,
    [pinId, fieldId, ownerId, ownerId]);
  if (!rows[0]) return null;
  return {
    mime: String(rows[0].mime),
    dataB64: String(rows[0].data_b64),
    updatedAt: String(rows[0].updated_at),
  };
}

export type DeletePhotoOutcome = 'deleted' | 'no_photo' | 'not_found';

export async function deleteScoutingPinPhoto(
  ownerId: string, fieldId: string, pinId: string
): Promise<DeletePhotoOutcome> {
  const db = await getDb();
  if (!(await ownedPinId(db.query, ownerId, fieldId, pinId))) return 'not_found';
  const rows = await db.query(
    'SELECT pin_id FROM scouting_pin_photos WHERE pin_id = $1 AND owner_id = $2',
    [pinId, ownerId]);
  if (!rows.length) return 'no_photo';
  await db.query(
    'DELETE FROM scouting_pin_photos WHERE pin_id = $1 AND owner_id = $2',
    [pinId, ownerId]);
  return 'deleted';
}
