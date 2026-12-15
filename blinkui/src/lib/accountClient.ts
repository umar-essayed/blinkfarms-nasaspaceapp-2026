// Browser client for the first-party account API (email/password + DB
// session cookie). The session cookie is httpOnly; mutations send the
// double-submit CSRF token from the readable blinkfarms_csrf cookie.
import type { AccountSettings, SettingsPatch } from './settings';
export interface AccountUser {
  id: string; email: string; name: string; role: 'farmer';
  authProvider: string; onboardingCompleted: boolean;
}
export interface ProfileUser extends AccountUser {
  createdAt: string;
  hasPassword: boolean;
}
export interface ProfileUsage {
  fields: number; conversations: number; messages: number;
  userMessages: number; assistantMessages: number; messageChars: number;
  rotationPlans: number; totalAreaFeddan: number | null;
  activeSessions: number; lastConversationAt: string | null;
  toolCalls: null; modelTokens: null; limits: null;
}
export interface ProfileField extends AccountField {
  conversationCount: number;
}
export interface AccountField {
  id: string; name: string; latitude: number; longitude: number;
  areaFeddan: number | null; presetId: string | null;
  polygon: unknown; wizard: unknown; priorities: unknown;
  createdAt: string; updatedAt: string;
}

export function csrfHeaders(): Record<string, string> {
  const match = document.cookie.match(/(?:^|;\s*)blinkfarms_csrf=([^;]+)/);
  return match ? { 'x-csrf-token': decodeURIComponent(match[1]) } : {};
}

// Idempotency keys for creation calls: one key per attempt, where an
// "attempt" is (scope + exact payload). A double-click or a retry after a
// lost response reuses the key, so the server replays the first row instead
// of duplicating it; editing the payload mints a fresh key; success clears
// it so creating a second identical field later is a genuinely new row.
const pendingCreateKeys = new Map<string, { fingerprint: string; key: string }>();

function idempotencyHeaders(scope: string, payload: Record<string, unknown>): Record<string, string> {
  const fingerprint = JSON.stringify(payload);
  const pending = pendingCreateKeys.get(scope);
  if (pending && pending.fingerprint === fingerprint) {
    return { 'Idempotency-Key': pending.key };
  }
  const key = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `k-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  pendingCreateKeys.set(scope, { fingerprint, key });
  return { 'Idempotency-Key': key };
}

async function createApi<T>(
  scope: string, path: string, payload: Record<string, unknown>
): Promise<{ status: number; data: T }> {
  const result = await api<T>(path, {
    method: 'POST',
    headers: idempotencyHeaders(scope, payload),
    body: JSON.stringify(payload),
  });
  if (result.status >= 200 && result.status < 300) pendingCreateKeys.delete(scope);
  return result;
}

async function api<T>(path: string, init: RequestInit = {}): Promise<{ status: number; data: T }> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...csrfHeaders(), ...(init.headers || {}) },
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

export const accountApi = {
  register: (email: string, password: string, name: string) =>
    api<{ success: boolean; user?: AccountUser; error?: string }>('/api/auth/register', {
      method: 'POST', body: JSON.stringify({ email, password, name }),
    }),
  login: (email: string, password: string) =>
    api<{ success: boolean; user?: AccountUser; error?: string }>('/api/auth/login', {
      method: 'POST', body: JSON.stringify({ email, password }),
    }),
  logout: () => api<{ success: boolean }>('/api/auth/logout', { method: 'POST', body: '{}' }),
  me: () =>
    api<{ success: boolean; user?: AccountUser; fields?: AccountField[]; database?: string }>(
      '/api/auth/me'),
  completeOnboarding: () =>
    api<{ success: boolean; user?: AccountUser }>('/api/auth/onboarding', {
      method: 'POST', body: '{}',
    }),
  exchangeSupabase: (accessToken: string) =>
    api<{ success: boolean; user?: AccountUser; error?: string }>('/api/auth/supabase', {
      method: 'POST', body: JSON.stringify({ accessToken }),
    }),
  listFields: () =>
    api<{ success: boolean; fields?: AccountField[]; error?: string }>('/api/fields'),
  /** `field.id` may carry a client-generated id: retrying the same save
   *  returns the same record instead of duplicating the field. */
  createField: (field: Record<string, unknown>) =>
    createApi<{ success: boolean; field?: AccountField; idempotentReplay?: boolean; error?: string }>(
      'field.create', '/api/fields', field),
  updateField: (id: string, patch: Record<string, unknown>) =>
    api<{ success: boolean; field?: AccountField; error?: string }>(`/api/fields/${id}`, {
      method: 'PATCH', body: JSON.stringify(patch),
    }),
  /** Owner-scoped server delete. Conversations/plans are unlinked
   *  (field_id → NULL) and retained; counts say how many were unlinked. */
  deleteField: (id: string) =>
    api<{
      success: boolean; error?: string;
      unlinkedConversations?: number; unlinkedPlans?: number;
    }>(`/api/fields/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  createPlan: (plan: Record<string, unknown>) =>
    createApi<{ success: boolean; plan?: { id: string }; idempotentReplay?: boolean }>(
      'plan.create', '/api/plans', plan),
  profile: () =>
    api<{ success: boolean; user?: ProfileUser; usage?: ProfileUsage; fields?: ProfileField[]; error?: string }>(
      '/api/profile'),
  updateName: (name: string) =>
    api<{ success: boolean; user?: ProfileUser; error?: string }>('/api/profile', {
      method: 'PATCH', body: JSON.stringify({ name }),
    }),
  getSettings: () =>
    api<{ success: boolean; settings?: AccountSettings; error?: string }>(
      '/api/profile/settings'),
  updateSettings: (patch: SettingsPatch) =>
    api<{ success: boolean; settings?: AccountSettings; error?: string }>(
      '/api/profile/settings', {
        method: 'PATCH', body: JSON.stringify(patch),
      }),
  changePassword: (currentPassword: string, newPassword: string) =>
    api<{ success: boolean; revokedSessions?: number; error?: string }>(
      '/api/profile/password', {
        method: 'POST', body: JSON.stringify({ currentPassword, newPassword }),
      }),
  deleteAccount: (password: string | null) =>
    api<{ success: boolean; error?: string }>('/api/profile', {
      method: 'DELETE', body: JSON.stringify({ confirm: 'DELETE', password }),
    }),
  clearServerConversations: () =>
    api<{ success: boolean; deletedConversations?: number; error?: string }>(
      '/api/profile/conversations', {
        method: 'DELETE', body: JSON.stringify({ confirm: 'CLEAR' }),
      }),
  /** Raw export download (not JSON-wrapped); caller saves the blob. */
  exportData: async (): Promise<{ status: number; blob: Blob | null }> => {
    const res = await fetch('/api/profile/export', { headers: { ...csrfHeaders() } });
    return { status: res.status, blob: res.ok ? await res.blob() : null };
  },
};
