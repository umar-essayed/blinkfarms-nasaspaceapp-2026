'use client';

import React, { useEffect, useState } from 'react';
import type { Language } from '@/lib/types';
import {
  DEMO_FIELDS,
  DEMO_FIELD_PROVENANCE,
  calculatePolygonAreaFeddan,
  type FieldPreset,
} from '@/lib/fieldPresets';

interface OnboardingModalProps {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  onSelectPreset: (preset: FieldPreset) => void;
  /** GPS supplies a point only; the parent must not invent a boundary. */
  onLocateMe: () => void;
}

interface Step {
  badge: string;
  title: string;
  desc: string;
  highlight: string;
}

/**
 * Honest onboarding: what the prototype does, and what it does not prove.
 * No lead-time, resolution, memory-span, or savings claim appears here.
 */
export default function OnboardingModal({ isOpen, onClose, lang, onSelectPreset, onLocateMe }: OnboardingModalProps) {
  const ar = lang === 'ar';
  const [currentStep, setCurrentStep] = useState(0);

  useEffect(() => {
    if (isOpen) setCurrentStep(0);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const steps: Step[] = ar
    ? [
        {
          badge: 'مرحبًا بك',
          title: 'BlinkFarms — نموذج أولي لتخطيط الحقل',
          desc: 'هتحدد نقطة حقلك ومساحته المعلنة ومحصوله، وترسم حدوده بنفسك، وبعدها تستكشف ترشيحات دورة مبنية على أولوياتك ومدخلاتك. النتائج تقديرات أولية غير معايرة ميدانيًا.',
          highlight: 'تحقق من أي رقم قبل ما تعتمد عليه في قرار زراعي.',
        },
        {
          badge: 'النقطة والحدود',
          title: 'الـ GPS نقطة… والحدود ترسمها إنت',
          desc: 'النقر أو الـ GPS بيحدد نقطة موقع بس، ومفيش مربع افتراضي بيتحول لحدود أرضك. الحدود مضلع ترسمه بنفسك من 3 نقاط على الأقل، ومساحته تُحسب منه مباشرة.',
          highlight: 'من غير رسم، مفيش حدود — وده مقصود.',
        },
        {
          badge: 'الخريطة والعينات',
          title: 'صور Esri بتاريخ غير معروف، وعينات للتجربة',
          desc: 'الخريطة الأساسية Esri World Imagery وتاريخ التقاطها غير معروف، وليست صورة NASA أو Sentinel. والعينات الجاهزة مضلعات توضيحية بذاكرة ومحصول وتربة افتراضية موسومة، مش حدود رسمية ولا قياسات.',
          highlight: 'استخدم الصورة للرسم والتوجيه، وتحقق على الطبيعة.',
        },
        {
          badge: 'التخطيط والمساعد',
          title: 'ترشيحات دورة ومساعد محادثة بحدود واضحة',
          desc: 'المخطط بيرتب بدائل حسب أولوياتك، والمساعد بيجاوب حسب البيانات المتاحة وإعدادات الخدمة. لا توفير مضمون ولا تشخيص مؤكد من غير بيانات حقل حقيقية ومراجعة مختص.',
          highlight: 'راجع أي توصية مع مهندس زراعي قبل التنفيذ.',
        },
        {
          badge: 'ابدأ الآن',
          title: 'جرّب عينة أو حدّد نقطة حقلك',
          desc: 'اختر عينة توضيحية لتجربة الواجهة، أو استخدم موقعك الحالي كنقطة بداية وبعدها ارسم حدود أرضك بنفسك.',
          highlight: 'العينة للتجربة فقط — ليست حدودًا رسمية.',
        },
      ]
    : [
        {
          badge: 'Welcome',
          title: 'BlinkFarms — a field-planning prototype',
          desc: 'You set your field point, declared area, and crop, draw its boundary yourself, then explore rotation suggestions driven by your priorities and inputs. Results are early, field-uncalibrated estimates.',
          highlight: 'Verify every number before using it for a farming decision.',
        },
        {
          badge: 'Point vs boundary',
          title: 'GPS is a point… you draw the boundary',
          desc: 'Clicking or GPS sets a location point only; no default box becomes your land. The boundary is a polygon you draw with at least 3 points, and its area is computed directly from it.',
          highlight: 'No drawing, no boundary — by design.',
        },
        {
          badge: 'Map and samples',
          title: 'Esri imagery of unknown date, samples for trying',
          desc: 'The basemap is Esri World Imagery with an unknown capture date — not NASA or Sentinel imagery. Ready-made samples are illustrative polygons with labelled assumed memory, crop, and soil, not official boundaries or measurements.',
          highlight: 'Use imagery for drawing and orientation; verify on the ground.',
        },
        {
          badge: 'Planning and assistant',
          title: 'Rotation suggestions and a chat assistant, with limits',
          desc: 'The planner ranks options by your priorities, and the assistant answers from available data and service configuration. There is no guaranteed saving and no confirmed diagnosis without real field data and expert review.',
          highlight: 'Review any recommendation with an agronomist first.',
        },
        {
          badge: 'Get started',
          title: 'Try a sample or set your field point',
          desc: 'Pick an illustrative sample to try the interface, or use your current location as a starting point and then draw your own boundary.',
          highlight: 'Samples are for trying only — not official boundaries.',
        },
      ];

  const current = steps[currentStep];
  const isLast = currentStep === steps.length - 1;

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="fixed inset-0 z-[3000] flex items-end justify-center bg-[#1B241A]/80 p-0 sm:items-center sm:p-4">
      <div className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border-t border-[#384536]/15 bg-[#FAF7F2] shadow-2xl sm:rounded-3xl sm:border">
        <div className="flex shrink-0 items-center justify-between border-b border-[#384536]/10 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-1.5" aria-label={ar ? `خطوة ${currentStep + 1} من ${steps.length}` : `Step ${currentStep + 1} of ${steps.length}`}>
            {steps.map((_, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setCurrentStep(idx)}
                aria-label={ar ? `الخطوة ${idx + 1}` : `Step ${idx + 1}`}
                aria-current={idx === currentStep ? 'step' : undefined}
                className="flex min-h-11 items-center px-0.5"
              >
                <span className={`h-2 rounded-full transition-all duration-300 ${idx === currentStep ? 'w-6 bg-[#384536]' : 'w-2 bg-[#EDE6D9]'}`} />
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-full bg-[#EDE6D9] px-3 text-xs font-bold text-[#576855] transition active:scale-95"
          >
            {ar ? 'تخطي ✕' : 'Skip ✕'}
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-[#EFDFC8]/60 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-[#384536]">
              {current.badge}
            </span>
          </div>
          <h2 className="text-lg font-bold leading-snug tracking-tight text-[#243023] sm:text-xl">{current.title}</h2>
          <p className="text-sm leading-relaxed text-[#576855]">{current.desc}</p>
          <div className="flex items-center gap-2 rounded-2xl border border-[#384536]/20 bg-[#EFDFC8]/60/70 px-3.5 py-3 text-xs font-bold text-[#243023]">
            <span className="h-2 w-2 shrink-0 rounded-full bg-[#384536]" />
            <span>{current.highlight}</span>
          </div>

          {isLast && (
            <div className="space-y-2 border-t border-[#384536]/10 pt-3">
              <p className="rounded-2xl bg-amber-50 px-3 py-2 text-xs font-bold leading-relaxed text-amber-900">
                {ar
                  ? `${DEMO_FIELD_PROVENANCE.labelAr}، و${DEMO_FIELD_PROVENANCE.memoryLabelAr}.`
                  : `${DEMO_FIELD_PROVENANCE.labelEn}; sample memory is assumed, not measured.`}
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {DEMO_FIELDS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      onSelectPreset(preset);
                      onClose();
                    }}
                    className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-[#384536]/15 bg-[#F8F5EE] p-3 text-start transition hover:border-[#384536] active:scale-[0.98]"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-bold text-[#243023]">{ar ? preset.nameAr : preset.nameEn}</span>
                      <span className="block truncate text-[11px] text-[#7E907C]">
                        {ar ? preset.locationAr : preset.locationEn} ·{' '}
                        <span dir="ltr" className="bf-num">{calculatePolygonAreaFeddan(preset.polygonBoundary).toFixed(2)}</span>{' '}
                        {ar ? 'فدان (مضلع العينة)' : 'feddan (sample polygon)'}
                      </span>
                    </span>
                    <span aria-hidden className="shrink-0 text-xs font-bold text-[#384536]"></span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  onLocateMe();
                  onClose();
                }}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-[#384536]/25 bg-[#EFDFC8]/60 px-3 py-2.5 text-xs font-bold text-[#384536] transition active:scale-[0.98]"
              >
                <span aria-hidden></span>
                {ar ? 'أو استخدم موقعي الحالي (نقطة فقط)' : 'Or use my current location (point only)'}
              </button>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[#384536]/10 bg-[#F3ECE1]/90 px-4 py-3">
          {currentStep > 0 ? (
            <button
              type="button"
              onClick={() => setCurrentStep(currentStep - 1)}
              className="min-h-11 rounded-xl bg-[#EDE6D9]/80 px-4 text-sm font-bold text-[#576855] transition active:scale-95"
            >
              {ar ? 'السابق' : 'Back'}
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={() => (isLast ? onClose() : setCurrentStep(currentStep + 1))}
            className="min-h-11 rounded-xl bg-[#384536] px-5 text-sm font-bold text-white shadow-md transition hover:bg-[#2F3C2E] active:scale-95"
          >
            {isLast ? (ar ? 'ابدأ ' : 'Start ') : ar ? 'التالي ' : 'Next '}
          </button>
        </div>
      </div>
    </div>
  );
}
