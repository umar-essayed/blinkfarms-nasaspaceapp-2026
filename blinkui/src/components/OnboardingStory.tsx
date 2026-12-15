'use client';

// Round 6: icon-first onboarding shell. Deep-forest screen, progress bars,
// Skip always visible, one big icon, a 2–3 word title, one clear action.
// No badge, subtitle, description paragraph, or stat box — Omar killed the
// words; the screen is icon + title + action.

import React from 'react';
import type { Language } from '@/lib/types';
import { XIcon } from '@/components/Icons';

export interface OnboardingStoryProps {
  lang: Language;
  step: number;
  totalSteps: number;
  /** Big icon node (SVG from Icons.tsx), rendered large in the glass card. */
  icon: React.ReactNode;
  /** 2–3 words. Nothing else. */
  title: string;
  children?: React.ReactNode;
  onSkip?: () => void;
  onBack?: () => void;
  onNext?: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
  extraAction?: React.ReactNode;
  langToggle?: React.ReactNode;
  headingRef?: React.RefObject<HTMLHeadingElement>;
}

export default function OnboardingStory({
  lang,
  step,
  totalSteps,
  icon,
  title,
  children,
  onSkip,
  onBack,
  onNext,
  nextLabel,
  nextDisabled,
  extraAction,
  langToggle,
  headingRef,
}: OnboardingStoryProps) {
  const ar = lang === 'ar';
  return (
    <div
      dir={ar ? 'rtl' : 'ltr'}
      className="min-h-dvh w-full bg-[#1B241A] flex flex-col justify-between p-3.5 sm:p-6 pb-[max(0.875rem,env(safe-area-inset-bottom))] text-white overflow-x-hidden select-none font-sans relative"
    >
      <div
        aria-hidden="true"
        className="absolute top-1/4 left-1/2 -translate-x-1/2 w-96 h-96 max-w-full bg-[#384536]/40 rounded-full blur-3xl pointer-events-none"
      />

      {/* Progress + language + Skip (always visible) */}
      <div className="flex items-center justify-between gap-3 max-w-md mx-auto w-full pt-1 shrink-0 relative z-10">
        <div
          className="flex items-center gap-1.5 flex-1"
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={totalSteps}
          aria-valuenow={step + 1}
          aria-label={ar ? 'تقدم الإعداد' : 'Setup progress'}
        >
          {Array.from({ length: totalSteps }, (_, i) => (
            <div key={i} aria-hidden="true" className="h-1 flex-1 bg-white/20 rounded-full overflow-hidden">
              <div className={`h-full bg-[#EFDFC8] transition-all duration-300 ${i <= step ? 'w-full' : 'w-0'}`} />
            </div>
          ))}
        </div>
        {langToggle}
        {onSkip && (
          <button
            type="button"
            onClick={onSkip}
            className="inline-flex items-center gap-1.5 min-h-[44px] text-xs font-bold px-4 rounded-full bg-white/10 hover:bg-white/20 text-[#EFDFC8] active:scale-95 transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]"
          >
            {ar ? 'تخطي' : 'Skip'}
            <XIcon className="w-3.5 h-3.5" size={14} />
          </button>
        )}
      </div>

      {/* Icon + title + the one job of this screen */}
      <div className="max-w-md mx-auto w-full my-auto text-center py-6 shrink-0 relative z-10">
        <div className="flex items-center justify-center gap-2 mb-8">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="BlinkFarms" className="w-7 h-7 object-contain drop-shadow-md" />
          <span dir="ltr" className="text-sm font-black tracking-tight text-white [unicode-bidi:isolate]">BlinkFarms</span>
        </div>

        <div
          aria-hidden="true"
          className="w-24 h-24 sm:w-28 sm:h-28 mx-auto rounded-[28px] bg-white/10 backdrop-blur-xl border border-white/20 flex items-center justify-center text-[#EFDFC8] shadow-xl"
        >
          {icon}
        </div>

        <h1
          ref={headingRef}
          tabIndex={-1}
          className="mt-6 text-2xl sm:text-3xl font-black text-white tracking-tight leading-snug px-2 outline-none"
        >
          {title}
        </h1>

        {children && <div className="mt-7">{children}</div>}
      </div>

      {/* Back / extra / the one action */}
      <div className="max-w-md mx-auto w-full flex items-center justify-between gap-3 pb-2 shrink-0 relative z-10">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            aria-label={ar ? 'السابق' : 'Back'}
            className="min-h-[52px] min-w-[52px] px-4 rounded-2xl bg-white/10 hover:bg-white/20 text-sm font-bold text-white transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]"
          >
            {ar ? '→' : '←'}
          </button>
        ) : (
          <div />
        )}
        <div className="flex items-center gap-2.5 flex-wrap justify-end">
          {extraAction}
          {onNext && (
            <button
              type="button"
              onClick={onNext}
              disabled={nextDisabled}
              className="min-h-[52px] px-7 rounded-2xl bg-[#EFDFC8] hover:bg-[#E4D2B4] text-[#243023] font-extrabold text-sm shadow-lg active:scale-95 transition-all disabled:opacity-40 disabled:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]"
            >
              {nextLabel ?? (ar ? 'التالي' : 'Next')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
