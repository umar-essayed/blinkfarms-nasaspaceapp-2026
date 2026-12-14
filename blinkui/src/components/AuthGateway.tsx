'use client';

// ==============================================================================
// BlinkFarms — AuthGateway (honest sign-in notice)
//
// This component previously invented verified users (fake Google farmer,
// any email/password after a timeout, one-click judge demo) and stored them
// in localStorage as if authenticated. That behavior is removed: the only
// real sign-in paths are Google ID-token verification on the server
// (/api/auth/google) and Supabase email/password, both on the /login page.
//
// The UserProfile type stays exported here because existing screens import
// it. `authProvider` records how the profile was actually verified; a
// profile without a provider (e.g. a legacy/forged localStorage entry) must
// not be treated as authenticated or used to unlock sensitive data/tools.
// ==============================================================================

import React from 'react';
import { Language } from '@/lib/types';

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: 'farmer' | 'evaluator';
  avatar?: string;
  /** How this profile was verified. Absent = unverified display data only. */
  authProvider?: 'google' | 'supabase' | 'password' | string;
}

interface AuthGatewayProps {
  lang: Language;
  /** Kept for API compatibility; this notice never fabricates a login. */
  onLoginSuccess?: (user: UserProfile) => void;
  onSkip?: () => void;
}

export default function AuthGateway({ lang, onSkip }: AuthGatewayProps) {
  return (
    <div className="fixed inset-0 z-[3500] bg-black/85 backdrop-blur-xl flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white dark:bg-neutral-900 rounded-3xl p-6 sm:p-8 shadow-2xl border border-black/10 dark:border-white/10 space-y-5 text-center">
        <h2 className="text-xl sm:text-2xl font-black text-neutral-900 dark:text-white tracking-tight">
          {lang === 'ar' ? 'تسجيل الدخول' : 'Sign In'}
        </h2>
        <p className="text-xs sm:text-sm text-neutral-500 dark:text-neutral-400 leading-relaxed">
          {lang === 'ar'
            ? 'تسجيل الدخول الحقيقي يتم من صفحة الدخول بالبريد وكلمة المرور (حساب محفوظ في قاعدة البيانات)، أو Google/Supabase عند تهيئتهما. لا يوجد دخول تجريبي يفتح بيانات أو أدوات حساسة.'
            : 'Real sign-in happens on the login page with email/password (stored in the database), or Google/Supabase when configured. There is no demo login that unlocks sensitive data or tools.'}
        </p>
        <a
          href="/login"
          className="block w-full py-2.5 rounded-2xl bg-neutral-900 hover:bg-black dark:bg-white dark:hover:bg-neutral-200 text-white dark:text-black font-bold text-xs sm:text-sm transition-all active:scale-95 shadow-md"
        >
          {lang === 'ar' ? 'الانتقال إلى صفحة تسجيل الدخول' : 'Go to the login page'}
        </a>
        {onSkip && (
          <button
            type="button"
            onClick={onSkip}
            className="text-xs text-neutral-400 hover:text-neutral-900 dark:hover:text-white"
          >
            {lang === 'ar' ? 'المتابعة كزائر (بدون حساب)' : 'Continue as guest (no account)'}
          </button>
        )}
      </div>
    </div>
  );
}
