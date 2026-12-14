'use client';

// Public landing. No account needed to read what the product does, where its
// numbers come from, and what it does not promise. No invented stats, users,
// savings, or screenshots of fake fields.
//
// Round 4: Omar's original identity restored — wide cream canvas
// (#F8F5EE), one dramatic deep-forest hero panel (#172016 with a soft
// central glow, as in the original onboarding story), forest #384536 /
// frosting #EFDFC8 accents, quiet divider lists below. Content and
// claims unchanged from the honest round-3 copy.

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
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] overflow-x-hidden">
      <header className="w-full max-w-5xl mx-auto px-4 sm:px-6 py-4 flex items-center gap-2.5">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="" className="w-9 h-9 object-contain shrink-0" />
        <span className="font-extrabold tracking-tight text-[15px]">BlinkFarms</span>
        <nav className="ms-auto flex items-center gap-2" aria-label={ar ? 'روابط البداية' : 'Start links'}>
          <button
            type="button"
            onClick={toggleLang}
            className="hidden sm:inline-flex items-center min-h-[44px] px-4 rounded-full bg-[#EDE6D9] hover:bg-[#E2D8C6] border border-[#384536]/10 text-xs font-bold text-[#243023] transition-colors"
          >
            {ar ? 'English' : 'عربي'}
          </button>
          {authed ? (
            <Link
              href="/dashboard"
              className="bf-btn bf-btn-primary !bg-[#384536] hover:!bg-[#253024] !rounded-[14px] !px-5 text-sm font-bold"
            >
              {ar ? 'افتح حقلّي' : 'Open my field'}
            </Link>
          ) : (
            <>
              <Link
                href="/login"
                className="hidden sm:inline-flex items-center min-h-[44px] px-3 text-sm font-bold text-[#384536] hover:text-[#253024]"
              >
                {ar ? 'تسجيل الدخول' : 'Sign in'}
              </Link>
              <Link
                href="/login?mode=register"
                className="bf-btn bf-btn-primary !bg-[#384536] hover:!bg-[#253024] !rounded-[14px] !px-5 text-sm font-bold"
              >
                {ar ? 'ابدأ' : 'Start'}
              </Link>
            </>
          )}
        </nav>
      </header>

      <main>
        {/* Hero: one dramatic deep-forest panel on the wide cream canvas */}
        <section className="w-full max-w-5xl mx-auto px-4 sm:px-6 pt-2 sm:pt-4">
          <div className="relative overflow-hidden rounded-[28px] sm:rounded-[36px] bg-[#172016] px-6 py-14 sm:px-12 sm:py-20 text-center shadow-[0_24px_60px_rgba(23,32,22,0.25)]">
            <div
              aria-hidden="true"
              className="absolute top-1/4 left-1/2 -translate-x-1/2 w-96 h-96 max-w-full bg-[#384536]/40 rounded-full blur-3xl pointer-events-none"
            />
            <div className="relative">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo.png" alt="" className="w-14 h-14 object-contain mx-auto drop-shadow-md" />
              <h1 className="mt-6 text-3xl sm:text-5xl font-extrabold leading-tight text-[#FAF7F2] max-w-2xl mx-auto">
                {ar ? 'قرار الري والدورة، بمصدره' : 'Irrigation and rotation decisions, with their source'}
              </h1>
              <p className="mt-4 text-[15px] sm:text-base text-[#EFDFC8]/85 leading-relaxed max-w-xl mx-auto">
                {ar
                  ? 'ارسم حدود أرضك، وشوف طقسها وتقديرات الري والدورة — ولو البيانات مش موجودة، هتلاقي «غير متاح» بدل رقم متجمّل.'
                  : 'Draw your boundary and see its weather and irrigation/rotation estimates — when data is missing, you get \u201cunavailable\u201d, not a dressed-up number.'}
              </p>
              <div className="mt-8 flex items-center justify-center gap-3 flex-wrap">
                <Link
                  href={authed ? '/dashboard' : '/login?mode=register'}
                  className="inline-flex items-center justify-center min-h-[52px] px-8 rounded-[14px] bg-[#EFDFC8] hover:bg-[#FAF7F2] text-[#253024] text-[15px] font-extrabold transition-colors"
                >
                  {authed ? (ar ? 'افتح حقلّي' : 'Open my field') : ar ? 'ابدأ بحقلّك' : 'Start with your field'}
                </Link>
                {authed ? (
                  <a
                    href="#limits"
                    className="inline-flex items-center justify-center min-h-[52px] px-7 rounded-[14px] border border-[#EFDFC8]/40 hover:bg-white/10 text-[#EFDFC8] text-[15px] font-bold transition-colors"
                  >
                    {ar ? 'إيه اللي مش بيعد بيه؟' : 'What does it not promise?'}
                  </a>
                ) : (
                  <Link
                    href="/login"
                    className="inline-flex items-center justify-center min-h-[52px] px-7 rounded-[14px] border border-[#EFDFC8]/40 hover:bg-white/10 text-[#EFDFC8] text-[15px] font-bold transition-colors"
                  >
                    {ar ? 'تسجيل الدخول' : 'Sign in'}
                  </Link>
                )}
              </div>
              <p className="mt-6 text-xs text-[#EFDFC8]/60">
                {ar ? 'نموذج أولي · المصدر والحالة وتاريخ الرصد مع كل رقم' : 'Prototype · source, state, and observation date with every number'}
                {!authed && (
                  <>
                    {' · '}
                    <a href="#limits" className="font-bold underline underline-offset-4 hover:text-[#EFDFC8]">
                      {ar ? 'إيه اللي مش بيعد بيه؟' : 'What does it not promise?'}
                    </a>
                  </>
                )}
              </p>
            </div>
          </div>
        </section>

        <div className="w-full max-w-3xl mx-auto px-5 sm:px-6">
          <section aria-labelledby="how" className="py-12">
            <h2 id="how" className="text-xl font-extrabold">{ar ? 'إزاي بيشتغل' : 'How it works'}</h2>
            <ol className="mt-5 divide-y divide-[#384536]/10">
              {steps.map(([title, desc], i) => (
                <li key={title} className="py-4 flex gap-4 items-baseline">
                  <span className="bf-num [direction:ltr] [unicode-bidi:isolate] text-[#2F6E3E] font-extrabold w-6 shrink-0">{i + 1}</span>
                  <span>
                    <span className="font-bold">{title}</span>
                    <span className="text-sm text-[#576855]"> — {desc}</span>
                  </span>
                </li>
              ))}
            </ol>
          </section>

          <section id="sources" aria-labelledby="sources-h" className="py-12 border-t border-[#384536]/10 scroll-mt-20">
            <h2 id="sources-h" className="text-xl font-extrabold">{ar ? 'مصادر البيانات' : 'Data sources'}</h2>
            <ul className="mt-5 divide-y divide-[#384536]/10">
              {sources.map(([name, what, state]) => (
                <li key={name} className="py-4">
                  <span className="font-bold [unicode-bidi:isolate]" dir="auto">{name}</span>
                  <span className="text-sm text-[#576855]"> — {what}</span>
                  <span className="block mt-0.5 text-[13px] text-[#576855]">{state}</span>
                </li>
              ))}
            </ul>
          </section>

          <section id="limits" aria-labelledby="limits-h" className="py-12 border-t border-[#384536]/10 scroll-mt-20">
            <h2 id="limits-h" className="text-xl font-extrabold">
              {ar ? 'إيه اللي BlinkFarms مش بيعد بيه' : 'What BlinkFarms does not promise'}
            </h2>
            <ul className="mt-5 divide-y divide-[#384536]/10">
              {limits.map((line) => (
                <li key={line} className="py-4 text-sm leading-relaxed">{line}</li>
              ))}
            </ul>
            <div className="mt-10 flex items-center gap-4 flex-wrap">
              <p className="text-sm text-[#576855] flex-1 min-w-[200px]">
                {ar ? 'تقدر تجرّب بعينة موسومة قبل ما ترسم حدودك.' : 'You can try a labelled sample before drawing your boundary.'}
              </p>
              <Link
                href={authed ? '/fields' : '/login?mode=register'}
                className="bf-btn bf-btn-primary !bg-[#384536] hover:!bg-[#253024] !rounded-[14px] !min-h-[52px] !px-7 shrink-0 text-sm font-bold"
              >
                {authed ? (ar ? 'حقولي' : 'My fields') : ar ? 'اعمل حسابك' : 'Create your account'}
              </Link>
            </div>
          </section>

          <footer className="py-8 border-t border-[#384536]/10">
            <p className="text-[13px] text-[#576855] leading-relaxed">
              {ar
                ? 'BlinkFarms أداة دعم قرار استرشادية في مرحلة نموذج أولي. القرار النهائي للمزارع والمرشد المحلي.'
                : 'BlinkFarms is a prototype decision-support tool. The final call is the farmer\u2019s and local advisor\u2019s.'}
            </p>
          </footer>
        </div>
      </main>
    </div>
  );
}
