'use client';

// Settings: account, preferences (language/unit/goal/read-aloud —
// stored on the account, restored after sign-in on any device),
// data-source configuration state, and local-data controls. The engine
// check is a real request with loading/error states, not a painted dot.

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';
import { checkPythonEngineHealth } from '@/lib/pythonBridgeClient';
import {
  clearCustomField,
  readCustomField,
  readOnboarding,
  writeOnboarding,
  type OnboardingState,
  type UserGoal,
} from '@/lib/flow';
import { AppHeader, MobileNav, PageLoading, useAppGate } from '@/components/AppNav';
import { accountApi } from '@/lib/accountClient';
import { AREA_UNITS, areaUnitLabel, readAreaUnit, type AreaUnit } from '@/lib/units';
import { SETTINGS_EVENT, updateSetting } from '@/lib/settingsClient';
import { readTtsAutoplay } from '@/lib/voice';
import {
  CHAT_LEGACY_KEYS,
  chatStorageKeys,
  clearChatLocalData,
  ownerScopeKey,
  parseMemoryNotes,
} from '@/lib/chatScope';

type EngineState =
  | { kind: 'checking' }
  | { kind: 'ok'; at: string }
  | { kind: 'error'; at: string; detail: string };

const GOAL_LABELS: Record<UserGoal, [string, string]> = {
  irrigation: ['الري', 'Irrigation'],
  rotation: ['الدورة', 'Rotation'],
  weather: ['الطقس', 'Weather'],
  chat: ['المساعد', 'Assistant'],
};

