// ==============================================================================
// BlinkFarms — journey flow contract (single source of truth for routing state)
//
// Flow: landing (/) → register/login (/login) → onboarding (/onboarding,
// 2 steps, skippable + resumable) → draw field boundary (/fields/new) →
// dashboard (/dashboard) → rotation (/dashboard?tab=rotation) → chat (/chat).
//
// Honesty limits:
// - The device copy below is localStorage on this device; the account copy
//   lives on the server (see lib/fieldSync.ts for the boot/sync contract:
//   owned device field → newest account field → labelled sample only when
//   the account is confirmed to have no fields).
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
  customCrop: 'blinkfarms_custom_crop',
  customPlantingDate: 'blinkfarms_custom_planting_date',
  fieldOwner: 'blinkfarms_field_owner',
  // Server record id this device copy mirrors; null/absent = device-only
  // (legacy) field. Identity is this id, never name+polygon matching.
  customAccountId: 'blinkfarms_custom_account_id',
} as const;

// Current-crop options for a field. Ids are engine catalog ids
// (blinkengine/fao_categorized_crops.json) — the decision path sends the
// id as crop_id, so an id the catalog does not know would silently kill
// root depth / ETc. Never add an id here that is not in the catalog.
export const FIELD_CROPS: { id: string; ar: string; en: string }[] = [
  { id: 'wheat', ar: 'قمح', en: 'Wheat' },
  { id: 'maize', ar: 'ذرة صفراء/بيضاء', en: 'Maize' },
  { id: 'rice', ar: 'أرز', en: 'Rice' },
  { id: 'clover_berseem', ar: 'برسيم', en: 'Clover (berseem)' },
  { id: 'sugar_beet', ar: 'بنجر سكر', en: 'Sugar beet' },
  { id: 'potato', ar: 'بطاطس', en: 'Potato' },
  { id: 'tomato', ar: 'طماطم', en: 'Tomato' },
  { id: 'onion', ar: 'بصل', en: 'Onion' },
  { id: 'cotton', ar: 'قطن', en: 'Cotton' },
  { id: 'faba_bean', ar: 'فول بلدي', en: 'Faba bean' },
  { id: 'barley', ar: 'شعير', en: 'Barley' },
  { id: 'sorghum', ar: 'ذرة رفيعة', en: 'Sorghum' },
  { id: 'soybean', ar: 'فول صويا', en: 'Soybean' },
  { id: 'peanut', ar: 'فول سوداني', en: 'Peanut' },
  { id: 'sunflower', ar: 'عباد شمس', en: 'Sunflower' },
  { id: 'garlic', ar: 'ثوم', en: 'Garlic' },
  { id: 'cucumber', ar: 'خيار', en: 'Cucumber' },
  { id: 'pepper', ar: 'فلفل', en: 'Pepper' },
  { id: 'eggplant', ar: 'باذنجان', en: 'Eggplant' },
  { id: 'watermelon', ar: 'بطيخ', en: 'Watermelon' },
  { id: 'alfalfa', ar: 'برسيم حجازي', en: 'Alfalfa' },
  { id: 'sugarcane', ar: 'قصب سكر', en: 'Sugarcane' },
  { id: 'citrus', ar: 'موالح', en: 'Citrus' },
  { id: 'olive', ar: 'زيتون', en: 'Olive' },
  { id: 'date_palm', ar: 'نخيل بلح', en: 'Date palm' },
  { id: 'grape', ar: 'عنب', en: 'Grape' },
  { id: 'mango', ar: 'مانجو', en: 'Mango' },
  { id: 'banana', ar: 'موز', en: 'Banana' },
];

export function isFieldCropId(v: unknown): v is string {
  return typeof v === 'string' && FIELD_CROPS.some((c) => c.id === v);
}

export function fieldCropLabel(id: string | null, ar: boolean): string | null {
  const crop = FIELD_CROPS.find((c) => c.id === id);
  return crop ? (ar ? crop.ar : crop.en) : null;
}

/**
 * A planting date the engine can use: real ISO calendar date, not in the
 * future (a future date would make days-after-planting negative), not
 * absurdly old. Anything else is "not entered" — never guessed.
 */
export function parsePlantingDate(raw: unknown, today = new Date()): string | null {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const d = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) return null;
  const todayIso = today.toISOString().slice(0, 10);
  if (raw > todayIso || raw < '1990-01-01') return null;
  return raw;
}

/** Crop + planting date as stored in an account field's wizard blob. */
export function parseFieldCrop(wizard: unknown): {
  cropId: string | null;
  plantingDate: string | null;
} {
  if (!wizard || typeof wizard !== 'object') return { cropId: null, plantingDate: null };
  const w = wizard as Record<string, unknown>;
  return {
    cropId: isFieldCropId(w.currentCropId) ? w.currentCropId : null,
    plantingDate: parsePlantingDate(w.plantingDate),
  };
}

