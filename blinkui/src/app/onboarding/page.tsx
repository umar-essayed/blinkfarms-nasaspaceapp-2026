'use client';

// Onboarding: 3 short steps after registration, each with one job.
// Real progress, back, skip from any step. State persists on this device:
// leaving and returning resumes step + goal; skipping never re-traps the
// user (resume lives in the dashboard checklist + settings). The goal
// chosen here decides the first screen after field setup.
//
// Round 4: Omar's original onboarding-story surface restored — dramatic
// deep-forest background (#172016) with a soft central glow, cream logo
// and type, progress bars + dark Skip capsule on top, a dark number card
// (#2E3A2D), dark Next button with soft corners. Flow and copy unchanged.

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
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

const GOALS: { id: UserGoal; ar: [string, string]; en: [string, string] }[] = [
  { id: 'irrigation', ar: ['أروي إمتى وبقد إيه', 'قرار الري اليومي بمصدره'], en: ['When and how much to irrigate', 'Daily irrigation, sourced'] },
  { id: 'rotation', ar: ['أخطط الدورة الجاية', 'بدائل مرتبة حسب أولوياتك'], en: ['Plan the next rotation', 'Options ranked by your priorities'] },
  { id: 'weather', ar: ['أتابع طقس الحقل', 'بتاريخ رصده الفعلي'], en: ['Track field weather', 'With its real observation date'] },
  { id: 'chat', ar: ['أسأل المساعد', 'بسياق حقلّك الحقيقي'], en: ['Ask the assistant', 'With your real field context'] },
];

const NUM = 'bf-num [direction:ltr] [unicode-bidi:isolate]';
const CAPSULE =
  'inline-flex items-center justify-center min-h-[44px] px-4 rounded-full bg-white/10 hover:bg-white/20 text-xs font-bold text-[#EFDFC8] transition-colors shrink-0';
const NEXT_BTN =
  'bf-btn !bg-[#384536] hover:!bg-[#2F3C2E] !text-[#EFDFC8] !border !border-[#EFDFC8]/30 !rounded-[14px] !min-h-[52px] !px-8 text-sm font-extrabold shadow-lg';
