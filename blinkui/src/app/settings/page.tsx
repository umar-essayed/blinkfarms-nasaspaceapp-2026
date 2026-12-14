'use client';

// Settings: account, preferences (language/goal/onboarding), data-source
// configuration state, and local-data controls. Everything here is stored
// on this device unless it says otherwise; the engine check is a real
// request with loading/error states, not a painted green dot.

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { isSupabaseConfigured, supabase } from '@/lib/supabaseClient';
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
  const [engine, setEngine] = useState<EngineState>({ kind: 'checking' });
  const [counts, setCounts] = useState({ chats: 0, notes: 0, hasField: false });
  const [confirmClear, setConfirmClear] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshCounts = useCallback(() => {
    let chats = 0;
    let notes = 0;
    try {
      const s = JSON.parse(localStorage.getItem('blinkfarms_chat_sessions_v2') || '[]');
      if (Array.isArray(s)) chats = s.length;
      const n = JSON.parse(localStorage.getItem('blinkfarms_central_memory') || '[]');
      if (Array.isArray(n)) notes = n.length;
    } catch {
      /* corrupt counts read as zero; clearing below still works */
    }
    setCounts({ chats, notes, hasField: readCustomField().kind === 'ok' });
  }, []);

  const checkEngine = useCallback(async () => {
    setEngine({ kind: 'checking' });
    const res = await checkPythonEngineHealth(4000);
    const at = new Date().toLocaleTimeString(ar ? 'ar-EG' : 'en-US', {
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
    setOnboarding(readOnboarding());
    refreshCounts();
    void checkEngine();
  }, [ready, refreshCounts, checkEngine]);

  if (!ready || !onboarding) return <PageLoading lang={lang} />;

  const googleConfigured = Boolean(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID);
  const onboardingLabel =
    onboarding.status === 'done'
      ? ar ? 'مكتمل' : 'Complete'
      : onboarding.status === 'skipped'
        ? ar ? `متخطى — وقفت عند خطوة ${onboarding.step + 1} من ٣` : `Skipped at step ${onboarding.step + 1} of 3`
        : onboarding.status === 'in_progress'
          ? ar ? `جارٍ — خطوة ${onboarding.step + 1} من ٣` : `In progress — step ${onboarding.step + 1} of 3`
          : ar ? 'لسه ما بدأش' : 'Not started';

  const clearLocal = (what: 'field' | 'chats' | 'notes') => {
    try {
      if (what === 'field') clearCustomField();
      if (what === 'chats') localStorage.removeItem('blinkfarms_chat_sessions_v2');
      if (what === 'notes') {
        localStorage.removeItem('blinkfarms_central_memory');
        localStorage.removeItem('blinkfarms_memory_decisions');
      }
    } catch {
      /* storage unavailable: nothing to clear */
    }
    setConfirmClear(null);
    refreshCounts();
    setNotice(ar ? 'اتمسح من الجهاز ده.' : 'Cleared from this device.');
  };

  const logout = async () => {
    try {
      await supabase?.auth.signOut();
    } catch {
      /* local profile is removed regardless */
    }
    try {
      localStorage.removeItem('blinkfarms_auth_user');
    } catch {
      /* ignore */
    }
    router.push('/');
  };

  const section = 'rounded-[24px] border border-[#384536]/10 bg-white/80 p-5 sm:p-6 shadow-[0_8px_30px_rgba(56,69,54,0.06)] backdrop-blur space-y-4';
  const h2 = 'font-bold text-base text-[#253024]';

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] pb-24 md:pb-12">
      <AppHeader active="settings" lang={lang} onToggleLang={toggleLang} />
      <main className="max-w-3xl mx-auto px-4 sm:px-6 pt-8 space-y-5">
        <div>
          <h1 className="text-[28px] font-bold text-[#253024]">{ar ? 'الإعدادات' : 'Settings'}</h1>
          <p className="mt-1 text-sm text-[#576855]">
            {ar ? 'كل حاجة هنا محفوظة على الجهاز ده حاليًا.' : 'Everything here is stored on this device for now.'}
          </p>
        </div>

        {notice && <p className="rounded-[18px] bg-[#2F6E3E]/10 px-4 py-3 text-sm font-bold text-[#2F6E3E]" role="status">{notice}</p>}

        <section className={section} aria-labelledby="acc">
          <h2 id="acc" className={h2}>{ar ? 'الحساب' : 'Account'}</h2>
          <dl className="divide-y divide-[#384536]/10 text-sm">
            {[
              [ar ? 'الاسم' : 'Name', profile?.name || (ar ? 'غير مسجل' : 'Not recorded')],
              [ar ? 'البريد' : 'Email', profile?.email || (ar ? 'غير مسجل' : 'Not recorded')],
              [ar ? 'طريقة الدخول' : 'Sign-in method', profile?.authProvider === 'google' ? 'Google' : 'Supabase'],
            ].map(([k, v]) => (
              <div key={k} className="py-3 flex items-baseline justify-between gap-3">
                <dt className="text-[#576855] shrink-0">{k}</dt>
                <dd className="font-bold break-all text-end [unicode-bidi:isolate]">{v}</dd>
              </div>
            ))}
          </dl>
          <button type="button" className="inline-flex min-h-[52px] items-center justify-center rounded-[14px] bg-[#A8382B]/10 px-6 text-sm font-bold text-[#A8382B] transition hover:bg-[#A8382B]/15 active:scale-95" onClick={logout}>
            {ar ? 'تسجيل الخروج' : 'Sign out'}
          </button>
        </section>

        <section className={section} aria-labelledby="pref">
          <h2 id="pref" className={h2}>{ar ? 'التفضيلات والإعداد' : 'Preferences & setup'}</h2>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-sm font-bold">{ar ? 'اللغة' : 'Language'}</span>
            <div className="flex gap-2" role="group" aria-label={ar ? 'اللغة' : 'Language'}>
              {(['ar', 'en'] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  aria-pressed={lang === l}
                  disabled={lang === l}
                  onClick={toggleLang}
                  className={`inline-flex min-h-11 items-center justify-center rounded-full px-5 text-xs font-bold transition active:scale-95 ${lang === l ? 'bg-[#384536] text-[#F8F5EE] shadow-[0_8px_22px_rgba(56,69,54,0.20)]' : 'border border-[#384536]/10 bg-[#F8F5EE] text-[#384536] hover:bg-[#EFDFC8]/50'}`}
                >
                  {l === 'ar' ? 'عربي' : 'English'}
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="text-sm font-bold block mb-2">{ar ? 'هدفك الأساسي' : 'Your main goal'}</span>
            <div className="flex gap-2 flex-wrap" role="radiogroup" aria-label={ar ? 'هدفك الأساسي' : 'Your main goal'}>
              {(Object.keys(GOAL_LABELS) as UserGoal[]).map((g) => (
                <button
                  key={g}
                  type="button"
                  role="radio"
                  aria-checked={onboarding.goal === g}
                  onClick={() => setOnboarding(writeOnboarding({ ...onboarding, goal: g }))}
                  className={`inline-flex min-h-11 items-center justify-center rounded-full px-5 text-xs font-bold transition active:scale-95 ${onboarding.goal === g ? 'bg-[#384536] text-[#F8F5EE] shadow-[0_8px_22px_rgba(56,69,54,0.20)]' : 'border border-[#384536]/10 bg-[#F8F5EE] text-[#384536] hover:bg-[#EFDFC8]/50'}`}
                >
                  {ar ? GOAL_LABELS[g][0] : GOAL_LABELS[g][1]}
                </button>
              ))}
            </div>
            {!onboarding.goal && (
              <p className="mt-2 text-xs font-bold text-[#B87314]">{ar ? 'لسه ما اخترتش هدف.' : 'No goal chosen yet.'}</p>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap border-t border-[#384536]/10 pt-4">
            <div>
              <span className="text-sm font-bold block">{ar ? 'التعريف الأولي' : 'Onboarding'}</span>
              <span className="text-xs text-[#576855] [unicode-bidi:isolate]">{onboardingLabel}</span>
            </div>
            <Link href="/onboarding" className="inline-flex min-h-11 items-center justify-center rounded-full px-5 text-xs font-bold transition active:scale-95 border border-[#384536]/10 bg-[#EFDFC8]/60 text-[#384536] hover:bg-[#EFDFC8]">
              {onboarding.status === 'done'
                ? ar ? 'إعادة التعريف' : 'Redo onboarding'
                : ar ? 'استكمل التعريف' : 'Resume onboarding'}
            </Link>
          </div>
        </section>

        <section className={section} aria-labelledby="src">
          <h2 id="src" className={h2}>{ar ? 'مصادر البيانات وحالتها' : 'Data sources & state'}</h2>
          <ul className="divide-y divide-[#384536]/10 text-sm">
            <li className="py-3 flex items-center justify-between gap-3 flex-wrap">
              <span className="font-bold">{ar ? 'محرك الحساب' : 'Calculation engine'}</span>
              {engine.kind === 'checking' ? (
                <span className="text-xs font-bold text-[#576855]" role="status">{ar ? 'جاري الفحص…' : 'Checking…'}</span>
              ) : engine.kind === 'ok' ? (
                <span className="text-xs font-bold text-[#2F6E3E] [unicode-bidi:isolate]">{ar ? `بيرد — اتفحص ${engine.at}` : `Responding — checked ${engine.at}`}</span>
              ) : (
                <span className="flex items-center gap-2">
                  <span className="text-xs font-bold text-[#A8382B] [unicode-bidi:isolate]">{ar ? `مش بيرد — اتفحص ${engine.at}` : `Not responding — checked ${engine.at}`}</span>
                  <button type="button" className="inline-flex min-h-11 items-center justify-center rounded-full px-5 text-xs font-bold transition active:scale-95 border border-[#384536]/10 bg-[#F8F5EE] text-[#384536] hover:bg-[#EFDFC8]/50" onClick={() => void checkEngine()}>
                    {ar ? 'افحص تاني' : 'Check again'}
                  </button>
                </span>
              )}
            </li>
            {[
              [ar ? 'دخول بالبريد (Supabase)' : 'Email sign-in (Supabase)', isSupabaseConfigured],
              [ar ? 'دخول Google' : 'Google sign-in', googleConfigured],
            ].map(([label, ok]) => (
              <li key={label as string} className="py-3 flex items-center justify-between gap-3">
                <span className="font-bold">{label as string}</span>
                <span className={`text-xs font-bold ${ok ? 'text-[#2F6E3E]' : 'text-[#B87314]'}`}>
                  {ok ? (ar ? 'مهيأ' : 'Configured') : ar ? 'غير مهيأ' : 'Not configured'}
                </span>
              </li>
            ))}
            {[
              ['NASA POWER', ar ? 'طقس يومي متأخر أيام' : 'Daily weather, days late'],
              ['Esri World Imagery', ar ? 'تاريخ الصورة غير معروف' : 'Imagery date unknown'],
              ['SMAP / ECOSTRESS', ar ? 'غير مهيأة — لا أرقام منها' : 'Not configured — no numbers'],
            ].map(([name, state]) => (
              <li key={name} className="py-3 flex items-center justify-between gap-3">
                <span className="font-bold" dir="auto">{name}</span>
                <span className="text-xs font-bold text-[#576855] text-end">{state}</span>
              </li>
            ))}
          </ul>
          <p className="text-[11px] leading-relaxed text-[#576855]">
            {ar ? '«مهيأ» يعني المتغيرات مضبوطة، مش إثبات إن الخدمة شغالة.' : '\u201cConfigured\u201d means variables are set, not proof the service works.'}
          </p>
        </section>

        <section className={section} aria-labelledby="local">
          <h2 id="local" className={h2}>{ar ? 'بيانات على الجهاز ده' : 'Data on this device'}</h2>
          {(
            [
              ['field', ar ? 'حدود حقلّي المرسومة' : 'My drawn boundary', counts.hasField ? (ar ? 'محفوظة' : 'Saved') : ar ? 'مفيش' : 'None', counts.hasField],
              ['chats', ar ? 'محادثات المساعد' : 'Assistant chats', `${counts.chats}`, counts.chats > 0],
              ['notes', ar ? 'ملاحظات محلية مؤكدة' : 'Confirmed local notes', `${counts.notes}`, counts.notes > 0],
            ] as [string, string, string, boolean][]
          ).map(([id, label, value, has]) => (
            <div key={id} className="flex items-center justify-between gap-3 flex-wrap border-b border-[#384536]/10 pb-4 last:border-0 last:pb-0">
              <span className="text-sm font-bold">
                {label} <span className="text-[#576855] font-bold">· <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{value}</span></span>
              </span>
              {confirmClear === id ? (
                <span className="flex gap-2" role="alert">
                  <button type="button" className="inline-flex min-h-11 items-center justify-center rounded-full px-5 text-xs font-bold transition active:scale-95 bg-[#A8382B] text-[#F8F5EE] shadow-[0_8px_22px_rgba(168,56,43,0.22)]" onClick={() => clearLocal(id as 'field' | 'chats' | 'notes')}>
                    {ar ? 'أيوه امسح' : 'Yes, clear'}
                  </button>
                  <button type="button" className="inline-flex min-h-11 items-center justify-center rounded-full px-5 text-xs font-bold transition active:scale-95 border border-[#384536]/10 bg-[#F8F5EE] text-[#384536] hover:bg-[#EFDFC8]/50" onClick={() => setConfirmClear(null)}>
                    {ar ? 'إلغاء' : 'Cancel'}
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center justify-center rounded-full px-5 text-xs font-bold transition active:scale-95 border border-[#384536]/10 bg-[#F8F5EE] text-[#384536] hover:bg-[#EFDFC8]/50 disabled:opacity-40"
                  disabled={!has}
                  onClick={() => setConfirmClear(id)}
                >
                  {ar ? 'مسح' : 'Clear'}
                </button>
              )}
            </div>
          ))}
          <p className="text-[11px] leading-relaxed text-[#576855]">
            {ar ? 'المسح نهائي؛ مفيش نسخة خادم.' : 'Clearing is final; there is no server copy.'}
          </p>
        </section>

        <p className="text-[11px] leading-relaxed text-[#576855] pb-2 px-1">
          {ar ? 'BlinkFarms نموذج أولي لدعم القرار.' : 'BlinkFarms is a prototype decision-support tool.'}{' '}
          <Link href="/#limits" className="font-bold underline underline-offset-4">
            {ar ? 'حدود المنتج' : 'Product limits'}
          </Link>
        </p>
      </main>
      <MobileNav active="settings" lang={lang} />
    </div>
  );
}
