// Profile / usage / export persistence. Owner-scoped like store.ts:
// every query filters on the session user's id, so another account's
// data is indistinguishable from missing data.
//
// Honesty contract for usage: only counts actually measured in the DB
// are returned as numbers. Tool calls and model tokens are NOT recorded
// anywhere in the schema, so they are returned as null with
// `measured: false` — the UI must render «غير متاح», never a number.
import { getDb, type Row } from './db';
import { hashPassword, nowIso, verifyPassword } from './auth';
import { listFields } from './store';
import { getSettings } from './settingsStore';

const count = (rows: Row[]) => Number(rows[0]?.n || 0);
const parseJson = (v: unknown) => {
  if (typeof v !== 'string' || !v) return null;
  try { return JSON.parse(v); } catch { return null; }
};

export interface ProfileUsage {
  fields: number;
  conversations: number;
  messages: number;
  userMessages: number;
  assistantMessages: number;
  /** Characters of stored message text (measured, not bytes on disk). */
  messageChars: number;
  rotationPlans: number;
  /** Sum of stored field areas; null when no field has an area. */
  totalAreaFeddan: number | null;
  activeSessions: number;
  lastConversationAt: string | null;
  /** Not recorded in the schema — always null until real metering exists. */
  toolCalls: null;
  modelTokens: null;
  /** No plan/quota system exists — no invented limits. */
  limits: null;
}

export async function getUsage(ownerId: string): Promise<ProfileUsage> {
  const db = await getDb();
  const one = async (sql: string, params: (string | number | null)[]) =>
    count(await db.query(sql, params));
  const [fields, conversations, messages, userMessages, plans, sessions] =
    await Promise.all([
      one('SELECT COUNT(*) AS n FROM fields WHERE owner_id = $1', [ownerId]),
      one('SELECT COUNT(*) AS n FROM chat_conversations WHERE owner_id = $1', [ownerId]),
      one('SELECT COUNT(*) AS n FROM chat_messages WHERE owner_id = $1', [ownerId]),
      one(
        "SELECT COUNT(*) AS n FROM chat_messages WHERE owner_id = $1 AND role = $2",
        [ownerId, 'user']
      ),
      one('SELECT COUNT(*) AS n FROM rotation_plans WHERE owner_id = $1', [ownerId]),
      one(
        'SELECT COUNT(*) AS n FROM sessions WHERE user_id = $1 AND expires_at > $2',
        [ownerId, nowIso()]
      ),
    ]);
  const chars = await db.query(
    'SELECT COALESCE(SUM(LENGTH(content)), 0) AS n FROM chat_messages WHERE owner_id = $1',
    [ownerId]
  );
  const area = await db.query(
    'SELECT SUM(area_feddan) AS total, COUNT(area_feddan) AS n FROM fields WHERE owner_id = $1',
    [ownerId]
  );
  const last = await db.query(
    'SELECT MAX(updated_at) AS at FROM chat_conversations WHERE owner_id = $1',
    [ownerId]
  );
  return {
    fields,
    conversations,
    messages,
    userMessages,
    assistantMessages: messages - userMessages,
    messageChars: count(chars),
    rotationPlans: plans,
    totalAreaFeddan:
      Number(area[0]?.n || 0) > 0 ? Number(area[0].total) : null,
    activeSessions: sessions,
    lastConversationAt: last[0]?.at ? String(last[0].at) : null,
    toolCalls: null,
    modelTokens: null,
    limits: null,
  };
}

/** Per-field conversation counts, for the field-memory section. */
export async function conversationCountsByField(
  ownerId: string
): Promise<Record<string, number>> {
  const db = await getDb();
  const rows = await db.query(
    `SELECT field_id, COUNT(*) AS n FROM chat_conversations
     WHERE owner_id = $1 AND field_id IS NOT NULL GROUP BY field_id`,
    [ownerId]
  );
  const out: Record<string, number> = {};
  for (const r of rows) out[String(r.field_id)] = Number(r.n || 0);
  return out;
}

export async function hasPassword(ownerId: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db.query(
    'SELECT password_hash FROM users WHERE id = $1',
    [ownerId]
  );
  return Boolean(rows[0]?.password_hash);
}

export function validateDisplayName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().replace(/\s+/g, ' ');
  return name.length >= 1 && name.length <= 120 ? name : null;
}

export async function updateDisplayName(
  ownerId: string,
  name: string
): Promise<boolean> {
  const db = await getDb();
  const rows = await db.query('SELECT id FROM users WHERE id = $1', [ownerId]);
  if (!rows.length) return false;
  await db.query('UPDATE users SET name = $1, updated_at = $2 WHERE id = $3', [
    name,
    nowIso(),
    ownerId,
  ]);
  return true;
}

export type ChangePasswordResult =
  | { ok: true; revokedSessions: number }
  | { ok: false; error: 'no_password' | 'current_password_wrong' | 'same_password' };

/**
 * Verify the current password, store the new hash, and revoke every
 * other session (the current one stays signed in).
 */
export async function changePassword(
  ownerId: string,
  currentSessionId: string,
  currentPassword: string,
  newPassword: string
): Promise<ChangePasswordResult> {
  const db = await getDb();
  const rows = await db.query(
    'SELECT password_hash FROM users WHERE id = $1',
    [ownerId]
  );
  const stored = rows[0]?.password_hash as string | null | undefined;
  if (!stored) return { ok: false, error: 'no_password' };
  if (!(await verifyPassword(currentPassword, stored))) {
    return { ok: false, error: 'current_password_wrong' };
  }
  if (currentPassword === newPassword) return { ok: false, error: 'same_password' };
  const others = await db.query(
    'SELECT COUNT(*) AS n FROM sessions WHERE user_id = $1 AND id <> $2',
    [ownerId, currentSessionId]
  );
  await db.transaction(async (tx) => {
    await tx.query(
      'UPDATE users SET password_hash = $1, updated_at = $2 WHERE id = $3',
      [await hashPassword(newPassword), nowIso(), ownerId]
    );
    await tx.query('DELETE FROM sessions WHERE user_id = $1 AND id <> $2', [
      ownerId,
      currentSessionId,
    ]);
  });
  return { ok: true, revokedSessions: count(others) };
}

