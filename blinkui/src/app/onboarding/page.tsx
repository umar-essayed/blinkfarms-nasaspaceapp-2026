'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Language } from '@/lib/types';
import OnboardingStory from '@/components/OnboardingStory';
import { accountApi } from '@/lib/accountClient';

export default function OnboardingPage() {
  const router = useRouter();
  const [lang, setLang] = useState<Language>('ar');

  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem('blinkfarms_lang');
    } catch {
      saved = null;
    }
    // Only the two supported languages are honoured; anything else in
    // storage falls back to Arabic instead of rendering a broken locale.
    const next: Language = saved === 'en' ? 'en' : 'ar';
    setLang(next);
    document.documentElement.lang = next;
    document.documentElement.dir = next === 'ar' ? 'rtl' : 'ltr';
  }, []);

  const toggleLang = () => {
    const next: Language = lang === 'ar' ? 'en' : 'ar';
    setLang(next);
    document.documentElement.lang = next;
    document.documentElement.dir = next === 'ar' ? 'rtl' : 'ltr';
    try {
      localStorage.setItem('blinkfarms_lang', next);
    } catch {
      /* language still applies for this visit */
    }
  };

  const handleFinish = async () => {
    try {
      localStorage.setItem('blinkfarms_story_v3', 'true');
    } catch {
      /* navigation must not depend on storage being writable */
    }
    // Signed-in users (fresh registration) complete onboarding in the DB and
    // go straight to field setup/dashboard; guests go to login.
    try {
      const { status, data } = await accountApi.completeOnboarding();
      if (status === 200 && data.success) {
        router.push('/');
        return;
      }
    } catch { /* fall through to login */ }
    router.push('/login');
  };

  return (
    <main dir={lang === 'ar' ? 'rtl' : 'ltr'} className="min-h-dvh w-full bg-[#1B241A]">
      <button
        type="button"
        onClick={toggleLang}
        className="fixed bottom-4 end-4 z-20 min-h-11 rounded-full border border-white/25 bg-black/35 px-4 text-sm font-bold text-white backdrop-blur-md transition active:scale-95"
      >
        {lang === 'ar' ? 'English' : 'عربي'}
      </button>
      <OnboardingStory lang={lang} onFinish={handleFinish} />
    </main>
  );
}
