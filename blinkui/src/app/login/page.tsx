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
      className="h-[100dvh] max-h-[100dvh] w-full bg-[#F8F5EE] text-[#243023] flex flex-col justify-between p-3 sm:p-5 overflow-hidden font-sans select-none"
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
          <img src="/logo.png" alt="BlinkFarms Logo" className="w-7 h-7 sm:w-8 sm:h-8 lg:w-9 lg:h-9 object-contain drop-shadow-xs" />
          <span className="font-black text-sm lg:text-base tracking-tight text-[#243023]">
            BlinkFarms
          </span>
        </div>
        <button
          onClick={toggleLang}
          className="text-[11px] lg:text-xs font-bold px-3.5 py-1 rounded-full bg-[#EDE6D9] hover:bg-[#E2D8C6] border border-[#384536]/10 text-[#243023] active:scale-95 transition-all"
        >
          {lang === 'ar' ? 'English' : 'عربي'}
        </button>
      </header>

      {/* Main Single-Screen Form Card (No Scroll) */}
      <div className="w-full max-w-sm sm:max-w-md lg:max-w-lg mx-auto bg-white/95 backdrop-blur-2xl rounded-3xl p-5 sm:p-7 lg:p-8 shadow-[0_12px_40px_rgba(56,69,54,0.08)] border border-[#384536]/10 space-y-4 my-auto shrink-0">
        {/* Title */}
        <div className="text-center space-y-1">
          <h1 className="text-lg sm:text-xl lg:text-2xl font-black text-[#243023] tracking-tight">
            {isRegisterMode
              ? (lang === 'ar' ? 'إنشاء حساب مزارع جديد' : 'Create Farmer Account')
              : (lang === 'ar' ? 'تسجيل الدخول' : 'Sign In')}
          </h1>
          <p className="text-[11px] lg:text-xs text-[#576855]">
            {lang === 'ar'
              ? 'سجّل دخولك لربط بيانات حقلك بمراصد ناسا الفضائية'
              : 'Sign in to access NASA Earth Observation records'}
          </p>
        </div>

        {/* Tab Switcher */}
        <div className="grid grid-cols-2 p-1 bg-[#EDE6D9] rounded-2xl text-[11px] font-bold border border-[#384536]/10">
          <button
            type="button"
            onClick={() => {
              setIsRegisterMode(false);
              setAuthError(null);
              setAuthSuccess(null);
            }}
            className={`py-1.5 rounded-xl transition-all ${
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
            className={`py-1.5 rounded-xl transition-all ${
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
          <div className="py-2 px-3 rounded-xl bg-[#A8382B]/10 border border-[#A8382B]/20 text-[#A8382B] text-[11px] font-semibold text-center flex items-center justify-center gap-1.5">
            <span>⚠️</span>
            <span>{authError}</span>
          </div>
        )}

        {authSuccess && (
          <div className="py-2 px-3 rounded-xl bg-[#2F6E3E]/10 border border-[#2F6E3E]/20 text-[#2F6E3E] text-[11px] font-semibold text-center flex items-center justify-center gap-1.5">
            <span>✅</span>
            <span>{authSuccess}</span>
          </div>
        )}

        {/* No demo login: it must never unlock data or tools. */}
        {!isGoogleConfigured && !isSupabaseConfigured && (
          <p className="py-2 px-3 rounded-xl bg-[#A8382B]/10 border border-[#A8382B]/20 text-[#A8382B] text-[11px] font-semibold text-center">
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
          <p className="text-[10px] text-center text-[#7E907C]">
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
          <div className="h-px flex-1 bg-[#384536]/10" />
          <span className="text-[10px] text-[#7E907C] font-bold uppercase tracking-wider">
            {isSupabaseConfigured
              ? lang === 'ar'
                ? 'أو بالبريد عبر Supabase'
                : 'or with Supabase'
              : lang === 'ar'
                ? 'البريد عبر Supabase غير مهيأ'
                : 'Supabase email is not configured'}
          </span>
          <div className="h-px flex-1 bg-[#384536]/10" />
        </div>

        {/* Supabase Email/Password Form */}
        <form onSubmit={handleEmailAuth} className="space-y-2.5">
          {isRegisterMode && (
            <div>
              <label className="block text-[10px] font-bold text-[#576855] mb-0.5">
                {lang === 'ar' ? 'اسم المزارع أو الحقل' : 'Farmer or Field Name'}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={lang === 'ar' ? 'مثال: مزرعة الحاج عبد الله' : 'e.g. Green Valley Farm'}
                className="w-full px-3 py-2 rounded-xl bg-[#FAF7F2] text-xs font-medium text-[#243023] placeholder:text-[#7E907C] focus:outline-none focus:ring-1.5 focus:ring-[#384536] border border-[#384536]/15 transition-all"
              />
            </div>
          )}

          <div>
            <label className="block text-[10px] font-bold text-[#576855] mb-0.5">
              {lang === 'ar' ? 'البريد الإلكتروني' : 'Email Address'}
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="farmer@example.com"
              className="w-full px-3 py-2 rounded-xl bg-[#FAF7F2] text-xs font-medium text-[#243023] placeholder:text-[#7E907C] focus:outline-none focus:ring-1.5 focus:ring-[#384536] border border-[#384536]/15 transition-all"
            />
          </div>

          <div>
            <div className="flex justify-between items-center mb-0.5">
              <label className="block text-[10px] font-bold text-[#576855]">
                {lang === 'ar' ? 'كلمة المرور' : 'Password'}
              </label>
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="text-[10px] text-[#576855] hover:text-[#243023]"
              >
                {showPassword
                  ? (lang === 'ar' ? 'إخفاء' : 'Hide')
                  : (lang === 'ar' ? 'إظهار' : 'Show')}
              </button>
            </div>
            <input
              type={showPassword ? 'text' : 'password'}
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full px-3 py-2 rounded-xl bg-[#FAF7F2] text-xs font-medium text-[#243023] placeholder:text-[#7E907C] focus:outline-none focus:ring-1.5 focus:ring-[#384536] border border-[#384536]/15 transition-all"
            />
          </div>

          <button
            type="submit"
            disabled={isLoading || !isSupabaseConfigured}
            className="w-full py-2.5 px-4 rounded-xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-md transition-all active:scale-[0.98] disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {isLoading ? (
              <>
                <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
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
      <footer className="w-full max-w-sm sm:max-w-md mx-auto text-center text-[10px] text-[#7E907C] font-medium shrink-0">
        <span>BlinkFarms — NASA Space Apps Challenge 2026</span>
      </footer>
    </main>
  );
}
