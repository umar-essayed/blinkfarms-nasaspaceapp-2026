'use client';

// Round 5: Omar's original onboarding story surface (base d8cfd16) restored
// literally — deep-forest #1B241A full screen, ambient #384536 glow,
// progress bars + Skip capsule on top, BlinkFarms × BlinkAI lockup, glass
// icon card, cream badge pill, big white title, cream subtitle, muted
// description, #384536 stat box, Back/Next bar at the bottom.
// What changed vs the original: the slides' false claims (14–28 days,
// ECOSTRESS measurement, -36% water, Live Voice) are gone. This shell now
// carries the real 3-step setup flow (honesty → goal → draw boundary);
// the "stat" box shows a real, sourced fact of the current step only.

import React from 'react';
import type { Language } from '@/lib/types';

export interface OnboardingStoryProps {
  lang: Language;
  step: number;
  totalSteps: number;
  badge: string;
  icon: string;
  title: React.ReactNode;
  subtitle: string;
  desc: string;
  /** Honest highlight box (original stat box position). Real content only. */
  stat?: React.ReactNode;
  statLabel?: string;
  children?: React.ReactNode;
  onSkip?: () => void;
  onBack?: () => void;
  onNext?: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
  /** Extra action rendered before Next (e.g. "try a sample first"). */
  extraAction?: React.ReactNode;
  /** Language toggle capsule, rendered beside Skip. */
  langToggle?: React.ReactNode;
  headingRef?: React.RefObject<HTMLHeadingElement>;
}

export default function OnboardingStory({
  lang,
  step,
  totalSteps,
  badge,
  icon,
  title,
  subtitle,
  desc,
  stat,
  statLabel,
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
      {/* Ambient Earth Warm Glow (original) */}
      <div
        aria-hidden="true"
        className="absolute top-1/4 left-1/2 -translate-x-1/2 w-96 h-96 max-w-full bg-[#384536]/40 rounded-full blur-3xl pointer-events-none"
      />

      {/* Top Progress Bars + Skip (original) */}
      <div className="flex items-center justify-between gap-3 max-w-md lg:max-w-xl mx-auto w-full pt-1 shrink-0 relative z-10">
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
              <div
                className={`h-full bg-[#EFDFC8] transition-all duration-300 ${i <= step ? 'w-full' : 'w-0'}`}
              />
            </div>
          ))}
        </div>
        {langToggle}
        {onSkip && (
          <button
            type="button"
            onClick={onSkip}
            className="min-h-[44px] text-[11px] font-bold px-3.5 rounded-full bg-white/10 hover:bg-white/20 text-[#EFDFC8] active:scale-95 transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]"
          >
            {ar ? 'تخطي ✕' : 'Skip ✕'}
          </button>
        )}
      </div>

      {/* Main Slide Content (original one-screen composition) */}
      <div className="max-w-md lg:max-w-xl mx-auto w-full my-auto space-y-3 sm:space-y-4 lg:space-y-6 text-center py-6 shrink-0 relative z-10">
        <div className="flex items-center justify-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="BlinkFarms" className="w-7 h-7 sm:w-8 sm:h-8 object-contain drop-shadow-md" />
          <span className="text-sm sm:text-base font-black tracking-tight text-white">BlinkFarms</span>
          <span className="text-white/40">×</span>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/blink-ai-logo.png"
            alt="BlinkAI"
            className="w-7 h-7 sm:w-8 sm:h-8 rounded-full object-cover border border-[#EFDFC8]/40 shadow-sm"
          />
          <span className="text-sm sm:text-base font-black tracking-tight text-[#EFDFC8]">BlinkAI</span>
        </div>

        <div
          aria-hidden="true"
          className="w-16 h-16 sm:w-20 sm:h-20 mx-auto rounded-2xl bg-white/10 backdrop-blur-xl border border-white/20 flex items-center justify-center text-3xl sm:text-4xl shadow-xl overflow-hidden p-1"
        >
          {icon}
        </div>

        <div className="space-y-1 sm:space-y-1.5">
          <span className="text-[10px] sm:text-xs font-bold uppercase tracking-widest px-2.5 py-0.5 rounded-full bg-white/15 text-[#EFDFC8]">
            {badge}
          </span>
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="text-lg sm:text-2xl font-black text-white tracking-tight leading-snug px-2 outline-none"
          >
            {title}
          </h1>
          <p className="text-[11px] sm:text-xs font-semibold text-[#EFDFC8]/90">{subtitle}</p>
        </div>

        <p className="text-[11px] sm:text-xs text-white/80 leading-relaxed max-w-sm mx-auto px-2 font-medium">
          {desc}
        </p>

        {children}

        {/* Highlight Stat Box (original) — honest content only */}
        {stat !== undefined && (
          <div className="py-2.5 px-4 rounded-2xl bg-[#384536]/80 backdrop-blur-md border border-[#EFDFC8]/20 shadow-lg max-w-xs mx-auto">
            <div dir="ltr" className="text-xl sm:text-2xl font-black text-[#EFDFC8] [unicode-bidi:isolate]">{stat}</div>
            {statLabel && (
              <div className="text-[10px] sm:text-[11px] text-white/80 font-medium">{statLabel}</div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Button Bar (original) */}
      <div className="max-w-md lg:max-w-xl mx-auto w-full flex items-center justify-between gap-3 pb-2 shrink-0 relative z-10">
        {onBack ? (
          <button
            type="button"
            onClick={onBack}
            className="min-h-[48px] px-4 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold text-white transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]"
          >
            {ar ? 'السابق' : 'Back'}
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
              className="min-h-[48px] px-6 rounded-xl bg-[#384536] hover:bg-[#2F3C2E] border border-[#EFDFC8]/30 text-[#EFDFC8] font-extrabold text-xs sm:text-sm shadow-lg active:scale-95 transition-all flex items-center gap-1.5 disabled:opacity-40 disabled:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]"
            >
              <span>
                {nextLabel ?? (ar ? 'التالي ←' : 'Next ➔')}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
