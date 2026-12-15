// Account-settings contract tests. Run: npm run test:units (compiles first)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_SETTINGS,
  resolveSettings,
  sanitizeSettings,
  validateSettingsPatch,
} from '../.test-dist/settings.js';

test('validate: good patch passes, null clears, unknown/invalid rejected', () => {
  assert.deepEqual(
    validateSettingsPatch({ lang: 'en', areaUnit: 'hectare', ttsAutoplay: true, goal: 'rotation' }),
    { ok: true, patch: { lang: 'en', areaUnit: 'hectare', ttsAutoplay: true, goal: 'rotation' } }
  );
  assert.deepEqual(validateSettingsPatch({ areaUnit: null }), { ok: true, patch: { areaUnit: null } });
  assert.equal(validateSettingsPatch({ areaUnit: 'acre' }).ok, false);
  assert.equal(validateSettingsPatch({ lang: 'fr' }).ok, false);
  assert.equal(validateSettingsPatch({ ttsAutoplay: 'yes' }).ok, false);
  assert.equal(validateSettingsPatch({ goal: 'profit' }).ok, false);
  assert.equal(validateSettingsPatch({ theme: 'dark' }).ok, false);
  assert.equal(validateSettingsPatch({}).ok, false);
  assert.equal(validateSettingsPatch(null).ok, false);
  assert.equal(validateSettingsPatch('hectare').ok, false);
});

test('sanitize: corrupt stored values become null (never invented)', () => {
  assert.deepEqual(sanitizeSettings(null), EMPTY_SETTINGS);
  assert.deepEqual(
    sanitizeSettings({ lang: 'xx', areaUnit: 'hectare', ttsAutoplay: 1, goal: 'chat' }),
    { lang: null, areaUnit: 'hectare', ttsAutoplay: null, goal: 'chat' }
  );
});

test('conflict rule: account wins where set, device fills gaps + uploads', () => {
  const account = { lang: 'en', areaUnit: 'hectare', ttsAutoplay: null, goal: null };
  const device = { lang: 'ar', areaUnit: 'sqm', ttsAutoplay: true, goal: 'irrigation' };
  const { resolved, upload } = resolveSettings(account, device);
  assert.deepEqual(resolved, { lang: 'en', areaUnit: 'hectare', ttsAutoplay: true, goal: 'irrigation' });
  assert.deepEqual(upload, { ttsAutoplay: true, goal: 'irrigation' });
});

test('conflict rule: empty account migrates device up; full account uploads nothing', () => {
  const device = { lang: 'ar', areaUnit: 'feddan', ttsAutoplay: false, goal: null };
  const first = resolveSettings(EMPTY_SETTINGS, device);
  assert.deepEqual(first.resolved, device);
  assert.deepEqual(first.upload, { lang: 'ar', areaUnit: 'feddan', ttsAutoplay: false });

  const full = { lang: 'en', areaUnit: 'sqm', ttsAutoplay: true, goal: 'chat' };
  const again = resolveSettings(full, device);
  assert.deepEqual(again.resolved, full);
  assert.equal(again.upload, null);
});
