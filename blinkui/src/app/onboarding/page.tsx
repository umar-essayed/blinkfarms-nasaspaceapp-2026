'use client';

// Onboarding, round 6: three icon-first screens, almost no words.
// 1) Shield + «أرقام بمصدرها» + three honesty chips → ابدأ
// 2) «هدفك؟» + four icon tiles; tapping one picks it and moves on
// 3) Map + «ارسم حقلّك» → draw, or try a sample
// Skip is always on top. Logic unchanged: same persisted state, same
// goal → first-screen routing, same field check.

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ONBOARDING_STEP_COUNT,
  goalRoute,
  readCustomField,
  readOnboarding,
  writeOnboarding,
  type OnboardingState,
  type UserGoal,
} from '@/lib/flow';
import { PageLoading, useAppGate } from '@/components/AppNav';
import { accountApi } from '@/lib/accountClient';
import { updateSetting } from '@/lib/settingsClient';
import {
  CheckIcon,
  CompassIcon,
  DropletsIcon,
  LayersIcon,
  LeafIcon,
  MapIcon,
  MessageCircleIcon,
  RefreshIcon,
  ShieldCheckIcon,
  SunIcon,
} from '@/components/Icons';
import OnboardingStory from '@/components/OnboardingStory';

const GOALS: { id: UserGoal; ar: string; en: string; Icon: typeof DropletsIcon }[] = [
  { id: 'irrigation', ar: 'الري', en: 'Irrigation', Icon: DropletsIcon },
  { id: 'rotation', ar: 'الدورة', en: 'Rotation', Icon: RefreshIcon },
  { id: 'weather', ar: 'الطقس', en: 'Weather', Icon: SunIcon },
  { id: 'chat', ar: 'المساعد', en: 'Assistant', Icon: MessageCircleIcon },
];

const LANG_CAPSULE =
  'inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-full bg-white/10 hover:bg-white/20 text-[11px] font-bold text-[#EFDFC8] transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]';
const EXTRA_BTN =
  'min-h-[52px] px-5 rounded-2xl bg-white/10 hover:bg-white/20 text-sm font-bold text-white transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]';
const CHIP =
  'inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-full bg-white/[0.07] border border-white/10 text-xs font-bold text-[#FAF7F2]/85';