export type DeleteAccountResult =
  | { ok: true }
  | { ok: false; error: 'password_wrong' | 'not_found' };

/**
 * Delete the account row; fields/plans/conversations/sessions cascade
 * via FK. Password accounts must prove the password; external-only
 * accounts (no local password) rely on the explicit confirm in the UI
 * plus the authenticated CSRF-guarded request.
 */
export async function deleteAccount(
  ownerId: string,
  password: string | null
): Promise<DeleteAccountResult> {
  const db = await getDb();
  const rows = await db.query(
    'SELECT password_hash FROM users WHERE id = $1',
    [ownerId]
  );
  if (!rows.length) return { ok: false, error: 'not_found' };
  const stored = rows[0].password_hash as string | null;
  if (stored) {
    if (!password || !(await verifyPassword(password, stored))) {
      return { ok: false, error: 'password_wrong' };
    }
  }
  // chat_messages has no FK to users; deleting conversations cascades to
  // messages on both dialects, but remove explicitly first so nothing
  // survives even if FK enforcement is off in some deployment.
  await db.transaction(async (tx) => {
    await tx.query('DELETE FROM chat_messages WHERE owner_id = $1', [ownerId]);
    await tx.query('DELETE FROM chat_conversations WHERE owner_id = $1', [ownerId]);
    await tx.query('DELETE FROM rotation_plans WHERE owner_id = $1', [ownerId]);
    await tx.query('DELETE FROM fields WHERE owner_id = $1', [ownerId]);
    await tx.query('DELETE FROM user_settings WHERE owner_id = $1', [ownerId]);
    await tx.query('DELETE FROM sessions WHERE user_id = $1', [ownerId]);
    await tx.query('DELETE FROM users WHERE id = $1', [ownerId]);
  });
  return { ok: true };
}

/** Delete every server conversation (and its messages) for the owner. */
export async function clearConversations(ownerId: string): Promise<number> {
  const db = await getDb();
  const before = count(
    await db.query(
      'SELECT COUNT(*) AS n FROM chat_conversations WHERE owner_id = $1',
      [ownerId]
    )
  );
  await db.transaction(async (tx) => {
    await tx.query('DELETE FROM chat_messages WHERE owner_id = $1', [ownerId]);
    await tx.query('DELETE FROM chat_conversations WHERE owner_id = $1', [ownerId]);
  });
  return before;
}

const EXPORT_MESSAGE_CAP = 10_000;

/** Full owner-scoped export. Never includes password hashes or tokens. */
export async function exportAccountData(ownerId: string) {
  const db = await getDb();
  const userRows = await db.query(
    `SELECT id, email, name, auth_provider, onboarding_completed, created_at, updated_at
     FROM users WHERE id = $1`,
    [ownerId]
  );
  if (!userRows.length) return null;
  const u = userRows[0];
  const fields = await listFields(ownerId);
  const settings = await getSettings(ownerId);
  const planRows = await db.query(
    `SELECT id, field_id, title, strategy, plan_json, created_at, updated_at
     FROM rotation_plans WHERE owner_id = $1 ORDER BY updated_at DESC`,
    [ownerId]
  );
  const convRows = await db.query(
    `SELECT id, field_id, title, created_at, updated_at
     FROM chat_conversations WHERE owner_id = $1 ORDER BY created_at ASC`,
    [ownerId]
  );
  const totalMessages = count(
    await db.query(
      'SELECT COUNT(*) AS n FROM chat_messages WHERE owner_id = $1',
      [ownerId]
    )
  );
  const msgRows = await db.query(
    `SELECT id, conversation_id, role, content, created_at
     FROM chat_messages WHERE owner_id = $1
     ORDER BY created_at ASC, id ASC LIMIT $2`,
    [ownerId, EXPORT_MESSAGE_CAP]
  );
  const byConversation = new Map<string, unknown[]>();
  for (const m of msgRows) {
    const list = byConversation.get(String(m.conversation_id)) || [];
    list.push({
      id: String(m.id),
      role: String(m.role),
      content: String(m.content),
      createdAt: String(m.created_at),
    });
    byConversation.set(String(m.conversation_id), list);
  }
  return {
    exportedAt: nowIso(),
    account: {
      id: String(u.id),
      email: String(u.email),
      name: String(u.name || ''),
      authProvider: String(u.auth_provider || 'password'),
      onboardingCompleted: Number(u.onboarding_completed) === 1,
      createdAt: String(u.created_at),
      updatedAt: String(u.updated_at),
    },
    settings,
    fields,
    rotationPlans: planRows.map((r) => ({
      id: String(r.id),
      fieldId: r.field_id ? String(r.field_id) : null,
      title: String(r.title),
      strategy: String(r.strategy),
      plan: parseJson(r.plan_json),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    })),
    conversations: convRows.map((r) => ({
      id: String(r.id),
      fieldId: r.field_id ? String(r.field_id) : null,
      title: String(r.title || ''),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
      messages: byConversation.get(String(r.id)) || [],
    })),
    messagesExported: msgRows.length,
    messagesTotal: totalMessages,
    messagesTruncated: totalMessages > msgRows.length,
    note: 'Account settings (language, area unit, read-aloud, goal) are included above. Device-only data (local notes, drawn field copy) is not on the server and is not in this file.',
  };
}
