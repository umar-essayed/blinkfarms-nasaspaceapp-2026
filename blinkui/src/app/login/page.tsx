'use client';

import React, { useState, useEffect, useRef } from 'react';
import Script from 'next/script';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Suspense } from 'react';
import { Language } from '@/lib/types';
import { UserProfile } from '@/components/AuthGateway';
import { supabase, isSupabaseConfigured } from '@/lib/supabaseClient';
import { accountApi, type AccountUser } from '@/lib/accountClient';
import { syncAccountSettings } from '@/lib/settingsClient';
import { readOnboarding, routeAfterAuth, safeNextPath } from '@/lib/flow';
import { restoreSessionProfile } from '@/lib/sessionRestore';

declare global {
  interface Window {
    google?: any;
  }
}

// Round 5 (auth slice): Omar's ORIGINAL login surface (base d8cfd16) restored
// as-is — cream canvas #F8F5EE, one white/95 card rounded-3xl, cream
// segmented track #EDE6D9 with forest #384536 active state, pale-cream
// #FAF7F2 inputs, wide forest primary button, logo header + cream language
// capsule, small centered footer. Only the original's own Tailwind arbitrary
// values are used (no bf-* classes from the rejected redesign globals), so
// this page survives globals being restored to the original too.
//
// Polish within that language (documented deviations from d8cfd16):
// - Touch targets raised to 44px+ (original tabs/inputs/lang pill were
//   ~28-36px) and input text 16px on mobile to stop iOS focus zoom.
// - Page is min-h-dvh and scrollable instead of fixed h-[100dvh]
//   overflow-hidden, so error text / register mode never clip on small
//   phones. Composition and spacing otherwise match the original.
// - Fake demo sign-in and the hardcoded Google client id / unverified JWT
//   decode stay removed; Google renders only when NEXT_PUBLIC_GOOGLE_CLIENT_ID
//   is set, Supabase button only when configured. No invented claims: the
//   original observatory subtitle is replaced with an honest line.
// - Real client validation with Arabic field errors (original relied on
//   browser bubbles only), show/hide password kept from the original.

const inputCls =
  'w-full min-h-[48px] px-3.5 rounded-xl bg-[#FAF7F2] text-base sm:text-sm font-medium text-[#243023] placeholder:text-[#576855] focus:outline-none focus:ring-2 focus:ring-[#384536] focus-visible:ring-2 border border-[#384536]/15 transition-shadow disabled:opacity-60';
const labelCls = 'block text-xs font-bold text-[#576855] mb-1';

