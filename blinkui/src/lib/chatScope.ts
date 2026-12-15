// ==============================================================================
// BlinkFarms — chat isolation contract (owner + field scoping)
//
// Local chat state used to live under global localStorage keys: whoever
// signed in next on the same device inherited the previous user's chats,
// device notes, and server-conversation map, and a conversation started on
// one field kept answering with whatever field was selected later.
//
// Contract now:
// - Every local chat key is scoped to the signed-in owner (account id, else
//   email). No owner identity => chat works in memory only, nothing is
//   persisted under a shared key.
// - Legacy unscoped keys are claimed once by the first owner who opens chat
//   after this change, then removed (they predate owner tagging, so the
//   claim is best-effort; logout clears them either way).
// - Each session is bound to one field snapshot (name/crop/planting date/
//   coords at bind time). Sending always uses the active session's own
//   snapshot + history, so switching fields can never mix contexts.
// - Device notes remember the field they were confirmed on and are only
//   sent with that field. Legacy untagged notes are shown but never sent.
// - Logout clears all chat-local data (scoped + legacy + wizard answers +
//   field-memory overrides). The drawn field itself stays, owner-tagged in
//   flow.ts, so a device-only field is not destroyed by signing out.
//
// Pure module: storage is injected, so tests run offline.
// ==============================================================================

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface OwnerProfileLike {
  id?: unknown;
  email?: unknown;
}

/** Stable per-owner scope, or null when the profile carries no identity. */
export function ownerScopeKey(profile: OwnerProfileLike | null | undefined): string | null {
  if (!profile) return null;
  const id = typeof profile.id === 'string' ? profile.id.trim() : '';
  if (id) return `id:${id}`;
  const email = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
  if (email) return `email:${email}`;
  return null;
}

export const CHAT_LEGACY_KEYS = {
  sessions: 'blinkfarms_chat_sessions_v2',
  centralMemory: 'blinkfarms_central_memory',
  decisions: 'blinkfarms_memory_decisions',
  serverConversations: 'blinkfarms_server_conversations',
} as const;

/** Context keys written by other pages that must not survive a logout. */
export const CHAT_CONTEXT_KEYS = [
  'blinkfarms_wizard_answers',
  'blinkfarms_field_memory_overrides',
] as const;

export interface ChatStorageKeys {
  sessions: string;
  centralMemory: string;
  decisions: string;
  serverConversations: string;
}

export function chatStorageKeys(owner: string): ChatStorageKeys {
  return {
    sessions: `blinkfarms_chat_sessions_v3:${owner}`,
    centralMemory: `blinkfarms_central_memory_v2:${owner}`,
    decisions: `blinkfarms_memory_decisions_v2:${owner}`,
    serverConversations: `blinkfarms_server_conversations_v2:${owner}`,
  };
}

/**
 * Read one scoped value, claiming the legacy unscoped value on first use.
 * The legacy key is removed after a claim so a second owner on the same
 * device can never claim the same data.
 */
export function readScopedClaimingLegacy(
  storage: StorageLike,
  scopedKey: string,
  legacyKey: string
): string | null {
  const scoped = storage.getItem(scopedKey);
  if (scoped !== null) return scoped;
  const legacy = storage.getItem(legacyKey);
  if (legacy !== null) {
    storage.setItem(scopedKey, legacy);
    storage.removeItem(legacyKey);
    return legacy;
  }
  return null;
}

/** Remove every chat-local trace for this owner (and any legacy leftovers). */
export function clearChatLocalData(storage: StorageLike, owner: string | null): void {
  for (const key of Object.values(CHAT_LEGACY_KEYS)) storage.removeItem(key);
  for (const key of CHAT_CONTEXT_KEYS) storage.removeItem(key);
  if (owner) {
    for (const key of Object.values(chatStorageKeys(owner))) storage.removeItem(key);
  }
}

// ---------------------------------------------------------------------------
// Field snapshot bound to a session.
// ---------------------------------------------------------------------------

export type FieldSource = 'account' | 'custom' | 'sample' | 'none';

export interface FieldWizardFacts {
  previousCrop?: string;
  soilType?: string;
  irrigationType?: string;
  subsoilIssue?: string;
}

export interface FieldSnapshot {
  /** Identity used for session binding; 'none' when no field is selected. */
  key: string;
  source: FieldSource;
  name: string | null;
  areaFeddan: number | null;
  lat: number | null;
  lon: number | null;
  /** Engine catalog crop id the user entered; null = not entered. */
  cropId: string | null;
  /** ISO planting date the user entered; null = not entered. */
  plantingDate: string | null;
  accountFieldId: string | null;
  wizard: FieldWizardFacts | null;
}

export const NO_FIELD: FieldSnapshot = {
  key: 'none',
  source: 'none',
  name: null,
  areaFeddan: null,
  lat: null,
  lon: null,
  cropId: null,
  plantingDate: null,
  accountFieldId: null,
  wizard: null,
};

