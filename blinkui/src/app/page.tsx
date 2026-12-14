'use client';

// Public landing. No account needed to read what the product does, where its
// numbers come from, and what it does not promise. No invented stats, users,
// savings, or screenshots of fake fields.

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

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-paper text-ink">
      <header className="border-b border-ink/10">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="w-8 h-8 rounded-[8px] shrink-0" />
          <span className="font-bold">BlinkFarms</span>
          <nav className="ms-auto flex items-center gap-1" aria-label={ar ? 'روابط البداية' : 'Start links'}>
            <button type="button" onClick={toggleLang} className="bf-btn bf-btn-ghost !min-h-[44px] !px-3 text-xs hidden sm:inline-flex">
              {ar ? 'English' : 'عربي'}
            </button>
            {authed ? (
              <Link href="/dashboard" className="bf-btn bf-btn-primary !px-4 text-xs">
                {ar ? 'افتح حقلّي' : 'Open my field'}
              </Link>
            ) : (
              <>
                <Link href="/login" className="bf-btn bf-btn-ghost !px-3 text-xs hidden sm:inline-flex">
                  {ar ? 'تسجيل الدخول' : 'Sign in'}
                </Link>
                <Link href="/login?mode=register" className="bf-btn bf-btn-primary !px-4 text-xs">
                  {ar ? 'ابدأ' : 'Start'}
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4">
        <section className="py-10 sm:py-14">
          <h1 className="text-3xl sm:text-4xl font-bold leading-tight">
            {ar ? 'قرار الري والدورة، بمصدره' : 'Irrigation and rotation decisions, with their source'}
          </h1>
          <p className="mt-3 text-[15px] text-muted leading-relaxed max-w-xl">
            {ar
              ? 'ارسم حدود أرضك، وشوف طقسها وتقديرات الري والدورة — ولو البيانات مش موجودة، هتلاقي «غير متاح» بدل رقم متجمّل.'
              : 'Draw your boundary and see its weather and irrigation/rotation estimates — when data is missing, you get \u201cunavailable\u201d, not a dressed-up number.'}
          </p>
          <div className="mt-6 flex items-center gap-4 flex-wrap">
            <Link href={authed ? '/dashboard' : '/login?mode=register'} className="bf-btn bf-btn-primary text-sm">
              {authed ? (ar ? 'افتح حقلّي' : 'Open my field') : ar ? 'ابدأ بحقلّك' : 'Start with your field'}
            </Link>
            <a href="#limits" className="text-sm font-bold underline underline-offset-4">
              {ar ? 'إيه اللي مش بيعد بيه؟' : 'What does it not promise?'}
            </a>
          </div>
          <p className="bf-caption mt-4">
            {ar ? 'نموذج أولي · المصدر والحالة وتاريخ الرصد مع كل رقم' : 'Prototype · source, state, and observation date with every number'}
          </p>
        </section>

        <section aria-labelledby="how" className="py-8 border-t border-ink/10">
          <h2 id="how" className="text-xl font-bold">{ar ? 'إزاي بيشتغل' : 'How it works'}</h2>
          <ol className="mt-4 divide-y divide-ink/10">
            {steps.map(([title, desc], i) => (
              <li key={title} className="py-3 flex gap-4">
                <span className="bf-num text-muted font-bold w-5 shrink-0">{i + 1}</span>
                <span>
                  <span className="font-bold">{title}</span>
                  <span className="text-sm text-muted"> — {desc}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>

        <section id="sources" aria-labelledby="sources-h" className="py-8 border-t border-ink/10 scroll-mt-20">
          <h2 id="sources-h" className="text-xl font-bold">{ar ? 'مصادر البيانات' : 'Data sources'}</h2>
          <ul className="mt-4 divide-y divide-ink/10">
            {sources.map(([name, what, state]) => (
              <li key={name} className="py-3">
                <span className="font-bold" dir="auto">{name}</span>
                <span className="text-sm text-muted"> — {what}</span>
                <span className="bf-caption block mt-0.5">{state}</span>
              </li>
            ))}
          </ul>
        </section>

        <section id="limits" aria-labelledby="limits-h" className="py-8 border-t border-ink/10 scroll-mt-20">
          <h2 id="limits-h" className="text-xl font-bold">
            {ar ? 'إيه اللي BlinkFarms مش بيعد بيه' : 'What BlinkFarms does not promise'}
          </h2>
          <ul className="mt-4 divide-y divide-ink/10">
            {limits.map((line) => (
              <li key={line} className="py-3 text-sm leading-relaxed">{line}</li>
            ))}
          </ul>
          <div className="mt-8 flex items-center gap-4 flex-wrap">
            <p className="text-sm text-muted flex-1 min-w-[200px]">
              {ar ? 'تقدر تجرّب بعينة موسومة قبل ما ترسم حدودك.' : 'You can try a labelled sample before drawing your boundary.'}
            </p>
            <Link href={authed ? '/fields' : '/login?mode=register'} className="bf-btn bf-btn-primary shrink-0">
              {authed ? (ar ? 'حقولي' : 'My fields') : ar ? 'اعمل حسابك' : 'Create your account'}
            </Link>
          </div>
        </section>

        <footer className="py-6 border-t border-ink/10">
          <p className="bf-caption leading-relaxed">
            {ar
              ? 'BlinkFarms أداة دعم قرار استرشادية في مرحلة نموذج أولي. القرار النهائي للمزارع والمرشد المحلي.'
              : 'BlinkFarms is a prototype decision-support tool. The final call is the farmer\u2019s and local advisor\u2019s.'}
          </p>
        </footer>
      </main>
    </div>
  );
}
