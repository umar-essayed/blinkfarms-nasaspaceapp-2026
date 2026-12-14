'use client';

// Onboarding: 3 short steps after registration, each with one job.
// Real progress, back, skip from any step. State persists on this device:
// leaving and returning resumes step + goal; skipping never re-traps the
// user (resume lives in the dashboard checklist + settings). The goal
// chosen here decides the first screen after field setup.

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
    <main dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-paper text-ink flex flex-col">
      <header className="w-full max-w-2xl mx-auto px-4 pt-4 flex items-center gap-2">
        <Link href="/" className="flex items-center gap-2" aria-label="BlinkFarms">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="w-8 h-8 rounded-[8px] shrink-0" />
          <span className="font-bold">BlinkFarms</span>
        </Link>
        <button type="button" onClick={toggleLang} className="bf-btn bf-btn-ghost ms-auto !px-3 text-xs hidden sm:inline-flex">
          {ar ? 'English' : 'عربي'}
        </button>
        {state.status !== 'done' && (
          <button type="button" onClick={skip} className="bf-btn bf-btn-ghost ms-auto sm:ms-0 !px-3 text-xs">
            {ar ? 'تخطي' : 'Skip'}
          </button>
        )}
      </header>

      <div className="w-full max-w-2xl mx-auto px-4 flex-1 flex flex-col justify-center py-8">
        {state.status === 'done' ? (
          <section className="space-y-4">
            <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-bold outline-none">
              {ar ? 'خلصت التعريف قبل كده' : 'You already finished onboarding'}
            </h1>
            <p className="text-sm text-muted leading-relaxed">
              {hasField
                ? ar ? 'الإعداد مكتمل وحقلّك محفوظ على الجهاز ده.' : 'Setup is complete and your field is saved on this device.'
                : ar ? 'الإعداد مكتمل، ولسه ما رسمتش حدود حقلّك.' : 'Setup is complete; your field boundary is not drawn yet.'}
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              {hasField ? (
                <button type="button" className="bf-btn bf-btn-primary" onClick={() => router.push(goalRoute(state.goal))}>
                  {ar ? 'افتح حقلّي' : 'Open my field'}
                </button>
              ) : (
                <Link href="/fields/new" className="bf-btn bf-btn-primary">{ar ? 'ارسم حدود حقلّي' : 'Draw my boundary'}</Link>
              )}
              <button type="button" className="bf-btn bf-btn-ghost" onClick={restart}>
                {ar ? 'إعادة التعريف' : 'Redo onboarding'}
              </button>
            </div>
          </section>
        ) : (
          <>
            <div className="mb-5">
              <div className="flex items-center justify-between gap-2 text-xs font-bold text-muted mb-2">
                <span aria-live="polite">
                  {ar ? `خطوة ${step + 1} من ${ONBOARDING_STEP_COUNT}` : `Step ${step + 1} of ${ONBOARDING_STEP_COUNT}`}
                </span>
                {resumed && step > 0 && (
                  <span>{ar ? 'استكمال من حيث وقفت' : 'Resumed where you left off'}</span>
                )}
              </div>
              <div
                className="bf-progress"
                role="progressbar"
                aria-valuemin={1}
                aria-valuemax={ONBOARDING_STEP_COUNT}
                aria-valuenow={step + 1}
                aria-label={ar ? 'تقدم الإعداد' : 'Setup progress'}
              >
                <div style={{ width: `${((step + 1) / ONBOARDING_STEP_COUNT) * 100}%` }} />
              </div>
            </div>

            <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-bold leading-snug outline-none">
              {titles[step]}
            </h1>

            {step === 0 && (
              <div className="mt-3">
                <p className="text-[15px] text-muted leading-relaxed">
                  {ar
                    ? 'كل رقم معاه مصدره وتاريخ رصده وحالته — ولو البيانات مش موجودة هيظهر «غير متاح».'
                    : 'Every number carries its source, observation date, and state — missing data shows \u201cunavailable\u201d.'}
                </p>
                <ul className="mt-4 divide-y divide-ink/10 text-sm">
                  {[
                    ar ? 'الحقول الجاهزة عينات موسومة — مش حدود رسمية.' : 'Ready-made fields are labelled samples — not official boundaries.',
                    ar ? 'صورة الخريطة من Esri وتاريخ التقاطها غير معروف.' : 'Map imagery is from Esri; its capture date is unknown.',
                    ar ? 'بيانات حقلّك على الجهاز ده حاليًا، مش متزامنة.' : 'Your field data is on this device for now, not synced.',
                  ].map((line) => (
                    <li key={line} className="py-3 leading-relaxed">{line}</li>
                  ))}
                </ul>
              </div>
            )}

            {step === 1 && (
              <div className="mt-3">
                <p className="text-[15px] text-muted leading-relaxed">
                  {ar ? 'اختيارك بيحدد أول صفحة بعد إعداد الحقل.' : 'Your choice sets the first screen after field setup.'}
                </p>
                <div role="radiogroup" aria-label={ar ? 'هدفك الأساسي' : 'Your main goal'} className="mt-4 divide-y divide-ink/10 border-y border-ink/10">
                  {GOALS.map((g) => {
                    const selected = state.goal === g.id;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => persist({ ...state, goal: g.id })}
                        className="w-full min-h-[44px] py-3 flex items-center gap-3 text-start"
                      >
                        <span className="flex-1 min-w-0">
                          <span className={`block text-[15px] ${selected ? 'font-bold text-ink' : 'font-semibold text-muted'}`}>{ar ? g.ar[0] : g.en[0]}</span>
                          <span className="block text-xs text-muted mt-0.5">{ar ? g.ar[1] : g.en[1]}</span>
                        </span>
                        {selected && <CheckIcon className="w-5 h-5 shrink-0 text-leaf" size={20} />}
                      </button>
                    );
                  })}
                </div>
                {!state.goal && (
                  <p className="mt-3 text-xs font-bold text-wheat" role="status">
                    {ar ? 'اختر هدف عشان تكمل — أو تخطي من فوق.' : 'Pick a goal to continue — or skip above.'}
                  </p>
                )}
              </div>
            )}

            {step === 2 && (
              <div className="mt-3">
                <p className="text-[15px] text-muted leading-relaxed">
                  {ar
                    ? 'هترسم زوايا الأرض بنفسك على الخريطة (٣ نقاط على الأقل)، والمساحة من المضلع اللي رسمته.'
                    : 'You draw the corners yourself (at least 3 points); area comes from your polygon.'}
                </p>
                <ol className="mt-4 divide-y divide-ink/10 border-y border-ink/10">
                  {(
                    [
                      [true, ar ? 'عملت حسابك' : 'Account created'],
                      [true, ar ? 'عرفت حدود البيانات وهدفك' : 'Data limits and goal set'],
                      [hasField, hasField ? (ar ? 'حدود حقلّك مرسومة' : 'Field boundary drawn') : ar ? 'رسم حدود الحقل — الخطوة الجاية' : 'Draw the boundary — next step'],
                    ] as [boolean, string][]
                  ).map(([done, label]) => (
                    <li key={label} className="flex items-center gap-3 py-3 text-sm font-semibold">
                      {done ? (
                        <CheckIcon className="w-4 h-4 shrink-0 text-leaf" size={16} />
                      ) : (
                        <span className="w-4 shrink-0 text-center text-muted" aria-hidden="true">—</span>
                      )}
                      <span className={done ? 'text-ink' : 'text-muted'}>{label}</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            <div className="mt-7 flex items-center gap-2 flex-wrap">
              {step > 0 && (
                <button type="button" className="bf-btn bf-btn-ghost" onClick={() => persist({ ...state, step: step - 1 })}>
                  {ar ? 'رجوع' : 'Back'}
                </button>
              )}
              <div className="ms-auto flex flex-col sm:flex-row gap-2 w-full sm:w-auto">
                {isLast && !hasField && (
                  <button type="button" className="bf-btn bf-btn-ghost" onClick={() => finish(goalRoute(state.goal))}>
                    {ar ? 'جرّب بعينة الأول' : 'Try a sample first'}
                  </button>
                )}
                {isLast ? (
                  <button
                    type="button"
                    className="bf-btn bf-btn-primary"
                    onClick={() => finish(hasField ? goalRoute(state.goal) : '/fields/new')}
                  >
                    {hasField ? (ar ? 'افتح حقلّي' : 'Open my field') : ar ? 'ارسم حدود حقلّي' : 'Draw my boundary'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="bf-btn bf-btn-primary"
                    disabled={step === 1 && !state.goal}
                    onClick={() => persist({ ...state, step: step + 1 })}
                  >
                    {ar ? 'التالي' : 'Next'}
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
