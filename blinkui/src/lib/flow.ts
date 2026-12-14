// ==============================================================================
// BlinkFarms — journey flow contract (single source of truth for routing state)
//
// Flow: landing (/) → register/login (/login) → onboarding (/onboarding,
// 3 steps, skippable + resumable) → draw field boundary (/fields/new) →
// dashboard (/dashboard) → rotation (/dashboard?tab=rotation) → chat (/chat).
//
// Honesty limits:
// - Everything here is localStorage on this device. Nothing syncs to a server
//   yet, and the UI must say so wherever it shows this state.
// - A stored profile is display data, not proof of a session. Real auth proof
//   is the Supabase session / server-issued Google cookie; server APIs are
//   responsible for enforcing it. `readAuthProfile` only decides which screen
//   to show, never whether data may be trusted.
// - Corrupt stored state resolves to "not started / no field", never to an
//   invented default.
// ==============================================================================

export const FLOW_KEYS = {
  lang: 'blinkfarms_lang',
  authUser: 'blinkfarms_auth_user',
  onboarding: 'blinkfarms_onboarding_v1',
  legacyStory: 'blinkfarms_story_v3',
  selectedPreset: 'blinkfarms_selected_preset',
  customPolygon: 'blinkfarms_custom_polygon',
  customName: 'blinkfarms_custom_name',
  customArea: 'blinkfarms_custom_area',
  customSavedAt: 'blinkfarms_custom_saved_at',
} as const;

export type OnboardingStatus = 'not_started' | 'in_progress' | 'skipped' | 'done';
export type UserGoal = 'irrigation' | 'rotation' | 'weather' | 'chat';

export interface OnboardingState {
  status: OnboardingStatus;
  /** 0-based step the user last reached; resume returns here. */
  step: number;
  goal: UserGoal | null;
  updatedAt: string | null;
}

export const ONBOARDING_STEP_COUNT = 3;
export const USER_GOALS: UserGoal[] = ['irrigation', 'rotation', 'weather', 'chat'];

const NOT_STARTED: OnboardingState = {
  status: 'not_started',
  step: 0,
  goal: null,
  updatedAt: null,
};

function isGoal(v: unknown): v is UserGoal {
  return typeof v === 'string' && (USER_GOALS as string[]).includes(v);
}

function clampStep(v: unknown): number {
  const n = typeof v === 'number' ? Math.trunc(v) : 0;
  if (!Number.isFinite(n)) return 0;
  return Math.min(Math.max(n, 0), ONBOARDING_STEP_COUNT - 1);
}

/**
 * Parse stored onboarding state. `legacyStorySeen` migrates users who saw the
 * old pre-login story slides: they are not forced through onboarding again,
 * but the goal stays null (we never collected it) and settings can set it.
 */
export function parseOnboarding(
  raw: string | null,
  legacyStorySeen: boolean
): OnboardingState {
  if (!raw) {
    return legacyStorySeen
      ? { status: 'done', step: ONBOARDING_STEP_COUNT - 1, goal: null, updatedAt: null }
      : { ...NOT_STARTED };
  }
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p !== 'object') return { ...NOT_STARTED };
    const status: OnboardingStatus =
      p.status === 'in_progress' || p.status === 'skipped' || p.status === 'done'
        ? p.status
        : 'not_started';
    return {
      status,
      step: clampStep(p.step),
      goal: isGoal(p.goal) ? p.goal : null,
      updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : null,
    };
  } catch {
    return { ...NOT_STARTED };
  }
}

/** Only same-origin absolute paths may be honoured as a post-login target. */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  // Never bounce back into the auth/onboarding screens via `next`.
  if (raw === '/login' || raw.startsWith('/login?') || raw.startsWith('/login/')) return null;
  return raw;
}

/** Where the user's stated goal lands them once setup is over. */
export function goalRoute(goal: UserGoal | null): string {
  if (goal === 'rotation') return '/dashboard?tab=rotation';
  if (goal === 'chat') return '/chat';
  return '/dashboard';
}

/**
 * First screen after a successful sign-in/registration.
 * Unfinished onboarding wins over `next` — but a skipped onboarding is a
 * decision, not an unfinished state, so it never re-traps the user.
 */
export function routeAfterAuth(
  onboarding: OnboardingState,
  nextParam: string | null | undefined
): string {
  if (onboarding.status === 'not_started' || onboarding.status === 'in_progress') {
    return '/onboarding';
  }
  return safeNextPath(nextParam) ?? '/dashboard';
}

export interface SetupItem {
  id: 'account' | 'onboarding' | 'field';
  done: boolean;
  href: string;
}

