'use client';

// Public landing, round 6: one quiet screen, short title, one action.
// Below the hero only two fluid hairline lists — sources (descriptive
// name + age/state) and limits. No explanatory sections, no cards,
// no invented stats or claims.

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import type { Language } from '@/lib/types';
import { readAuthProfile, readLang, writeLang } from '@/lib/flow';
import { syncAccountSettings, updateSetting } from '@/lib/settingsClient';
import {
  AlertTriangleIcon,
  DropletsIcon,
  InfoIcon,
  LayersIcon,
  LeafIcon,
  SatelliteIcon,
  ShieldCheckIcon,
  SunIcon,
} from '@/components/Icons';

export default function LandingPage() {
  const [lang, setLang] = useState<Language>('ar');
  const [authed, setAuthed] = useState(false);
  const ar = lang === 'ar';

  useEffect(() => {
    const l = readLang();
    setLang(l);
    document.documentElement.lang = l;
    document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr';
    setAuthed(Boolean(readAuthProfile()));
    if (readAuthProfile()) {
      void syncAccountSettings().then((resolved) => {
        if (resolved?.lang) {
          setLang(resolved.lang);
          document.documentElement.lang = resolved.lang;
          document.documentElement.dir = resolved.lang === 'ar' ? 'rtl' : 'ltr';
        }
      });
    }
  }, []);

  const toggleLang = () => {
    const next: Language = ar ? 'en' : 'ar';
    setLang(next);
    writeLang(next);
    updateSetting({ lang: next });
  };

  const sources = ar
    ? [
        { icon: <SunIcon className="w-5 h-5" size={20} />, name: 'طقس تاريخي', state: 'متأخر أيام' },
        { icon: <SatelliteIcon className="w-5 h-5" size={20} />, name: 'صورة الخريطة', state: 'تاريخها غير معروف' },
        { icon: <LeafIcon className="w-5 h-5" size={20} />, name: 'تقديرات ري ودورة', state: 'نموذج أولي، بلا معايرة' },
        { icon: <DropletsIcon className="w-5 h-5" size={20} />, name: 'رطوبة التربة والحرارة', state: 'غير مهيأة — لا أرقام' },
      ]
    : [
        { icon: <SunIcon className="w-5 h-5" size={20} />, name: 'Historical weather', state: 'Days late' },
        { icon: <SatelliteIcon className="w-5 h-5" size={20} />, name: 'Map imagery', state: 'Date unknown' },
        { icon: <LeafIcon className="w-5 h-5" size={20} />, name: 'Irrigation & rotation estimates', state: 'Prototype, uncalibrated' },
        { icon: <DropletsIcon className="w-5 h-5" size={20} />, name: 'Soil moisture & heat', state: 'Not configured — no numbers' },
      ];

  const limits = ar
    ? [
        { icon: <AlertTriangleIcon className="w-5 h-5" size={20} />, text: 'مش إنذار مبكر مثبت' },
        { icon: <ShieldCheckIcon className="w-5 h-5" size={20} />, text: 'مش وعد توفير' },
        { icon: <LayersIcon className="w-5 h-5" size={20} />, text: 'العينات مش حدود رسمية' },
        { icon: <InfoIcon className="w-5 h-5" size={20} />, text: 'بياناتك على جهازك حاليًا' },
      ]
    : [
        { icon: <AlertTriangleIcon className="w-5 h-5" size={20} />, text: 'Not a proven early warning' },
        { icon: <ShieldCheckIcon className="w-5 h-5" size={20} />, text: 'No savings promise' },
        { icon: <LayersIcon className="w-5 h-5" size={20} />, text: 'Samples are not official' },
        { icon: <InfoIcon className="w-5 h-5" size={20} />, text: 'Your data stays on this device' },
      ];

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] overflow-x-hidden font-sans">
      {/* Hero: original full-bleed deep-forest screen, quiet */}
      <section className="relative bg-[#172016] text-[#FAF7F2] overflow-hidden">
        <div
          aria-hidden="true"
          className="absolute top-1/3 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[560px] h-[560px] max-w-full bg-[#384536]/40 rounded-full blur-3xl pointer-events-none"
        />
        <div className="relative max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 min-h-dvh flex flex-col">
          <header className="h-14 sm:h-16 flex items-center justify-between gap-3 shrink-0">
            <span className="flex items-center gap-2 min-w-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo.svg" alt="" className="w-8 h-8 sm:w-9 sm:h-9 object-contain" />
              <span dir="ltr" className="text-sm sm:text-base font-extrabold tracking-tight [unicode-bidi:isolate]">BlinkFarms</span>
            </span>
            <nav className="flex items-center gap-2 shrink-0" aria-label={ar ? 'روابط البداية' : 'Start links'}>
              <button
                type="button"
                onClick={toggleLang}
                className="inline-flex items-center min-h-[44px] px-3 rounded-full bg-white/10 hover:bg-white/20 text-[#EFDFC8] text-xs font-bold transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]"
              >
                {ar ? 'English' : 'عربي'}
              </button>
              {!authed && (
                <Link
                  href="/login"
                  className="inline-flex items-center min-h-[44px] px-3 rounded-full bg-white/10 hover:bg-white/20 text-[#EFDFC8] text-xs font-bold transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]"
                >
                  {ar ? 'دخول' : 'Sign in'}
                </Link>
              )}
            </nav>
          </header>

          <div className="flex-1 flex flex-col items-center justify-center text-center py-10">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.svg" alt="" className="w-16 h-16 sm:w-20 sm:h-20 object-contain drop-shadow-md" />
            <span className={`mt-5 px-3 py-1 rounded-full bg-[#EFDFC8]/15 text-[#EFDFC8] text-[11px] font-black ${ar ? '' : 'tracking-[0.18em] uppercase'}`}>
              {ar ? 'نموذج أولي' : 'Prototype'}
            </span>
            <h1 className="mt-4 text-3xl sm:text-5xl font-extrabold leading-tight max-w-2xl">
              {ar ? 'حقلّك، بمصدره' : 'Your field, sourced'}
            </h1>
            <p className="mt-3 text-sm text-[#FAF7F2]/75 leading-relaxed max-w-md">
              {ar
                ? 'ارسم حدودك. كل رقم بمصدره — أو «غير متاح».'
                : 'Draw your boundary. Every number sourced — or “unavailable”.'}
            </p>
            <Link
              href={authed ? '/dashboard' : '/login?mode=register'}
              className="mt-8 inline-flex items-center min-h-[52px] px-8 rounded-2xl bg-[#384536] hover:bg-[#253024] border border-white/15 text-[#FAF7F2] text-sm font-extrabold shadow-xl active:scale-95 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]"
            >
              {authed ? (ar ? 'افتح حقلّي' : 'Open my field') : ar ? 'ابدأ بحقلّك' : 'Start with your field'}
            </Link>
            {!authed && (
              <p className="mt-4 text-xs font-bold text-[#EFDFC8]/85">
                {ar
                  ? 'حساب ← ارسم حدود أرضك ← أرقام بمصدرها'
                  : 'Account → draw your boundary → sourced numbers'}
              </p>
            )}
          </div>

          <div className="pb-6 shrink-0 text-center">
            <a
              href="#limits"
              className="inline-flex items-center min-h-[44px] px-2 text-xs font-bold text-[#EFDFC8]/80 underline underline-offset-4 hover:text-[#EFDFC8]"
            >
              {ar ? 'المصادر والحدود ↓' : 'Sources & limits ↓'}
            </a>
          </div>
        </div>
      </section>

      {/* Sources + limits: fluid hairline rows, no cards */}
      <main className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-8 pb-12 w-full min-w-0">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-12 gap-y-8">
          <section aria-labelledby="sources-h">
            <h2 id="sources-h" className="text-sm font-black">
              {ar ? 'المصادر' : 'Sources'}
            </h2>
            <ul className="mt-2 divide-y divide-[#384536]/10">
              {sources.map((s) => (
                <li key={s.name} className="py-3 flex items-center gap-3 min-w-0">
                  <span className="text-[#576855] shrink-0" aria-hidden="true">{s.icon}</span>
                  <span className="text-sm font-black min-w-0 flex-1">{s.name}</span>
                  <span className="ms-auto text-xs font-bold text-[#576855] text-end max-w-[45%]">{s.state}</span>
                </li>
              ))}
            </ul>
          </section>

          <section id="limits" aria-labelledby="limits-h" className="scroll-mt-20">
            <h2 id="limits-h" className="text-sm font-black">
              {ar ? 'الحدود' : 'Limits'}
            </h2>
            <ul className="mt-2 divide-y divide-[#384536]/10">
              {limits.map((l) => (
                <li key={l.text} className="py-3 flex items-center gap-3 min-w-0">
                  <span className="text-[#576855] shrink-0" aria-hidden="true">{l.icon}</span>
                  <span className="text-sm font-bold min-w-0">{l.text}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <footer className="mt-10 pt-5 border-t border-[#384536]/10 flex items-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" className="w-5 h-5 shrink-0" />
          <p className="text-[11px] font-semibold text-[#576855]">
            {ar ? 'دعم قرار استرشادي — القرار للمزارع.' : 'Decision support — the call is the farmer’s.'}
          </p>
        </footer>
      </main>
    </div>
  );
}
