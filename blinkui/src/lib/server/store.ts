// Owner-scoped persistence: every read/write filters on owner_id, so a
// guessed id from another account behaves exactly like a missing row (404).
import { createHash } from 'crypto';
import { getDb, isUniqueViolation, type Db, type Row } from './db';
import { newId, nowIso, rowToUser, type AuthUser } from './auth';
import {
  MAX_STORED_MEASUREMENTS,
  validateFieldMeasurement,
} from '../fieldMeasurement';
import {
  polygonCentroid,
  validatePolygonBoundary,
  type LatLon,
} from '../fieldPresets';

// --- idempotent creation -----------------------------------------------------
// A client-generated Idempotency-Key makes double-submit / network retry
// return the row the first attempt created instead of a duplicate. Claims
// live in the database (migration 3; v4 heal, see db.ts), owner-scoped by PRIMARY KEY
// (owner_id, scope, key_hash): the same key under another account or another
// scope is a different claim and can never collide or leak. Claims expire
// after 24 h — long enough for any retry storm, short enough that a key is
// not a permanent tombstone; after expiry the same key may create again.
// Semantics, declared: replay returns the row's CURRENT state (not a stored
// response copy); same key + different payload is a conflict; same key
// after the row was deleted is 'gone' (the client mints a fresh key for a
// genuinely new attempt). Without a key, creation behaves as before.
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export type IdempotentOutcome<T> =
  | { outcome: 'created' | 'replayed'; value: T }
  | { outcome: 'conflict' }
  | { outcome: 'gone' }
  | { outcome: 'field_not_found' };

type QueryFn = Pick<Db, 'query'>['query'];

const sha256Hex = (v: string) => createHash('sha256').update(v).digest('hex');

/** Canonical JSON (sorted keys) so payload hashing ignores key order. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** Exported for scoutingStore.ts (r14): one claim mechanism for every
 *  owner-scoped creation, never a second copy that can drift. */