// --- rotation wizard answers, tied to a field identity ---------------------
// Answers belong to ONE field: the device copy is keyed by field identity
// so switching fields never applies another field's answers. Identity is
// the account field id when the field has a server record (stable across
// renames and boundary edits — the old name+polygon hash orphaned answers
// on every edit); sample preset id for samples; name+boundary hash only
// for legacy device-only fields. When the field exists in the account,
// the same answers are also stored on its server record
// (fields.wizard_json.rotationWizard + priorities_json) by the dashboard.
export function rotationWizardFieldKey(input: {
  accountFieldId?: string | null;
  presetId?: string | null;
  name?: string | null;
  polygon?: unknown;
}): string {
  if (input.accountFieldId) return `account:${input.accountFieldId}`;
  if (input.presetId && input.presetId !== 'custom') return `preset:${input.presetId}`;
  const raw = `${input.name ?? ''}|${JSON.stringify(input.polygon ?? null)}`;
  let hash = 5381;
  for (let i = 0; i < raw.length; i += 1) hash = ((hash << 5) + hash + raw.charCodeAt(i)) >>> 0;
  return `custom:${hash.toString(36)}`;
}

export function rotationWizardStorageKey(fieldKey: string): string {
  return `blinkfarms_rotation_wizard:${fieldKey}`;
}

export interface StoredRotationWizard {
  answers: Record<string, unknown>;
  priorities: Record<string, unknown> | null;
  overrides: Record<string, unknown> | null;
}

export function parseStoredRotationWizard(raw: string | null): StoredRotationWizard | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const answers = (parsed as Record<string, unknown>).answers;
    if (!answers || typeof answers !== 'object') return null;
    const rec = parsed as Record<string, unknown>;
    return {
      answers: answers as Record<string, unknown>,
      priorities: (rec.priorities && typeof rec.priorities === 'object')
        ? rec.priorities as Record<string, unknown> : null,
      overrides: (rec.overrides && typeof rec.overrides === 'object')
        ? rec.overrides as Record<string, unknown> : null,
    };
  } catch {
    return null;
  }
}

/** Rotation wizard answers stored on an account field record, if any. */
export function parseAccountRotationWizard(wizard: unknown): Record<string, unknown> | null {
  if (!wizard || typeof wizard !== 'object') return null;
  const answers = (wizard as Record<string, unknown>).rotationWizard;
  return answers && typeof answers === 'object'
    ? answers as Record<string, unknown> : null;
}

export type OnboardingStatus = 'not_started' | 'in_progress' | 'skipped' | 'done';
export type UserGoal = 'irrigation' | 'rotation' | 'weather' | 'chat';

export interface OnboardingState {
  status: OnboardingStatus;
  /** 0-based step the user last reached; resume returns here. */
  step: number;
  goal: UserGoal | null;
  updatedAt: string | null;
}

// Two screens only (r12): goal, then draw. The old honesty-only first
// screen repeated the landing and cost a tap with no input; its chips
// now sit small under the goal tiles. Stored step 2 clamps to 1.
export const ONBOARDING_STEP_COUNT = 2;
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
  /** Server record this copy mirrors; null = device-only (legacy) field. */
  accountFieldId: string | null;
  polygon: [number, number][];
  /** Area the app stored at save time; recompute from polygon when showing. */
  storedAreaFeddan: number | null;
  /** ISO time the boundary was saved on this device; null for legacy saves. */
  savedAt: string | null;
  /** User-entered current crop (engine catalog id); null = not entered. */
  cropId: string | null;
  /** User-entered planting date (ISO); null = ETc stays unavailable. */
  plantingDate: string | null;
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
        accountFieldId: read(FLOW_KEYS.customAccountId),
        polygon: poly as [number, number][],
        storedAreaFeddan: Number.isFinite(area) && area > 0 ? area : null,
        savedAt: read(FLOW_KEYS.customSavedAt),
        cropId: isFieldCropId(read(FLOW_KEYS.customCrop))
          ? read(FLOW_KEYS.customCrop)
          : null,
        plantingDate: parsePlantingDate(read(FLOW_KEYS.customPlantingDate)),
      },
    };
  } catch {
    return { kind: 'corrupt' };
  }
}

/**
 * Persist a user-drawn boundary and make it the selected field.
 * Crop/planting date belong to THIS field: saving a field without them
 * clears any previous field's values, so a switch can never apply the
 * old field's crop (and its ETc) to the new one.
 */
/** Stable owner scope for a profile; null when it carries no identity. */
export function fieldOwnerKey(
  profile: { id?: unknown; email?: unknown } | null | undefined
): string | null {
  if (!profile) return null;
  const id = typeof profile.id === 'string' ? profile.id.trim() : '';
  if (id) return `id:${id}`;
  const email = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
  return email ? `email:${email}` : null;
}

