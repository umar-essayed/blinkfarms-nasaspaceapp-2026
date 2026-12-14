'use client';

import React, { useState } from 'react';
import type { Language } from '@/lib/types';

interface OnboardingStoryProps {
  lang: Language;
  onFinish: () => void;
}

interface Slide {
  badge: string;
  icon: string;
  title: string;
  subtitle: string;
  desc: string;
  stat: string;
  statLabel: string;
}

/**
 * Honest onboarding: explains what the prototype actually does and where its
 * numbers stop. No early-warning lead time, resolution, memory span, or
 * savings percentage is claimed here because none is proven in the product.
 */
export default function OnboardingStory({ lang, onFinish }: OnboardingStoryProps) {
  const ar = lang === 'ar';
  const [slide, setSlide] = useState(0);

  const slides: Slide[] = ar
    ? [
        {
          badge: 'ابدأ بحقلك الحقيقي',
          icon: '📍',
          title: 'نقطة موقعك مش حدود أرضك',
          subtitle: 'الـ GPS والنقر على الخريطة بيحددوا نقطة بس',
          desc: 'BlinkFarms مش هيخترع مربع حوالين موقعك ويسميه أرضك. هتحدد نقطة ومساحة تعلنها ومحصولك، وبعدها ترسم حدود الأرض بنفسك على الخريطة نقطة نقطة.',
          stat: '3 نقاط على الأقل',
          statLabel: 'لرسم مضلع حدود، والمساحة تُحسب منه',
        },
        {
          badge: 'الخريطة بصراحة',
          icon: '🗺️',
          title: 'صور Esri… وتاريخها غير معروف',
          subtitle: 'مش صورة NASA ولا Sentinel',
          desc: 'الخريطة الأساسية صور Esri World Imagery. تاريخ التقاط الصورة اللي شايفها غير معروف، فممكن تكون أقدم من شكل أرضك الحالي. استخدمها للرسم والتوجيه، وتحقق من الحدود على الطبيعة.',
          stat: 'تاريخ غير معروف',
          statLabel: 'لصورة الخريطة المعروضة',
        },
        {
          badge: 'العينات للتجربة',
          icon: '🧪',
          title: 'العينات الجاهزة مش حدود رسمية',
          subtitle: 'مضلعات مرسومة يدويًا قرب مناطق معروفة',
          desc: 'هتلاقي عينات توضيحية لتجربة الواجهة، وذاكرتها ومحصولها وتربتها افتراضات موسومة — مش قياسات ولا بيانات مشروع قومي. أي رقم مبني عليها تقدير للتجربة، مش قرار زراعي.',
          stat: 'عينة ≠ قياس',
          statLabel: 'تحقق من أي رقم قبل ما تعتمد عليه',
        },
        {
          badge: 'التخطيط بحدوده',
          icon: '🌾',
          title: 'ترشيحات دورة… مش وعود توفير',
          subtitle: 'أولوياتك ومدخلاتك هي اللي بتحرك الترتيب',
          desc: 'المخطط بيرتب بدائل دورة حسب أولوياتك (ربح، مياه، تربة، صمود) ومدخلاتك عن المحصول السابق والري والتربة. النتائج تقديرات نموذج أولي بلا معايرة ميدانية، فراجعها مع مهندس زراعي قبل التنفيذ.',
          stat: 'تقدير أولي',
          statLabel: 'راجعه ميدانيًا قبل أي قرار',
        },
      ]
    : [
        {
          badge: 'Start with your real field',
          icon: '📍',
          title: 'Your location point is not your boundary',
          subtitle: 'GPS and map clicks set a point only',
          desc: 'BlinkFarms will not invent a box around your location and call it your land. You set a point, a declared area, and your crop, then draw the boundary yourself on the map, point by point.',
          stat: 'At least 3 points',
          statLabel: 'To draw a boundary polygon; area is computed from it',
        },
        {
          badge: 'The map, honestly',
          icon: '🗺️',
          title: 'Esri imagery… of unknown date',
          subtitle: 'Not NASA or Sentinel imagery',
          desc: 'The basemap is Esri World Imagery. The capture date of the image you see is unknown, so it may predate your field’s current shape. Use it for drawing and orientation, and verify boundaries on the ground.',
          stat: 'Date unknown',
          statLabel: 'For the displayed map imagery',
        },
        {
          badge: 'Samples are for trying',
          icon: '🧪',
          title: 'Ready-made samples are not official boundaries',
          subtitle: 'Hand-drawn polygons near well-known regions',
          desc: 'Illustrative samples let you try the interface. Their memory, crop, and soil are labelled assumptions — not measurements and not national-project data. Anything computed from them is a trial estimate, not a farming decision.',
          stat: 'Sample ≠ measurement',
          statLabel: 'Verify every number before relying on it',
        },
        {
          badge: 'Planning, with limits',
          icon: '🌾',
          title: 'Rotation suggestions… not savings promises',
          subtitle: 'Your priorities and inputs drive the ranking',
          desc: 'The planner ranks rotation options by your priorities (profit, water, soil, resilience) and your inputs on previous crop, irrigation, and soil. Results are uncalibrated prototype estimates — review them with an agronomist before acting.',
          stat: 'Early estimate',
          statLabel: 'Check it in the field before deciding',
        },
      ];

  const cur = slides[slide];
  const isLast = slide === slides.length - 1;

  return (
    <div className="relative flex min-h-dvh w-full flex-col justify-between overflow-y-auto bg-[#1B241A] p-4 text-white sm:p-6">
      <div className="pointer-events-none absolute left-1/2 top-1/4 h-96 w-96 -translate-x-1/2 rounded-full bg-[#384536]/40 blur-3xl" />

      <div className="relative z-10 mx-auto flex w-full max-w-md items-center justify-between gap-3 pt-1 lg:max-w-xl">
        <div className="flex flex-1 items-center gap-1.5" aria-label={ar ? `خطوة ${slide + 1} من ${slides.length}` : `Step ${slide + 1} of ${slides.length}`}>
          {slides.map((_, i) => (
            <div key={i} className="h-1 flex-1 overflow-hidden rounded-full bg-white/20">
              <div className={`h-full bg-[#EFDFC8] transition-all duration-300 ${i <= slide ? 'w-full' : 'w-0'}`} />
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={onFinish}
          className="min-h-11 rounded-full bg-white/10 px-3 text-xs font-bold text-[#EFDFC8] transition hover:bg-white/20 active:scale-95"
        >
          {ar ? 'تخطي ✕' : 'Skip ✕'}
        </button>
      </div>

      <main className="relative z-10 mx-auto my-auto w-full max-w-md space-y-4 py-6 text-center lg:max-w-xl">
        <p className="text-base font-black tracking-tight">
          BlinkFarms <span className="font-semibold text-[#EFDFC8]">· {ar ? 'نموذج أولي' : 'prototype'}</span>
        </p>
        <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-white/20 bg-white/10 text-3xl shadow-xl backdrop-blur-xl sm:h-20 sm:w-20 sm:text-4xl" aria-hidden>
          {cur.icon}
        </div>
        <div className="space-y-1.5">
          <span className="inline-block rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-widest text-[#EFDFC8]">
            {cur.badge}
          </span>
          <h1 className="px-2 text-xl font-black leading-snug tracking-tight sm:text-2xl">{cur.title}</h1>
          <p className="text-xs font-semibold text-[#EFDFC8]/90 sm:text-sm">{cur.subtitle}</p>
        </div>
        <p className="mx-auto max-w-sm px-2 text-sm leading-relaxed text-white/85">{cur.desc}</p>
        <div className="mx-auto max-w-xs rounded-2xl border border-[#EFDFC8]/20 bg-[#384536]/80 px-4 py-3 shadow-lg backdrop-blur-md">
          <div className="text-xl font-black text-[#EFDFC8] sm:text-2xl">{cur.stat}</div>
          <div className="text-[11px] font-medium text-white/85">{cur.statLabel}</div>
        </div>
      </main>

      <div className="relative z-10 mx-auto flex w-full max-w-md items-center justify-between gap-3 pb-2 lg:max-w-xl">
        {slide > 0 ? (
          <button
            type="button"
            onClick={() => setSlide(slide - 1)}
            className="min-h-11 rounded-xl bg-white/10 px-4 text-sm font-bold text-white transition hover:bg-white/20 active:scale-95"
          >
            {ar ? 'السابق' : 'Back'}
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          onClick={() => (isLast ? onFinish() : setSlide(slide + 1))}
          className="min-h-11 rounded-xl border border-[#EFDFC8]/30 bg-[#384536] px-6 text-sm font-extrabold text-[#EFDFC8] shadow-lg transition hover:bg-[#2F3C2E] active:scale-95"
        >
          {isLast ? (ar ? 'ابدأ إعداد حقلي ➔' : 'Start setting up my field ➔') : ar ? 'التالي ➔' : 'Next ➔'}
        </button>
      </div>
    </div>
  );
}