const GHOST_BTN =
  'bf-btn !bg-white/10 hover:!bg-white/20 !text-[#FAF7F2] !rounded-[14px] !min-h-[52px] !px-6 text-sm font-bold';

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

  const titles = ar
    ? ['الرقم من غير مصدر مش هيظهر', 'إيه أهم حاجة عندك دلوقتي؟', 'آخر خطوة: حدود حقلّك']
    : ['No source, no number', 'What matters most right now?', 'Last step: your field boundary'];

  return (
    <main dir={ar ? 'rtl' : 'ltr'} className="relative min-h-dvh bg-[#172016] text-[#FAF7F2] flex flex-col overflow-x-hidden">
      <div
        aria-hidden="true"
        className="absolute top-1/4 left-1/2 -translate-x-1/2 w-96 h-96 max-w-full bg-[#384536]/40 rounded-full blur-3xl pointer-events-none"
      />

      {/* Top: progress bars + language + Skip, as in the original story */}
      <header className="relative z-10 w-full max-w-xl mx-auto px-5 pt-5 flex items-center gap-3">
        {state.status === 'done' ? (
          <span className="flex-1" />
        ) : (
          <div
            className="flex items-center gap-1.5 flex-1"
            role="progressbar"
            aria-valuemin={1}
            aria-valuemax={ONBOARDING_STEP_COUNT}
            aria-valuenow={step + 1}
            aria-label={ar ? 'تقدم الإعداد' : 'Setup progress'}
          >
            {Array.from({ length: ONBOARDING_STEP_COUNT }, (_, i) => (
              <span
                key={i}
                aria-hidden="true"
                className={`h-1 flex-1 rounded-full ${i <= step ? 'bg-[#EFDFC8]' : 'bg-white/20'}`}
              />
            ))}
          </div>
        )}
        <button type="button" onClick={toggleLang} className={`${CAPSULE} hidden sm:inline-flex`}>
          {ar ? 'English' : 'عربي'}
        </button>
        {state.status !== 'done' && (
          <button type="button" onClick={skip} className={CAPSULE}>
            {ar ? 'تخطي' : 'Skip'}
          </button>
        )}
      </header>

      <div className="relative z-10 w-full max-w-xl mx-auto px-5 flex-1 flex flex-col justify-center py-10 text-center">
        {/* Cream logo + name, centered as in the original story */}
        <Link href="/" className="flex items-center justify-center gap-2.5" aria-label="BlinkFarms">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="w-9 h-9 object-contain drop-shadow-md" />
          <span className="font-extrabold tracking-tight text-[#EFDFC8]">BlinkFarms</span>
        </Link>

        {state.status === 'done' ? (
          <section className="mt-10">
            <h1 ref={headingRef} tabIndex={-1} className="text-3xl font-extrabold leading-snug text-white outline-none">
              {ar ? 'خلصت التعريف قبل كده' : 'You already finished onboarding'}
            </h1>
            <p className="mt-4 text-[15px] text-[#EFDFC8]/80 leading-relaxed max-w-md mx-auto">
              {hasField
                ? ar ? 'الإعداد مكتمل وحقلّك محفوظ على الجهاز ده.' : 'Setup is complete and your field is saved on this device.'
                : ar ? 'الإعداد مكتمل، ولسه ما رسمتش حدود حقلّك.' : 'Setup is complete; your field boundary is not drawn yet.'}
            </p>
            <div className="mt-8 flex flex-col sm:flex-row justify-center gap-3">
              {hasField ? (
                <button type="button" className={NEXT_BTN} onClick={() => router.push(goalRoute(state.goal))}>
                  {ar ? 'افتح حقلّي' : 'Open my field'}
                </button>
              ) : (
                <Link href="/fields/new" className={NEXT_BTN}>{ar ? 'ارسم حدود حقلّي' : 'Draw my boundary'}</Link>
              )}
              <button type="button" className={GHOST_BTN} onClick={restart}>
                {ar ? 'إعادة التعريف' : 'Redo onboarding'}
              </button>
            </div>
          </section>
        ) : (
          <>
            {/* Dark number card: the real step, nothing invented */}
            <div className="mt-10 mx-auto w-[76px] h-[76px] rounded-[22px] bg-[#2E3A2D] border border-[#EFDFC8]/15 shadow-xl flex items-center justify-center">
              <span className={`${NUM} text-[28px] font-extrabold text-[#EFDFC8]`}>{step + 1}</span>
            </div>
            <p className="mt-4 text-xs font-bold text-[#EFDFC8]/60" aria-live="polite">
              {ar ? (
                <>خطوة <span className={NUM}>{step + 1}</span> من <span className={NUM}>{ONBOARDING_STEP_COUNT}</span></>
              ) : (
                <>Step <span className={NUM}>{step + 1}</span> of <span className={NUM}>{ONBOARDING_STEP_COUNT}</span></>
              )}
              {resumed && step > 0 && (
                <span> · {ar ? 'استكمال من حيث وقفت' : 'Resumed where you left off'}</span>
              )}
            </p>

            <h1 ref={headingRef} tabIndex={-1} className="mt-3 text-[28px] sm:text-4xl font-extrabold leading-snug text-white outline-none max-w-lg mx-auto">
              {titles[step]}
            </h1>

            {step === 0 && (
              <div className="mt-4">
                <p className="text-[15px] text-[#EFDFC8]/80 leading-relaxed max-w-md mx-auto">
                  {ar
                    ? 'كل رقم معاه مصدره وتاريخ رصده وحالته — ولو البيانات مش موجودة هيظهر «غير متاح».'
                    : 'Every number carries its source, observation date, and state — missing data shows \u201cunavailable\u201d.'}
                </p>
                <ul className="mt-6 max-w-md mx-auto text-start divide-y divide-white/10 text-sm">
                  {[
                    ar ? 'الحقول الجاهزة عينات موسومة — مش حدود رسمية.' : 'Ready-made fields are labelled samples — not official boundaries.',
                    ar ? 'صورة الخريطة من Esri وتاريخ التقاطها غير معروف.' : 'Map imagery is from Esri; its capture date is unknown.',
                    ar ? 'بيانات حقلّك على الجهاز ده حاليًا، مش متزامنة.' : 'Your field data is on this device for now, not synced.',
                  ].map((line) => (
                    <li key={line} className="py-3.5 leading-relaxed text-[#FAF7F2]/85">{line}</li>
                  ))}
                </ul>
              </div>
            )}

            {step === 1 && (
              <div className="mt-4">
                <p className="text-[15px] text-[#EFDFC8]/80 leading-relaxed max-w-md mx-auto">
                  {ar ? 'اختيارك بيحدد أول صفحة بعد إعداد الحقل.' : 'Your choice sets the first screen after field setup.'}
                </p>
                <div role="radiogroup" aria-label={ar ? 'هدفك الأساسي' : 'Your main goal'} className="mt-6 max-w-md mx-auto text-start space-y-2">
                  {GOALS.map((g) => {
                    const selected = state.goal === g.id;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => persist({ ...state, goal: g.id })}
                        className={`w-full min-h-[56px] py-3.5 px-4 rounded-2xl border flex items-center gap-3 text-start transition-colors ${
                          selected
                            ? 'bg-[#2E3A2D] border-[#EFDFC8]/40'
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
                  <p className="mt-4 text-xs font-bold text-[#E8B36A]" role="status">
                    {ar ? 'اختر هدف عشان تكمل — أو تخطي من فوق.' : 'Pick a goal to continue — or skip above.'}
                  </p>
                )}
              </div>
            )}

            {step === 2 && (
              <div className="mt-4">
                <p className="text-[15px] text-[#EFDFC8]/80 leading-relaxed max-w-md mx-auto">
                  {ar
                    ? 'هترسم زوايا الأرض بنفسك على الخريطة (٣ نقاط على الأقل)، والمساحة من المضلع اللي رسمته.'
                    : 'You draw the corners yourself (at least 3 points); area comes from your polygon.'}
                </p>
                <ol className="mt-6 max-w-md mx-auto text-start divide-y divide-white/10">
                  {(
                    [
                      [true, ar ? 'عملت حسابك' : 'Account created'],
                      [true, ar ? 'عرفت حدود البيانات وهدفك' : 'Data limits and goal set'],
                      [hasField, hasField ? (ar ? 'حدود حقلّك مرسومة' : 'Field boundary drawn') : ar ? 'رسم حدود الحقل — الخطوة الجاية' : 'Draw the boundary — next step'],
                    ] as [boolean, string][]
                  ).map(([done, label]) => (
                    <li key={label} className="flex items-center gap-3 py-3.5 text-sm font-semibold">
                      {done ? (
                        <CheckIcon className="w-4 h-4 shrink-0 text-[#EFDFC8]" size={16} />
                      ) : (
                        <span className="w-4 shrink-0 text-center text-white/40" aria-hidden="true">—</span>
                      )}
                      <span className={done ? 'text-white' : 'text-[#FAF7F2]/60'}>{label}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </>
        )}
      </div>

      {state.status !== 'done' && (
        <div className="relative z-10 w-full max-w-xl mx-auto px-5 pb-7 flex items-center gap-3">
          {step > 0 && (
            <button type="button" className={GHOST_BTN} onClick={() => persist({ ...state, step: step - 1 })}>
              {ar ? 'رجوع' : 'Back'}
            </button>
          )}
          <div className="ms-auto flex flex-col sm:flex-row gap-2.5 w-full sm:w-auto">
            {isLast && !hasField && (
              <button type="button" className={GHOST_BTN} onClick={() => finish(goalRoute(state.goal))}>
                {ar ? 'جرّب بعينة الأول' : 'Try a sample first'}
              </button>
            )}
            {isLast ? (
              <button
                type="button"
                className={NEXT_BTN}
                onClick={() => finish(hasField ? goalRoute(state.goal) : '/fields/new')}
              >
                {hasField ? (ar ? 'افتح حقلّي' : 'Open my field') : ar ? 'ارسم حدود حقلّي' : 'Draw my boundary'}
              </button>
            ) : (
              <button
                type="button"
                className={NEXT_BTN}
                disabled={step === 1 && !state.goal}
                onClick={() => persist({ ...state, step: step + 1 })}
              >
                {ar ? 'التالي' : 'Next'}
              </button>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
