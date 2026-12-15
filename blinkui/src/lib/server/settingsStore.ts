// Account settings persistence. Owner-scoped like every other store:
// the row is keyed by the session user's id, so one account can never
// read or write another's settings. Validation lives in
// lib/settings.ts (shared with the client); this module only stores
// already-validated patches and sanitises on the way out, so a corrupt
// row degrades to "never set", never to an invented preference.
import { getDb, type DbValue } from './db';
import { nowIso } from './auth';
import {
  EMPTY_SETTINGS,
  sanitizeSettings,
  type AccountSettings,
  type SettingsPatch,
} from '../settings';

export async function getSettings(ownerId: string): Promise<AccountSettings> {
  const db = await getDb();
  const rows = await db.query(
    'SELECT lang, area_unit, tts_autoplay, goal FROM user_settings WHERE owner_id = $1',
    [ownerId]
  );
  if (!rows.length) return { ...EMPTY_SETTINGS };
  const r = rows[0];
  return sanitizeSettings({
    lang: r.lang,
    areaUnit: r.area_unit,
    ttsAutoplay:
      r.tts_autoplay === null || r.tts_autoplay === undefined
        ? null
        : Number(r.tts_autoplay) === 1,
    goal: r.goal,
  });
}

const COLUMN: Record<keyof AccountSettings, string> = {
  lang: 'lang',
  areaUnit: 'area_unit',
  ttsAutoplay: 'tts_autoplay',
  goal: 'goal',
};

const toDbValue = (key: keyof AccountSettings, v: AccountSettings[keyof AccountSettings]): DbValue =>
  key === 'ttsAutoplay' ? (v === null ? null : v ? 1 : 0) : (v as DbValue);

/**
 * Upsert a validated patch; returns the full stored settings. Only the
 * patched columns are written (ON CONFLICT … DO UPDATE of those
 * columns), so two devices changing different settings at once cannot
 * clobber each other, and a first write cannot duplicate or 500.
 */
export async function updateSettings(
  ownerId: string,
  patch: SettingsPatch
): Promise<AccountSettings> {
  const db = await getDb();
  const keys = (Object.keys(patch) as Array<keyof AccountSettings>).filter(
    (k) => k in COLUMN
  );
  const insertCols = ['owner_id', ...keys.map((k) => COLUMN[k]), 'updated_at'];
  const values: DbValue[] = [
    ownerId,
    ...keys.map((k) => toDbValue(k, patch[k] ?? null)),
    nowIso(),
  ];
  const placeholders = values.map((_v, i) => `$${i + 1}`).join(', ');
  const updates = [
    ...keys.map((k) => `${COLUMN[k]} = excluded.${COLUMN[k]}`),
    'updated_at = excluded.updated_at',
  ].join(', ');
  await db.query(
    `INSERT INTO user_settings (${insertCols.join(', ')}) VALUES (${placeholders})
     ON CONFLICT(owner_id) DO UPDATE SET ${updates}`,
    values
  );
  return getSettings(ownerId);
}