export default function SettingsPage() {
  const router = useRouter();
  const { ready, lang, toggleLang, profile } = useAppGate('/settings');
  const ar = lang === 'ar';
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null);
  const [unit, setUnit] = useState<AreaUnit>('feddan');
  const [ttsAutoplay, setTtsAutoplay] = useState(false);
  const [engine, setEngine] = useState<EngineState>({ kind: 'checking' });
  const [counts, setCounts] = useState<{ chats: number | null; notes: number | null; hasField: boolean }>({ chats: null, notes: null, hasField: false });
  const [confirmClear, setConfirmClear] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshCounts = useCallback(() => {
    // Corrupt storage is "unknown", never a confident zero.
    let chats: number | null = null;
    let notes: number | null = null;
    const owner = ownerScopeKey(profile);
    try {
      const raw = owner
        ? localStorage.getItem(chatStorageKeys(owner).sessions)
        : localStorage.getItem(CHAT_LEGACY_KEYS.sessions);
      const s = JSON.parse(raw || '[]');
      if (Array.isArray(s)) chats = s.length;
    } catch { /* stays null */ }
    try {
      const raw = owner
        ? localStorage.getItem(chatStorageKeys(owner).centralMemory)
        : localStorage.getItem(CHAT_LEGACY_KEYS.centralMemory);
      notes = parseMemoryNotes(raw).length;
    } catch { /* stays null */ }
    setCounts({ chats, notes, hasField: readCustomField().kind === 'ok' });
  }, [profile]);

  const checkEngine = useCallback(async () => {
    setEngine({ kind: 'checking' });
    const res = await checkPythonEngineHealth(4000);
    const at = new Date().toLocaleTimeString(ar ? 'ar-EG-u-nu-latn' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
    });
    setEngine(
      res.healthy
        ? { kind: 'ok', at }
        : { kind: 'error', at, detail: res.error || res.status || 'unhealthy' }
    );
  }, [ar]);

  useEffect(() => {
    if (!ready) return;
    const refreshPrefs = () => {
      setOnboarding(readOnboarding());
      setUnit(readAreaUnit());
      setTtsAutoplay(readTtsAutoplay(window.localStorage));
    };
    refreshPrefs();
    refreshCounts();
    void checkEngine();
    window.addEventListener(SETTINGS_EVENT, refreshPrefs);
    return () => window.removeEventListener(SETTINGS_EVENT, refreshPrefs);
  }, [ready, refreshCounts, checkEngine]);

  if (!ready || !onboarding) return <PageLoading lang={lang} />;

  const googleConfigured = Boolean(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID);
  const onboardingLabel =
    onboarding.status === 'done'
      ? ar ? 'مكتمل' : 'Complete'
      : onboarding.status === 'skipped'
        ? ar ? `متخطى — وقفت عند خطوة ${onboarding.step + 1} من 3` : `Skipped at step ${onboarding.step + 1} of 3`
        : onboarding.status === 'in_progress'
          ? ar ? `جارٍ — خطوة ${onboarding.step + 1} من 3` : `In progress — step ${onboarding.step + 1} of 3`
          : ar ? 'لسه ما بدأش' : 'Not started';

  const clearLocal = (what: 'field' | 'chats' | 'notes') => {
    try {
      const owner = ownerScopeKey(profile);
      if (what === 'field') clearCustomField();
      if (what === 'chats') {
        localStorage.removeItem(CHAT_LEGACY_KEYS.sessions);
        localStorage.removeItem(CHAT_LEGACY_KEYS.serverConversations);
        if (owner) {
          localStorage.removeItem(chatStorageKeys(owner).sessions);
          localStorage.removeItem(chatStorageKeys(owner).serverConversations);
        }
      }
      if (what === 'notes') {
        localStorage.removeItem(CHAT_LEGACY_KEYS.centralMemory);
        localStorage.removeItem(CHAT_LEGACY_KEYS.decisions);
        if (owner) {
          localStorage.removeItem(chatStorageKeys(owner).centralMemory);
          localStorage.removeItem(chatStorageKeys(owner).decisions);
        }
      }
    } catch {
      /* storage unavailable: nothing to clear */
    }
    setConfirmClear(null);
    refreshCounts();
    setNotice(ar ? 'اتمسح من الجهاز ده.' : 'Cleared from this device.');
  };

  const logout = async () => {
    const owner = ownerScopeKey(profile);
    try {
      // End the first-party server session too — removing only the local
      // profile left the session cookie alive for the next user.
      await accountApi.logout();
    } catch { /* local cleanup still runs */ }
    try {
      await supabase?.auth.signOut();
    } catch {
      /* local profile is removed regardless */
    }
    try {
      // Chat isolation: the next user on this device inherits no chats,
      // notes, conversation map, wizard answers, or field overrides.
      clearChatLocalData(localStorage, owner);
      localStorage.removeItem('blinkfarms_auth_user');
    } catch {
      /* ignore */
    }
    router.push('/');
  };

  // Round 6: fluid sections split by hairlines, no cards.
  const section = 'border-t border-[#384536]/10 pt-5 space-y-4';
  const h2 = 'text-sm font-black text-[#243023]';
  const pill =
    'inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl text-xs font-bold active:scale-95 transition-all';
  const pillGhost = `${pill} bg-white hover:bg-[#EDE6D9] text-[#243023] border border-[#384536]/10 shadow-xs`;
  const pillSoft = `${pill} bg-[#EDE6D9] hover:bg-[#E4DBCB] text-[#243023] border border-[#384536]/10 shadow-sm`;

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] pb-24 sm:pb-12 w-full max-w-full overflow-x-hidden font-sans select-none">
      <AppHeader active="settings" lang={lang} />
      <main className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 lg:pt-8 pb-16 w-full min-w-0">
        <div className="max-w-3xl space-y-5">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-[#243023]">{ar ? 'الإعدادات' : 'Settings'}</h1>
          <p className="mt-1 text-xs font-bold text-[#576855]">
            {ar ? 'التفضيلات على حسابك وترجع على أي جهاز.' : 'Preferences live on your account and restore on any device.'}
          </p>
        </div>

        {notice && <p className="rounded-2xl bg-[#EDE6D9]/60 border border-[#384536]/10 px-4 py-3 text-xs font-bold text-[#2F6E3E]" role="status">{notice}</p>}

        <section className={section} aria-labelledby="acc">
          <h2 id="acc" className={h2}>{ar ? 'الحساب' : 'Account'}</h2>
          <dl className="divide-y divide-[#384536]/10 text-sm">
            {(
              [
                [ar ? 'الاسم' : 'Name', profile?.name || (ar ? 'غير مسجل' : 'Not recorded')],
                [ar ? 'البريد' : 'Email', profile?.email || (ar ? 'غير مسجل' : 'Not recorded')],
                [
                  ar ? 'الدخول' : 'Sign-in',
                  profile?.authProvider === 'google'
                    ? 'Google'
                    : profile?.authProvider === 'supabase'
                      ? 'Supabase'
                      : ar
                        ? 'بريد وكلمة سر'
                        : 'Email & password',
                ],
              ] as [string, string][]
            ).map(([k, v]) => (
              <div key={k} className="py-3 flex items-baseline justify-between gap-3 min-w-0">
                <dt className="text-[#576855] shrink-0">{k}</dt>
                <dd className="font-bold text-end min-w-0 [overflow-wrap:anywhere] [unicode-bidi:isolate]">
                  <bdi>{v}</bdi>
                </dd>
              </div>
            ))}
          </dl>
          <button type="button" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/15 text-[#A8382B] text-xs font-bold active:scale-95 transition-all" onClick={logout}>
            {ar ? 'تسجيل الخروج' : 'Sign out'}
          </button>
        </section>

        <section className={section} aria-labelledby="pref">
          <h2 id="pref" className={h2}>{ar ? 'التفضيلات' : 'Preferences'}</h2>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-sm font-bold">{ar ? 'اللغة' : 'Language'}</span>
            <div className="flex items-center bg-[#EDE6D9] p-1 rounded-2xl text-xs font-bold border border-[#384536]/10 shadow-sm" role="group" aria-label={ar ? 'اللغة' : 'Language'}>
              {(['ar', 'en'] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  aria-pressed={lang === l}
                  disabled={lang === l}
                  onClick={toggleLang}
                  className={`inline-flex items-center min-h-[44px] px-3 rounded-xl transition-all ${lang === l ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold' : 'text-[#576855] hover:text-[#243023]'}`}
                >
                  {l === 'ar' ? 'عربي' : 'English'}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-sm font-bold">{ar ? 'هدفك' : 'Your goal'}</span>
            <div className="inline-flex items-center bg-[#EDE6D9] p-1 rounded-2xl text-xs font-bold border border-[#384536]/10 shadow-sm flex-wrap" role="radiogroup" aria-label={ar ? 'هدفك' : 'Your goal'}>
              {(Object.keys(GOAL_LABELS) as UserGoal[]).map((g) => (
                <button
                  key={g}
                  type="button"
                  role="radio"
                  aria-checked={onboarding.goal === g}
                  onClick={() => { setOnboarding(writeOnboarding({ ...onboarding, goal: g })); updateSetting({ goal: g }); }}
                  className={`inline-flex items-center min-h-[44px] px-3 rounded-xl transition-all ${onboarding.goal === g ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold' : 'text-[#576855] hover:text-[#243023]'}`}
                >
                  {ar ? GOAL_LABELS[g][0] : GOAL_LABELS[g][1]}
                </button>
              ))}
            </div>
            {!onboarding.goal && (
              <p className="w-full text-xs font-bold text-[#B87314]">{ar ? 'لسه ما اخترتش.' : 'Not chosen yet.'}</p>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-sm font-bold">{ar ? 'وحدة المساحة' : 'Area unit'}</span>
            <div className="flex items-center bg-[#EDE6D9] p-1 rounded-2xl text-xs font-bold border border-[#384536]/10 shadow-sm" role="group" aria-label={ar ? 'وحدة المساحة' : 'Area unit'}>
              {AREA_UNITS.map((u) => (
                <button
                  key={u}
                  type="button"
                  aria-pressed={unit === u}
                  onClick={() => { setUnit(u); updateSetting({ areaUnit: u }); }}
                  className={`inline-flex items-center min-h-[44px] px-3 rounded-xl transition-all ${unit === u ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold' : 'text-[#576855] hover:text-[#243023]'}`}
                >
                  {areaUnitLabel(u, ar)}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-sm font-bold">{ar ? 'قراءة ردود المساعد صوتيًا' : 'Read assistant replies aloud'}</span>
            <button
              type="button"
              role="switch"
              aria-checked={ttsAutoplay}
              onClick={() => { const next = !ttsAutoplay; setTtsAutoplay(next); updateSetting({ ttsAutoplay: next }); }}
              className={`min-h-[44px] px-4 rounded-2xl text-xs font-bold border shadow-sm transition-all ${ttsAutoplay ? 'bg-[#384536] text-[#FAF7F2] border-[#384536]' : 'bg-[#EDE6D9] text-[#576855] border-[#384536]/10'}`}
            >
              {ttsAutoplay ? (ar ? 'شغال' : 'On') : (ar ? 'مقفول' : 'Off')}
            </button>
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap border-t border-[#384536]/10 pt-4">
            <div>
              <span className="text-sm font-bold block">{ar ? 'التعريف' : 'Onboarding'}</span>
              <span className="text-xs text-[#576855] [unicode-bidi:isolate]">{onboardingLabel}</span>
            </div>
            <Link href="/onboarding" className={pillSoft}>
              {onboarding.status === 'done'
                ? ar ? 'إعادة' : 'Redo'
                : ar ? 'استكمال' : 'Resume'}
            </Link>
          </div>
        </section>

        <section className={section} aria-labelledby="src">
          <h2 id="src" className={h2}>{ar ? 'المصادر' : 'Sources'}</h2>
          <ul className="divide-y divide-[#384536]/10 text-sm">
            <li className="py-3 flex items-center justify-between gap-3 flex-wrap">
              <span className="font-bold">{ar ? 'محرك الحساب' : 'Calculation engine'}</span>
              {engine.kind === 'checking' ? (
                <span className="text-xs font-bold text-[#576855]" role="status">{ar ? 'جاري الفحص…' : 'Checking…'}</span>
              ) : engine.kind === 'ok' ? (
                <span className="text-xs font-bold text-[#2F6E3E]">
                  {ar ? 'بيرد · ' : 'Responding · '}
                  <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{engine.at}</span>
                </span>
              ) : (
                <span className="flex items-center gap-2">
                  <span className="text-xs font-bold text-[#A8382B]">
                    {ar ? 'مش بيرد · ' : 'Not responding · '}
                    <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{engine.at}</span>
                  </span>
                  <button type="button" className={pillGhost} onClick={() => void checkEngine()}>
                    {ar ? 'افحص تاني' : 'Check again'}
                  </button>
                </span>
              )}
            </li>
            {[
              // Email/password accounts are the working local auth; Supabase
              // is not the sign-in path and must not be labelled as such.
              [
                ar ? 'البريد وكلمة السر' : 'Email & password',
                ar ? 'شغال' : 'Working',
              ],
              [
                'Google',
                googleConfigured
                  ? ar ? 'مهيأ' : 'Configured'
                  : ar ? 'غير مهيأ' : 'Not configured',
              ],
            ].map(([label, state]) => (
              <li key={label as string} className="py-3 flex items-center justify-between gap-3 min-w-0">
                <span className="font-bold">{label as string}</span>
                <span
                  className={`text-xs font-bold ${
                    state === (ar ? 'غير مهيأ' : 'Not configured')
                      ? 'text-[#B87314]'
                      : 'text-[#2F6E3E]'
                  }`}
                >
                  {state}
                </span>
              </li>
            ))}
            {[
              [ar ? 'طقس تاريخي' : 'Historical weather', ar ? 'متأخر أيام' : 'Days late'],
              [ar ? 'صورة الخريطة' : 'Map imagery', ar ? 'تاريخها غير معروف' : 'Date unknown'],
              [ar ? 'رطوبة التربة والحرارة' : 'Soil moisture & heat', ar ? 'غير مهيأة — لا أرقام' : 'Not configured — no numbers'],
            ].map(([name, state]) => (
              <li key={name} className="py-3 flex items-center justify-between gap-3 min-w-0">
                <span className="font-bold" dir="auto">{name}</span>
                <span className="text-xs font-bold text-[#576855] text-end shrink-0">{state}</span>
              </li>
            ))}
          </ul>
          <p className="text-[11px] leading-relaxed text-[#576855]">
            {ar ? '«مهيأ» ≠ شغال.' : '\u201cConfigured\u201d \u2260 working.'}
          </p>
        </section>

        <section className={section} aria-labelledby="local">
          <h2 id="local" className={h2}>{ar ? 'على الجهاز' : 'On this device'}</h2>
          {(
            [
              ['field', ar ? 'حدود الحقل' : 'Field boundary', counts.hasField ? (ar ? 'محفوظة' : 'Saved') : ar ? 'مفيش' : 'None', counts.hasField],
              ['chats', ar ? 'المحادثات' : 'Chats', counts.chats === null ? (ar ? 'غير متاح' : 'Unavailable') : `${counts.chats}`, (counts.chats ?? 0) > 0],
              ['notes', ar ? 'الملاحظات' : 'Notes', counts.notes === null ? (ar ? 'غير متاح' : 'Unavailable') : `${counts.notes}`, (counts.notes ?? 0) > 0],
            ] as [string, string, string, boolean][]
          ).map(([id, label, value, has]) => (
            <div key={id} className="flex items-center justify-between gap-3 flex-wrap border-b border-[#384536]/10 pb-4 last:border-0 last:pb-0">
              <span className="text-sm font-bold">
                {label}{' '}
                <span className="text-[#576855] font-bold">
                  ·{' '}
                  {/^\d+$/.test(value) ? (
                    <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{value}</span>
                  ) : (
                    value
                  )}
                </span>
              </span>
              {confirmClear === id ? (
                <span className="flex gap-2" role="alert">
                  <button type="button" className={`${pill} bg-[#A8382B] hover:bg-[#8F2E23] text-[#FAF7F2] shadow-sm`} onClick={() => clearLocal(id as 'field' | 'chats' | 'notes')}>
                    {ar ? 'أيوه امسح' : 'Yes, clear'}
                  </button>
                  <button type="button" className={pillGhost} onClick={() => setConfirmClear(null)}>
                    {ar ? 'إلغاء' : 'Cancel'}
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className={`${pillGhost} disabled:opacity-40`}
                  disabled={!has}
                  onClick={() => setConfirmClear(id)}
                >
                  {ar ? 'مسح' : 'Clear'}
                </button>
              )}
            </div>
          ))}
          <p className="text-[11px] leading-relaxed text-[#576855]">
            {ar ? 'المسح نهائي.' : 'Clearing is final.'}
          </p>
        </section>

        <p className="text-[11px] leading-relaxed text-[#576855] pb-2 px-1">
          {ar ? 'نموذج أولي لدعم القرار.' : 'Prototype decision support.'}{' '}
          <Link href="/#limits" className="font-bold underline underline-offset-4">
            {ar ? 'الحدود' : 'Limits'}
          </Link>
        </p>
        </div>
      </main>
      <MobileNav active="settings" lang={lang} />
    </div>
  );
}
