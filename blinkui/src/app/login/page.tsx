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

  return (
    <main
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="min-h-dvh w-full bg-paper text-ink flex flex-col gap-4 p-4"
    >
      {/* Official Google Identity Services Script */}
      {isGoogleConfigured && (
        <Script
          src="https://accounts.google.com/gsi/client"
          strategy="afterInteractive"
          onLoad={initGoogleIdentity}
        />
      )}

      {/* Top Header */}
      <header className="w-full max-w-sm sm:max-w-md lg:max-w-lg mx-auto flex justify-between items-center shrink-0">
        <div className="flex items-center gap-2">
          <img src="/logo.png" alt="" className="w-8 h-8 rounded-[8px] shrink-0" />
          <span className="font-bold text-sm">
            BlinkFarms
          </span>
        </div>
        <button
          onClick={toggleLang}
          className="bf-btn bf-btn-ghost !px-3 text-xs"
        >
          {lang === 'ar' ? 'English' : 'عربي'}
        </button>
      </header>

      {/* Main Single-Screen Form Card (No Scroll) */}
      <div className="bf-card w-full max-w-sm sm:max-w-md mx-auto p-5 sm:p-6 space-y-4 my-auto">
        {/* Title */}
        <div>
          <h1 className="text-xl font-bold">
            {isRegisterMode
              ? (lang === 'ar' ? 'حساب جديد' : 'Create account')
              : (lang === 'ar' ? 'تسجيل الدخول' : 'Sign In')}
          </h1>
          <p className="mt-1 text-sm text-muted">
            {lang === 'ar' ? 'بيانات حقلّك على جهازك حاليًا.' : 'Your field data stays on this device for now.'}
          </p>
        </div>

        {/* Tab Switcher */}
        <div className="flex gap-5 border-b border-ink/10 text-sm font-bold">
          <button
            type="button"
            onClick={() => {
              setIsRegisterMode(false);
              setAuthError(null);
              setAuthSuccess(null);
            }}
            aria-pressed={!isRegisterMode}
            className={`min-h-[44px] border-b-2 -mb-px ${
              !isRegisterMode ? 'border-ink text-ink' : 'border-transparent text-muted'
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
            className={`min-h-[44px] border-b-2 -mb-px ${
              isRegisterMode ? 'border-ink text-ink' : 'border-transparent text-muted'
            }`}
          >
            {lang === 'ar' ? 'حساب جديد' : 'Sign Up'}
          </button>
        </div>

        {/* Alerts */}
        {authError && (
          <div role="alert" className="text-sm font-bold text-clay">
            
            <span>{authError}</span>
          </div>
        )}

        {authSuccess && (
          <div role="status" className="text-sm font-bold text-leaf">
            
            <span>{authSuccess}</span>
          </div>
        )}


        {/* Google Sign-In */}
        <div className="space-y-1.5 pt-0.5">
          <div className="w-full flex justify-center items-center min-h-[42px]">
            <div
              key={lang}
              ref={googleBtnContainerRef}
              id="googleSignInContainer"
              className="flex justify-center items-center w-full max-w-[260px] overflow-hidden"
            />
          </div>
          {!isGoogleConfigured && (
            <p className="bf-caption text-center">
              {lang === 'ar' ? 'تسجيل Google غير مهيأ حاليًا.' : 'Google sign-in is not configured.'}
            </p>
          )}
        </div>

        {/* Divider */}
        <div className="flex items-center gap-2.5">
          <div className="h-px flex-1 bg-ink/10" />
          <span className="bf-caption">
            {isSupabaseConfigured
              ? lang === 'ar' ? 'أو بالبريد' : 'or with email'
              : lang === 'ar' ? 'أو بالبريد' : 'or with email'}
          </span>
          <div className="h-px flex-1 bg-ink/10" />
        </div>

        {/* Built-in Email/Password Form (always available) */}
        <form onSubmit={handleEmailAuth} className="space-y-2.5">
          {isRegisterMode && (
            <div>
              <label htmlFor="login-name" className="bf-label block mb-1.5">
                {lang === 'ar' ? 'الاسم (اختياري)' : 'Name (optional)'}
              </label>
              <input
                id="login-name"
                autoComplete="name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={lang === 'ar' ? 'مثال: مزرعة الحاج عبد الله' : 'e.g. Green Valley Farm'}
                className="bf-input !text-sm"
              />
            </div>
          )}

          <div>
            <label htmlFor="login-email" className="bf-label block mb-1.5">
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
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="farmer@example.com"
              className="bf-input !text-sm"
            />
            {fieldErrors.email && <p id="login-email-error" role="alert" className="mt-1 text-xs font-bold text-clay">{fieldErrors.email}</p>}
          </div>

          <div>
            <div className="flex justify-between items-center mb-0.5">
              <label htmlFor="login-password" className="bf-label block">
                {lang === 'ar' ? 'كلمة المرور' : 'Password'}
              </label>
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="text-xs font-bold text-muted min-h-[44px] px-2 -me-2"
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
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="bf-input !text-sm"
            />
            {fieldErrors.password ? (
              <p id="login-password-error" role="alert" className="mt-1 text-xs font-bold text-clay">{fieldErrors.password}</p>
            ) : (
              <p id="login-password-hint" className="bf-caption mt-1">{lang === 'ar' ? '٨ أحرف على الأقل' : 'At least 8 characters'}</p>
            )}
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="bf-btn bf-btn-primary bf-btn-block text-sm"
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
            className="bf-btn bf-btn-ghost bf-btn-block text-xs"
          >
            {lang === 'ar' ? 'الدخول عبر Supabase' : 'Continue with Supabase'}
          </button>
        )}
      </div>

      {/* Footer Info */}
      <footer className="w-full max-w-sm sm:max-w-md mx-auto text-center shrink-0">
        <Link href="/" className="text-xs font-bold underline underline-offset-4">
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
        <main className="min-h-dvh bg-paper flex items-center justify-center p-4" role="status" aria-busy="true">
          <div className="bf-card w-full max-w-sm p-5 space-y-3">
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
