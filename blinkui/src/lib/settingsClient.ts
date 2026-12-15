'use client';

// Client side of account-settings sync (contract + conflict rule in
// lib/settings.ts). The account wins on sign-in/app-open; explicit
// changes write device + account; signed-out stays device-only.

import { accountApi } from './accountClient';
import { ownerLangKey, ownerScopeKey } from './chatScope';
import {
  FLOW_KEYS,
  readAuthProfile,
  readOnboarding,
  writeLang,
  writeOnboarding,
} from './flow';
import {
  resolveSettings,
  sanitizeSettings,
  type AccountSettings,
  type SettingsPatch,
} from './settings';
import { AREA_UNIT_KEY, isAreaUnit, writeAreaUnit } from './units';
import { TTS_AUTOPLAY_KEY, writeTtsAutoplay } from './voice';

/** Fired after device settings change (sync apply or explicit update). */
export const SETTINGS_EVENT = 'blinkfarms:settings';

function raw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function ownerKey(): string | null {
  return ownerScopeKey(readAuthProfile());
}

/** Device copy, distinguishing "never set" (null) from a chosen value. */
export function readDeviceSettings(): AccountSettings {
  const owner = ownerKey();
  const langRaw = (owner ? raw(ownerLangKey(owner)) : null) ?? raw(FLOW_KEYS.lang);
  const unitRaw = raw(AREA_UNIT_KEY);
  const ttsRaw = raw(TTS_AUTOPLAY_KEY);
  return {
    lang: langRaw === 'ar' || langRaw === 'en' ? langRaw : null,
    areaUnit: isAreaUnit(unitRaw) ? unitRaw : null,
    ttsAutoplay: ttsRaw === '1' ? true : ttsRaw === '0' ? false : null,
    goal: readOnboarding().goal,
  };
}

/** Write resolved settings into the device copy + notify listeners. */
export function applySettingsToDevice(settings: AccountSettings): void {
  if (settings.lang) {
    writeLang(settings.lang);
    const owner = ownerKey();
    try {
      if (owner) localStorage.setItem(ownerLangKey(owner), settings.lang);
    } catch {
      /* best-effort */
    }
  }
  if (settings.areaUnit) writeAreaUnit(settings.areaUnit);
  if (settings.ttsAutoplay !== null) {
    try {
      writeTtsAutoplay(window.localStorage, settings.ttsAutoplay);
    } catch {
      /* best-effort */
    }
  }
  if (settings.goal && readOnboarding().goal !== settings.goal) {
    writeOnboarding({ ...readOnboarding(), goal: settings.goal });
  }
  try {
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT, { detail: settings }));
  } catch {
    /* non-browser */
  }
}

let inFlight: Promise<AccountSettings | null> | null = null;
let lastSyncAt = 0;
const SYNC_THROTTLE_MS = 30_000;

/**
 * Pull account settings and apply the conflict rule. Returns the
 * resolved settings, or null when signed out / unreachable (device
 * copy stands). Throttled + deduped so every page mount can call it;
 * `force` is for the moment right after sign-in.
 */
export function syncAccountSettings(opts?: { force?: boolean }): Promise<AccountSettings | null> {
  if (inFlight) return inFlight;
  if (!opts?.force && Date.now() - lastSyncAt < SYNC_THROTTLE_MS) {
    return Promise.resolve(null);
  }
  inFlight = (async () => {
    try {
      const { status, data } = await accountApi.getSettings();
      if (status !== 200) return null; // signed out: device-only
      lastSyncAt = Date.now();
      const account = sanitizeSettings(data.settings);
      const { resolved, upload } = resolveSettings(account, readDeviceSettings());
      applySettingsToDevice(resolved);
      if (upload) {
        // First sign-in on an account with unset fields: migrate the
        // device choices up so the next device restores them.
        await accountApi.updateSettings(upload).catch(() => undefined);
      }
      return resolved;
    } catch {
      return null;
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/**
 * Explicit user change: device copy immediately, account copy when
 * signed in (fire-and-forget; the next sync reconciles — account wins,
 * and this change is what the account will hold once the PATCH lands).
 */
export function updateSetting(patch: SettingsPatch): void {
  const merged = readDeviceSettings();
  (Object.keys(patch) as Array<keyof AccountSettings>).forEach((k) => {
    (merged as unknown as Record<string, unknown>)[k] = patch[k] ?? null;
  });
  applySettingsToDevice(merged);
  if (!readAuthProfile()) return; // signed out: device-only, no request
  void accountApi.updateSettings(patch).catch(() => undefined);
}
