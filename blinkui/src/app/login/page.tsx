'use client';

import React, { useState, useEffect, useRef } from 'react';
import Script from 'next/script';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Suspense } from 'react';
import { readOnboarding, routeAfterAuth } from '@/lib/flow';
import { Language } from '@/lib/types';
import { UserProfile } from '@/components/AuthGateway';
import { supabase, isSupabaseConfigured } from '@/lib/supabaseClient';
import { accountApi, type AccountUser } from '@/lib/accountClient';

declare global {
  interface Window {
    google?: any;
  }
}

function LoginForm() {
  const router = useRouter();
  const [lang, setLang] = useState<Language>('ar');
  const searchParams = useSearchParams();
  const nextParam = searchParams.get('next');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isRegisterMode, setIsRegisterMode] = useState(searchParams.get('mode') === 'register');
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSuccess, setAuthSuccess] = useState<string | null>(null);
  const [googleLoaded, setGoogleLoaded] = useState(false);
  const googleBtnContainerRef = useRef<HTMLDivElement>(null);

  // No hardcoded fallback: without env config, Google sign-in is disabled.
  const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || '';
  const isGoogleConfigured = Boolean(GOOGLE_CLIENT_ID);

  useEffect(() => {
    const savedLang = localStorage.getItem('blinkfarms_lang');
    const effective: Language = savedLang === 'en' ? 'en' : 'ar';
    setLang(effective);
    document.documentElement.lang = effective;
    document.documentElement.dir = effective === 'ar' ? 'rtl' : 'ltr';

    // A localStorage profile is display data, not proof of authentication.
    // Only the server session cookie (/api/auth/me) auto-redirects.
    accountApi.me().then(({ status, data }) => {
      if (status === 200 && data.user) {
        router.replace(data.user.onboardingCompleted ? '/' : '/onboarding');
      }
    }).catch(() => undefined);
  }, [router]);

  // Google Sign-In Callback: the credential is verified server-side
  // (signature/iss/aud/exp via Google JWKS). The client never decodes or
  // trusts the JWT payload itself.
  const handleGoogleCredentialResponse = async (response: any) => {
    if (!response || !response.credential) {
      setAuthError(lang === 'ar' ? 'فشل تسجيل الدخول عبر Google' : 'Google sign-in failed');
      return;
    }

    setIsLoading(true);
    setAuthError(null);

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
            ? lang === 'ar'
              ? 'تسجيل الدخول عبر Google غير مهيأ على الخادم'
              : 'Google sign-in is not configured on the server'
            : lang === 'ar'
              ? 'تعذر التحقق من حساب Google على الخادم'
              : 'Could not verify the Google account on the server'
        );
        return;
      }
      handleSuccessfulAuth(data.user as UserProfile);
    } catch (e) {
      setIsLoading(false);
      setAuthError(
        lang === 'ar' ? 'تعذر الاتصال بخادم التحقق' : 'Could not reach the verification server'
      );
    }
  };

  // Initialize Google Identity Services with Dark / Filled Black Theme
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
            theme: 'filled_black', // sleek black theme matching dark UI
            size: 'large',
            text: 'continue_with',
            shape: 'pill',
            logo_alignment: 'left',
            width: 260,
            locale: lang === 'ar' ? 'ar' : 'en',
          });
        }
      } catch (err) {
        console.warn('Error initializing Google GSI button:', err);
      }
    }
  };

  useEffect(() => {
    initGoogleIdentity();
  }, [lang, googleLoaded]);

  const toggleLang = () => {
    const nextLang = lang === 'ar' ? 'en' : 'ar';
    setLang(nextLang);
    localStorage.setItem('blinkfarms_lang', nextLang);
    document.documentElement.lang = nextLang;
    document.documentElement.dir = nextLang === 'ar' ? 'rtl' : 'ltr';
  };

  const handleSuccessfulAuth = (user: UserProfile & { onboardingCompleted?: boolean }) => {
    // Display profile only. Authentication proof is the server-issued
    // httpOnly session cookie — never this localStorage entry.
    localStorage.setItem('blinkfarms_auth_user', JSON.stringify({ ...user, authProvider: (user as any).authProvider || 'password' }));
    setIsLoading(false);
    router.push(user.onboardingCompleted ? '/' : '/onboarding');
  };

  // Built-in email/password (always available: Neon/Postgres via
  // DATABASE_URL, SQLite locally). Supabase below is an optional extra.
  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setAuthError(lang === 'ar' ? 'يرجى إدخال البريد وكلمة المرور' : 'Please provide email and password');
      return;
    }
    setIsLoading(true);
    setAuthError(null);
    setAuthSuccess(null);
    try {
      const { status, data } = isRegisterMode
        ? await accountApi.register(email.trim(), password, name.trim())
        : await accountApi.login(email.trim(), password);
      if (!data.success || !data.user) {
        const messages: Record<string, [string, string]> = {
          invalid_credentials: ['بيانات الدخول غير صحيحة، تأكد من البريد وكلمة المرور', 'Invalid email or password'],
          email_already_registered: ['هذا البريد مسجل مسبقاً، يرجى التبديل لتسجيل الدخول', 'User already registered. Please sign in'],
          invalid_email_or_password: ['بريد غير صحيح أو كلمة مرور أقل من 8 أحرف', 'Invalid email or password under 8 characters'],
          rate_limited: ['محاولات كثيرة، انتظر ثم حاول مرة أخرى', 'Too many attempts, please wait and retry'],
        };
        const msg = messages[data.error || ''] || ['حدث خطأ أثناء المصادقة', 'Authentication error'];
        setAuthError(lang === 'ar' ? msg[0] : msg[1]);
        return;
      }
      handleSuccessfulAuth(data.user as AccountUser & UserProfile);
    } catch {
      setAuthError(lang === 'ar' ? 'تعذر الاتصال بالخادم' : 'Could not reach the server');
    } finally {
      setIsLoading(false);
    }
  };

  // Optional Supabase sign-in (only when configured): verified server-side
  // and exchanged for the same first-party session as email/password.
  const handleSupabaseAuth = async () => {
    if (!supabase) return;
    setIsLoading(true);
    setAuthError(null);
    try {
      const { data, error } = isRegisterMode
        ? await supabase.auth.signUp({ email: email.trim(), password })
        : await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) throw error;
      if (!data.session) {
        setAuthSuccess(lang === 'ar'
          ? 'تم إنشاء الحساب في Supabase. أكّد بريدك ثم سجّل الدخول.'
          : 'Supabase account created. Confirm your email, then sign in.');
        return;
      }
      const exchanged = await accountApi.exchangeSupabase(data.session.access_token);
      if (!exchanged.data.success || !exchanged.data.user) throw new Error('exchange failed');
      handleSuccessfulAuth(exchanged.data.user as AccountUser & UserProfile);
    } catch (err: any) {
      setAuthError(err?.message || (lang === 'ar' ? 'فشل دخول Supabase' : 'Supabase sign-in failed'));
    } finally {
      setIsLoading(false);
    }
  };

  // Round 4: Omar's original login surface restored — wide quiet cream
  // canvas (#F8F5EE), one large white card (~28px corners, very soft
  // shadow), cream segmented track with forest active state, pale-cream
  // inputs, wide dark-forest primary button. Auth logic above untouched;
  // no demo sign-in, no invented claims.
  return (
    <main
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="min-h-dvh w-full bg-[#F8F5EE] text-[#243023] flex flex-col gap-6 px-4 py-5 sm:p-6 overflow-x-hidden"
    >
      {/* Official Google Identity Services Script */}
      {isGoogleConfigured && (
        <Script
          src="https://accounts.google.com/gsi/client"
          strategy="afterInteractive"
          onLoad={initGoogleIdentity}
        />
      )}

      {/* Top Header: logo + name, one cream language capsule */}
      <header className="w-full max-w-md mx-auto flex justify-between items-center shrink-0">
        <div className="flex items-center gap-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="w-9 h-9 object-contain shrink-0" />
          <span className="font-extrabold tracking-tight text-[15px]">
            BlinkFarms
          </span>
        </div>
        <button
          onClick={toggleLang}
          className="inline-flex items-center min-h-[44px] px-4 rounded-full bg-[#EDE6D9] hover:bg-[#E2D8C6] border border-[#384536]/10 text-xs font-bold text-[#243023] transition-colors"
        >
          {lang === 'ar' ? 'English' : 'عربي'}
        </button>
      </header>

      {/* Main form card */}
      <div className="bf-card w-full max-w-md mx-auto my-auto !bg-white !rounded-[28px] !border-[#384536]/10 shadow-[0_12px_40px_rgba(56,69,54,0.08)] p-6 sm:p-8 space-y-5">
        {/* Title */}
        <div className="text-center">
          <h1 className="text-[22px] sm:text-2xl font-extrabold tracking-tight text-[#243023]">
            {isRegisterMode
              ? (lang === 'ar' ? 'حساب جديد' : 'Create account')
              : (lang === 'ar' ? 'تسجيل الدخول' : 'Sign In')}
          </h1>
          <p className="mt-1.5 text-sm text-[#576855]">
            {lang === 'ar' ? 'بيانات حقلّك على جهازك حاليًا.' : 'Your field data stays on this device for now.'}
          </p>
        </div>

        {/* Segmented switcher: cream track, forest active */}
        <div className="grid grid-cols-2 gap-1 p-1 bg-[#EDE6D9] rounded-2xl border border-[#384536]/10 text-sm font-bold">
          <button
            type="button"
            onClick={() => {
              setIsRegisterMode(false);
              setAuthError(null);
              setAuthSuccess(null);
            }}
            aria-pressed={!isRegisterMode}
            className={`min-h-[44px] rounded-xl transition-colors ${
              !isRegisterMode
                ? 'bg-[#384536] text-[#FAF7F2] shadow-sm'
                : 'text-[#576855] hover:text-[#243023]'
            }`}
          >
            {lang === 'ar' ? 'تسجيل الدخول' : 'Sign In'}
          </button>
          <button
            type="button"
            onClick={() => {
              setIsRegisterMode(true);
              setAuthError(null);
              setAuthSuccess(null);
            }}
            aria-pressed={isRegisterMode}
            className={`min-h-[44px] rounded-xl transition-colors ${
              isRegisterMode
                ? 'bg-[#384536] text-[#FAF7F2] shadow-sm'
                : 'text-[#576855] hover:text-[#243023]'
            }`}
          >
            {lang === 'ar' ? 'حساب جديد' : 'Sign Up'}
          </button>
        </div>

        {/* Alerts */}
        {authError && (
          <div role="alert" className="py-2.5 px-3 rounded-xl bg-[#A8382B]/10 border border-[#A8382B]/20 text-[#A8382B] text-sm font-semibold text-center">
            <span>{authError}</span>
          </div>
        )}

        {authSuccess && (
          <div role="status" className="py-2.5 px-3 rounded-xl bg-[#2F6E3E]/10 border border-[#2F6E3E]/20 text-[#2F6E3E] text-sm font-semibold text-center">
            <span>{authSuccess}</span>
          </div>
        )}

        {/* Google Sign-In */}
        <div className="space-y-1.5">
          <div className="w-full flex justify-center items-center min-h-[42px]">
            <div
              key={lang}
              ref={googleBtnContainerRef}
              id="googleSignInContainer"
              className="flex justify-center items-center w-full max-w-[260px] overflow-hidden"
            />
          </div>
          {!isGoogleConfigured && (
            <p className="text-xs text-center text-[#576855]">
              {lang === 'ar' ? 'تسجيل Google غير مهيأ حاليًا.' : 'Google sign-in is not configured.'}
            </p>
          )}
        </div>

        {/* Divider */}
        <div className="flex items-center gap-2.5">
          <div className="h-px flex-1 bg-[#384536]/10" />
          <span className="text-xs font-bold text-[#576855]">
            {lang === 'ar' ? 'أو بالبريد' : 'or with email'}
          </span>
          <div className="h-px flex-1 bg-[#384536]/10" />
        </div>

        {/* Built-in Email/Password Form (always available) */}
        <form onSubmit={handleEmailAuth} className="space-y-4">
          {isRegisterMode && (
            <div>
              <label htmlFor="login-name" className="bf-label !text-[#576855] block mb-1.5">
                {lang === 'ar' ? 'الاسم (اختياري)' : 'Name (optional)'}
              </label>
              <input
                id="login-name"
                autoComplete="name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={lang === 'ar' ? 'مثال: مزرعة الحاج عبد الله' : 'e.g. Green Valley Farm'}
                className="bf-input !bg-[#FAF7F2] !rounded-[14px] !border-[#384536]/15 !text-[15px]"
              />
            </div>
          )}

          <div>
            <label htmlFor="login-email" className="bf-label !text-[#576855] block mb-1.5">
              {lang === 'ar' ? 'البريد الإلكتروني' : 'Email address'}
            </label>
            <input
              id="login-email"
              autoComplete="email"
              inputMode="email"
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? 'login-email-error' : undefined}
              type="email"
              required
              dir="ltr"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="farmer@example.com"
              className="bf-input bf-num [direction:ltr] [unicode-bidi:isolate] text-left !bg-[#FAF7F2] !rounded-[14px] !border-[#384536]/15 !text-[15px]"
            />
            {fieldErrors.email && <p id="login-email-error" role="alert" className="mt-1 text-xs font-bold text-[#A8382B]">{fieldErrors.email}</p>}
          </div>

          <div>
            <div className="flex justify-between items-center">
              <label htmlFor="login-password" className="bf-label !text-[#576855] block">
                {lang === 'ar' ? 'كلمة المرور' : 'Password'}
              </label>
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="text-xs font-bold text-[#576855] hover:text-[#243023] min-h-[44px] px-2 -me-2"
              >
                {showPassword
                  ? (lang === 'ar' ? 'إخفاء' : 'Hide')
                  : (lang === 'ar' ? 'إظهار' : 'Show')}
              </button>
            </div>
            <input
              id="login-password"
              autoComplete={isRegisterMode ? 'new-password' : 'current-password'}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? 'login-password-error' : 'login-password-hint'}
              type={showPassword ? 'text' : 'password'}
              required
              minLength={8}
              dir="ltr"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="bf-input bf-num [direction:ltr] [unicode-bidi:isolate] text-left !bg-[#FAF7F2] !rounded-[14px] !border-[#384536]/15 !text-[15px]"
            />
            {fieldErrors.password ? (
              <p id="login-password-error" role="alert" className="mt-1 text-xs font-bold text-[#A8382B]">{fieldErrors.password}</p>
            ) : (
              <p id="login-password-hint" className="mt-1.5 text-xs text-[#576855]">{lang === 'ar' ? '٨ أحرف على الأقل' : 'At least 8 characters'}</p>
            )}
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="bf-btn bf-btn-primary bf-btn-block !bg-[#384536] hover:!bg-[#253024] !text-[#FAF7F2] !rounded-[14px] !min-h-[52px] text-[15px] font-bold shadow-md"
          >
            {isLoading ? (
              <>
                <span className="bf-spinner" aria-hidden="true" />
                <span>{lang === 'ar' ? 'جارٍ الاتصال...' : 'Connecting...'}</span>
              </>
            ) : isRegisterMode ? (
              <span>{lang === 'ar' ? 'إنشاء حساب' : 'Sign Up'}</span>
            ) : (
              <span>{lang === 'ar' ? 'تسجيل الدخول' : 'Sign In'}</span>
            )}
          </button>
        </form>
        {isSupabaseConfigured && (
          <button
            type="button"
            onClick={handleSupabaseAuth}
            disabled={isLoading}
            className="bf-btn bf-btn-ghost bf-btn-block !rounded-[14px] !text-[#576855] text-xs font-bold"
          >
            {lang === 'ar' ? 'الدخول عبر Supabase' : 'Continue with Supabase'}
          </button>
        )}
      </div>

      {/* Footer Info */}
      <footer className="w-full max-w-md mx-auto text-center shrink-0">
        <Link href="/" className="text-xs font-bold text-[#576855] hover:text-[#243023] underline underline-offset-4">
          {lang === 'ar' ? 'الصفحة الرئيسية وحدود المنتج' : 'Home and product limits'}
        </Link>
      </footer>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <main className="min-h-dvh bg-[#F8F5EE] flex items-center justify-center p-4" role="status" aria-busy="true">
          <div className="w-full max-w-md bg-white rounded-[28px] border border-[#384536]/10 shadow-[0_12px_40px_rgba(56,69,54,0.08)] p-6 sm:p-8 space-y-3">
            <div className="bf-skeleton h-6 w-2/3" />
            <div className="bf-skeleton h-11 w-full" />
            <div className="bf-skeleton h-11 w-full" />
          </div>
        </main>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
