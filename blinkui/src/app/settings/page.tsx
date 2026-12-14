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

  const section = 'bf-card p-4 sm:p-5 space-y-3';
  const h2 = 'font-black text-ink text-base';

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="bf-ledger-bg min-h-dvh pb-24 md:pb-10">
      <AppHeader active="settings" lang={lang} onToggleLang={toggleLang} />
      <main className="max-w-3xl mx-auto px-4 sm:px-6 pt-6 space-y-4">
        <div>
          <h1 className="text-2xl font-black text-ink">{ar ? 'الإعدادات' : 'Settings'}</h1>
          <p className="mt-1 text-sm text-muted">
            {ar
              ? 'التفضيلات وبيانات الحقل محفوظة على الجهاز ده حاليًا، مش متزامنة على خادم.'
              : 'Preferences and field data are stored on this device for now, not synced to a server.'}
          </p>
        </div>

        {notice && <p className="bf-card px-4 py-3 text-sm font-bold text-leaf" role="status">{notice}</p>}

        <section className={section} aria-labelledby="acc">
          <h2 id="acc" className={h2}>{ar ? 'الحساب' : 'Account'}</h2>
          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
            {[
              [ar ? 'الاسم' : 'Name', profile?.name || (ar ? 'غير مسجل' : 'Not recorded')],
              [ar ? 'البريد' : 'Email', profile?.email || (ar ? 'غير مسجل' : 'Not recorded')],
              [ar ? 'طريقة الدخول' : 'Sign-in method', profile?.authProvider === 'google' ? 'Google' : 'Supabase'],
            ].map(([k, v]) => (
              <div key={k} className="bf-panel px-3 py-2">
                <dt className="bf-label">{k}</dt>
                <dd className="font-bold text-ink mt-0.5 break-all">{v}</dd>
              </div>
            ))}
          </dl>
          <button type="button" className="bf-btn bf-btn-danger" onClick={logout}>
            {ar ? 'تسجيل الخروج' : 'Sign out'}
          </button>
        </section>

        <section className={section} aria-labelledby="pref">
          <h2 id="pref" className={h2}>{ar ? 'التفضيلات والإعداد' : 'Preferences & setup'}</h2>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-sm font-bold text-ink">{ar ? 'اللغة' : 'Language'}</span>
            <div className="flex gap-1.5" role="group" aria-label={ar ? 'اللغة' : 'Language'}>
              {(['ar', 'en'] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  aria-pressed={lang === l}
                  disabled={lang === l}
                  onClick={toggleLang}
                  className={`bf-btn !py-1.5 !px-4 text-xs ${lang === l ? 'bf-btn-primary' : 'bf-btn-ghost'}`}
                >
                  {l === 'ar' ? 'عربي' : 'English'}
                </button>
              ))}
            </div>
          </div>
          <div>
            <span className="text-sm font-bold text-ink block mb-2">{ar ? 'هدفك الأساسي' : 'Your main goal'}</span>
            <div className="flex gap-1.5 flex-wrap" role="radiogroup" aria-label={ar ? 'هدفك الأساسي' : 'Your main goal'}>
              {(Object.keys(GOAL_LABELS) as UserGoal[]).map((g) => (
                <button
                  key={g}
                  type="button"
                  role="radio"
                  aria-checked={onboarding.goal === g}
                  onClick={() => setOnboarding(writeOnboarding({ ...onboarding, goal: g }))}
                  className={`bf-btn !py-1.5 !px-4 text-xs ${onboarding.goal === g ? 'bf-btn-primary' : 'bf-btn-ghost'}`}
                >
                  {ar ? GOAL_LABELS[g][0] : GOAL_LABELS[g][1]}
                </button>
              ))}
            </div>
            {!onboarding.goal && (
              <p className="mt-1.5 text-xs font-bold text-wheat">{ar ? 'لسه ما اخترتش هدف.' : 'No goal chosen yet.'}</p>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap border-t border-ink/10 pt-3">
            <div>
              <span className="text-sm font-bold text-ink block">{ar ? 'التعريف الأولي' : 'Onboarding'}</span>
              <span className="text-xs text-muted">{onboardingLabel}</span>
            </div>
            <Link href="/onboarding" className="bf-btn bf-btn-ghost text-xs !py-2">
              {onboarding.status === 'done'
                ? ar ? 'إعادة التعريف' : 'Redo onboarding'
                : ar ? 'استكمل التعريف' : 'Resume onboarding'}
            </Link>
          </div>
        </section>

        <section className={section} aria-labelledby="src">
          <h2 id="src" className={h2}>{ar ? 'مصادر البيانات وحالتها' : 'Data sources & state'}</h2>
          <ul className="divide-y divide-ink/10 text-sm">
            <li className="py-2.5 flex items-center justify-between gap-3 flex-wrap">
              <span className="font-bold text-ink">{ar ? 'محرك الحساب' : 'Calculation engine'}</span>
              {engine.kind === 'checking' ? (
                <span className="bf-chip" role="status">{ar ? 'جاري الفحص…' : 'Checking…'}</span>
              ) : engine.kind === 'ok' ? (
                <span className="bf-chip bf-chip-ok">{ar ? `بيرد — اتفحص ${engine.at}` : `Responding — checked ${engine.at}`}</span>
              ) : (
                <span className="flex items-center gap-2">
                  <span className="bf-chip bf-chip-danger">{ar ? `مش بيرد — اتفحص ${engine.at}` : `Not responding — checked ${engine.at}`}</span>
                  <button type="button" className="bf-btn bf-btn-ghost !py-1 !px-3 text-xs" onClick={() => void checkEngine()}>
                    {ar ? 'افحص تاني' : 'Check again'}
                  </button>
                </span>
              )}
            </li>
            {[
              [ar ? 'دخول بالبريد (Supabase)' : 'Email sign-in (Supabase)', isSupabaseConfigured],
              [ar ? 'دخول Google' : 'Google sign-in', googleConfigured],
            ].map(([label, ok]) => (
              <li key={label as string} className="py-2.5 flex items-center justify-between gap-3">
                <span className="font-bold text-ink">{label as string}</span>
                <span className={`bf-chip ${ok ? 'bf-chip-ok' : 'bf-chip-warn'}`}>
                  {ok ? (ar ? 'مهيأ' : 'Configured') : ar ? 'غير مهيأ' : 'Not configured'}
                </span>
              </li>
            ))}
            {[
              ['NASA POWER', ar ? 'طقس يومي متأخر أيام' : 'Daily weather, days late', 'bf-chip-info'],
              ['Esri World Imagery', ar ? 'تاريخ الصورة غير معروف' : 'Imagery date unknown', 'bf-chip-warn'],
              ['SMAP / ECOSTRESS', ar ? 'غير مهيأة — لا أرقام منها' : 'Not configured — no numbers', 'bf-chip-danger'],
            ].map(([name, state, chip]) => (
              <li key={name} className="py-2.5 flex items-center justify-between gap-3">
                <span className="font-bold text-ink" dir="auto">{name}</span>
                <span className={`bf-chip ${chip}`}>{state}</span>
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-muted leading-relaxed">
            {ar
              ? '«مهيأ» معناها متغيرات الواجهة مضبوطة، مش إثبات إن الخدمة شغالة — فحص المحرك فوق هو الفحص الحي الوحيد هنا.'
              : '“Configured” means the UI variables are set, not proof the service works — the engine check above is the only live check here.'}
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
            <div key={id} className="flex items-center justify-between gap-3 flex-wrap border-b border-ink/10 pb-3 last:border-0 last:pb-0">
              <span className="text-sm font-bold text-ink">
                {label} <span className="text-muted font-bold">· {value}</span>
              </span>
              {confirmClear === id ? (
                <span className="flex gap-1.5" role="alert">
                  <button type="button" className="bf-btn bf-btn-danger !py-1.5 !px-3 text-xs" onClick={() => clearLocal(id as 'field' | 'chats' | 'notes')}>
                    {ar ? 'أيوه امسح' : 'Yes, clear'}
                  </button>
                  <button type="button" className="bf-btn bf-btn-ghost !py-1.5 !px-3 text-xs" onClick={() => setConfirmClear(null)}>
                    {ar ? 'إلغاء' : 'Cancel'}
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="bf-btn bf-btn-ghost !py-1.5 !px-3 text-xs"
                  disabled={!has}
                  onClick={() => setConfirmClear(id)}
                >
                  {ar ? 'مسح' : 'Clear'}
                </button>
              )}
            </div>
          ))}
          <p className="text-[11px] text-muted">
            {ar ? 'المسح نهائي على الجهاز ده؛ مفيش نسخة خادم ترجع منها.' : 'Clearing is final on this device; there is no server copy.'}
          </p>
        </section>

        <p className="text-[11px] text-muted leading-relaxed pb-2">
          {ar
            ? 'BlinkFarms نموذج أولي لدعم القرار. حدود المنتج ومصادره موثقة في الصفحة الرئيسية.'
            : 'BlinkFarms is a prototype decision-support tool. Its limits and sources are documented on the home page.'}{' '}
          <Link href="/#limits" className="font-black text-canal underline">
            {ar ? 'حدود المنتج' : 'Product limits'}
          </Link>
        </p>
      </main>
      <MobileNav active="settings" lang={lang} />
    </div>
  );
}
