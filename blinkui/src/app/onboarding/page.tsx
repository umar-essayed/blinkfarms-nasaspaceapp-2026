'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Language } from '@/lib/types';
import OnboardingStory from '@/components/OnboardingStory';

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

  const handleFinish = () => {
    try {
      localStorage.setItem('blinkfarms_story_v3', 'true');
    } catch {
      /* navigation must not depend on storage being writable */
    }
    router.push('/login');
  };

  return (
    <main dir={lang === 'ar' ? 'rtl' : 'ltr'} className="min-h-dvh w-full bg-bg">
      <button
        type="button"
        onClick={toggleLang}
        className="bf-btn bf-btn-secondary fixed bottom-4 end-4 z-20 shadow-md"
      >
        {lang === 'ar' ? 'English' : 'عربي'}
      </button>
      <OnboardingStory lang={lang} onFinish={handleFinish} />
    </main>
  );
}
