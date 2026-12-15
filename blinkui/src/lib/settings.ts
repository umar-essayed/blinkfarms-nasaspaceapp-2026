// Account settings contract — language, area unit, read-aloud (TTS),
// goal. One definition shared by the API, the DB store, and the client
// sync, so validation can never drift between them.
//
// Storage + conflict rule (documented, enforced in settingsClient):
// - Signed in: settings live on the ACCOUNT (user_settings table) and
//   are restored on any browser/device after sign-in.
// - Signed out: the device copy (localStorage) is the only store.
// - On sign-in / app open, the ACCOUNT WINS per field: any field set on
//   the account overwrites the device copy. A field never set on the
//   account keeps the device value, and that device value is uploaded
//   once (first-sign-in migration) so the next device restores it.
// - An explicit change on any signed-in device writes the account
//   immediately (last write wins); the device copy is updated too.
// - Null = never set. Nothing here invents a preference the user did
//   not choose; display defaults (ar / feddan / TTS off / no goal)
//   apply only at render time.

import { isAreaUnit, type AreaUnit } from './units';
import { USER_GOALS, type UserGoal } from './flow';

export type SettingsLang = 'ar' | 'en';

export interface AccountSettings {
  lang: SettingsLang | null;
  areaUnit: AreaUnit | null;
  ttsAutoplay: boolean | null;
  goal: UserGoal | null;
}

export const EMPTY_SETTINGS: AccountSettings = {
  lang: null,
  areaUnit: null,
  ttsAutoplay: null,
  goal: null,
};

export type SettingsPatch = Partial<AccountSettings>;

const isLang = (v: unknown): v is SettingsLang => v === 'ar' || v === 'en';
const isGoal = (v: unknown): v is UserGoal =>
  typeof v === 'string' && (USER_GOALS as string[]).includes(v);

/**
 * Validate an untrusted settings patch. Unknown keys are rejected (a
 * typo must fail loudly, not silently drop), null clears a field back
 * to "never set", and an empty patch is invalid.
 */
export function validateSettingsPatch(
  raw: unknown
): { ok: true; patch: SettingsPatch } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'settings_not_an_object' };
  }
  const src = raw as Record<string, unknown>;
  const patch: SettingsPatch = {};
  for (const [key, value] of Object.entries(src)) {
    switch (key) {
      case 'lang':
        if (value !== null && !isLang(value)) return { ok: false, error: 'invalid_lang' };
        patch.lang = value as SettingsLang | null;
        break;
      case 'areaUnit':
        if (value !== null && !isAreaUnit(value)) return { ok: false, error: 'invalid_area_unit' };
        patch.areaUnit = value as AreaUnit | null;
        break;
      case 'ttsAutoplay':
        if (value !== null && typeof value !== 'boolean') {
          return { ok: false, error: 'invalid_tts_autoplay' };
        }
        patch.ttsAutoplay = value as boolean | null;
        break;
      case 'goal':
        if (value !== null && !isGoal(value)) return { ok: false, error: 'invalid_goal' };
        patch.goal = value as UserGoal | null;
        break;
      default:
        return { ok: false, error: `unknown_setting:${key.slice(0, 40)}` };
    }
  }
  if (!Object.keys(patch).length) return { ok: false, error: 'empty_patch' };
  return { ok: true, patch };
}

/** Sanitise a stored/returned settings object; bad values become null. */
export function sanitizeSettings(raw: unknown): AccountSettings {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_SETTINGS };
  const src = raw as Record<string, unknown>;
  return {
    lang: isLang(src.lang) ? src.lang : null,
    areaUnit: isAreaUnit(src.areaUnit) ? src.areaUnit : null,
    ttsAutoplay: typeof src.ttsAutoplay === 'boolean' ? src.ttsAutoplay : null,
    goal: isGoal(src.goal) ? src.goal : null,
  };
}

/**
 * Resolve account vs device per the documented rule: account wins where
 * set; device fills the gaps. `upload` is the patch of device values
 * the account does not have yet (first-sign-in migration), or null
 * when there is nothing to upload.
 */
export function resolveSettings(
  account: AccountSettings,
  device: AccountSettings
): { resolved: AccountSettings; upload: SettingsPatch | null } {
  const resolved: AccountSettings = {
    lang: account.lang ?? device.lang,
    areaUnit: account.areaUnit ?? device.areaUnit,
    ttsAutoplay: account.ttsAutoplay ?? device.ttsAutoplay,
    goal: account.goal ?? device.goal,
  };
  const upload: SettingsPatch = {};
  (Object.keys(EMPTY_SETTINGS) as Array<keyof AccountSettings>).forEach((k) => {
    if (account[k] === null && device[k] !== null) {
      (upload as unknown as Record<string, unknown>)[k] = device[k];
    }
  });
  return { resolved, upload: Object.keys(upload).length ? upload : null };
}