export async function idempotentCreate<T>(args: {
  ownerId: string;
  scope: string;
  key: string;
  payload: unknown;
  /** Insert inside the claim transaction; null = referenced field not owned. */
  insert: (query: QueryFn) => Promise<{ id: string; value: T } | null>;
  load: (resourceId: string) => Promise<T | null>;
}): Promise<IdempotentOutcome<T>> {
  const db = await getDb();
  const keyHash = sha256Hex(`${args.scope}:${args.key}`);
  const requestHash = sha256Hex(canonicalJson(args.payload));

  const replayFromClaim = async (): Promise<IdempotentOutcome<T> | null> => {
    const rows = await db.query(
      `SELECT request_hash, resource_id, expires_at FROM idempotency_keys
       WHERE owner_id = $1 AND scope = $2 AND key_hash = $3`,
      [args.ownerId, args.scope, keyHash]);
    if (!rows[0]) return null;
    if (new Date(String(rows[0].expires_at)).getTime() <= Date.now()) {
      await db.query(
        'DELETE FROM idempotency_keys WHERE owner_id = $1 AND scope = $2 AND key_hash = $3',
        [args.ownerId, args.scope, keyHash]);
      return null;
    }
    if (String(rows[0].request_hash) !== requestHash) return { outcome: 'conflict' };
    const value = await args.load(String(rows[0].resource_id));
    return value ? { outcome: 'replayed', value } : { outcome: 'gone' };
  };

  const existing = await replayFromClaim();
  if (existing) return existing;

  try {
    return await db.transaction(async (tx) => {
      // Opportunistic cleanup of this owner's expired claims (bounded by
      // the owner's own claim count; no cron needed).
      await tx.query(
        'DELETE FROM idempotency_keys WHERE owner_id = $1 AND expires_at < $2',
        [args.ownerId, nowIso()]);
      const inserted = await args.insert(tx.query);
      if (!inserted) return { outcome: 'field_not_found' } as IdempotentOutcome<T>;
      const now = new Date();
      // Claim in the SAME transaction as the row: a concurrent retry either
      // sees the committed claim or loses the PRIMARY KEY race and its whole
      // transaction — duplicate row included — rolls back.
      await tx.query(
        `INSERT INTO idempotency_keys
           (owner_id, scope, key_hash, request_hash, resource_id, created_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [args.ownerId, args.scope, keyHash, requestHash, inserted.id,
         now.toISOString(), new Date(now.getTime() + IDEMPOTENCY_TTL_MS).toISOString()]);
      return { outcome: 'created', value: inserted.value } as IdempotentOutcome<T>;
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      // Lost the race against a concurrent identical request: replay it.
      const replay = await replayFromClaim();
      if (replay) return replay;
    }
    throw err;
  }
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const parseJson = (v: unknown) => {
  if (typeof v !== 'string' || !v) return null;
  try { return JSON.parse(v); } catch { return null; }
};

// --- users -------------------------------------------------------------------
export async function findUserByEmail(email: string): Promise<Row | null> {
  const db = await getDb();
  const rows = await db.query('SELECT * FROM users WHERE email = $1', [email]);
  return rows[0] || null;
}
/** Upsert for Google/Supabase identities; links to an existing email account. */
export async function upsertExternalUser(input: {
  email: string; name: string; provider: 'google' | 'supabase'; sub: string;
}): Promise<AuthUser> {
  const db = await getDb();
  const subColumn = input.provider === 'google' ? 'google_sub' : 'supabase_sub';
  const bySub = await db.query(`SELECT * FROM users WHERE ${subColumn} = $1`, [input.sub]);
  if (bySub[0]) return rowToUser(bySub[0]);
  const byEmail = await findUserByEmail(input.email);
  if (byEmail) {
    await db.query(`UPDATE users SET ${subColumn} = $1, updated_at = $2 WHERE id = $3`,
      [input.sub, nowIso(), String(byEmail.id)]);
    return rowToUser(byEmail);
  }
  const id = newId(); const now = nowIso();
  await db.query(
    `INSERT INTO users (id, email, name, password_hash, auth_provider, ${subColumn},
       onboarding_completed, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [id, input.email, input.name, null, input.provider, input.sub, 0, now, now]);
  const rows = await db.query('SELECT * FROM users WHERE id = $1', [id]);
  return rowToUser(rows[0]);
}

// --- fields ------------------------------------------------------------------
export function parseFieldInput(body: Record<string, unknown> | null, partial: boolean):
  | { ok: true; value: Partial<FieldInput> }
  | { ok: false; error: string } {
  if (!body) return { ok: false, error: 'invalid_json' };
  const out: Partial<FieldInput> = {};
  // Client-generated id (create only): retrying the same save returns the
  // same record instead of duplicating the field after a lost response.
  if (body.id !== undefined && !partial) {
    if (typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(body.id)) {
      return { ok: false, error: 'invalid_id' };
    }
    out.id = body.id;
  }
  if (body.name !== undefined || !partial) {
    if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 160) {
      return { ok: false, error: 'invalid_name' };
    }
    out.name = body.name.trim();
  }
  for (const [key, prop, max] of [['latitude', 'latitude', 90], ['longitude', 'longitude', 180]] as const) {
    if (body[key] !== undefined || !partial) {
      const v = body[key];
      if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > max) {
        return { ok: false, error: `invalid_${key}` };
      }
      out[prop] = v;
    }
  }
  if (body.areaFeddan !== undefined) {
    const v = body.areaFeddan;
    if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 1_000_000)) {
      return { ok: false, error: 'invalid_area' };
    }
    out.areaFeddan = v as number | null;
  }
  if (body.presetId !== undefined) {
    out.presetId = typeof body.presetId === 'string' ? body.presetId.slice(0, 80) : null;
  }
  for (const key of ['polygon', 'wizard', 'priorities'] as const) {
    if (body[key] !== undefined) {
      if (JSON.stringify(body[key] ?? null).length > 64 * 1024) {
        return { ok: false, error: `${key}_too_large` };
      }
      out[key] = body[key];
    }
  }
  // Field measurements live in wizard.fieldMeasurements on the owner's
  // field row. Validate them at the boundary: an impossible/future/
  // undated reading must not be stored and later applied as fact.
  const wizard = out.wizard as Record<string, unknown> | null | undefined;
  if (wizard && typeof wizard === 'object' && !Array.isArray(wizard)
      && wizard.fieldMeasurements !== undefined) {
    const list = wizard.fieldMeasurements;
    if (!Array.isArray(list) || list.length > MAX_STORED_MEASUREMENTS
        || list.some((item) => !validateFieldMeasurement(item).ok)) {
      return { ok: false, error: 'invalid_field_measurements' };
    }
  }
  if (out.polygon !== undefined && out.polygon !== null) {
    if (!Array.isArray(out.polygon) || out.polygon.length > 500) {
      return { ok: false, error: 'invalid_polygon' };
    }
    // Every point must be a real [lat, lon] pair: malformed points are
    // rejected, never silently dropped into a different boundary.
    const shapeOk = out.polygon.every(
      (pt) => Array.isArray(pt) && pt.length === 2 &&
        typeof pt[0] === 'number' && Number.isFinite(pt[0]) && Math.abs(pt[0]) <= 90 &&
        typeof pt[1] === 'number' && Number.isFinite(pt[1]) && Math.abs(pt[1]) <= 180);
    if (!shapeOk) return { ok: false, error: 'invalid_polygon' };
    // Self-intersecting (bowtie) rings, <3 points, zero/absurd area are
    // rejected server-side — the client check is UX, this is the gate.
    const validation = validatePolygonBoundary(out.polygon as LatLon[]);
    if (!validation.valid) {
      return {
        ok: false,
        error: validation.error === 'self_intersecting'
          ? 'self_intersecting_polygon'
          : 'invalid_polygon',
      };
    }
    out.polygon = validation.ring;
    // Area and centre are derived from the boundary, never trusted from
    // the client: a lying areaFeddan (r8 E2E: 9999 feddan for a ~5
    // feddan ring) would poison every per-feddan number downstream, and
    // a lying centre would run analytics on the wrong place.
    out.areaFeddan = Number(validation.areaFeddan.toFixed(2));
    const centre = polygonCentroid(validation.ring);
    if (centre) {
      out.latitude = centre[0];
      out.longitude = centre[1];
    }
  }
  return { ok: true, value: out };
}


