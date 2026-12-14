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
import {
  CheckIcon,
  DropletsIcon,
  InfoIcon,
  MapPinIcon,
  MessageCircleIcon,
  RefreshIcon,
  SunIcon,
} from '@/components/Icons';

const GOALS: { id: UserGoal; icon: React.ReactNode; ar: [string, string]; en: [string, string] }[] = [
  { id: 'irrigation', icon: <DropletsIcon className="w-6 h-6" />, ar: ['أروي إمتى وبقد إيه', 'قرار الري اليومي من بيانات بمصدرها'], en: ['When and how much to irrigate', 'Daily irrigation from sourced data'] },
  { id: 'rotation', icon: <RefreshIcon className="w-6 h-6" size={24} />, ar: ['أخطط الدورة الجاية', 'ترتيب بدائل حسب أولوياتك ومدخلاتك'], en: ['Plan the next rotation', 'Options ranked by your priorities'] },
  { id: 'weather', icon: <SunIcon className="w-6 h-6" />, ar: ['أتابع طقس الحقل', 'طقس يومي بتاريخ رصده الفعلي'], en: ['Track field weather', 'Daily weather with its real observation date'] },
  { id: 'chat', icon: <MessageCircleIcon className="w-6 h-6" size={24} />, ar: ['أسأل المساعد', 'أسئلة عن حقلّك بسياقه الحقيقي'], en: ['Ask the assistant', 'Questions with your real field context'] },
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
    <main dir={ar ? 'rtl' : 'ltr'} className="bf-ledger-bg min-h-dvh flex flex-col">
      <header className="w-full max-w-2xl mx-auto px-4 pt-4 flex items-center gap-2">
        <Link href="/" className="flex items-center gap-2" aria-label="BlinkFarms">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" className="w-9 h-9 rounded-[10px]" />
          <span className="font-black text-ink">BlinkFarms</span>
        </Link>
        <button type="button" onClick={toggleLang} className="bf-btn bf-btn-ghost ms-auto !py-1.5 !px-3 text-xs">
          {ar ? 'English' : 'عربي'}
        </button>
        {state.status !== 'done' && (
          <button type="button" onClick={skip} className="bf-btn bf-btn-ghost !py-1.5 !px-3 text-xs">
            {ar ? 'تخطي الإعداد' : 'Skip setup'}
          </button>
        )}
      </header>

      <div className="w-full max-w-2xl mx-auto px-4 flex-1 flex flex-col justify-center py-8">
        {state.status === 'done' ? (
          <section className="bf-card p-6 text-center space-y-4">
            <span className="bf-chip bf-chip-ok">{ar ? 'الإعداد مكتمل' : 'Setup complete'}</span>
            <h1 ref={headingRef} tabIndex={-1} className="text-xl font-black text-ink outline-none">
              {ar ? 'خلصت التعريف قبل كده' : 'You already finished onboarding'}
            </h1>
            <p className="text-sm text-muted leading-relaxed">
              {hasField
                ? ar ? 'حقلّك مرسوم ومحفوظ على الجهاز ده.' : 'Your field is drawn and saved on this device.'
                : ar ? 'لسه ما رسمتش حدود حقلّك — دي الخطوة اللي بتخلي الأرقام عن أرضك إنت.' : 'You have not drawn your field boundary yet — that is what makes the numbers about your land.'}
            </p>
            <div className="flex flex-col sm:flex-row gap-2 justify-center">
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
              <div className="flex items-center justify-between gap-2 text-xs font-black text-muted mb-2">
                <span aria-live="polite">
                  {ar ? `خطوة ${step + 1} من ${ONBOARDING_STEP_COUNT}` : `Step ${step + 1} of ${ONBOARDING_STEP_COUNT}`}
                </span>
                {resumed && step > 0 && (
                  <span className="bf-chip bf-chip-info">{ar ? 'استكمال من حيث وقفت' : 'Resumed where you left off'}</span>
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

            <h1 ref={headingRef} tabIndex={-1} className="text-2xl sm:text-3xl font-black text-ink leading-snug outline-none">
              {titles[step]}
            </h1>

            {step === 0 && (
              <div className="mt-5 space-y-4">
                <p className="text-[15px] text-muted leading-relaxed">
                  {ar
                    ? 'BlinkFarms نموذج أولي لدعم قرار الري والدورة. كل رقم هتشوفه معاه مصدره وتاريخ رصده وحالته — ولو البيانات مش موجودة هيقول «غير متاح» بدل ما يخترع رقم شكله حلو.'
                    : 'BlinkFarms is a prototype for irrigation and rotation decisions. Every number carries its source, observation date, and state — and when data is missing it says “unavailable” instead of inventing a nice-looking number.'}
                </p>
                <div className="bf-card p-4" aria-label={ar ? 'مثال لشكل بطاقة البيانات' : 'Example data card shape'}>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="bf-label">{ar ? 'مثال: عمق الري' : 'Example: irrigation depth'}</span>
                    <span className="bf-chip">{ar ? 'شكل البطاقة بس — مش بيانات حقل' : 'Card shape only — not field data'}</span>
                  </div>
                  <p className="mt-2 text-2xl font-black text-ink">{ar ? 'غير متاح' : 'Unavailable'}</p>
                  <dl className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                    {[
                      [ar ? 'المصدر' : 'Source', '—'],
                      [ar ? 'تاريخ الرصد' : 'Observation date', '—'],
                      [ar ? 'الحالة' : 'State', ar ? 'لسه ما ربطتش حقل' : 'No field linked yet'],
                    ].map(([k, v]) => (
                      <div key={k} className="bf-panel px-3 py-2">
                        <dt className="bf-label">{k}</dt>
                        <dd className="font-bold text-ink mt-0.5">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
                <ul className="space-y-2 text-sm font-bold text-ink-2">
                  {[
                    ar ? 'الحقول الجاهزة عينات توضيحية موسومة — مش حدود رسمية ولا قياسات.' : 'Ready-made fields are labelled samples — not official boundaries or measurements.',
                    ar ? 'صورة الخريطة من Esri وتاريخ التقاطها غير معروف.' : 'Map imagery is from Esri; its capture date is unknown.',
                    ar ? 'بيانات حقلّك محفوظة على الجهاز ده حاليًا، مش متزامنة على خادم.' : 'Your field data is stored on this device for now, not synced to a server.',
                  ].map((line) => (
                    <li key={line} className="flex gap-2">
                      <InfoIcon className="w-4 h-4 mt-0.5 shrink-0 text-canal" size={16} />
                      <span>{line}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {step === 1 && (
              <div className="mt-5 space-y-4">
                <p className="text-[15px] text-muted leading-relaxed">
                  {ar
                    ? 'اختيارك بيحدد أول صفحة تفتح بعد إعداد الحقل، وتقدر تغيّره أي وقت من الإعدادات.'
                    : 'Your choice sets the first screen after field setup. You can change it anytime in settings.'}
                </p>
                <div role="radiogroup" aria-label={ar ? 'هدفك الأساسي' : 'Your main goal'} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {GOALS.map((g) => {
                    const selected = state.goal === g.id;
                    return (
                      <button
                        key={g.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => persist({ ...state, goal: g.id })}
                        className={`bf-card p-4 text-start flex gap-3 items-start ${selected ? '!border-ink' : 'opacity-90'}`}
                      >
                        <span className={`shrink-0 w-11 h-11 rounded-[10px] border-[1.5px] flex items-center justify-center ${selected ? 'bg-ink text-paper border-ink' : 'bg-paper-2 text-canal border-ink/20'}`}>
                          {g.icon}
                        </span>
                        <span>
                          <span className="block font-black text-ink text-[15px]">{ar ? g.ar[0] : g.en[0]}</span>
                          <span className="block text-xs text-muted mt-0.5 leading-relaxed">{ar ? g.ar[1] : g.en[1]}</span>
                        </span>
                        {selected && <CheckIcon className="w-5 h-5 ms-auto shrink-0 text-leaf" size={20} />}
                      </button>
                    );
                  })}
                </div>
                {!state.goal && (
                  <p className="text-xs font-bold text-wheat" role="status">
                    {ar ? 'اختر هدف عشان تكمل — أو تخطي الإعداد من فوق.' : 'Pick a goal to continue — or skip setup above.'}
                  </p>
                )}
              </div>
            )}

            {step === 2 && (
              <div className="mt-5 space-y-4">
                <p className="text-[15px] text-muted leading-relaxed">
                  {ar
                    ? 'نقطة الـGPS مش حدود أرضك، ومش هنخترع مربع حواليها. هترسم زوايا الأرض بنفسك على الخريطة (٣ نقاط على الأقل) والمساحة تتحسب من المضلع اللي رسمته.'
                    : 'A GPS point is not your boundary, and we will not invent a box around it. You draw the corners yourself (at least 3 points) and area is computed from your polygon.'}
                </p>
                <ol className="bf-card divide-y divide-ink/10">
                  {(
                    [
                      [true, ar ? 'عملت حسابك' : 'Account created'],
                      [true, ar ? 'عرفت حدود البيانات وهدفك' : 'Data limits and goal set'],
                      [hasField, hasField ? (ar ? 'حدود حقلّك مرسومة' : 'Field boundary drawn') : ar ? 'رسم حدود الحقل — الخطوة الجاية' : 'Draw the boundary — next step'],
                    ] as [boolean, string][]
                  ).map(([done, label]) => (
                    <li key={label} className="flex items-center gap-3 px-4 py-3 text-sm font-bold text-ink">
                      <span className={`w-6 h-6 rounded-full border-[1.5px] flex items-center justify-center shrink-0 ${done ? 'bg-leaf text-paper border-leaf' : 'border-ink/30 text-muted'}`}>
                        {done ? <CheckIcon className="w-3.5 h-3.5" size={14} /> : <MapPinIcon className="w-3.5 h-3.5" size={14} />}
                      </span>
                      {label}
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
            <p className="mt-4 text-[11px] text-muted leading-relaxed">
              {ar
                ? 'تقدمك محفوظ على الجهاز ده: لو خرجت ورجعت هتكمل من نفس الخطوة، والتخطي مش بيقفل الباب — الاستكمال من الإعدادات.'
                : 'Progress is saved on this device: leave and return to resume the same step. Skipping does not lock you out — resume from settings.'}
            </p>
          </>
        )}
      </div>
    </main>
  );
}
