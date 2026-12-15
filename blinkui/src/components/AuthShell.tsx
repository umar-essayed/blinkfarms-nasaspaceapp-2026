'use client';

// Shared shell for the password-reset pages, in the login page's own
// visual language (cream #F8F5EE canvas, white/95 rounded-3xl card,
// forest #384536, Cairo via the root font) so recovery feels like the
// same door, not a bolted-on form. Language follows the device choice
// the login page saved (blinkfarms_lang), ar/RTL by default.

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import type { Language } from '@/lib/types';

export const authInputCls =
  'w-full min-h-[48px] px-3.5 rounded-xl bg-[#FAF7F2] text-base sm:text-sm font-medium text-[#243023] placeholder:text-[#576855] focus:outline-none focus:ring-2 focus:ring-[#384536] focus-visible:ring-2 border border-[#384536]/15 transition-shadow disabled:opacity-60';
export const authLabelCls = 'block text-xs font-bold text-[#576855] mb-1';
export const authPrimaryCls =
  'w-full min-h-[52px] px-4 rounded-xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-sm font-bold shadow-md transition-all active:scale-[0.98] disabled:opacity-60 disabled:active:scale-100 flex items-center justify-center gap-2';

export function useAuthLang(): [Language, () => void] {
  const [lang, setLang] = useState<Language>('ar');
  useEffect(() => {
    const saved = localStorage.getItem('blinkfarms_lang');
    const effective: Language = saved === 'en' ? 'en' : 'ar';
    setLang(effective);
    document.documentElement.lang = effective;
    document.documentElement.dir = effective === 'ar' ? 'rtl' : 'ltr';
  }, []);
  const toggle = () => {
    const next: Language = lang === 'ar' ? 'en' : 'ar';
    setLang(next);
    localStorage.setItem('blinkfarms_lang', next);
    document.documentElement.lang = next;
    document.documentElement.dir = next === 'ar' ? 'rtl' : 'ltr';
  };
  return [lang, toggle];
}

export default function AuthShell({
  lang,
  onToggleLang,
  title,
  children,
}: {
  lang: Language;
  onToggleLang: () => void;
  title: string;
  children: React.ReactNode;
}) {
  const ar = lang === 'ar';
  return (
    <main
      dir={ar ? 'rtl' : 'ltr'}
      className="min-h-dvh w-full bg-[#F8F5EE] text-[#243023] flex flex-col justify-between gap-4 p-3 sm:p-5 overflow-x-hidden font-sans"
    >
      <header className="w-full max-w-sm sm:max-w-md lg:max-w-lg mx-auto flex justify-between items-center shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" className="w-7 h-7 sm:w-8 sm:h-8 lg:w-9 lg:h-9 object-contain shrink-0" />
          <span dir="ltr" className="font-black text-sm lg:text-base tracking-tight text-[#243023] [unicode-bidi:isolate]">
            BlinkFarms
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleLang}
          className="inline-flex items-center min-h-[44px] text-xs font-bold px-4 rounded-full bg-[#EDE6D9] hover:bg-[#E2D8C6] border border-[#384536]/10 text-[#243023] active:scale-95 transition-all"
        >
          {ar ? 'English' : 'عربي'}
        </button>
      </header>

      <div className="w-full max-w-sm sm:max-w-md lg:max-w-lg mx-auto bg-white/95 backdrop-blur-2xl rounded-3xl p-5 sm:p-7 lg:p-8 shadow-[0_12px_40px_rgba(56,69,54,0.08)] border border-[#384536]/10 space-y-4 my-auto shrink-0">
        <h1 className="text-lg font-black text-[#243023] text-center">{title}</h1>
        {children}
      </div>

      <footer className="w-full max-w-sm sm:max-w-md mx-auto text-center text-[11px] text-[#576855] font-medium shrink-0">
        <Link
          href="/login"
          className="inline-flex items-center min-h-[44px] px-2 font-bold text-[#576855] hover:text-[#243023] underline underline-offset-4"
        >
          {ar ? 'رجوع لتسجيل الدخول' : 'Back to sign in'}
        </Link>
      </footer>
    </main>
  );
}
