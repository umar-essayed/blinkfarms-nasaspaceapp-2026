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
    localStorage.setItem('blinkfarms_auth_user', JSON.stringify(user));
    localStorage.setItem('blinkfarms_story_v3', 'true');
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
      className="bf-ledger-bg min-h-dvh w-full text-ink flex flex-col gap-4 p-3 sm:p-5 font-sans"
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
          <img src="/logo.svg" alt="" className="w-9 h-9 rounded-[10px]" />
          <span className="font-black text-sm lg:text-base tracking-tight text-ink">
            BlinkFarms
          </span>
        </div>
        <button
          onClick={toggleLang}
          className="text-[11px] lg:text-xs font-bold px-3.5 py-1 rounded-full bg-paper-2 hover:bg-paper-2 border border-ink/15 text-ink active:scale-95 transition-all"
        >
          {lang === 'ar' ? 'English' : 'عربي'}
        </button>
      </header>

      {/* Main Single-Screen Form Card (No Scroll) */}
      <div className="w-full max-w-sm sm:max-w-md lg:max-w-lg mx-auto bg-paper-card rounded-[14px] p-5 sm:p-7 lg:p-8 shadow-stamp border-[1.5px] border-ink/25 space-y-4 my-auto">
        {/* Title */}
        <div className="text-center space-y-1">
          <h1 className="text-lg sm:text-xl lg:text-2xl font-black text-ink tracking-tight">
            {isRegisterMode
              ? (lang === 'ar' ? 'إنشاء حساب مزارع جديد' : 'Create Farmer Account')
              : (lang === 'ar' ? 'تسجيل الدخول' : 'Sign In')}
          </h1>
          <p className="text-[11px] lg:text-xs text-muted">
            {lang === 'ar'
              ? 'حسابك بداية الإعداد: تعريف قصير، رسم حدود حقلّك، وبعدها قرارات بمصدرها. بيانات الحقل على جهازك حاليًا.'
              : 'Your account starts setup: short onboarding, draw your boundary, then sourced decisions. Field data stays on this device for now.'}
          </p>
        </div>

        {/* Tab Switcher */}
        <div className="grid grid-cols-2 p-1 bg-paper-2 rounded-[12px] text-[11px] font-bold border border-ink/15">
          <button
            type="button"
            onClick={() => {
              setIsRegisterMode(false);
              setAuthError(null);
              setAuthSuccess(null);
            }}
            className={`py-1.5 rounded-[10px] transition-all ${
              !isRegisterMode
                ? 'bg-ink text-paper shadow-sm'
                : 'text-muted hover:text-ink'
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
            className={`py-1.5 rounded-[10px] transition-all ${
              isRegisterMode
                ? 'bg-ink text-paper shadow-sm'
                : 'text-muted hover:text-ink'
            }`}
          >
            {lang === 'ar' ? 'حساب جديد' : 'Sign Up'}
          </button>
        </div>

        {/* Alerts */}
        {authError && (
          <div role="alert" className="py-2.5 px-3 rounded-[10px] bg-clay-soft border border-clay/40 text-clay text-xs font-bold text-center">
            
            <span>{authError}</span>
          </div>
        )}

        {authSuccess && (
          <div role="status" className="py-2.5 px-3 rounded-[10px] bg-leaf-soft border border-leaf/40 text-leaf text-xs font-bold text-center">
            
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
          <p className="text-[10px] text-center text-muted">
            {isGoogleConfigured
              ? lang === 'ar'
                ? 'تسجيل بحساب Google مع تحقق خادمي'
                : 'Sign in with Google, verified server-side'
              : lang === 'ar'
                ? 'تسجيل Google غير مهيأ (NEXT_PUBLIC_GOOGLE_CLIENT_ID غير مضبوط)'
                : 'Google sign-in is not configured (NEXT_PUBLIC_GOOGLE_CLIENT_ID is unset)'}
          </p>
        </div>

        {/* Divider */}
        <div className="flex items-center gap-2.5">
          <div className="h-px flex-1 bg-ink/10" />
          <span className="text-[10px] text-muted font-bold uppercase tracking-wider">
            {isSupabaseConfigured
              ? lang === 'ar' ? 'أو بالبريد الإلكتروني' : 'or with email'
              : lang === 'ar' ? 'أو بالبريد الإلكتروني' : 'or with email'}
          </span>
          <div className="h-px flex-1 bg-ink/10" />
        </div>

        {/* Built-in Email/Password Form (always available) */}
        <form onSubmit={handleEmailAuth} className="space-y-2.5">
          {isRegisterMode && (
            <div>
              <label htmlFor="login-name" className="bf-label block mb-1.5">
                {lang === 'ar' ? 'اسم المزارع أو الحقل (اختياري)' : 'Farmer or field name (optional)'}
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
                className="text-[10px] text-muted hover:text-ink"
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
              <p id="login-password-hint" className="mt-1 text-[11px] font-bold text-muted">{lang === 'ar' ? '٦ أحرف على الأقل' : 'At least 6 characters'}</p>
            )}
          </div>

          <button
            type="submit"
            disabled={isLoading || !isSupabaseConfigured}
            className="bf-btn bf-btn-primary bf-btn-block text-sm"
          >
            {isLoading ? (
              <>
                <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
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
            className="w-full py-2 px-4 rounded-xl border border-[#384536]/25 text-[#384536] text-[11px] font-bold transition-all active:scale-[0.98] disabled:opacity-50"
          >
            {lang === 'ar' ? 'الدخول عبر Supabase (اختياري)' : 'Continue with Supabase (optional)'}
          </button>
        )}
      </div>

      {/* Footer Info */}
      <footer className="w-full max-w-sm sm:max-w-md mx-auto text-center text-[11px] text-muted font-bold shrink-0 space-y-1">
        <Link href="/" className="underline text-canal">
          {lang === 'ar' ? 'رجوع للصفحة الرئيسية وحدود المنتج' : 'Back to home and product limits'}
        </Link>
        <p>BlinkFarms — {lang === 'ar' ? 'نموذج أولي' : 'prototype'}</p>
      </footer>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <main className="bf-ledger-bg min-h-dvh flex items-center justify-center p-4" role="status" aria-busy="true">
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