export interface FieldInput {
  /** Optional client-generated id for idempotent create retries. */
  id?: string;
  name: string; latitude: number; longitude: number;
  areaFeddan?: number | null; presetId?: string | null;
  polygon?: unknown; wizard?: unknown; priorities?: unknown;
}
function fieldOut(r: Row) {
  return {
    id: String(r.id), name: String(r.name),
    latitude: Number(r.latitude), longitude: Number(r.longitude),
    areaFeddan: num(r.area_feddan), presetId: r.preset_id ? String(r.preset_id) : null,
    polygon: parseJson(r.polygon_json), wizard: parseJson(r.wizard_json),
    priorities: parseJson(r.priorities_json),
    createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  };
}
export async function listFields(ownerId: string) {
  const db = await getDb();
  const rows = await db.query(
    'SELECT * FROM fields WHERE owner_id = $1 ORDER BY updated_at DESC', [ownerId]);
  return rows.map(fieldOut);
}
export async function getField(ownerId: string, id: string) {
  const db = await getDb();
  const rows = await db.query(
    'SELECT * FROM fields WHERE id = $1 AND owner_id = $2', [id, ownerId]);
  return rows[0] ? fieldOut(rows[0]) : null;
}
const jsonOrNull = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
async function insertField(query: QueryFn, ownerId: string, input: FieldInput) {
  // Client-supplied id (fields slice): a retry with the same id under the
  // same owner returns the existing record; the same id under another
  // owner is a conflict (thrown marker the route maps to 409) — it must
  // never leak or overwrite the other account's field. This runs inside
  // the idempotency-claim transaction when a key is present (safety
  // slice), so both retry mechanisms compose.
  const id = input.id || newId(); const now = nowIso();
  if (input.id) {
    const mine = await query(
      'SELECT * FROM fields WHERE id = $1 AND owner_id = $2', [id, ownerId]);
    if (mine[0]) return { id, value: fieldOut(mine[0]) };
    const others = await query('SELECT id FROM fields WHERE id = $1', [id]);
    if (others.length) throw new Error('field_id_conflict');
  }
  try {
    await query(
      `INSERT INTO fields (id, owner_id, name, latitude, longitude, area_feddan, preset_id,
         polygon_json, wizard_json, priorities_json, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [id, ownerId, input.name, input.latitude, input.longitude, input.areaFeddan ?? null,
       input.presetId ?? null, jsonOrNull(input.polygon), jsonOrNull(input.wizard),
       jsonOrNull(input.priorities), now, now]);
  } catch (err) {
    // Concurrent retry raced the insert: same owner -> same record. In a
    // Postgres transaction the failed insert aborts it, so this select may
    // itself fail; then the original error propagates and the idempotent
    // wrapper's unique-violation replay handles it.
    try {
      const mine = await query(
        'SELECT * FROM fields WHERE id = $1 AND owner_id = $2', [id, ownerId]);
      if (mine[0]) return { id, value: fieldOut(mine[0]) };
    } catch { /* aborted transaction: fall through to original error */ }
    throw err;
  }
  const rows = await query(
    'SELECT * FROM fields WHERE id = $1 AND owner_id = $2', [id, ownerId]);
  return { id, value: fieldOut(rows[0]) };
}
export async function createField(ownerId: string, input: FieldInput) {
  const db = await getDb();
  return (await insertField(db.query, ownerId, input)).value;
}
export async function createFieldIdempotent(
  ownerId: string, input: FieldInput, key: string
): Promise<IdempotentOutcome<ReturnType<typeof fieldOut>>> {
  try {
    return await idempotentCreate({
      ownerId, scope: 'field.create', key, payload: input,
      insert: (query) => insertField(query, ownerId, input),
      load: (id) => getField(ownerId, id),
    });
  } catch (err) {
    // Concurrent create with the same client field id but a different
    // idempotency key: the row exists under this owner, so this is a
    // replay of it, not a 500.
    if (input.id && isUniqueViolation(err)) {
      const existing = await getField(ownerId, input.id);
      if (existing) return { outcome: 'replayed', value: existing };
    }
    throw err;
  }
}
export async function updateField(ownerId: string, id: string, patch: Partial<FieldInput>) {
  const existing = await getField(ownerId, id);
  if (!existing) return null;
  const db = await getDb();
  await db.query(
    `UPDATE fields SET name = $1, latitude = $2, longitude = $3, area_feddan = $4,
       preset_id = $5, polygon_json = $6, wizard_json = $7, priorities_json = $8,
       updated_at = $9 WHERE id = $10 AND owner_id = $11`,
    [patch.name ?? existing.name, patch.latitude ?? existing.latitude,
     patch.longitude ?? existing.longitude,
     patch.areaFeddan !== undefined ? patch.areaFeddan : existing.areaFeddan,
     patch.presetId !== undefined ? patch.presetId : existing.presetId,
     patch.polygon !== undefined ? jsonOrNull(patch.polygon) : jsonOrNull(existing.polygon),
     patch.wizard !== undefined ? jsonOrNull(patch.wizard) : jsonOrNull(existing.wizard),
     patch.priorities !== undefined ? jsonOrNull(patch.priorities) : jsonOrNull(existing.priorities),
     nowIso(), id, ownerId]);
  return getField(ownerId, id);
}
/**
 * Delete a field, retaining its conversations and rotation plans
 * unlinked (field_id → NULL). The FKs declare ON DELETE SET NULL, but
 * the unlink is done explicitly in the same transaction so the
 * behaviour is identical on Postgres and SQLite and the counts can be
 * reported. Owner-scoped: another account's id is indistinguishable
 * from a missing row (null → 404).
 */
export async function deleteField(ownerId: string, id: string): Promise<{
  unlinkedConversations: number; unlinkedPlans: number;
} | null> {
  if (!(await getField(ownerId, id))) return null;
  const db = await getDb();
  return db.transaction(async (tx) => {
    const convs = await tx.query(
      'SELECT id FROM chat_conversations WHERE field_id = $1 AND owner_id = $2',
      [id, ownerId]);
    const plans = await tx.query(
      'SELECT id FROM rotation_plans WHERE field_id = $1 AND owner_id = $2',
      [id, ownerId]);
    await tx.query(
      'UPDATE chat_conversations SET field_id = NULL WHERE field_id = $1 AND owner_id = $2',
      [id, ownerId]);
    await tx.query(
      'UPDATE rotation_plans SET field_id = NULL WHERE field_id = $1 AND owner_id = $2',
      [id, ownerId]);
    await tx.query('DELETE FROM fields WHERE id = $1 AND owner_id = $2', [id, ownerId]);
    return {
      unlinkedConversations: convs.length,
      unlinkedPlans: plans.length,
    };
  });
}

// --- rotation plans ------------------------------------------------------------
function planOut(r: Row) {
  return {
    id: String(r.id), fieldId: r.field_id ? String(r.field_id) : null,
    title: String(r.title), strategy: String(r.strategy), plan: parseJson(r.plan_json),
    createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  };
}
export async function listPlans(ownerId: string) {
  const db = await getDb();
  const rows = await db.query(
    'SELECT * FROM rotation_plans WHERE owner_id = $1 ORDER BY updated_at DESC LIMIT 100', [ownerId]);
  return rows.map(planOut);
}
export interface PlanInput {
  fieldId?: string | null; title: string; strategy: string; plan: unknown;
}
async function insertPlan(query: QueryFn, ownerId: string, input: PlanInput) {
  if (input.fieldId) {
    const owned = await query(
      'SELECT id FROM fields WHERE id = $1 AND owner_id = $2', [input.fieldId, ownerId]);
    if (!owned.length) return null;
  }
  const id = newId(); const now = nowIso();
  await query(
    `INSERT INTO rotation_plans (id, owner_id, field_id, title, strategy, plan_json, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, ownerId, input.fieldId ?? null, input.title, input.strategy,
     JSON.stringify(input.plan), now, now]);
  const rows = await query(
    'SELECT * FROM rotation_plans WHERE id = $1 AND owner_id = $2', [id, ownerId]);
  return { id, value: planOut(rows[0]) };
}
export async function createPlan(ownerId: string, input: PlanInput) {
  const db = await getDb();
  const inserted = await insertPlan(db.query, ownerId, input);
  return inserted ? inserted.value : null;
}
export async function createPlanIdempotent(
  ownerId: string, input: PlanInput, key: string
): Promise<IdempotentOutcome<ReturnType<typeof planOut>>> {
  return idempotentCreate({
    ownerId, scope: 'plan.create', key, payload: input,
    insert: (query) => insertPlan(query, ownerId, input),
    load: async (id) => {
      const db = await getDb();
      const rows = await db.query(
        'SELECT * FROM rotation_plans WHERE id = $1 AND owner_id = $2', [id, ownerId]);
      return rows[0] ? planOut(rows[0]) : null;
    },
  });
}
export async function deletePlan(ownerId: string, id: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db.query(
    'SELECT id FROM rotation_plans WHERE id = $1 AND owner_id = $2', [id, ownerId]);
  if (!rows.length) return false;
  await db.query('DELETE FROM rotation_plans WHERE id = $1 AND owner_id = $2', [id, ownerId]);
  return true;
}

// --- chat conversations --------------------------------------------------------
function conversationOut(r: Row) {
  return {
    id: String(r.id), fieldId: r.field_id ? String(r.field_id) : null,
    title: String(r.title || ''), createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}
export async function listConversations(ownerId: string) {
  const db = await getDb();
  const rows = await db.query(
    'SELECT * FROM chat_conversations WHERE owner_id = $1 ORDER BY updated_at DESC LIMIT 100',
    [ownerId]);
  return rows.map(conversationOut);
}
export async function getConversation(ownerId: string, id: string) {
  const db = await getDb();
  const rows = await db.query(
    'SELECT * FROM chat_conversations WHERE id = $1 AND owner_id = $2', [id, ownerId]);
  if (!rows[0]) return null;
  const messages = await db.query(
    `SELECT id, role, content, created_at FROM chat_messages
     WHERE conversation_id = $1 AND owner_id = $2 ORDER BY created_at ASC, id ASC LIMIT 500`,
    [id, ownerId]);
  return {
    ...conversationOut(rows[0]),
    messages: messages.map((m) => ({
      id: String(m.id), role: String(m.role), content: String(m.content),
      createdAt: String(m.created_at),
    })),
  };
}
export interface ConversationInput {
  title?: string; fieldId?: string | null;
}
async function insertConversation(
  query: QueryFn, ownerId: string, input: ConversationInput
) {
  if (input.fieldId) {
    const owned = await query(
      'SELECT id FROM fields WHERE id = $1 AND owner_id = $2', [input.fieldId, ownerId]);
    if (!owned.length) return null;
  }
  const id = newId(); const now = nowIso();
  await query(
    `INSERT INTO chat_conversations (id, owner_id, field_id, title, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, ownerId, input.fieldId ?? null, (input.title || '').slice(0, 160), now, now]);
  const rows = await query(
    'SELECT * FROM chat_conversations WHERE id = $1 AND owner_id = $2', [id, ownerId]);
  return { id, value: { ...conversationOut(rows[0]), messages: [] as never[] } };
}
export async function createConversation(ownerId: string, input: ConversationInput) {
  const db = await getDb();
  const inserted = await insertConversation(db.query, ownerId, input);
  return inserted ? getConversation(ownerId, inserted.id) : null;
}
/**
 * Idempotent conversation creation. `scope` separates the explicit
 * POST /api/conversations ('conversation.create') from the chat route's
 * implicit first-turn creation ('chat.conversation.create'), so a key from
 * one surface can never replay on the other.
 */
export async function createConversationIdempotent(
  ownerId: string, input: ConversationInput, key: string,
  scope: 'conversation.create' | 'chat.conversation.create' = 'conversation.create'
): Promise<IdempotentOutcome<NonNullable<Awaited<ReturnType<typeof getConversation>>>>> {
  const result = await idempotentCreate({
    ownerId, scope, key,
    payload: { title: (input.title || '').slice(0, 160), fieldId: input.fieldId ?? null },
    insert: (query) => insertConversation(query, ownerId, input),
    load: (id) => getConversation(ownerId, id),
  });
  if (result.outcome === 'created') {
    // Same shape as createConversation (with messages), read back once.
    const full = await getConversation(ownerId, result.value.id);
    return { outcome: 'created', value: full ?? result.value };
  }
  return result;
}
export async function appendMessage(ownerId: string, conversationId: string,
  role: 'user' | 'assistant', content: string): Promise<boolean> {
  const db = await getDb();
  const owned = await db.query(
    'SELECT id FROM chat_conversations WHERE id = $1 AND owner_id = $2',
    [conversationId, ownerId]);
  if (!owned.length) return false;
  const now = nowIso();
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO chat_messages (id, conversation_id, owner_id, role, content, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [newId(), conversationId, ownerId, role, content.slice(0, 20000), now]);
    await tx.query(
      'UPDATE chat_conversations SET updated_at = $1 WHERE id = $2 AND owner_id = $3',
      [now, conversationId, ownerId]);
  });
  return true;
}
/**
 * Append a user turn once per client turn key (r12): a retry after a lost
 * response reuses the key, so the question is stored once; the assistant
 * half is claimed the same way (appendAssistantTurnIdempotent, r13), so
 * the whole turn — question and reply — exists exactly once. Same key +
 * different text/conversation = conflict (caller mints a fresh key).
 * Without a key, plain appendMessage.
 */
export async function appendUserTurnIdempotent(
  ownerId: string, conversationId: string, content: string, key: string
): Promise<'created' | 'replayed' | 'conflict' | 'gone' | 'not_owned'> {
  const db = await getDb();
  const owned = await db.query(
    'SELECT id FROM chat_conversations WHERE id = $1 AND owner_id = $2',
    [conversationId, ownerId]);
  if (!owned.length) return 'not_owned';
  const result = await idempotentCreate<{ id: string }>({
    ownerId,
    scope: 'chat.turn.user',
    key,
    payload: { conversationId, content: content.slice(0, 20000) },
    insert: async (query) => {
      const id = newId();
      const now = nowIso();
      await query(
        `INSERT INTO chat_messages (id, conversation_id, owner_id, role, content, created_at)
         VALUES ($1, $2, $3, 'user', $4, $5)`,
        [id, conversationId, ownerId, content.slice(0, 20000), now]);
      await query(
        'UPDATE chat_conversations SET updated_at = $1 WHERE id = $2 AND owner_id = $3',
        [now, conversationId, ownerId]);
      return { id, value: { id } };
    },
    load: async (id) => {
      const rows = await db.query(
        'SELECT id FROM chat_messages WHERE id = $1 AND owner_id = $2', [id, ownerId]);
      return rows.length ? { id } : null;
    },
  });
  return result.outcome === 'field_not_found' ? 'not_owned' : result.outcome;
}
/**
 * Assistant half of a turn (r13): the reply is stored once per client turn
 * key, in its own scope, so a retry after a lost response can never store
 * a second reply. The payload pins only the conversation — a recomputed
 * reply may legitimately differ (live data moved), so content is NOT part
 * of the claim; on replay the STORED content wins and is returned, keeping
 * what the user sees identical to what the thread holds. Same key under a
 * different conversation = conflict. Without a key, plain appendMessage.
 */
export async function appendAssistantTurnIdempotent(
  ownerId: string, conversationId: string, content: string, key: string
): Promise<
  | { outcome: 'created' | 'replayed'; content: string }
  | { outcome: 'conflict' | 'gone' | 'not_owned' }
> {
  const db = await getDb();
  const owned = await db.query(
    'SELECT id FROM chat_conversations WHERE id = $1 AND owner_id = $2',
    [conversationId, ownerId]);
  if (!owned.length) return { outcome: 'not_owned' };
  const result = await idempotentCreate<{ id: string; content: string }>({
    ownerId,
    scope: 'chat.turn.assistant',
    key,
    payload: { conversationId },
    insert: async (query) => {
      const id = newId();
      const now = nowIso();
      const stored = content.slice(0, 20000);
      await query(
        `INSERT INTO chat_messages (id, conversation_id, owner_id, role, content, created_at)
         VALUES ($1, $2, $3, 'assistant', $4, $5)`,
        [id, conversationId, ownerId, stored, now]);
      await query(
        'UPDATE chat_conversations SET updated_at = $1 WHERE id = $2 AND owner_id = $3',
        [now, conversationId, ownerId]);
      return { id, value: { id, content: stored } };
    },
    load: async (id) => {
      const rows = await db.query(
        `SELECT id, content FROM chat_messages
         WHERE id = $1 AND owner_id = $2 AND conversation_id = $3 AND role = 'assistant'`,
        [id, ownerId, conversationId]);
      return rows.length ? { id, content: String(rows[0].content) } : null;
    },
  });
  if (result.outcome === 'created' || result.outcome === 'replayed') {
    return { outcome: result.outcome, content: result.value.content };
  }
  return { outcome: result.outcome === 'field_not_found' ? 'not_owned' : result.outcome };
}
/**
 * Stored reply for a turn key, if the first attempt already completed:
 * the chat route returns it verbatim instead of recomputing (and never
 * appends a second reply). 'conflict' = the key belongs to another
 * conversation. Expired/absent claim = null (compute normally).
 */
export async function getAssistantTurnReplay(
  ownerId: string, conversationId: string, key: string
): Promise<{ outcome: 'replayed'; content: string } | { outcome: 'conflict' } | null> {
  const db = await getDb();
  const scope = 'chat.turn.assistant';
  const rows = await db.query(
    `SELECT request_hash, resource_id, expires_at FROM idempotency_keys
     WHERE owner_id = $1 AND scope = $2 AND key_hash = $3`,
    [ownerId, scope, sha256Hex(`${scope}:${key}`)]);
  if (!rows[0]) return null;
  if (new Date(String(rows[0].expires_at)).getTime() <= Date.now()) return null;
  if (String(rows[0].request_hash) !== sha256Hex(canonicalJson({ conversationId }))) {
    return { outcome: 'conflict' };
  }
  const msgs = await db.query(
    `SELECT content FROM chat_messages
     WHERE id = $1 AND owner_id = $2 AND conversation_id = $3 AND role = 'assistant'`,
    [String(rows[0].resource_id), ownerId, conversationId]);
  return msgs.length
    ? { outcome: 'replayed', content: String(msgs[0].content) }
    : null;
}
/** Rename only the owner's own conversation; foreign id is a no-op false. */
export async function renameConversation(
  ownerId: string, id: string, title: string
): Promise<boolean> {
  const db = await getDb();
  const owned = await db.query(
    'SELECT id FROM chat_conversations WHERE id = $1 AND owner_id = $2',
    [id, ownerId]);
  if (!owned.length) return false;
  await db.query(
    'UPDATE chat_conversations SET title = $1, updated_at = $2 WHERE id = $3 AND owner_id = $4',
    [title.slice(0, 160), nowIso(), id, ownerId]);
  return true;
}

export async function deleteConversation(ownerId: string, id: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db.query(
    'SELECT id FROM chat_conversations WHERE id = $1 AND owner_id = $2', [id, ownerId]);
  if (!rows.length) return false;
  await db.query('DELETE FROM chat_conversations WHERE id = $1 AND owner_id = $2', [id, ownerId]);
  return true;
}
