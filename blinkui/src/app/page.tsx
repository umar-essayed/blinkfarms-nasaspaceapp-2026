'use client';

// Public landing. No account needed to read what the product does, where its
// numbers come from, and what it does not promise. No invented stats, users,
// savings, or screenshots of fake fields.
//
// Round 5: original composition restored. The original first screen was
// the full-bleed deep-forest story screen (centred logo row, icon tile,
// badge pill, headline, stat card, Next button at the bottom corner) —
// the landing hero is that screen, with honest copy: the stat card says
// «unavailable» instead of the old 14–28-day claim. Below, the original
// dashboard card language: white rounded-3xl cards on cream, inner
// #FAF7F2 rounded-2xl rows, max-w-7xl/1400 container.

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import type { Language } from '@/lib/types';
import { readAuthProfile, readLang, writeLang } from '@/lib/flow';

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
  }, []);

  const toggleLang = () => {
    const next: Language = ar ? 'en' : 'ar';
    setLang(next);
    writeLang(next);
  };

  const steps = ar
    ? [
        ['اعمل حسابك', 'بالبريد أو Google.'],
        ['تعريف قصير', '٣ خطوات، قابل للتخطي والاستكمال.'],
        ['ارسم حدود أرضك', 'المساحة من مضلعك، مش مربع مخترع.'],
        ['قرار بمصدره', 'كل رقم معاه مصدره وتاريخه، أو «غير متاح».'],
      ]
    : [
        ['Create your account', 'Email or Google.'],
        ['Short onboarding', '3 steps, skippable and resumable.'],
        ['Draw your boundary', 'Area from your polygon, not an invented box.'],
        ['Decisions with sources', 'Every number sourced and dated, or \u201cunavailable\u201d.'],
      ];

  const sources: [string, string, string][] = ar
    ? [
        ['NASA POWER', 'طقس يومي للحقل', 'متأخر أيام عن يومه'],
        ['Esri World Imagery', 'صورة الخريطة للرسم', 'تاريخ الالتقاط غير معروف'],
        ['محرك BlinkFarms', 'تقديرات ري ودورة', 'نموذج أولي بلا معايرة ميدانية'],
        ['SMAP / ECOSTRESS', 'رطوبة تربة وحرارة كانوبي', 'غير مهيأة حاليًا — لا أرقام منها'],
      ]
    : [
        ['NASA POWER', 'Daily field weather', 'Published days late'],
        ['Esri World Imagery', 'Basemap for drawing', 'Capture date unknown'],
        ['BlinkFarms engine', 'Irrigation & rotation estimates', 'Prototype model, no field calibration'],
        ['SMAP / ECOSTRESS', 'Soil moisture & canopy heat', 'Not configured — no numbers from them'],
      ];

  const limits = ar
    ? [
        'مش إنذار مبكر مثبت: مفيش دقة ميدانية موثقة لحد دلوقتي.',
        'مش وعد توفير: أرقام الربح والمياه تقديرات نموذج.',
        'العينات الجاهزة مش حدود رسمية.',
        'بيانات حقلّك على جهازك حاليًا، مش متزامنة بين الأجهزة.',
      ]
    : [
        'Not a proven early warning: no validated field accuracy yet.',
        'No savings promise: profit and water figures are model estimates.',
        'Ready-made samples are not official boundaries.',
        'Your field data lives on this device for now, not synced.',
      ];

  const card =
    'rounded-3xl bg-white border border-[#384536]/10 p-4 sm:p-5 lg:p-6 shadow-[0_4px_24px_rgba(56,69,54,0.04)]';
  const inner =
    'bg-[#FAF7F2] p-3.5 rounded-2xl border border-[#384536]/8 min-w-0 hover:border-[#384536]/20 transition-all';

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] overflow-x-hidden font-sans">
      {/* Hero: the original story screen, full-bleed deep forest */}
      <section className="relative bg-[#172016] text-[#FAF7F2] overflow-hidden">
        <div
          aria-hidden="true"
          className="absolute top-1/3 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[560px] h-[560px] max-w-full bg-[#384536]/40 rounded-full blur-3xl pointer-events-none"
        />
        <div className="relative max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 min-h-dvh flex flex-col">
          {/* Top row: brand + language / sign-in (the story's Skip slot) */}
          <header className="h-14 sm:h-16 flex items-center justify-between gap-3 shrink-0">
            <span className="flex items-center gap-2 min-w-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo.png" alt="" className="w-8 h-8 sm:w-9 sm:h-9 object-contain" />
              <span className="text-sm sm:text-base font-extrabold tracking-tight">BlinkFarms</span>
            </span>
            <nav
              className="flex items-center gap-2 shrink-0"
              aria-label={ar ? 'روابط البداية' : 'Start links'}
            >
              <button
                type="button"
                onClick={toggleLang}
                className="px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-[#EFDFC8] text-xs font-bold transition-all active:scale-95"
              >
                {ar ? 'English' : 'عربي'}
              </button>
              {!authed && (
                <Link
                  href="/login"
                  className="px-3 py-1.5 rounded-full bg-white/10 hover:bg-white/20 text-[#EFDFC8] text-xs font-bold transition-all active:scale-95"
                >
                  {ar ? 'تسجيل الدخول' : 'Sign in'}
                </Link>
              )}
            </nav>
          </header>

          {/* Centred story block */}
          <div className="flex-1 flex flex-col items-center justify-center text-center py-10">
            <div className="flex items-center gap-2 text-sm font-extrabold">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo.png" alt="" className="w-7 h-7 object-contain" />
              <span>BlinkFarms</span>
              <span className="text-[#EFDFC8]/50 font-bold" aria-hidden="true">×</span>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/blink-ai-logo.png"
                alt=""
                className="w-7 h-7 rounded-full object-cover border border-[#EFDFC8]/30"
              />
              <span className="text-[#EFDFC8]">BlinkAI</span>
            </div>

            <div className="mt-6 w-20 h-20 rounded-3xl bg-white/5 border border-white/10 shadow-xl flex items-center justify-center">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo.png" alt="" className="w-12 h-12 object-contain drop-shadow-md" />
            </div>

            <span className="mt-6 px-3 py-1 rounded-full bg-[#EFDFC8]/15 text-[#EFDFC8] text-[10px] font-black tracking-[0.18em] uppercase">
              {ar ? 'نموذج أولي · دعم قرار' : 'Prototype · Decision support'}
            </span>

            <h1 className="mt-4 text-3xl sm:text-5xl font-extrabold leading-tight max-w-2xl">
              {ar
                ? 'قرار الري والدورة، بمصدره'
                : 'Irrigation and rotation decisions, with their source'}
            </h1>
            <p className="mt-3 text-sm font-bold text-[#EFDFC8]">
              {ar
                ? 'ليه الرقم من غير مصدر بيخدع المزارع؟'
                : 'Why does a number without a source deceive the farmer?'}
            </p>
            <p className="mt-4 text-sm text-[#FAF7F2]/75 leading-relaxed max-w-xl">
              {ar
                ? 'ارسم حدود أرضك، وشوف طقسها وتقديرات الري والدورة — ولو البيانات مش موجودة، هتلاقي «غير متاح» بدل رقم متجمّل.'
                : 'Draw your boundary and see its weather and irrigation/rotation estimates — when data is missing, you get “unavailable”, not a dressed-up number.'}
            </p>

            {/* Stat card slot: honest promise instead of the old lead-time claim */}
            <div className="mt-8 w-full max-w-sm rounded-2xl bg-white/5 border border-white/10 shadow-xl px-6 py-5">
              <div className="text-3xl sm:text-4xl font-extrabold tracking-tight text-[#EFDFC8]">
                {ar ? '«غير متاح»' : '“Unavailable”'}
              </div>
              <p className="mt-1.5 text-xs text-[#FAF7F2]/70">
                {ar
                  ? 'بدل رقم مخترع لما البيانات تنقص — المصدر والحالة وتاريخ الرصد مع كل رقم'
                  : 'Instead of an invented number when data is missing — source, state, and date with every figure'}
              </p>
            </div>
          </div>

          {/* Bottom row: limits link + Next-slot CTA */}
          <div className="pb-8 flex items-center justify-between gap-3 flex-wrap shrink-0">
            <a
              href="#limits"
              className="text-xs font-bold text-[#EFDFC8]/80 underline underline-offset-4 hover:text-[#EFDFC8]"
            >
              {ar ? 'إيه اللي مش بيعد بيه؟' : 'What does it not promise?'}
            </a>
            <Link
              href={authed ? '/dashboard' : '/login?mode=register'}
              className="px-6 py-3 rounded-2xl bg-[#384536] hover:bg-[#253024] border border-white/15 text-[#FAF7F2] text-sm font-extrabold shadow-xl active:scale-95 transition-all"
            >
              {authed
                ? ar
                  ? 'افتح حقلّي ←'
                  : 'Open my field →'
                : ar
                  ? 'ابدأ بحقلّك ←'
                  : 'Start with your field →'}
            </Link>
          </div>
        </div>
      </section>

      {/* Below the story screen: original dashboard card language on cream */}
      <main className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 lg:pt-8 pb-16 w-full min-w-0 space-y-5">
        <section aria-labelledby="how" className={card}>
          <div className="flex items-center gap-2 pb-3 border-b border-[#384536]/8">
            <span className="text-base" aria-hidden="true">🌱</span>
            <h2 id="how" className="text-sm font-black text-[#243023]">
              {ar ? 'إزاي بيشتغل' : 'How it works'}
            </h2>
          </div>
          <ol className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            {steps.map(([title, desc], i) => (
              <li key={title} className={`${inner} space-y-1.5`}>
                <span
                  dir="ltr"
                  className="inline-flex w-6 h-6 items-center justify-center rounded-full bg-[#EDE6D9] text-[#384536] text-xs font-black [unicode-bidi:isolate]"
                >
                  {i + 1}
                </span>
                <p className="text-xs font-black text-[#243023]">{title}</p>
                <p className="text-[11px] text-[#7E907C] font-medium leading-snug">{desc}</p>
              </li>
            ))}
          </ol>
        </section>

        <section id="sources" aria-labelledby="sources-h" className={`${card} scroll-mt-20`}>
          <div className="flex items-center gap-2 pb-3 border-b border-[#384536]/8">
            <span className="text-base" aria-hidden="true">🛰️</span>
            <h2 id="sources-h" className="text-sm font-black text-[#243023]">
              {ar ? 'مصادر البيانات' : 'Data sources'}
            </h2>
          </div>
          <ul className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
            {sources.map(([name, what, state]) => (
              <li key={name} className={`${inner} space-y-1`}>
                <p className="text-xs font-black text-[#243023]">
                  <span dir="auto" className="[unicode-bidi:isolate]">{name}</span>
                  <span className="text-[#576855] font-bold"> — {what}</span>
                </p>
                <p className="text-[11px] text-[#7E907C] font-medium leading-snug">{state}</p>
              </li>
            ))}
          </ul>
        </section>

        <section id="limits" aria-labelledby="limits-h" className={`${card} scroll-mt-20`}>
          <div className="flex items-center gap-2 pb-3 border-b border-[#384536]/8">
            <span className="text-base" aria-hidden="true">🛡️</span>
            <h2 id="limits-h" className="text-sm font-black text-[#243023]">
              {ar ? 'إيه اللي BlinkFarms مش بيعد بيه' : 'What BlinkFarms does not promise'}
            </h2>
          </div>
          <ul className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
            {limits.map((line) => (
              <li key={line} className={`${inner} text-xs font-bold text-[#243023] leading-relaxed`}>
                {line}
              </li>
            ))}
          </ul>
          <div className="mt-5 flex items-center gap-4 flex-wrap">
            <p className="text-xs font-bold text-[#576855] flex-1 min-w-[200px]">
              {ar
                ? 'تقدر تجرّب بعينة موسومة قبل ما ترسم حدودك.'
                : 'You can try a labelled sample before drawing your boundary.'}
            </p>
            <Link
              href={authed ? '/fields' : '/login?mode=register'}
              className="px-6 py-3 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-extrabold shadow-sm active:scale-95 transition-all shrink-0"
            >
              {authed ? (ar ? 'حقولي' : 'My fields') : ar ? 'اعمل حسابك' : 'Create your account'}
            </Link>
          </div>
        </section>

        <footer className="pt-5 border-t border-[#384536]/10 flex items-start gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="w-5 h-5 shrink-0 mt-0.5" />
          <p className="text-[11px] text-[#7E907C] leading-relaxed">
            {ar
              ? 'BlinkFarms أداة دعم قرار استرشادية في مرحلة نموذج أولي. القرار النهائي للمزارع والمرشد المحلي.'
              : 'BlinkFarms is a prototype decision-support tool. The final call is the farmer’s and local advisor’s.'}
          </p>
        </footer>
      </main>
    </div>
  );
}
