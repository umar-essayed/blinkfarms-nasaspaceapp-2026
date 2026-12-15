// Browser client for the first-party account API (email/password + DB
// session cookie). The session cookie is httpOnly; mutations send the
// double-submit CSRF token from the readable blinkfarms_csrf cookie.
export interface AccountUser {
  id: string; email: string; name: string; role: 'farmer';
  authProvider: string; onboardingCompleted: boolean;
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
    api<{ success: boolean; fields?: AccountField[] }>('/api/fields'),
  createField: (field: Record<string, unknown>) =>
    api<{ success: boolean; field?: AccountField }>('/api/fields', {
      method: 'POST', body: JSON.stringify(field),
    }),
  updateField: (id: string, patch: Record<string, unknown>) =>
    api<{ success: boolean; field?: AccountField }>(`/api/fields/${id}`, {
      method: 'PATCH', body: JSON.stringify(patch),
    }),
  createPlan: (plan: Record<string, unknown>) =>
    api<{ success: boolean; plan?: { id: string } }>('/api/plans', {
      method: 'POST', body: JSON.stringify(plan),
    }),
};
