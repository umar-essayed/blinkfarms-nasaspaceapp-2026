'use client';

// Onboarding: 3 short steps after registration, each with one job.
// Real progress, back, skip from any step. State persists on this device:
// leaving and returning resumes step + goal; skipping never re-traps the
// user (resume lives in the dashboard checklist + settings). The goal
// chosen here decides the first screen after field setup.
//
// Round 5: Omar's original onboarding-story surface (base d8cfd16) restored
// literally via OnboardingStory — deep-forest screen, progress bars + Skip
// capsule, BlinkFarms × BlinkAI lockup, glass icon card, cream badge,
// stat box, Back/Next bar. Only the content changed: the original slides'
// false claims are gone; each step carries the real setup job and the stat
// box shows a real fact of the step (step count, options, minimum points).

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
import { CheckIcon } from '@/components/Icons';
import OnboardingStory from '@/components/OnboardingStory';

const GOALS: { id: UserGoal; ar: [string, string]; en: [string, string] }[] = [
  { id: 'irrigation', ar: ['أروي إمتى وبقد إيه', 'قرار الري اليومي بمصدره'], en: ['When and how much to irrigate', 'Daily irrigation, sourced'] },
  { id: 'rotation', ar: ['أخطط الدورة الجاية', 'بدائل مرتبة حسب أولوياتك'], en: ['Plan the next rotation', 'Options ranked by your priorities'] },
  { id: 'weather', ar: ['أتابع طقس الحقل', 'بتاريخ رصده الفعلي'], en: ['Track field weather', 'With its real observation date'] },
  { id: 'chat', ar: ['أسأل المساعد', 'بسياق حقلّك الحقيقي'], en: ['Ask the assistant', 'With your real field context'] },
];

const NUM = 'bf-num [direction:ltr] [unicode-bidi:isolate]';
const LANG_CAPSULE =
  'inline-flex items-center justify-center min-h-[44px] px-3.5 rounded-full bg-white/10 hover:bg-white/20 text-[11px] font-bold text-[#EFDFC8] transition-all shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]';
const EXTRA_BTN =
  'min-h-[48px] px-4 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold text-white transition-all active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8]';