function LoginForm() {
  const router = useRouter();
  const [lang, setLang] = useState<Language>('ar');
  const searchParams = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isRegisterMode, setIsRegisterMode] = useState(searchParams.get('mode') === 'register');
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [isLoading, setIsLoading] = useState(false);
  const [redirecting, setRedirecting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const [authSuccess, setAuthSuccess] = useState<string | null>(null);
  const [googleLoaded, setGoogleLoaded] = useState(false);
  const googleBtnContainerRef = useRef<HTMLDivElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  // No hardcoded fallback: without env config, Google sign-in is hidden.
  const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || '';
  const isGoogleConfigured = Boolean(GOOGLE_CLIENT_ID);
  const ar = lang === 'ar';
  const busy = isLoading || redirecting;

  useEffect(() => {
    const savedLang = localStorage.getItem('blinkfarms_lang');
    const effective: Language = savedLang === 'en' ? 'en' : 'ar';
    setLang(effective);
    document.documentElement.lang = effective;
    document.documentElement.dir = effective === 'ar' ? 'rtl' : 'ltr';

    // A localStorage profile is display data, not proof of authentication.
    // Only the server session cookie (/api/auth/me) auto-redirects — and
    // when it does, it restores the display profile and honors the deep
    // link (?next=), else lands on the dashboard (never the landing page).
    const next = safeNextPath(searchParams.get('next'));
    restoreSessionProfile().then((r) => {
      if (r.kind === 'restored') {
        router.replace(
          r.user.onboardingCompleted ? next ?? '/dashboard' : '/onboarding'
        );
      } else if (r.kind === 'signed-out' && next) {
        setSessionNotice(
          effective === 'ar'
            ? 'جلستك انتهت أو لسه مسجّلتش على الجهاز ده. سجّل دخولك وهنرجّعك لمكانك.'
            : 'Your session ended, or you have not signed in on this device yet. Sign in and we will take you back.'
        );

      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  // Google Sign-In Callback: the credential is verified server-side
  // (signature/iss/aud/exp via Google JWKS). The client never decodes or
  // trusts the JWT payload itself.
  const handleGoogleCredentialResponse = async (response: any) => {
    if (!response || !response.credential) {
      setAuthError(ar ? 'فشل تسجيل الدخول عبر Google' : 'Google sign-in failed');
      return;
    }
    setIsLoading(true);
    setAuthError(null);
    setAuthSuccess(null);
    try {
      const res = await fetch('/api/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential: response.credential }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success || !data?.user) {
        setIsLoading(false);
        setAuthError(
          data?.error === 'google_auth_not_configured'
            ? ar
              ? 'تسجيل الدخول عبر Google غير مهيأ على الخادم'
              : 'Google sign-in is not configured on the server'
            : ar
              ? 'تعذر التحقق من حساب Google على الخادم'
              : 'Could not verify the Google account on the server'
        );
        return;
      }
      handleSuccessfulAuth(data.user as UserProfile);
    } catch {
      setIsLoading(false);
      setAuthError(ar ? 'تعذر الاتصال بخادم التحقق' : 'Could not reach the verification server');
    }
  };

  const initGoogleIdentity = () => {
    if (isGoogleConfigured && typeof window !== 'undefined' && window.google?.accounts?.id) {
      setGoogleLoaded(true);
      try {
        window.google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: handleGoogleCredentialResponse,
          auto_select: false,
          cancel_on_tap_outside: true,
        });
        if (googleBtnContainerRef.current) {
          googleBtnContainerRef.current.innerHTML = '';
          window.google.accounts.id.renderButton(googleBtnContainerRef.current, {
            type: 'standard',
            theme: 'filled_black',
            size: 'large',
            text: 'continue_with',
            shape: 'pill',
            logo_alignment: 'left',
            width: 260,
            locale: ar ? 'ar' : 'en',
          });
        }
      } catch (err) {
        console.warn('Error initializing Google GSI button:', err);
      }
    }
  };

  useEffect(() => {
    initGoogleIdentity();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang, googleLoaded]);

  const toggleLang = () => {
    const nextLang = ar ? 'en' : 'ar';
    setLang(nextLang);
    localStorage.setItem('blinkfarms_lang', nextLang);
    document.documentElement.lang = nextLang;
    document.documentElement.dir = nextLang === 'ar' ? 'rtl' : 'ltr';
    setFieldErrors({});
    setAuthError(null);
  };

  const switchMode = (register: boolean) => {
    if (busy) return;
    setIsRegisterMode(register);
    setFieldErrors({});
    setAuthError(null);
    setAuthSuccess(null);
  };

  // Where a signed-in user lands: unfinished onboarding first, then the
  // page the gate sent them from (?next=, same-origin only), else the
  // dashboard — never back on the public landing for another tap.
  // A skipped onboarding on this device is a decision: never re-trap.
  const landingAfterAuth = (onboardingCompleted?: boolean): string => {
    if (onboardingCompleted) {
      return safeNextPath(searchParams.get('next')) ?? '/dashboard';
    }
    return routeAfterAuth(readOnboarding(), searchParams.get('next'));
  };

  const handleSuccessfulAuth = async (
    user: UserProfile & { onboardingCompleted?: boolean },
    isNewAccount = false
  ) => {
    // Display profile only. Authentication proof is the server-issued
    // httpOnly session cookie — never this localStorage entry.
    localStorage.setItem(
      'blinkfarms_auth_user',
      JSON.stringify({ ...user, authProvider: (user as any).authProvider || 'password' })
    );
    setIsLoading(false);
    setRedirecting(true);
    setAuthError(null);
    setAuthSuccess(ar ? 'تم بنجاح، جارٍ التحويل…' : 'Done, redirecting…');
    // Account settings win over this device before the first app
    // screen renders; a failed sync never blocks sign-in (the app
    // gate retries on open).
    await Promise.race([
      syncAccountSettings({ force: true }),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]).catch(() => undefined);
    router.push(isNewAccount ? '/onboarding' : landingAfterAuth(user.onboardingCompleted));
  };

  const validate = (): boolean => {
    const errors: { email?: string; password?: string } = {};
    const trimmed = email.trim();
    if (!trimmed) {
      errors.email = ar ? 'اكتب بريدك الإلكتروني' : 'Enter your email';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
      errors.email = ar ? 'البريد الإلكتروني مش مكتوب صح' : 'That email looks incomplete';
    }
    if (!password) {
      errors.password = ar ? 'اكتب كلمة المرور' : 'Enter your password';
    } else if (password.length < 8) {
      errors.password = ar ? 'كلمة المرور 8 أحرف على الأقل' : 'Password must be at least 8 characters';
    }
    setFieldErrors(errors);
    if (errors.email) emailRef.current?.focus();
    else if (errors.password) passwordRef.current?.focus();
    return Object.keys(errors).length === 0;
  };

  // Built-in email/password (always available: Neon/Postgres via
  // DATABASE_URL, SQLite locally). Supabase below is an optional extra.
  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !validate()) return;
    setIsLoading(true);
    setAuthError(null);
    setAuthSuccess(null);
    try {
      const { data } = isRegisterMode
        ? await accountApi.register(email.trim(), password, name.trim())
        : await accountApi.login(email.trim(), password);
      if (!data.success || !data.user) {
        if (data.error === 'email_already_registered') {
          // Not a dead end: switch to sign-in keeping the email typed.
          setIsRegisterMode(false);
          setAuthError(
            ar ? 'البريد ده مسجل — اكتب كلمة المرور وادخل' : 'Already registered — enter your password to sign in'
          );
          passwordRef.current?.focus();
          return;
        }
        const messages: Record<string, [string, string]> = {
          invalid_credentials: ['البريد أو كلمة المرور غلط — راجعهم وجرّب «إظهار»', 'Invalid email or password — check them, try Show'],
          email_already_registered: ['البريد مسجل — سجّل دخول', 'Already registered — sign in'],
          invalid_email_or_password: ['بريد غير صحيح أو كلمة مرور أقل من 8 أحرف', 'Invalid email or password under 8 characters'],
          rate_limited: ['محاولات كتير — استنى شوية', 'Too many attempts — wait a bit'],
        };
        const msg = messages[data.error || ''] || ['حصل خطأ، حاول تاني', 'Something failed, retry'];
        setAuthError(ar ? msg[0] : msg[1]);
        return;
      }
      handleSuccessfulAuth(data.user as AccountUser & UserProfile, isRegisterMode);
    } catch {
      setAuthError(ar ? 'مفيش اتصال بالخادم' : 'Could not reach the server');
    } finally {
      setIsLoading(false);
    }
  };

  // Optional Supabase sign-in (only when configured): verified server-side
  // and exchanged for the same first-party session as email/password.
  const handleSupabaseAuth = async () => {
    if (!supabase || busy || !validate()) return;
    setIsLoading(true);
    setAuthError(null);
    setAuthSuccess(null);
    try {
      const { data, error } = isRegisterMode
        ? await supabase.auth.signUp({ email: email.trim(), password })
        : await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) throw error;
      if (!data.session) {
        setAuthSuccess(
          ar
            ? 'تم إنشاء الحساب في Supabase. أكّد بريدك ثم سجّل الدخول.'
            : 'Supabase account created. Confirm your email, then sign in.'
        );
        return;
      }
      const exchanged = await accountApi.exchangeSupabase(data.session.access_token);
      if (!exchanged.data.success || !exchanged.data.user) throw new Error('exchange failed');
      handleSuccessfulAuth(exchanged.data.user as AccountUser & UserProfile);
    } catch (err: any) {
      setAuthError(err?.message || (ar ? 'فشل دخول Supabase' : 'Supabase sign-in failed'));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <main
      dir={ar ? 'rtl' : 'ltr'}
      className="min-h-dvh w-full bg-[#F8F5EE] text-[#243023] flex flex-col justify-between gap-4 p-3 sm:p-5 overflow-x-hidden font-sans"
    >
      {isGoogleConfigured && (
        <Script
          src="https://accounts.google.com/gsi/client"
          strategy="afterInteractive"
          onLoad={initGoogleIdentity}
        />
      )}

      {/* Top Header (original) */}
      <header className="w-full max-w-sm sm:max-w-md lg:max-w-lg mx-auto flex justify-between items-center shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" className="w-7 h-7 sm:w-8 sm:h-8 lg:w-9 lg:h-9 object-contain shrink-0" />
          <span dir="ltr" className="font-black text-sm lg:text-base tracking-tight text-[#243023] [unicode-bidi:isolate]">BlinkFarms</span>
        </div>
        <button
          type="button"
          onClick={toggleLang}
          className="inline-flex items-center min-h-[44px] text-xs font-bold px-4 rounded-full bg-[#EDE6D9] hover:bg-[#E2D8C6] border border-[#384536]/10 text-[#243023] active:scale-95 transition-all"
        >
          {ar ? 'English' : 'عربي'}
        </button>
      </header>

      {/* Main form card (original composition) */}
      <div className="w-full max-w-sm sm:max-w-md lg:max-w-lg mx-auto bg-white/95 backdrop-blur-2xl rounded-3xl p-5 sm:p-7 lg:p-8 shadow-[0_12px_40px_rgba(56,69,54,0.08)] border border-[#384536]/10 space-y-4 my-auto shrink-0">
        <div>
          <h1 className="sr-only">
            {isRegisterMode
              ? ar
                ? 'حساب جديد'
                : 'New account'
              : ar
                ? 'تسجيل الدخول'
                : 'Sign In'}
          </h1>
        </div>

        {/* Tab Switcher (original) */}
        <div className="grid grid-cols-2 p-1 bg-[#EDE6D9] rounded-2xl text-xs sm:text-sm font-bold border border-[#384536]/10">
          <button
            type="button"
            onClick={() => switchMode(false)}
            aria-pressed={!isRegisterMode}
            className={`min-h-[44px] rounded-xl transition-all ${
              !isRegisterMode ? 'bg-[#384536] text-[#FAF7F2] shadow-sm' : 'text-[#576855] hover:text-[#243023]'
            }`}
          >
            {ar ? 'تسجيل الدخول' : 'Sign In'}
          </button>
          <button
            type="button"
            onClick={() => switchMode(true)}
            aria-pressed={isRegisterMode}
            className={`min-h-[44px] rounded-xl transition-all ${
              isRegisterMode ? 'bg-[#384536] text-[#FAF7F2] shadow-sm' : 'text-[#576855] hover:text-[#243023]'
            }`}
          >
            {ar ? 'حساب جديد' : 'Sign Up'}
          </button>
        </div>

        {/* Alerts */}
        {sessionNotice && !authError && (
          <div
            role="status"
            className="py-2.5 px-3 rounded-xl bg-[#384536]/[0.07] border border-[#384536]/20 text-[#384536] text-xs sm:text-sm font-semibold text-center"
          >
            {sessionNotice}
          </div>
        )}
        {authError && (
          <div
            role="alert"
            className="py-2.5 px-3 rounded-xl bg-[#A8382B]/10 border border-[#A8382B]/20 text-[#A8382B] text-xs sm:text-sm font-semibold text-center"
          >
            {authError}
          </div>
        )}
        {authSuccess && (
          <div
            role="status"
            className="py-2.5 px-3 rounded-xl bg-[#2F6E3E]/10 border border-[#2F6E3E]/20 text-[#2F6E3E] text-xs sm:text-sm font-semibold text-center"
          >
            {authSuccess}
          </div>
        )}

        {/* Google Sign-In — only when actually configured */}
        {isGoogleConfigured && (
          <>
            <div className="space-y-1.5 pt-0.5">
              <div className="w-full flex justify-center items-center min-h-[44px]">
                <div
                  key={lang}
                  ref={googleBtnContainerRef}
                  id="googleSignInContainer"
                  className="flex justify-center items-center w-full max-w-[260px] overflow-hidden"
                />
              </div>
            </div>
            <div className="flex items-center gap-2.5" aria-hidden="true">
              <div className="h-px flex-1 bg-[#384536]/10" />
              <span className="text-[11px] text-[#576855] font-bold">
                {ar ? 'أو بالبريد' : 'or with email'}
              </span>
              <div className="h-px flex-1 bg-[#384536]/10" />
            </div>
          </>
        )}

        {/* Built-in email/password form (always available) */}
        <form onSubmit={handleEmailAuth} noValidate className="space-y-3">
          {isRegisterMode && (
            <div>
              <label htmlFor="login-name" className={labelCls}>
                {ar ? 'الاسم (اختياري)' : 'Name (optional)'}
              </label>
              <input
                id="login-name"
                type="text"
                autoComplete="name"
                maxLength={80}
                disabled={busy}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={ar ? 'اسمك أو مزرعتك' : 'Your name or farm'}
                className={inputCls}
              />
            </div>
          )}

          <div>
            <label htmlFor="login-email" className={labelCls}>
              {ar ? 'البريد' : 'Email'}
            </label>
            <input
              id="login-email"
              ref={emailRef}
              type="email"
              autoComplete="email"
              inputMode="email"
              dir="ltr"
              disabled={busy}
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined }));
              }}
              placeholder="farmer@example.com"
              className={`${inputCls} text-left [unicode-bidi:isolate] ${fieldErrors.email ? '!border-[#A8382B]/60' : ''}`}
            />
            {fieldErrors.email && (
              <p id="login-email-error" role="alert" className="mt-1 text-xs font-bold text-[#A8382B]">
                {fieldErrors.email}
              </p>
            )}
          </div>

          <div>
            <div className="flex justify-between items-center">
              <label htmlFor="login-password" className={`${labelCls} mb-0`}>
                {ar ? 'كلمة المرور' : 'Password'}
              </label>
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-pressed={showPassword}
                className="inline-flex items-center min-h-[44px] px-2 -me-2 text-xs font-bold text-[#576855] hover:text-[#243023]"
              >
                {showPassword ? (ar ? 'إخفاء' : 'Hide') : ar ? 'إظهار' : 'Show'}
              </button>
            </div>
            <input
              id="login-password"
              ref={passwordRef}
              type={showPassword ? 'text' : 'password'}
              autoComplete={isRegisterMode ? 'new-password' : 'current-password'}
              dir="ltr"
              disabled={busy}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? 'login-password-error' : 'login-password-hint'}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined }));
              }}
              placeholder="••••••••"
              className={`${inputCls} text-left [unicode-bidi:isolate] ${fieldErrors.password ? '!border-[#A8382B]/60' : ''}`}
            />
            {fieldErrors.password ? (
              <p id="login-password-error" role="alert" className="mt-1 text-xs font-bold text-[#A8382B]">
                {fieldErrors.password}
              </p>
            ) : (
              <p id="login-password-hint" className="mt-1 text-[11px] font-semibold text-[#576855]">
                {ar ? (
                  <>
                    <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">8</span> أحرف على الأقل
                  </>
                ) : (
                  'At least 8 characters'
                )}
              </p>
            )}
          </div>

          {!isRegisterMode && (
            <div className="flex justify-end">
              <Link
                href="/forgot-password"
                className="inline-flex items-center min-h-[44px] px-2 -me-2 text-xs font-bold text-[#576855] hover:text-[#243023] underline underline-offset-4"
              >
                {ar ? 'نسيت كلمة المرور؟' : 'Forgot your password?'}
              </Link>
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            aria-busy={busy}
            className="w-full min-h-[52px] px-4 rounded-xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-sm font-bold shadow-md transition-all active:scale-[0.98] disabled:opacity-60 disabled:active:scale-100 flex items-center justify-center gap-2"
          >
            {busy ? (
              <>
                <span
                  aria-hidden="true"
                  className="w-4 h-4 border-2 border-[#FAF7F2] border-t-transparent rounded-full animate-spin shrink-0"
                />
                <span>
                  {redirecting
                    ? ar
                      ? 'تم، جارٍ التحويل…'
                      : 'Done, redirecting…'
                    : ar
                      ? 'جارٍ الاتصال…'
                      : 'Connecting…'}
                </span>
              </>
            ) : isRegisterMode ? (
              <span>{ar ? 'إنشاء حساب' : 'Sign Up'}</span>
            ) : (
              <span>{ar ? 'تسجيل الدخول' : 'Sign In'}</span>
            )}
          </button>
        </form>

        {isSupabaseConfigured && (
          <button
            type="button"
            onClick={handleSupabaseAuth}
            disabled={busy}
            className="w-full min-h-[48px] px-4 rounded-xl bg-[#EDE6D9] hover:bg-[#E3D9C9] border border-[#384536]/15 text-[#384536] text-xs font-bold transition-all active:scale-[0.98] disabled:opacity-60"
          >
            {ar ? 'الدخول عبر Supabase' : 'Continue with Supabase'}
          </button>
        )}
      </div>

      {/* Footer (original) */}
      <footer className="w-full max-w-sm sm:max-w-md mx-auto text-center text-[11px] text-[#576855] font-medium shrink-0 space-y-1">
        <Link
          href="/"
          className="inline-flex items-center min-h-[44px] px-2 font-bold text-[#576855] hover:text-[#243023] underline underline-offset-4"
        >
          {ar ? 'الرئيسية' : 'Home'}
        </Link>
      </footer>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <main
          className="min-h-dvh w-full bg-[#F8F5EE] flex items-center justify-center p-3 sm:p-5 overflow-x-hidden"
          role="status"
          aria-busy="true"
          aria-label="جارٍ التحميل"
        >
          <div className="w-full max-w-sm sm:max-w-md lg:max-w-lg bg-white/95 rounded-3xl border border-[#384536]/10 shadow-[0_12px_40px_rgba(56,69,54,0.08)] p-5 sm:p-7 lg:p-8 space-y-4">
            <div className="h-6 w-2/3 mx-auto rounded-xl bg-[#EDE6D9] animate-pulse" />
            <div className="h-11 w-full rounded-2xl bg-[#EDE6D9] animate-pulse" />
            <div className="h-12 w-full rounded-xl bg-[#FAF7F2] border border-[#384536]/10 animate-pulse" />
            <div className="h-12 w-full rounded-xl bg-[#FAF7F2] border border-[#384536]/10 animate-pulse" />
            <div className="h-[52px] w-full rounded-xl bg-[#384536]/20 animate-pulse" />
          </div>
        </main>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
