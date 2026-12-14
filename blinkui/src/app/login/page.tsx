'use client';

import React, { useState, useEffect, useRef } from 'react';
import Script from 'next/script';
import { useRouter } from 'next/navigation';
import { Language } from '@/lib/types';
import { UserProfile } from '@/components/AuthGateway';
import { supabase, isSupabaseConfigured } from '@/lib/supabaseClient';

declare global {
  interface Window {
    google?: any;
  }
}

export default function LoginPage() {
  const router = useRouter();
  const [lang, setLang] = useState<Language>('en');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isRegisterMode, setIsRegisterMode] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSuccess, setAuthSuccess] = useState<string | null>(null);
  const [googleLoaded, setGoogleLoaded] = useState(false);
  const googleBtnContainerRef = useRef<HTMLDivElement>(null);

  // No hardcoded fallback: without env config, Google sign-in is disabled.
  const GOOGLE_CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || '';
  const isGoogleConfigured = Boolean(GOOGLE_CLIENT_ID);

  useEffect(() => {
    const savedLang = localStorage.getItem('blinkfarms_lang') as Language;
    if (savedLang) setLang(savedLang);

    // A localStorage profile is display data, not proof of authentication,
    // so it never auto-redirects. Only a real Supabase session does.
    if (supabase) {
      supabase.auth.getSession().then(({ data }) => {
        if (data.session) router.replace('/');
      });
    }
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
            theme: 'outline',
            size: 'large',
            text: 'continue_with',
            shape: 'rectangular',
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

  const handleSuccessfulAuth = (user: UserProfile) => {
    // Display profile only. Authentication proof is the server-issued
    // session cookie (Google) or the Supabase session — never this entry.
    localStorage.setItem('blinkfarms_auth_user', JSON.stringify(user));
    setIsLoading(false);
    router.push('/');
  };

  // Real Supabase Email/Password Authentication
  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password.trim()) {
      setAuthError(lang === 'ar' ? 'يرجى إدخال البريد وكلمة المرور' : 'Please provide email and password');
      return;
    }

    if (!supabase) {
      setAuthError(
        lang === 'ar'
          ? 'تسجيل الدخول بالبريد غير مهيأ: اضبط متغيرات Supabase أولًا'
          : 'Email sign-in is not configured: set the Supabase environment variables first'
      );
      return;
    }

    setIsLoading(true);
    setAuthError(null);
    setAuthSuccess(null);

    try {
      if (isRegisterMode) {
        // --- 1. Supabase User Registration ---
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password: password.trim(),
          options: {
            data: {
              name: name.trim() || email.split('@')[0],
              role: 'farmer',
            },
          },
        });

        if (error) throw error;

        if (!data.session || !data.user) {
          // Email confirmation pending: no session exists yet, so do not
          // pretend the user is signed in.
          setAuthSuccess(
            lang === 'ar'
              ? 'تم إنشاء الحساب. أكّد بريدك الإلكتروني ثم سجّل الدخول.'
              : 'Account created. Confirm your email, then sign in.'
          );
          return;
        }

        const newUser: UserProfile = {
          id: data.user.id,
          name: name.trim() || data.user.user_metadata?.name || email.split('@')[0],
          email: data.user.email || email.trim(),
          role: 'farmer',
          authProvider: 'supabase',
        };

        handleSuccessfulAuth(newUser);
      } else {
        // --- 2. Supabase User Sign In ---
        const { data, error } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password: password.trim(),
        });

        if (error) throw error;

        if (data.user && data.session) {
          const loggedUser: UserProfile = {
            id: data.user.id,
            name: data.user.user_metadata?.name || data.user.email?.split('@')[0] || email.split('@')[0],
            email: data.user.email || email.trim(),
            role: 'farmer',
            authProvider: 'supabase',
          };
          handleSuccessfulAuth(loggedUser);
        } else {
          throw new Error('Email not confirmed');
        }
      }
    } catch (err: any) {
      console.error('Supabase auth error:', err);
      let errMsg = err.message || 'حدث خطأ أثناء المصادقة';
      
      if (errMsg.includes('Invalid login credentials')) {
        errMsg = lang === 'ar' ? 'بيانات الدخول غير صحيحة، تأكد من البريد وكلمة المرور' : 'Invalid email or password';
      } else if (errMsg.includes('User already registered')) {
        errMsg = lang === 'ar' ? 'هذا البريد مسجل مسبقاً، يرجى التبديل لتسجيل الدخول' : 'User already registered. Please sign in';
      } else if (errMsg.includes('Password should be at least')) {
        errMsg = lang === 'ar' ? 'كلمة المرور يجب ألا تقل عن 6 أحرف' : 'Password must be at least 6 characters';
      } else if (errMsg.includes('Email not confirmed')) {
        errMsg = lang === 'ar' ? 'يرجى تأكيد بريدك الإلكتروني أولاً' : 'Email not confirmed yet';
      }
      setAuthError(errMsg);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <main
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="flex min-h-dvh w-full flex-col bg-bg p-4 font-sans text-text sm:p-6"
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
      <header className="mx-auto flex w-full max-w-md items-center justify-between">
        <div className="flex items-center gap-2">
          <img src="/logo.svg" alt="" className="h-9 w-9 rounded-md" />
          <span className="text-base font-bold text-text">
            BlinkFarms
          </span>
        </div>
        <button
          onClick={toggleLang}
          className="bf-btn bf-btn-secondary bf-btn-sm"
        >
          {lang === 'ar' ? 'English' : 'عربي'}
        </button>
      </header>

      {/* Main Single-Screen Form Card (No Scroll) */}
      <div className="bf-card mx-auto my-auto w-full max-w-md space-y-5 p-6 sm:p-8">
        {/* Title */}
        <div className="space-y-1">
          <h1 className="bf-h1">
            {isRegisterMode
              ? (lang === 'ar' ? 'إنشاء حساب مزارع جديد' : 'Create Farmer Account')
              : (lang === 'ar' ? 'تسجيل الدخول' : 'Sign In')}
          </h1>
          <p className="text-sm text-text-2">
            {lang === 'ar'
              ? 'سجّل دخولك لربط بيانات حقلك بمراصد ناسا الفضائية'
              : 'Sign in to access NASA Earth Observation records'}
          </p>
        </div>

        {/* Tab Switcher */}
        <div className="bf-segmented grid-cols-2" role="group">
          <button
            type="button"
            onClick={() => {
              setIsRegisterMode(false);
              setAuthError(null);
              setAuthSuccess(null);
            }}
            aria-pressed={!isRegisterMode}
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
          >
            {lang === 'ar' ? 'حساب جديد' : 'Sign Up'}
          </button>
        </div>

        {/* Alerts */}
        {authError && (
          <div className="bf-alert bf-alert-danger" role="alert">
            <span>{authError}</span>
          </div>
        )}

        {authSuccess && (
          <div className="bf-alert bf-alert-success" role="status">
            <span>{authSuccess}</span>
          </div>
        )}

        {/* No demo login: it must never unlock data or tools. */}
        {!isGoogleConfigured && !isSupabaseConfigured && (
          <p className="bf-alert bf-alert-warning" role="status">
            {lang === 'ar'
              ? 'لا توجد طريقة تسجيل دخول مهيأة بعد: اضبط Google أو Supabase في متغيرات البيئة.'
              : 'No sign-in method is configured yet: set up Google or Supabase in the environment variables.'}
          </p>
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
          <p className="bf-caption text-center">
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
          <div className="h-px flex-1 bg-border" />
          <span className="bf-caption font-semibold">
            {isSupabaseConfigured
              ? lang === 'ar'
                ? 'أو بالبريد عبر Supabase'
                : 'or with Supabase'
              : lang === 'ar'
                ? 'البريد عبر Supabase غير مهيأ'
                : 'Supabase email is not configured'}
          </span>
          <div className="h-px flex-1 bg-border" />
        </div>

        {/* Supabase Email/Password Form */}
        <form onSubmit={handleEmailAuth} className="space-y-4">
          {isRegisterMode && (
            <div>
              <label htmlFor="login-name" className="bf-label mb-1.5 block">
                {lang === 'ar' ? 'اسم المزارع أو الحقل' : 'Farmer or Field Name'}
              </label>
              <input
                type="text"
                id="login-name"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={lang === 'ar' ? 'مثال: مزرعة الحاج عبد الله' : 'e.g. Green Valley Farm'}
                className="bf-input"
              />
            </div>
          )}

          <div>
            <label htmlFor="login-email" className="bf-label mb-1.5 block">
              {lang === 'ar' ? 'البريد الإلكتروني' : 'Email Address'}
            </label>
            <input
              type="email"
              id="login-email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="farmer@example.com"
              className="bf-input"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <label htmlFor="login-password" className="bf-label">
                {lang === 'ar' ? 'كلمة المرور' : 'Password'}
              </label>
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="bf-btn bf-btn-ghost bf-btn-sm -my-2"
              >
                {showPassword
                  ? (lang === 'ar' ? 'إخفاء' : 'Hide')
                  : (lang === 'ar' ? 'إظهار' : 'Show')}
              </button>
            </div>
            <input
              type={showPassword ? 'text' : 'password'}
              id="login-password"
              autoComplete={isRegisterMode ? 'new-password' : 'current-password'}
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="bf-input"
            />
          </div>

          <button
            type="submit"
            disabled={isLoading || !isSupabaseConfigured}
            className="bf-btn bf-btn-primary w-full" aria-busy={isLoading || undefined}
          >
            {isLoading ? (
              <>
                <span className="bf-spinner" aria-hidden="true" />
                <span>{lang === 'ar' ? 'جارٍ الاتصال...' : 'Connecting...'}</span>
              </>
            ) : isRegisterMode ? (
              <span>{lang === 'ar' ? 'إنشاء حساب عبر Supabase' : 'Sign Up with Supabase'}</span>
            ) : (
              <span>{lang === 'ar' ? 'تسجيل الدخول' : 'Sign In'}</span>
            )}
          </button>
        </form>
      </div>

      {/* Footer Info */}
      <footer className="bf-caption mx-auto w-full max-w-md pt-4 text-center">
        <span>BlinkFarms — NASA Space Apps Challenge 2026</span>
      </footer>
    </main>
  );
}