/**
 * The single device slot belongs to whoever saved it. Another signed-in
 * user must neither see it nor overwrite/erase it (device hand-over):
 * writes and clears refuse while the slot is tagged to someone else.
 * Legacy untagged copies are claimable by the current user.
 */
export function deviceSlotOwnedByOther(): boolean {
  const tag = read(FLOW_KEYS.fieldOwner);
  if (!tag) return false;
  return tag !== fieldOwnerKey(readAuthProfile());
}

export function saveCustomField(input: {
  name: string;
  polygon: [number, number][];
  areaFeddan: number;
  cropId?: string | null;
  plantingDate?: string | null;
  accountFieldId?: string | null;
}): boolean {
  return saveFieldSelection({ ...input, polygon: input.polygon });
}

/**
 * Persist the selected field on this device. Polygon may be null for an
 * account field that has a point but no drawn boundary yet — the account
 * id + name + crop still identify it, and no boundary is invented.
 * Returns false (writing nothing) when the slot belongs to another user.
 */
export function saveFieldSelection(input: {
  name: string;
  polygon: [number, number][] | null;
  areaFeddan: number | null;
  cropId?: string | null;
  plantingDate?: string | null;
  accountFieldId?: string | null;
}): boolean {
  if (deviceSlotOwnedByOther()) return false;
  write(FLOW_KEYS.selectedPreset, 'custom');
  // Tag the device field with its owner so no page ever presents one
  // user's field (crop/date/coords) as another user's after hand-over.
  const ownerKey = fieldOwnerKey(readAuthProfile());
  if (ownerKey) write(FLOW_KEYS.fieldOwner, ownerKey);
  else remove(FLOW_KEYS.fieldOwner);
  if (input.polygon && input.polygon.length >= 3) {
    write(FLOW_KEYS.customPolygon, JSON.stringify(input.polygon));
  } else {
    remove(FLOW_KEYS.customPolygon);
  }
  write(FLOW_KEYS.customName, input.name);
  if (input.accountFieldId) write(FLOW_KEYS.customAccountId, input.accountFieldId);
  else remove(FLOW_KEYS.customAccountId);
  if (input.areaFeddan !== null && input.areaFeddan > 0) {
    write(FLOW_KEYS.customArea, String(input.areaFeddan));
  } else {
    remove(FLOW_KEYS.customArea);
  }
  write(FLOW_KEYS.customSavedAt, new Date().toISOString());
  if (isFieldCropId(input.cropId)) write(FLOW_KEYS.customCrop, input.cropId);
  else remove(FLOW_KEYS.customCrop);
  const plantingDate = parsePlantingDate(input.plantingDate);
  if (plantingDate) write(FLOW_KEYS.customPlantingDate, plantingDate);
  else remove(FLOW_KEYS.customPlantingDate);
  return true;
}

/** Update only the current field's crop/planting date (fields page edit). */
export function saveCustomFieldCrop(cropId: string | null, plantingDate: string | null): void {
  if (isFieldCropId(cropId)) write(FLOW_KEYS.customCrop, cropId);
  else remove(FLOW_KEYS.customCrop);
  const parsed = parsePlantingDate(plantingDate);
  if (parsed) write(FLOW_KEYS.customPlantingDate, parsed);
  else remove(FLOW_KEYS.customPlantingDate);
}

/** Owner scope the device field was saved under; null = legacy untagged. */
export function readFieldOwner(): string | null {
  return read(FLOW_KEYS.fieldOwner);
}

/** Account record id of the selected device field, if it has one. */
export function readCustomAccountId(): string | null {
  return read(FLOW_KEYS.customAccountId);
}

export function readCustomName(): string | null {
  return read(FLOW_KEYS.customName);
}

/**
 * Erase the device copy. Refuses (returns false, erases nothing) while
 * the slot is tagged to another user — their field survives hand-over
 * until they themselves delete it or it is confirmed gone server-side
 * under their own session.
 */
export function clearCustomField(): boolean {
  if (deviceSlotOwnedByOther()) return false;
  remove(FLOW_KEYS.fieldOwner);
  remove(FLOW_KEYS.customPolygon);
  remove(FLOW_KEYS.customName);
  remove(FLOW_KEYS.customAccountId);
  remove(FLOW_KEYS.customArea);
  remove(FLOW_KEYS.customSavedAt);
  remove(FLOW_KEYS.customCrop);
  remove(FLOW_KEYS.customPlantingDate);
  if (read(FLOW_KEYS.selectedPreset) === 'custom') remove(FLOW_KEYS.selectedPreset);
  return true;
}

export function selectSampleField(presetId: string): void {
  write(FLOW_KEYS.selectedPreset, presetId);
}

export function readSelectedPresetId(): string | null {
  return read(FLOW_KEYS.selectedPreset);
}
