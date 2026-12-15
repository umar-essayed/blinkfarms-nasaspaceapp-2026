'use client';

// ==============================================================================
// BlinkFarms — AuthGateway (honest sign-in notice)
//
// This component previously invented verified users (fake Google farmer,
// any email/password after a timeout, one-click judge demo) and stored them
// in localStorage as if authenticated. That behavior stays removed: the only
// real sign-in paths are the built-in email/password account API, Google
// ID-token verification on the server (/api/auth/google), and Supabase
// email/password when configured — all on the /login page.
//
// Round 5: restyled into Omar's original identity (base d8cfd16) — cream
// #F8F5EE/#EDE6D9, forest #384536, white rounded-3xl card — replacing the
// neutral black/dark modal from the rejected redesigns. It is never a forced
// modal: close button, backdrop click, and Escape always dismiss it, with or
// without an onSkip handler.
//
// The UserProfile type stays exported here because existing screens import
// it. `authProvider` records how the profile was actually verified; a
// profile without a provider (e.g. a legacy/forged localStorage entry) must
// not be treated as authenticated or used to unlock sensitive data/tools.
// ==============================================================================

import React, { useEffect, useState } from 'react';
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
  const [dismissed, setDismissed] = useState(false);
  const ar = lang === 'ar';

  const dismiss = () => {
    setDismissed(true);
    onSkip?.();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (dismissed) return null;

  return (
    <div
      className="fixed inset-0 z-[3500] bg-[#243023]/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      onClick={dismiss}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ar ? 'تسجيل الدخول' : 'Sign In'}
        dir={ar ? 'rtl' : 'ltr'}
        className="relative w-full max-w-sm sm:max-w-md bg-white/95 backdrop-blur-2xl rounded-3xl p-5 sm:p-7 shadow-[0_12px_40px_rgba(56,69,54,0.18)] border border-[#384536]/10 space-y-4 text-center my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={dismiss}
          aria-label={ar ? 'إغلاق' : 'Close'}
          className="absolute top-2 end-2 inline-flex items-center justify-center w-11 h-11 rounded-full bg-[#EDE6D9] hover:bg-[#E2D8C6] border border-[#384536]/10 text-[#384536] text-base font-bold transition-colors"
        >
          ×
        </button>

        <div className="space-y-1 pt-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="w-10 h-10 object-contain mx-auto" />
          <h2 className="text-lg sm:text-xl font-black text-[#243023] tracking-tight">
            {ar ? 'تسجيل الدخول' : 'Sign In'}
          </h2>
          <p className="text-xs sm:text-sm text-[#576855] leading-relaxed">
            {ar
              ? 'تسجيل الدخول الحقيقي يتم من صفحة الدخول بالبريد وكلمة المرور، أو Google/Supabase عند تهيئتهما. لا يوجد دخول تجريبي يفتح بيانات أو أدوات حساسة.'
              : 'Real sign-in happens on the login page with email/password, or Google/Supabase when configured. There is no demo login that unlocks sensitive data or tools.'}
          </p>
        </div>

        <a
          href="/login"
          className="flex items-center justify-center w-full min-h-[52px] px-4 rounded-xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-sm font-bold shadow-md transition-all active:scale-[0.98]"
        >
          {ar ? 'الانتقال إلى صفحة تسجيل الدخول' : 'Go to the login page'}
        </a>
        <button
          type="button"
          onClick={dismiss}
          className="inline-flex items-center min-h-[44px] px-3 text-xs font-bold text-[#576855] hover:text-[#243023] underline underline-offset-4"
        >
          {ar ? 'المتابعة كزائر (بدون حساب)' : 'Continue as guest (no account)'}
        </button>
      </div>
    </div>
  );
}