export default function OnboardingPage() {
  const router = useRouter();
  const { ready, lang, toggleLang } = useAppGate('/onboarding');
  const ar = lang === 'ar';
  const [state, setState] = useState<OnboardingState | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  useEffect(() => {
    if (!ready) return;
    const saved = readOnboarding();
    setState(saved.status === 'done' ? saved : { ...saved, status: 'in_progress' });
  }, [ready]);

  useEffect(() => {
    if (!state) return;
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [state?.step]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ready || !state) return <PageLoading lang={lang} />;

  const persist = (next: OnboardingState) => {
    setState(writeOnboarding(next));
    if (next.goal && next.goal !== state.goal) updateSetting({ goal: next.goal });
  };
  const step = state.step;
  const isLast = step === ONBOARDING_STEP_COUNT - 1;
  const hasField = readCustomField().kind === 'ok';

  const skip = () => {
    persist({ ...state, status: 'skipped' });
    router.push('/dashboard');
  };
  const finish = (dest: string) => {
    persist({ ...state, status: 'done', step: ONBOARDING_STEP_COUNT - 1 });
    // Mirror completion on the account so it survives this device.
    // Best-effort: the device state above already routes correctly.
    void accountApi.completeOnboarding().catch(() => undefined);
    router.push(dest);
  };
  const restart = () =>
    persist({ status: 'in_progress', step: 0, goal: state.goal, updatedAt: null });

  const langToggle = (
    <button type="button" onClick={toggleLang} className={LANG_CAPSULE}>
      {ar ? 'English' : 'عربي'}
    </button>
  );

  if (state.status === 'done') {
    return (
      <OnboardingStory
        lang={lang}
        step={ONBOARDING_STEP_COUNT - 1}
        totalSteps={ONBOARDING_STEP_COUNT}
        icon={<CheckIcon className="w-12 h-12" size={48} />}
        title={ar ? 'خلصت قبل كده' : 'Already done'}
        langToggle={langToggle}
        headingRef={headingRef}
        extraAction={
          <button type="button" className={EXTRA_BTN} onClick={restart}>
            {ar ? 'من الأول' : 'Redo'}
          </button>
        }
        onNext={() => router.push(hasField ? goalRoute(state.goal) : '/fields/new')}
        nextLabel={hasField ? (ar ? 'افتح حقلّي' : 'Open my field') : ar ? 'ارسم حقلّي' : 'Draw my field'}
      />
    );
  }

  const titles = ar
    ? ['أرقام بمصدرها', 'هدفك؟', 'ارسم حقلّك']
    : ['Sourced numbers', 'Your goal?', 'Draw your field'];
  const icons = [
    <ShieldCheckIcon key="s" className="w-12 h-12" size={48} />,
    <CompassIcon key="c" className="w-12 h-12" size={48} />,
    <MapIcon key="m" className="w-12 h-12" size={48} />,
  ];

  return (
    <OnboardingStory
      lang={lang}
      step={step}
      totalSteps={ONBOARDING_STEP_COUNT}
      icon={icons[step]}
      title={titles[step]}
      langToggle={langToggle}
      headingRef={headingRef}
      onSkip={skip}
      onBack={step > 0 ? () => persist({ ...state, step: step - 1 }) : undefined}
      extraAction={
        isLast && !hasField ? (
          <button type="button" className={EXTRA_BTN} onClick={() => finish(goalRoute(state.goal))}>
            {ar ? 'عينة للتجربة' : 'Try a sample'}
          </button>
        ) : undefined
      }
      onNext={
        step === 1
          ? undefined // tapping a goal tile is the action
          : isLast
            ? () => finish(hasField ? goalRoute(state.goal) : '/fields/new')
            : () => persist({ ...state, step: step + 1 })
      }
      nextLabel={
        step === 0
          ? ar ? 'ابدأ' : 'Start'
          : hasField
            ? ar ? 'افتح حقلّي' : 'Open my field'
            : ar ? 'ارسم' : 'Draw'
      }
    >
      {step === 0 && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className={CHIP}>
            <LeafIcon className="w-4 h-4 text-[#EFDFC8]" size={16} />
            {ar ? 'عينات موسومة' : 'Labelled samples'}
          </span>
          <span className={CHIP}>
            <LayersIcon className="w-4 h-4 text-[#EFDFC8]" size={16} />
            {ar ? (
              <>
                خريطة <span dir="ltr" className="[unicode-bidi:isolate]">Esri</span>
              </>
            ) : (
              'Esri map'
            )}
          </span>
          <span className={CHIP}>
            <ShieldCheckIcon className="w-4 h-4 text-[#EFDFC8]" size={16} />
            {ar ? 'غير المتاح يظهر' : 'Missing stays missing'}
          </span>
        </div>
      )}

      {step === 1 && (
        <div
          role="radiogroup"
          aria-label={ar ? 'هدفك' : 'Your goal'}
          className="grid grid-cols-2 gap-3 max-w-sm mx-auto"
        >
          {GOALS.map(({ id, ar: arLabel, en: enLabel, Icon }) => {
            const selected = state.goal === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => persist({ ...state, goal: id, step: step + 1 })}
                className={`min-h-[104px] rounded-3xl border flex flex-col items-center justify-center gap-2.5 transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8] ${
                  selected
                    ? 'bg-[#384536] border-[#EFDFC8]/50 text-white'
                    : 'bg-white/[0.04] border-white/10 hover:bg-white/[0.09] text-[#FAF7F2]/85'
                }`}
              >
                <Icon className="w-9 h-9 text-[#EFDFC8]" size={36} />
                <span className="text-base font-extrabold">{ar ? arLabel : enLabel}</span>
              </button>
            );
          })}
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <span className={CHIP}>
            <MapIcon className="w-4 h-4 text-[#EFDFC8]" size={16} />
            {ar ? (
              <>
                <span dir="ltr" className="bf-num [unicode-bidi:isolate]">3</span> نقاط على الأقل
              </>
            ) : (
              <>
                <span dir="ltr" className="bf-num [unicode-bidi:isolate]">3</span> points minimum
              </>
            )}
          </span>
          {hasField && (
            <span className={CHIP}>
              <CheckIcon className="w-4 h-4 text-[#EFDFC8]" size={16} />
              {ar ? 'حقلّك مرسوم' : 'Field drawn'}
            </span>
          )}
        </div>
      )}
    </OnboardingStory>
  );
}