export default function OnboardingPage() {
  const router = useRouter();
  const { ready, lang, toggleLang } = useAppGate('/onboarding');
  const ar = lang === 'ar';
  const [state, setState] = useState<OnboardingState | null>(null);
  const [resumed, setResumed] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const firstRender = useRef(true);

  useEffect(() => {
    if (!ready) return;
    const saved = readOnboarding();
    if (saved.status === 'in_progress' || saved.status === 'skipped') setResumed(true);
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

  const persist = (next: OnboardingState) => setState(writeOnboarding(next));
  const step = state.step;
  const isLast = step === ONBOARDING_STEP_COUNT - 1;
  const hasField = readCustomField().kind === 'ok';

  const skip = () => {
    persist({ ...state, status: 'skipped' });
    router.push('/dashboard');
  };
  const finish = (dest: string) => {
    persist({ ...state, status: 'done', step: ONBOARDING_STEP_COUNT - 1 });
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
        badge={ar ? 'الإعداد مكتمل' : 'Setup complete'}
        icon="✓"
        title={ar ? 'خلصت التعريف قبل كده' : 'You already finished onboarding'}
        subtitle={ar ? 'مش لازم تعيده — تقدر تكمل على طول' : 'No need to redo it — carry on'}
        desc={
          hasField
            ? ar
              ? 'الإعداد مكتمل وحقلّك محفوظ على الجهاز ده.'
              : 'Setup is complete and your field is saved on this device.'
            : ar
              ? 'الإعداد مكتمل، ولسه ما رسمتش حدود حقلّك.'
              : 'Setup is complete; your field boundary is not drawn yet.'
        }
        langToggle={langToggle}
        headingRef={headingRef}
        extraAction={
          <button type="button" className={EXTRA_BTN} onClick={restart}>
            {ar ? 'إعادة التعريف' : 'Redo onboarding'}
          </button>
        }
        onNext={() => router.push(hasField ? goalRoute(state.goal) : '/fields/new')}
        nextLabel={
          hasField
            ? ar ? 'افتح حقلّي' : 'Open my field'
            : ar ? 'ارسم حدود حقلّي' : 'Draw my boundary'
        }
      />
    );
  }

  const slides = ar
    ? [
        {
          badge: 'حدود البيانات',
          icon: '🧭',
          title: 'الرقم من غير مصدر مش هيظهر',
          subtitle: 'ليه بعض الأرقام هتلاقيها «غير متاح»؟',
          desc: 'كل رقم معاه مصدره وتاريخ رصده وحالته — ولو البيانات مش موجودة هيظهر «غير متاح» بدل رقم مخترع.',
        },
        {
          badge: 'هدفك',
          icon: '🎯',
          title: 'إيه أهم حاجة عندك دلوقتي؟',
          subtitle: 'اختيارك بيحدد أول صفحة بعد إعداد الحقل',
          desc: 'اختار هدف واحد نبدأ بيه؛ تقدر تغيّره بعدين من الإعدادات.',
        },
        {
          badge: 'حدود الحقل',
          icon: '🗺️',
          title: 'آخر خطوة: حدود حقلّك',
          subtitle: 'إنت اللي بترسمها، مش إحنا اللي بنخترعها',
          desc: 'هترسم زوايا الأرض بنفسك على الخريطة، والمساحة هتتحسب من المضلع اللي رسمته بس.',
        },
      ]
    : [
        {
          badge: 'Data limits',
          icon: '🧭',
          title: 'No source, no number',
          subtitle: 'Why will some numbers say “unavailable”?',
          desc: 'Every number carries its source, observation date, and state — missing data shows “unavailable”, never an invented figure.',
        },
        {
          badge: 'Your goal',
          icon: '🎯',
          title: 'What matters most right now?',
          subtitle: 'Your choice sets the first screen after field setup',
          desc: 'Pick one goal to start with; you can change it later in settings.',
        },
        {
          badge: 'Field boundary',
          icon: '🗺️',
          title: 'Last step: your field boundary',
          subtitle: 'You draw it — we never invent it',
          desc: 'You draw the corners yourself on the map; area comes only from the polygon you drew.',
        },
      ];
  const slide = slides[step];

  return (
    <OnboardingStory
      lang={lang}
      step={step}
      totalSteps={ONBOARDING_STEP_COUNT}
      badge={slide.badge}
      icon={slide.icon}
      title={slide.title}
      subtitle={slide.subtitle}
      desc={slide.desc}
      stat={
        step === 0 ? (
          <span className={NUM}>{ONBOARDING_STEP_COUNT}</span>
        ) : step === 2 ? (
          <span className={NUM}>3</span>
        ) : undefined
      }
      statLabel={
        step === 0
          ? ar
            ? `خطوات قصيرة — إنت في ${step + 1} من ${ONBOARDING_STEP_COUNT}، وتقدر تتخطي في أي وقت`
            : `Short steps — you are on ${step + 1} of ${ONBOARDING_STEP_COUNT}, skip anytime`
          : step === 2
            ? ar
              ? 'نقاط على الأقل — زوايا الأرض بالترتيب حول محيطها'
              : 'Points minimum — corners in order around the perimeter'
            : undefined
      }
      langToggle={langToggle}
      headingRef={headingRef}
      onSkip={skip}
      onBack={step > 0 ? () => persist({ ...state, step: step - 1 }) : undefined}
      extraAction={
        isLast && !hasField ? (
          <button type="button" className={EXTRA_BTN} onClick={() => finish(goalRoute(state.goal))}>
            {ar ? 'جرّب بعينة الأول' : 'Try a sample first'}
          </button>
        ) : undefined
      }
      onNext={
        isLast
          ? () => finish(hasField ? goalRoute(state.goal) : '/fields/new')
          : () => persist({ ...state, step: step + 1 })
      }
      nextDisabled={step === 1 && !state.goal}
      nextLabel={
        isLast
          ? hasField
            ? ar ? 'افتح حقلّي' : 'Open my field'
            : ar ? 'ارسم حدود حقلّي' : 'Draw my boundary'
          : undefined
      }
    >
      <p className="text-[11px] font-bold text-[#EFDFC8]/60" aria-live="polite">
        {ar ? (
          <>خطوة <span className={NUM}>{step + 1}</span> من <span className={NUM}>{ONBOARDING_STEP_COUNT}</span></>
        ) : (
          <>Step <span className={NUM}>{step + 1}</span> of <span className={NUM}>{ONBOARDING_STEP_COUNT}</span></>
        )}
        {resumed && step > 0 && (
          <span> · {ar ? 'استكمال من حيث وقفت' : 'Resumed where you left off'}</span>
        )}
      </p>

      {step === 0 && (
        <ul className="max-w-md mx-auto text-start divide-y divide-white/10 text-sm">
          {[
            ar ? 'الحقول الجاهزة عينات موسومة — مش حدود رسمية.' : 'Ready-made fields are labelled samples — not official boundaries.',
            ar ? 'صورة الخريطة من Esri وتاريخ التقاطها غير معروف.' : 'Map imagery is from Esri; its capture date is unknown.',
            ar ? 'بيانات حقلّك على الجهاز ده حاليًا، مش متزامنة.' : 'Your field data is on this device for now, not synced.',
          ].map((line) => (
            <li key={line} className="py-3 leading-relaxed text-[#FAF7F2]/85">{line}</li>
          ))}
        </ul>
      )}

      {step === 1 && (
        <div>
          <div role="radiogroup" aria-label={ar ? 'هدفك الأساسي' : 'Your main goal'} className="max-w-md mx-auto text-start space-y-2">
            {GOALS.map((g) => {
              const selected = state.goal === g.id;
              return (
                <button
                  key={g.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => persist({ ...state, goal: g.id })}
                  className={`w-full min-h-[56px] py-3 px-4 rounded-2xl border flex items-center gap-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EFDFC8] ${
                    selected
                      ? 'bg-[#384536] border-[#EFDFC8]/40'
                      : 'bg-white/[0.04] border-white/10 hover:bg-white/[0.08]'
                  }`}
                >
                  <span className="flex-1 min-w-0">
                    <span className={`block text-[15px] ${selected ? 'font-extrabold text-white' : 'font-semibold text-[#FAF7F2]/85'}`}>{ar ? g.ar[0] : g.en[0]}</span>
                    <span className="block text-xs text-[#EFDFC8]/60 mt-0.5">{ar ? g.ar[1] : g.en[1]}</span>
                  </span>
                  {selected && <CheckIcon className="w-5 h-5 shrink-0 text-[#EFDFC8]" size={20} />}
                </button>
              );
            })}
          </div>
          {!state.goal && (
            <p className="mt-3 text-xs font-bold text-[#E8B36A]" role="status">
              {ar ? 'اختر هدف عشان تكمل — أو تخطي من فوق.' : 'Pick a goal to continue — or skip above.'}
            </p>
          )}
        </div>
      )}

      {step === 2 && (
        <ol className="max-w-md mx-auto text-start divide-y divide-white/10">
          {(
            [
              [true, ar ? 'عملت حسابك' : 'Account created'],
              [true, ar ? 'عرفت حدود البيانات وهدفك' : 'Data limits and goal set'],
              [hasField, hasField ? (ar ? 'حدود حقلّك مرسومة' : 'Field boundary drawn') : ar ? 'رسم حدود الحقل — الخطوة الجاية' : 'Draw the boundary — next step'],
            ] as [boolean, string][]
          ).map(([done, label]) => (
            <li key={label} className="flex items-center gap-3 py-3 text-sm font-semibold">
              {done ? (
                <CheckIcon className="w-4 h-4 shrink-0 text-[#EFDFC8]" size={16} />
              ) : (
                <span className="w-4 shrink-0 text-center text-white/40" aria-hidden="true">—</span>
              )}
              <span className={done ? 'text-white' : 'text-[#FAF7F2]/60'}>{label}</span>
            </li>
          ))}
        </ol>
      )}
    </OnboardingStory>
  );
}
