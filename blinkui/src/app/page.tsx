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
        ['اعمل حسابك', 'بالبريد أو Google، من غير ما تدفع ولا تربط كارت.'],
        ['تعريف قصير', '٣ خطوات: حدود البيانات، هدفك، وخطوة الحقل. قابل للتخطي والاستكمال.'],
        ['ارسم حدود أرضك', 'زوايا الأرض بنفسك على الخريطة؛ المساحة من مضلعك، مش مربع مخترع.'],
        ['قرار بمصدره', 'ري ودورة وطقس — كل رقم معاه مصدره وتاريخه، أو «غير متاح».'],
      ]
    : [
        ['Create your account', 'Email or Google. No payment, no card.'],
        ['Short onboarding', '3 steps: data limits, your goal, your field. Skippable and resumable.'],
        ['Draw your boundary', 'Your corners on the map; area from your polygon, not an invented box.'],
        ['Decisions with sources', 'Irrigation, rotation, weather — every number sourced and dated, or “unavailable”.'],
      ];

  const sources: [string, string, string, string][] = ar
    ? [
        ['NASA POWER', 'طقس يومي للحقل', 'متأخر أيام عن يومه', 'bf-chip-info'],
        ['Esri World Imagery', 'صورة الخريطة للرسم', 'تاريخ الالتقاط غير معروف', 'bf-chip-warn'],
        ['محرك BlinkFarms', 'تقديرات ري ودورة', 'نموذج أولي بلا معايرة ميدانية', 'bf-chip-warn'],
        ['SMAP / ECOSTRESS', 'رطوبة تربة وحرارة كانوبي', 'غير مهيأة حاليًا — لا أرقام منها', 'bf-chip-danger'],
      ]
    : [
        ['NASA POWER', 'Daily field weather', 'Published days late', 'bf-chip-info'],
        ['Esri World Imagery', 'Basemap for drawing', 'Capture date unknown', 'bf-chip-warn'],
        ['BlinkFarms engine', 'Irrigation & rotation estimates', 'Prototype model, no field calibration', 'bf-chip-warn'],
        ['SMAP / ECOSTRESS', 'Soil moisture & canopy heat', 'Not configured — no numbers from them', 'bf-chip-danger'],
      ];

  const limits = ar
    ? [
        'مش إنذار مبكر مثبت: مفيش lead time ولا دقة ميدانية موثقة لحد دلوقتي.',
        'مش وعد توفير: أي رقم ربح أو مياه تقدير نموذج، مش نتيجة مضمونة.',
        'العينات الجاهزة مش حدود رسمية ولا بيانات مشروع قومي.',
        'بيانات حقلّك محفوظة على جهازك حاليًا، مش متزامنة بين الأجهزة.',
      ]
    : [
        'Not a proven early warning: no validated lead time or field accuracy yet.',
        'No savings promise: profit and water figures are model estimates.',
        'Ready-made samples are not official boundaries or national-project data.',
        'Your field data lives on this device for now, not synced across devices.',
      ];

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="bf-ledger-bg min-h-dvh">
      <header className="sticky top-0 z-40 bg-paper border-b-2 border-ink/15">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2.5 flex items-center gap-2">
          <span className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.svg" alt="" className="w-9 h-9 rounded-[10px]" />
            <span className="font-black text-ink">BlinkFarms</span>
            <span className="bf-chip bf-chip-warn hidden sm:inline-flex">{ar ? 'نموذج أولي' : 'Prototype'}</span>
          </span>
          <nav className="ms-auto flex items-center gap-2" aria-label={ar ? 'روابط البداية' : 'Start links'}>
            <a href="#sources" className="hidden md:inline-flex bf-btn bf-btn-ghost !py-1.5 !px-3 text-xs">
              {ar ? 'مصادر البيانات' : 'Data sources'}
            </a>
            <a href="#limits" className="hidden md:inline-flex bf-btn bf-btn-ghost !py-1.5 !px-3 text-xs">
              {ar ? 'حدود المنتج' : 'Product limits'}
            </a>
            <button type="button" onClick={toggleLang} className="bf-btn bf-btn-ghost !py-1.5 !px-3 text-xs">
              {ar ? 'English' : 'عربي'}
            </button>
            {authed ? (
              <Link href="/dashboard" className="bf-btn bf-btn-primary !py-1.5 !px-4 text-xs">
                {ar ? 'افتح حقلّي' : 'Open my field'}
              </Link>
            ) : (
              <>
                <Link href="/login" className="bf-btn bf-btn-ghost !py-1.5 !px-3 text-xs">
                  {ar ? 'تسجيل الدخول' : 'Sign in'}
                </Link>
                <Link href="/login?mode=register" className="bf-btn bf-btn-primary !py-1.5 !px-4 text-xs">
                  {ar ? 'ابدأ' : 'Start'}
                </Link>
              </>
            )}
          </nav>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6">
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-8 items-center py-10 sm:py-16">
          <div>
            <p className="bf-label">{ar ? 'دفتر الحقل الرقمي' : 'The digital field ledger'}</p>
            <h1 className="mt-2 text-3xl sm:text-5xl font-black text-ink leading-tight">
              {ar ? 'قرار الري والدورة، من بيانات تقدر تشوف مصدرها' : 'Irrigation and rotation decisions, from data whose source you can see'}
            </h1>
            <p className="mt-4 text-[15px] sm:text-base text-muted leading-relaxed max-w-xl">
              {ar
                ? 'ارسم حدود أرضك، وشوف طقسها اليومي بتاريخ رصده، وتقديرات ري ودورة موسومة كتقديرات. ولو البيانات مش موجودة، BlinkFarms بيقول «غير متاح» بدل ما يجمّل الرقم.'
                : 'Draw your boundary, see daily weather with its observation date, and irrigation/rotation estimates labelled as estimates. When data is missing, BlinkFarms says “unavailable” instead of dressing up a number.'}
            </p>
            <div className="mt-6 flex flex-col sm:flex-row gap-2">
              <Link href={authed ? '/dashboard' : '/login?mode=register'} className="bf-btn bf-btn-primary text-sm">
                {authed ? (ar ? 'افتح حقلّي' : 'Open my field') : ar ? 'ابدأ بحقلّك' : 'Start with your field'}
              </Link>
              <a href="#limits" className="bf-btn bf-btn-ghost text-sm">
                {ar ? 'إيه اللي مش بيعد بيه؟' : 'What does it not promise?'}
              </a>
            </div>
            <p className="mt-3 text-xs font-bold text-muted">
              {ar ? 'من غير دفع. الإعداد ٣ خطوات وقابل للتخطي.' : 'No payment. Setup is 3 steps and skippable.'}
            </p>
          </div>

          <div className="bf-card p-5" aria-label={ar ? 'شكل بطاقة البيانات في المنتج' : 'How a data card looks in the product'}>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="bf-label">{ar ? 'بطاقة بيانات — مثال للشكل' : 'Data card — shape example'}</span>
              <span className="bf-chip">{ar ? 'مش بيانات حقل حقيقي' : 'Not real field data'}</span>
            </div>
            <p className="mt-3 text-lg font-black text-ink">{ar ? 'عمق ري اليوم' : 'Today’s irrigation depth'}</p>
            <p className="text-4xl font-black text-ink mt-1">{ar ? 'غير متاح' : 'Unavailable'}</p>
            <p className="text-sm text-muted mt-2 leading-relaxed">
              {ar
                ? 'لحد ما ترسم حقلّك ويرد المحرك ببيانات موثقة، مفيش رقم يتعرض هنا. ده مش عطل — دي القاعدة.'
                : 'Until you draw your field and the engine returns sourced data, no number shows here. That is not a bug — it is the rule.'}
            </p>
            <dl className="mt-4 grid grid-cols-3 gap-2 text-xs">
              {[
                [ar ? 'المصدر' : 'Source', '—'],
                [ar ? 'تاريخ الرصد' : 'Observed', '—'],
                [ar ? 'الحالة' : 'State', ar ? 'بانتظار حقل' : 'Awaiting field'],
              ].map(([k, v]) => (
                <div key={k} className="bf-panel px-3 py-2">
                  <dt className="bf-label">{k}</dt>
                  <dd className="font-bold text-ink mt-0.5">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section aria-labelledby="how" className="py-8 border-t-2 border-ink/10">
          <h2 id="how" className="text-xl sm:text-2xl font-black text-ink">
            {ar ? 'إزاي بيشتغل' : 'How it works'}
          </h2>
          <ol className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {steps.map(([title, desc], i) => (
              <li key={title} className="bf-card p-4">
                <span className="bf-num inline-flex w-8 h-8 items-center justify-center rounded-full bg-ink text-paper font-black text-sm">
                  {i + 1}
                </span>
                <h3 className="mt-3 font-black text-ink">{title}</h3>
                <p className="mt-1 text-[13px] text-muted leading-relaxed">{desc}</p>
              </li>
            ))}
          </ol>
        </section>

        <section id="sources" aria-labelledby="sources-h" className="py-8 border-t-2 border-ink/10 scroll-mt-20">
          <h2 id="sources-h" className="text-xl sm:text-2xl font-black text-ink">
            {ar ? 'مصادر البيانات وحالتها' : 'Data sources and their state'}
          </h2>
          <p className="mt-2 text-sm text-muted">
            {ar ? 'الحالة دي وصف لتهيئة المنتج الحالي، مش فحص حي لحظة بلحظة.' : 'This describes the current product configuration, not a live check.'}
          </p>
          <div className="mt-5 bf-card overflow-hidden">
            <ul className="divide-y divide-ink/10">
              {sources.map(([name, what, state, chip]) => (
                <li key={name} className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-4">
                  <span className="font-black text-ink sm:w-52 shrink-0" dir="auto">{name}</span>
                  <span className="text-sm text-muted flex-1">{what}</span>
                  <span className={`bf-chip ${chip}`}>{state}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="limits" aria-labelledby="limits-h" className="py-8 border-t-2 border-ink/10 scroll-mt-20">
          <h2 id="limits-h" className="text-xl sm:text-2xl font-black text-ink">
            {ar ? 'إيه اللي BlinkFarms مش بيعد بيه' : 'What BlinkFarms does not promise'}
          </h2>
          <ul className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
            {limits.map((line) => (
              <li key={line} className="bf-panel px-4 py-3.5 text-sm font-bold text-ink-2 leading-relaxed">
                {line}
              </li>
            ))}
          </ul>
          <div className="mt-8 bf-card p-5 flex flex-col sm:flex-row items-start sm:items-center gap-4">
            <div className="flex-1">
              <h3 className="font-black text-ink">{ar ? 'جرّبه على حقلّك أو على عينة موسومة' : 'Try it on your field, or on a labelled sample'}</h3>
              <p className="text-sm text-muted mt-1">
                {ar ? 'تقدر تتخطى رسم الحدود وتجرّب بعينة الأول — هتفضل موسومة عينة طول الوقت.' : 'You can skip drawing and try a sample first — it stays labelled as a sample.'}
              </p>
            </div>
            <Link href={authed ? '/fields' : '/login?mode=register'} className="bf-btn bf-btn-primary shrink-0">
              {authed ? (ar ? 'حقولي' : 'My fields') : ar ? 'اعمل حسابك' : 'Create your account'}
            </Link>
          </div>
        </section>

        <footer className="py-8 border-t-2 border-ink/10 flex items-start gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" className="w-5 h-5 rounded shrink-0 mt-0.5" />
          <p className="text-[11px] text-muted leading-relaxed">
            {ar
              ? 'BlinkFarms أداة دعم قرار استرشادية في مرحلة نموذج أولي. القرار النهائي للمزارع والمرشد المحلي، وأي رقم بلا مصدر وحالة وتاريخ لا يُعرض.'
              : 'BlinkFarms is a prototype decision-support tool. The final call is the farmer’s and local advisor’s; any number without source, state, and date is not shown.'}
          </p>
        </footer>
      </main>
    </div>
  );
}