/** Device-drawn field identity: same boundary + name => same field. */
export function customFieldKey(name: string | null, polygon: unknown): string {
  const raw = `${name ?? ''}|${JSON.stringify(polygon ?? null)}`;
  let hash = 5381;
  for (let i = 0; i < raw.length; i++) hash = ((hash << 5) + hash + raw.charCodeAt(i)) >>> 0;
  return `custom:${hash.toString(36)}`;
}

export function accountFieldKey(id: string): string {
  return `account:${id}`;
}

export function sampleFieldKey(presetId: string): string {
  return `sample:${presetId}`;
}

const strOrNull = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null;
const numOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/** Validate a persisted snapshot; anything malformed degrades to NO_FIELD. */
export function parseFieldSnapshot(raw: unknown): FieldSnapshot {
  if (!raw || typeof raw !== 'object') return { ...NO_FIELD };
  const s = raw as Record<string, unknown>;
  const source: FieldSource =
    s.source === 'account' || s.source === 'custom' || s.source === 'sample' ? s.source : 'none';
  if (source === 'none' || typeof s.key !== 'string' || !s.key) return { ...NO_FIELD };
  const lat = numOrNull(s.lat);
  const lon = numOrNull(s.lon);
  const wizardRaw = s.wizard && typeof s.wizard === 'object' ? (s.wizard as Record<string, unknown>) : null;
  return {
    key: s.key,
    source,
    name: strOrNull(s.name),
    areaFeddan: numOrNull(s.areaFeddan),
    lat: lat !== null && Math.abs(lat) <= 90 ? lat : null,
    lon: lon !== null && Math.abs(lon) <= 180 ? lon : null,
    cropId: strOrNull(s.cropId),
    plantingDate:
      typeof s.plantingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.plantingDate)
        ? s.plantingDate
        : null,
    accountFieldId: strOrNull(s.accountFieldId),
    wizard: wizardRaw
      ? {
          previousCrop: strOrNull(wizardRaw.previousCrop) ?? undefined,
          soilType: strOrNull(wizardRaw.soilType) ?? undefined,
          irrigationType: strOrNull(wizardRaw.irrigationType) ?? undefined,
          subsoilIssue: strOrNull(wizardRaw.subsoilIssue) ?? undefined,
        }
      : null,
  };
}

/** Most recently updated session bound to a field, or null. */
export function sessionForField<T extends { fieldKey?: string; updatedAt?: string }>(
  sessions: T[],
  fieldKey: string
): T | null {
  const matches = sessions.filter((s) => s.fieldKey === fieldKey);
  if (!matches.length) return null;
  return [...matches].sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))[0];
}

// ---------------------------------------------------------------------------
// Device notes (central memory), tagged with the field they belong to.
// ---------------------------------------------------------------------------

export interface MemoryNote {
  text: string;
  /** Field the note was confirmed on; null = legacy untagged (never sent). */
  fieldKey: string | null;
}

export function parseMemoryNotes(raw: string | null): MemoryNote[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: MemoryNote[] = [];
    for (const item of parsed.slice(0, 20)) {
      if (typeof item === 'string' && item.trim()) {
        out.push({ text: item.trim(), fieldKey: null });
      } else if (item && typeof item === 'object' && typeof item.text === 'string' && item.text.trim()) {
        out.push({
          text: item.text.trim(),
          fieldKey: typeof item.fieldKey === 'string' && item.fieldKey ? item.fieldKey : null,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** Notes that may be sent with a field: only ones confirmed on that field. */
export function notesForField(notes: MemoryNote[], fieldKey: string): string[] {
  return notes.filter((n) => n.fieldKey === fieldKey).map((n) => n.text);
}

// ---------------------------------------------------------------------------
// Composer keys: Enter sends, Shift+Enter is a newline, IME composition
// (Arabic keyboards composing a word) never sends mid-composition.
// ---------------------------------------------------------------------------

export interface ComposerKeyEvent {
  key: string;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export function shouldSendOnEnter(e: ComposerKeyEvent): boolean {
  if (e.key !== 'Enter') return false;
  if (e.shiftKey) return false;
  if (e.isComposing || e.keyCode === 229) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Language preference: device-wide key (shared with login/dashboard) plus an
// owner-scoped copy, so two accounts on one device each keep their language
// and the chat reopens in the signed-in account's language after a switch.
// It is a preference, not private data: logout deliberately keeps it.
// ---------------------------------------------------------------------------

export function ownerLangKey(owner: string): string {
  return `blinkfarms_lang_v2:${owner}`;
}

/** The account's saved language wins; the device language is the fallback. */
export function resolvePreferredLang(
  ownerValue: string | null,
  deviceValue: string | null
): 'ar' | 'en' {
  if (ownerValue === 'en' || ownerValue === 'ar') return ownerValue;
  return deviceValue === 'en' ? 'en' : 'ar';
}