/** Real setup progress: account → onboarding → drawn field. No fake percent. */
export function setupChecklist(input: {
  hasAccount: boolean;
  onboarding: OnboardingState;
  hasCustomField: boolean;
}): { items: SetupItem[]; doneCount: number; total: number; complete: boolean } {
  const items: SetupItem[] = [
    { id: 'account', done: input.hasAccount, href: '/login' },
    {
      id: 'onboarding',
      done: input.onboarding.status === 'done',
      href: '/onboarding',
    },
    { id: 'field', done: input.hasCustomField, href: '/fields/new' },
  ];
  const doneCount = items.filter((i) => i.done).length;
  return { items, doneCount, total: items.length, complete: doneCount === items.length };
}

// ---------------------------------------------------------------------------
// Storage helpers (browser only; every access is guarded — private mode and
// disabled storage must degrade to "unavailable", not crash a page).
// ---------------------------------------------------------------------------

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* state still applies for this visit; persistence is best-effort */
  }
}

function remove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function readLang(): 'ar' | 'en' {
  return read(FLOW_KEYS.lang) === 'en' ? 'en' : 'ar';
}

export function writeLang(lang: 'ar' | 'en'): void {
  write(FLOW_KEYS.lang, lang);
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
}

export interface AuthProfile {
  id?: string;
  name?: string;
  email?: string;
  authProvider?: string;
}

/**
 * Display profile recorded after real Supabase/Google verification.
 * Returns null for anything else (including legacy demo profiles).
 */
export function readAuthProfile(): AuthProfile | null {
  const raw = read(FLOW_KEYS.authUser);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!['supabase','google','password','email'].includes(p?.authProvider) && !(p?.id && p?.email)) return null;
    return p as AuthProfile;
  } catch {
    return null;
  }
}

export function readOnboarding(): OnboardingState {
  return parseOnboarding(read(FLOW_KEYS.onboarding), read(FLOW_KEYS.legacyStory) === 'true');
}

export function writeOnboarding(state: OnboardingState): OnboardingState {
  const next: OnboardingState = {
    ...state,
    step: clampStep(state.step),
    updatedAt: new Date().toISOString(),
  };
  write(FLOW_KEYS.onboarding, JSON.stringify(next));
  if (next.status === 'done') write(FLOW_KEYS.legacyStory, 'true');
  return next;
}

export interface CustomField {
  name: string | null;
  polygon: [number, number][];
  /** Area the app stored at save time; recompute from polygon when showing. */
  storedAreaFeddan: number | null;
  /** ISO time the boundary was saved on this device; null for legacy saves. */
  savedAt: string | null;
}

export type CustomFieldResult =
  | { kind: 'none' }
  | { kind: 'corrupt' }
  | { kind: 'ok'; field: CustomField };

export function readCustomField(): CustomFieldResult {
  const raw = read(FLOW_KEYS.customPolygon);
  if (!raw) return { kind: 'none' };
  try {
    const poly = JSON.parse(raw);
    const valid =
      Array.isArray(poly) &&
      poly.length >= 3 &&
      poly.every(
        (pt: unknown) =>
          Array.isArray(pt) &&
          Number.isFinite(pt[0]) &&
          Number.isFinite(pt[1]) &&
          (pt[0] as number) >= -90 &&
          (pt[0] as number) <= 90 &&
          (pt[1] as number) >= -180 &&
          (pt[1] as number) <= 180
      );
    if (!valid) return { kind: 'corrupt' };
    const area = Number(read(FLOW_KEYS.customArea));
    return {
      kind: 'ok',
      field: {
        name: read(FLOW_KEYS.customName),
        polygon: poly as [number, number][],
        storedAreaFeddan: Number.isFinite(area) && area > 0 ? area : null,
        savedAt: read(FLOW_KEYS.customSavedAt),
      },
    };
  } catch {
    return { kind: 'corrupt' };
  }
}

/** Persist a user-drawn boundary and make it the selected field. */
export function saveCustomField(input: {
  name: string;
  polygon: [number, number][];
  areaFeddan: number;
}): void {
  write(FLOW_KEYS.selectedPreset, 'custom');
  write(FLOW_KEYS.customPolygon, JSON.stringify(input.polygon));
  write(FLOW_KEYS.customName, input.name);
  if (input.areaFeddan > 0) write(FLOW_KEYS.customArea, String(input.areaFeddan));
  write(FLOW_KEYS.customSavedAt, new Date().toISOString());
}

export function clearCustomField(): void {
  remove(FLOW_KEYS.customPolygon);
  remove(FLOW_KEYS.customName);
  remove(FLOW_KEYS.customArea);
  remove(FLOW_KEYS.customSavedAt);
  if (read(FLOW_KEYS.selectedPreset) === 'custom') remove(FLOW_KEYS.selectedPreset);
}

export function selectSampleField(presetId: string): void {
  write(FLOW_KEYS.selectedPreset, presetId);
}

export function readSelectedPresetId(): string | null {
  return read(FLOW_KEYS.selectedPreset);
}
