'use client';

import React, { useState } from 'react';
import type { Language } from '@/lib/types';

interface OnboardingStoryProps {
  lang: Language;
  onFinish: () => void;
}

interface Slide {
  badge: string;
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
          title: 'نقطة موقعك مش حدود أرضك',
          subtitle: 'الـ GPS والنقر على الخريطة بيحددوا نقطة بس',
          desc: 'BlinkFarms مش هيخترع مربع حوالين موقعك ويسميه أرضك. هتحدد نقطة ومساحة تعلنها ومحصولك، وبعدها ترسم حدود الأرض بنفسك على الخريطة نقطة نقطة.',
          stat: '3 نقاط على الأقل',
          statLabel: 'لرسم مضلع حدود، والمساحة تُحسب منه',
        },
        {
          badge: 'الخريطة بصراحة',
          title: 'صور Esri… وتاريخها غير معروف',
          subtitle: 'مش صورة NASA ولا Sentinel',
          desc: 'الخريطة الأساسية صور Esri World Imagery. تاريخ التقاط الصورة اللي شايفها غير معروف، فممكن تكون أقدم من شكل أرضك الحالي. استخدمها للرسم والتوجيه، وتحقق من الحدود على الطبيعة.',
          stat: 'تاريخ غير معروف',
          statLabel: 'لصورة الخريطة المعروضة',
        },
        {
          badge: 'العينات للتجربة',
          title: 'العينات الجاهزة مش حدود رسمية',
          subtitle: 'مضلعات مرسومة يدويًا قرب مناطق معروفة',
          desc: 'هتلاقي عينات توضيحية لتجربة الواجهة، وذاكرتها ومحصولها وتربتها افتراضات موسومة — مش قياسات ولا بيانات مشروع قومي. أي رقم مبني عليها تقدير للتجربة، مش قرار زراعي.',
          stat: 'عينة ≠ قياس',
          statLabel: 'تحقق من أي رقم قبل ما تعتمد عليه',
        },
        {
          badge: 'التخطيط بحدوده',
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
          title: 'Your location point is not your boundary',
          subtitle: 'GPS and map clicks set a point only',
          desc: 'BlinkFarms will not invent a box around your location and call it your land. You set a point, a declared area, and your crop, then draw the boundary yourself on the map, point by point.',
          stat: 'At least 3 points',
          statLabel: 'To draw a boundary polygon; area is computed from it',
        },
        {
          badge: 'The map, honestly',
          title: 'Esri imagery… of unknown date',
          subtitle: 'Not NASA or Sentinel imagery',
          desc: 'The basemap is Esri World Imagery. The capture date of the image you see is unknown, so it may predate your field’s current shape. Use it for drawing and orientation, and verify boundaries on the ground.',
          stat: 'Date unknown',
          statLabel: 'For the displayed map imagery',
        },
        {
          badge: 'Samples are for trying',
          title: 'Ready-made samples are not official boundaries',
          subtitle: 'Hand-drawn polygons near well-known regions',
          desc: 'Illustrative samples let you try the interface. Their memory, crop, and soil are labelled assumptions — not measurements and not national-project data. Anything computed from them is a trial estimate, not a farming decision.',
          stat: 'Sample ≠ measurement',
          statLabel: 'Verify every number before relying on it',
        },
        {
          badge: 'Planning, with limits',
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
    <div className="mx-auto flex min-h-dvh w-full max-w-xl flex-col px-4 py-4 sm:px-6">
      <div className="flex items-center justify-between gap-3">
        <span className="flex items-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" className="h-8 w-8 rounded-md" />
          <span className="text-base font-bold text-text">BlinkFarms</span>
          <span className="bf-badge">{ar ? 'نموذج أولي' : 'Prototype'}</span>
        </span>
        <button type="button" onClick={onFinish} className="bf-btn bf-btn-ghost bf-btn-sm">
          {ar ? 'تخطي' : 'Skip'}
        </button>
      </div>

      <div
        className="mt-4 flex gap-1.5"
        role="progressbar"
        aria-valuemin={1}
        aria-valuemax={slides.length}
        aria-valuenow={slide + 1}
        aria-label={ar ? `خطوة ${slide + 1} من ${slides.length}` : `Step ${slide + 1} of ${slides.length}`}
      >
        {slides.map((_, i) => (
          <div
            key={i}
            className={`h-1 flex-1 rounded-full ${i <= slide ? 'bg-primary' : 'bg-surface-3'}`}
          />
        ))}
      </div>

      <main className="my-auto py-10">
        <span className="bf-badge bf-badge-info">{cur.badge}</span>
        <h1 className="mt-4 text-2xl font-bold leading-snug text-text sm:text-3xl">
          {cur.title}
        </h1>
        <p className="mt-2 text-base font-semibold text-text-2">{cur.subtitle}</p>
        <p className="mt-4 text-base leading-relaxed text-text-2">{cur.desc}</p>
        <div className="bf-panel mt-6 px-4 py-3">
          <p className="text-lg font-bold text-text">{cur.stat}</p>
          <p className="text-sm text-text-2">{cur.statLabel}</p>
        </div>
      </main>

      <div className="flex items-center justify-between gap-3 pb-2">
        {slide > 0 ? (
          <button
            type="button"
            onClick={() => setSlide(slide - 1)}
            className="bf-btn bf-btn-secondary"
          >
            {ar ? 'السابق' : 'Back'}
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          onClick={() => (isLast ? onFinish() : setSlide(slide + 1))}
          className="bf-btn bf-btn-primary px-6"
        >
          {isLast
            ? ar
              ? 'ابدأ إعداد حقلي'
              : 'Start setting up my field'
            : ar
              ? 'التالي'
              : 'Next'}
        </button>
      </div>
    </div>
  );
}
