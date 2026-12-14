'use client';

import React, { useMemo, useState } from 'react';
import type { Language, UserPriorities, FieldMemoryState } from '@/lib/types';
import {
  calculatePolygonAreaFeddan,
  isValidCoordinate,
  normalizePolygonBoundary,
  validateAreaFeddan,
  type BoundaryProvenance,
  type LatLon,
} from '@/lib/fieldPresets';

export interface WizardAnswers {
  cropCategory: string;
  primaryPriority: 'water' | 'profit' | 'soil' | 'resilience';
  previousCrop: string;
  soilType: string;
  irrigationType: string;
  subsoilIssue: string;
  areaFeddan: number;
  marketTarget: 'local' | 'export';
}

interface AgronomicWizardProps {
  lang: Language;
  onComplete: (
    answers: WizardAnswers,
    updatedPriorities: UserPriorities,
    updatedMemory: Partial<FieldMemoryState>,
  ) => void | Promise<void>;
  onCancel?: () => void;
  initialAnswers?: WizardAnswers | null;
  lat?: number;
  lon?: number;
  fieldName?: string;
  polygonBoundary?: LatLon[];
  boundaryProvenance?: BoundaryProvenance;
  /** Declared area from field setup, so the wizard does not invent its own. */
  initialAreaFeddan?: number;
}

type Priority = WizardAnswers['primaryPriority'];
type SubmitState = 'idle' | 'submitting' | 'error' | 'done';

const PRIORITY_WEIGHTS: Record<Priority, UserPriorities> = {
  profit: { profitWeight: 0.55, waterWeight: 0.2, soilHealthWeight: 0.15, climateRiskWeight: 0.1 },
  water: { profitWeight: 0.15, waterWeight: 0.55, soilHealthWeight: 0.15, climateRiskWeight: 0.15 },
  soil: { profitWeight: 0.15, waterWeight: 0.2, soilHealthWeight: 0.55, climateRiskWeight: 0.1 },
  resilience: { profitWeight: 0.15, waterWeight: 0.25, soilHealthWeight: 0.15, climateRiskWeight: 0.45 },
};

const TOTAL_STEPS = 5;

/**
 * Local setup wizard.
 *
 * Progress here is form progress only. Finishing runs three local steps —
 * validate answers, derive preference weights, and prepare user-reported
 * memory fields — and hands them to the parent. No satellite history is
 * fetched, no server ingestion is claimed, and a failure stays a failure:
 * the wizard remains open with the error instead of reporting success.
 */
export default function AgronomicWizard({
  lang,
  onComplete,
  onCancel,
  initialAnswers,
  lat,
  lon,
  fieldName,
  polygonBoundary,
  boundaryProvenance = 'unknown',
  initialAreaFeddan,
}: AgronomicWizardProps) {
  const ar = lang === 'ar';
  const [currentStep, setCurrentStep] = useState(1);

  // Nothing is pre-answered: a default the user never chose would silently
  // become "their" crop, soil, and irrigation in every later recommendation.
  const [cropCategory, setCropCategory] = useState(initialAnswers?.cropCategory ?? '');
  const [primaryPriority, setPrimaryPriority] = useState<Priority | ''>(initialAnswers?.primaryPriority ?? '');
  const [previousCrop, setPreviousCrop] = useState(initialAnswers?.previousCrop ?? '');
  const [soilType, setSoilType] = useState(initialAnswers?.soilType ?? '');
  const [irrigationType, setIrrigationType] = useState(initialAnswers?.irrigationType ?? '');
  const [subsoilIssue, setSubsoilIssue] = useState(initialAnswers?.subsoilIssue ?? '');
  const [marketTarget, setMarketTarget] = useState<'local' | 'export' | ''>(initialAnswers?.marketTarget ?? '');

  const boundary = useMemo(() => normalizePolygonBoundary(polygonBoundary), [polygonBoundary]);
  const polygonAreaFeddan = useMemo(
    () => (boundary.length >= 3 ? calculatePolygonAreaFeddan(boundary) : null),
    [boundary],
  );

  const [areaInput, setAreaInput] = useState<string>(() => {
    const initial = initialAnswers?.areaFeddan ?? initialAreaFeddan ?? polygonAreaFeddan;
    return initial && Number.isFinite(initial) && initial > 0 ? String(Number(initial.toFixed(2))) : '';
  });
  const [areaMismatchAcknowledged, setAreaMismatchAcknowledged] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const [submitState, setSubmitState] = useState<SubmitState>('idle');
  const [submitError, setSubmitError] = useState<string | null>(null);

  const coordsValid = lat !== undefined && lon !== undefined && isValidCoordinate(lat, lon);
  const parsedArea = areaInput.trim() === '' ? NaN : Number(areaInput);
  const areaValidation = validateAreaFeddan(parsedArea);
  const areaMismatchRatio =
    polygonAreaFeddan && areaValidation.valid
      ? Math.abs(areaValidation.areaFeddan - polygonAreaFeddan) / polygonAreaFeddan
      : 0;
  const hasLargeAreaMismatch = areaMismatchRatio > 0.25;

  const validateStep = (step: number): string | null => {
    switch (step) {
      case 1:
        return cropCategory
          ? null
          : ar
            ? 'اختر تصنيف المحصول المستهدف قبل المتابعة.'
            : 'Choose a target crop category before continuing.';
      case 2:
        return primaryPriority
          ? null
          : ar
            ? 'اختر هدفك الأساسي؛ هو اللي بيحدد أوزان ترتيب البدائل.'
            : 'Choose your primary objective; it sets the ranking weights.';
      case 3:
        return previousCrop
          ? null
          : ar
            ? 'اختر المحصول السابق أو الحالي، أو «لا أعرف».'
            : 'Choose the previous/current crop, or “Not sure”.';
      case 4:
        if (!irrigationType) return ar ? 'اختر طريقة الري (أو «لا أعرف»).' : 'Choose the irrigation method (or “Not sure”).';
        if (!soilType) return ar ? 'اختر نوع التربة حسب معرفتك (أو «لا أعرف»).' : 'Choose the soil type as you know it (or “Not sure”).';
        if (!subsoilIssue) return ar ? 'حدد إن كان فيه مشكلة معروفة تحت التربة، أو «لا أعرف».' : 'Say whether a subsoil issue is known, or “Not sure”.';
        return null;
      case 5:
        if (!coordsValid) {
          return ar
            ? 'إحداثيات الحقل غير صالحة أو غير موجودة. ارجع لإعداد الحقل وصحح النقطة الأول.'
            : 'Field coordinates are missing or invalid. Go back to field setup and fix the point first.';
        }
        if (!areaValidation.valid) {
          return ar
            ? 'اكتب مساحة صحيحة بالفدان (أكبر من صفر).'
            : 'Enter a valid area in feddan (greater than zero).';
        }
        if (!marketTarget) return ar ? 'اختر وجهة التسويق المفضلة.' : 'Choose the preferred market destination.';
        if (hasLargeAreaMismatch && !areaMismatchAcknowledged) {
          return ar
            ? 'المساحة المكتوبة مختلفة جدًا عن مساحة المضلع المرسوم. استخدم مساحة المضلع أو أكّد إن المساحة المكتوبة مقصودة.'
            : 'The entered area differs greatly from the drawn polygon area. Use the polygon area or confirm the entered area is intended.';
        }
        return null;
      default:
        return null;
    }
  };

  const goNext = () => {
    const problem = validateStep(currentStep);
    if (problem) {
      setStepError(problem);
      return;
    }
    setStepError(null);
    setCurrentStep(Math.min(TOTAL_STEPS, currentStep + 1));
  };

  const handleFinish = async () => {
    for (let step = 1; step <= TOTAL_STEPS; step += 1) {
      const problem = validateStep(step);
      if (problem) {
        setCurrentStep(step);
        setStepError(problem);
        return;
      }
    }
    // validateStep(5) guarantees these; narrow for TypeScript.
    if (!primaryPriority || !marketTarget || !areaValidation.valid) return;

    const answers: WizardAnswers = {
      cropCategory,
      primaryPriority,
      previousCrop,
      soilType,
      irrigationType,
      subsoilIssue,
      areaFeddan: areaValidation.areaFeddan,
      marketTarget,
    };

    // Only what the user actually reported enters memory. No carryover
    // fraction, soil-error index, hardpan diagnosis, or salinity level is
    // derived from a dropdown and presented as a field measurement.
    const memoryUpdates: Partial<FieldMemoryState> = {};
    if (previousCrop && previousCrop !== 'unknown') memoryUpdates.previousCropId = previousCrop;
    if (subsoilIssue === 'hardpan') memoryUpdates.hardpanDetected = true;
    if (subsoilIssue === 'none') {
      memoryUpdates.hardpanDetected = false;
      memoryUpdates.salinityRiskLevel = 'normal';
    }
    if (subsoilIssue === 'salinity') memoryUpdates.salinityRiskLevel = 'moderate';

    setSubmitState('submitting');
    setSubmitError(null);
    setStepError(null);
    try {
      await onComplete(answers, PRIORITY_WEIGHTS[primaryPriority], memoryUpdates);
      setSubmitState('done');
    } catch (err) {
      // Failure is shown as failure. Answers stay editable; nothing is
      // marked complete and no success state is faked.
      setSubmitState('error');
      setSubmitError(
        ar
          ? `فشل حفظ إعداد الحقل محليًا${err instanceof Error && err.message ? `: ${err.message}` : ''}. إجاباتك لسه موجودة — راجعها وحاول تاني.`
          : `Saving the local field setup failed${err instanceof Error && err.message ? `: ${err.message}` : ''}. Your answers are still here — review and retry.`,
      );
    }
  };

  const boundaryLabel =
    boundary.length < 3
      ? ar
        ? 'لا توجد حدود مرسومة بعد — ارسمها من الخريطة'
        : 'No boundary drawn yet — draw it on the map'
      : boundaryProvenance === 'user_drawn'
        ? ar
          ? `حدود رسمها المستخدم (${boundary.length} نقاط)`
          : `User-drawn boundary (${boundary.length} points)`
        : boundaryProvenance === 'illustrative_sample'
          ? ar
            ? `مضلع عينة توضيحية — ليس رسميًا (${boundary.length} نقاط)`
            : `Illustrative sample polygon — not official (${boundary.length} points)`
          : ar
            ? `مضلع بمصدر غير مؤكد (${boundary.length} نقاط)`
            : `Polygon of unverified origin (${boundary.length} points)`;

  const optionClass = (selected: boolean) =>
    `flex min-h-[64px] w-full items-center justify-between gap-3 rounded-[22px] px-5 py-4 text-start transition active:scale-[0.98] ${
      selected
        ? 'bg-[#384536] text-[#F8F5EE] shadow-[0_10px_28px_rgba(56,69,54,0.22)]'
        : 'border border-[#384536]/10 bg-white/80 text-[#243023] shadow-[0_4px_18px_rgba(56,69,54,0.05)] backdrop-blur hover:bg-[#EFDFC8]/40'
    }`;

  return (
    <div className="space-y-6 py-2 text-[#243023]">
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span dir="ltr" className="flex h-9 min-w-11 items-center justify-center rounded-full bg-[#EFDFC8] px-3 text-xs font-bold text-[#384536] [unicode-bidi:isolate]">
              {currentStep}/{TOTAL_STEPS}
            </span>
            <h3 className="text-base font-bold text-[#243023] sm:text-lg">
              {ar ? 'إعداد الحقل لتخطيط الدورة' : 'Field setup for rotation planning'}
            </h3>
          </div>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              aria-label={ar ? 'إلغاء الإعداد' : 'Cancel setup'}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-full bg-white/80 text-sm font-bold text-[#576855] shadow-[0_4px_14px_rgba(56,69,54,0.06)] transition active:scale-95"
            >
              ✕
            </button>
          )}
        </div>

        <div
          className="h-2 w-full overflow-hidden rounded-full bg-[#EFDFC8]/70"
          role="progressbar"
          aria-valuemin={1}
          aria-valuemax={TOTAL_STEPS}
          aria-valuenow={currentStep}
          aria-label={ar ? 'تقدم تعبئة نموذج الإعداد' : 'Setup form progress'}
        >
          <div
            style={{ width: `${(currentStep / TOTAL_STEPS) * 100}%` }}
            className="h-full rounded-full bg-[#384536] transition-all duration-300"
          />
        </div>
        <p className="text-[11px] font-semibold text-[#576855]">
          {ar
            ? 'ده تقدم تعبئة النموذج المحلي بس — مفيش سحب بيانات أقمار أو تاريخ حقل بيحصل هنا.'
            : 'This is local form progress only — no satellite history is fetched here.'}
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-[#243023]">
          <span className="font-bold">
             {fieldName || (ar ? 'حقل بدون اسم' : 'Unnamed field')}{' '}
            <span dir="ltr" className="font-semibold text-[#576855] tabular-nums [unicode-bidi:isolate]">
              {coordsValid ? `(${lat!.toFixed(4)}, ${lon!.toFixed(4)})` : ar ? '(إحداثيات غير صالحة)' : '(invalid coordinates)'}
            </span>
          </span>
          <span className="font-semibold text-[#576855]">
            {boundaryLabel}
            {polygonAreaFeddan !== null && (
              <>
                {' · '}
                {ar ? 'مساحة المضلع' : 'Polygon area'}{' '}<span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{polygonAreaFeddan.toFixed(2)}</span>{' '}{ar ? 'فدان' : 'feddan'}
              </>
            )}
          </span>
        </div>
      </div>

      {currentStep === 1 && (
        <section className="space-y-4">
          <div>
            <h4 className="text-base font-bold text-[#243023] sm:text-lg">
              {ar ? 'ما تصنيف المحصول الذي تستهدفه؟' : 'Which crop category are you targeting?'}
            </h4>
            <p className="mt-1 text-xs leading-relaxed text-[#576855]">
              {ar
                ? 'الاختيار بيضيّق قائمة البدائل اللي المخطط بيرتبها. مش ضمان ملاءمة لأرضك.'
                : 'This narrows the options the planner ranks. It is not a guarantee of suitability for your land.'}
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[
              { id: 'all', ar: 'كل التصنيفات', en: 'All categories', tagAr: 'قائمة أوسع للترتيب', tagEn: 'Widest ranking list' },
              { id: 'cereals', ar: 'حبوب', en: 'Cereals', tagAr: 'قمح، ذرة، شعير، أرز', tagEn: 'Wheat, maize, barley, rice' },
              { id: 'vegetables', ar: 'خضروات', en: 'Vegetables', tagAr: 'بطاطس، طماطم، بصل', tagEn: 'Potato, tomato, onion' },
              { id: 'fruits', ar: 'فاكهة وبساتين', en: 'Fruits & orchards', tagAr: 'موالح، نخيل، زيتون', tagEn: 'Citrus, dates, olive' },
              { id: 'legumes', ar: 'بقوليات', en: 'Legumes', tagAr: 'فول، حمص، صويا', tagEn: 'Faba bean, chickpea, soybean' },
              { id: 'forages', ar: 'أعلاف', en: 'Forages', tagAr: 'برسيم، حجازي', tagEn: 'Berseem, alfalfa' },
              { id: 'sugar_crops', ar: 'محاصيل سكرية', en: 'Sugar crops', tagAr: 'بنجر، قصب', tagEn: 'Beet, cane' },
              { id: 'oil_fiber', ar: 'زيتية وألياف', en: 'Oil & fiber', tagAr: 'قطن، عباد شمس، سمسم', tagEn: 'Cotton, sunflower, sesame' },
              { id: 'medicinal_aromatic', ar: 'طبية وعطرية', en: 'Medicinal & aromatic', tagAr: 'كمون، شمر، كركديه', tagEn: 'Cumin, fennel, hibiscus' },
            ].map((cat) => (
              <button key={cat.id} type="button" aria-pressed={cropCategory === cat.id} onClick={() => setCropCategory(cat.id)} className={optionClass(cropCategory === cat.id)}>
                <span className="flex items-center gap-3">
                  <span>
                    <span className="block text-sm font-bold">{ar ? cat.ar : cat.en}</span>
                    <span className={`mt-0.5 block text-[11px] ${cropCategory === cat.id ? 'text-[#EFDFC8]' : 'text-[#576855]'}`}>
                      {ar ? cat.tagAr : cat.tagEn}
                    </span>
                  </span>
                </span>
                {cropCategory === cat.id && <span aria-hidden className="font-bold">✓</span>}
              </button>
            ))}
          </div>
        </section>
      )}

      {currentStep === 2 && (
        <section className="space-y-4">
          <div>
            <h4 className="text-base font-bold text-[#243023] sm:text-lg">
              {ar ? 'ما هدفك الأساسي من الدورة؟' : 'What is your primary objective?'}
            </h4>
            <p className="mt-1 text-xs leading-relaxed text-[#576855]">
              {ar
                ? 'الهدف بيتحول لأوزان ترتيب معلنة تحت كل اختيار. الأوزان تفضيل منك، مش قياس من الأرض.'
                : 'Your objective becomes the ranking weights shown under each option. Weights are your preference, not a field measurement.'}
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {(
              [
                { id: 'profit', ar: 'أعلى عائد مالي', en: 'Highest financial return', descAr: 'وزن الربح 55% في الترتيب', descEn: 'Profit weight 55% in ranking' },
                { id: 'water', ar: 'ترشيد مياه الري', en: 'Water conservation', descAr: 'وزن المياه 55% في الترتيب', descEn: 'Water weight 55% in ranking' },
                { id: 'soil', ar: 'تحسين التربة', en: 'Soil improvement', descAr: 'وزن صحة التربة 55% في الترتيب', descEn: 'Soil-health weight 55% in ranking' },
                { id: 'resilience', ar: 'الصمود للملوحة والحرارة', en: 'Salinity & heat resilience', descAr: 'وزن مخاطر المناخ 45% في الترتيب', descEn: 'Climate-risk weight 45% in ranking' },
              ] as const
            ).map((p) => (
              <button key={p.id} type="button" aria-pressed={primaryPriority === p.id} onClick={() => setPrimaryPriority(p.id)} className={optionClass(primaryPriority === p.id)}>
                <span className="flex items-center gap-3.5">
                  <span>
                    <span className="block text-sm font-bold">{ar ? p.ar : p.en}</span>
                    <span className={`mt-0.5 block text-xs [unicode-bidi:isolate] ${primaryPriority === p.id ? 'text-[#EFDFC8]' : 'text-[#576855]'}`}>
                      {ar ? p.descAr : p.descEn}
                    </span>
                  </span>
                </span>
                {primaryPriority === p.id && <span aria-hidden className="font-bold">✓</span>}
              </button>
            ))}
          </div>
        </section>
      )}

      {currentStep === 3 && (
        <section className="space-y-4">
          <div>
            <h4 className="text-base font-bold text-[#243023] sm:text-lg">
              {ar ? 'ما المحصول السابق أو المزروع حاليًا؟' : 'What is the previous or current crop?'}
            </h4>
            <p className="mt-1 text-xs leading-relaxed text-[#576855]">
              {ar
                ? 'معلومة بتقولها بنفسك وبتساعد المخطط يتجنب تكرار نفس العائلة النباتية مباشرة.'
                : 'Information you report yourself; it helps the planner avoid repeating the same plant family back-to-back.'}
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {[
              { id: 'berseem', ar: 'برسيم', en: 'Berseem / alfalfa' },
              { id: 'maize', ar: 'ذرة شامية', en: 'Maize' },
              { id: 'wheat', ar: 'قمح', en: 'Wheat' },
              { id: 'cotton', ar: 'قطن', en: 'Cotton' },
              { id: 'tomato', ar: 'طماطم / خضروات', en: 'Tomato / vegetables' },
              { id: 'fallow', ar: 'بور / راحة', en: 'Fallow / rest' },
              { id: 'other', ar: 'محصول آخر', en: 'Other crop' },
              { id: 'unknown', ar: 'لا أعرف', en: 'Not sure' },
            ].map((c) => (
              <button key={c.id} type="button" aria-pressed={previousCrop === c.id} onClick={() => setPreviousCrop(c.id)} className={optionClass(previousCrop === c.id)}>
                <span className="flex items-center gap-3.5">
                  <span className="text-sm font-bold">{ar ? c.ar : c.en}</span>
                </span>
                {previousCrop === c.id && <span aria-hidden className="font-bold">✓</span>}
              </button>
            ))}
          </div>
        </section>
      )}

      {currentStep === 4 && (
        <section className="space-y-5">
          <div>
            <h4 className="text-base font-bold text-[#243023] sm:text-lg">
              {ar ? 'الري والتربة حسب معرفتك بالحقل' : 'Irrigation and soil, as you know the field'}
            </h4>
            <p className="mt-1 text-xs leading-relaxed text-[#576855]">
              {ar
                ? 'دي مدخلات بتعلنها بنفسك، مش مسح تربة ولا تشخيص. «لا أعرف» اختيار صالح ومش هيتحول لتشخيص مخترع.'
                : 'These are inputs you declare, not a soil survey or diagnosis. “Not sure” is valid and will not become an invented diagnosis.'}
            </p>
          </div>

          {(
            [
              {
                label: ar ? 'طريقة الري *' : 'Irrigation method *',
                value: irrigationType,
                set: setIrrigationType,
                options: [
                  { id: 'drip', ar: ' تنقيط', en: ' Drip' },
                  { id: 'pivot', ar: ' محوري', en: ' Pivot' },
                  { id: 'sprinkler', ar: ' رش ثابت', en: ' Sprinkler' },
                  { id: 'flood', ar: ' غمر', en: ' Flood' },
                  { id: 'other', ar: 'طريقة أخرى', en: 'Other' },
                  { id: 'unknown', ar: 'لا أعرف', en: 'Not sure' },
                ],
              },
              {
                label: ar ? 'نوع التربة *' : 'Soil type *',
                value: soilType,
                set: setSoilType,
                options: [
                  { id: 'clay_loam', ar: 'طميية', en: 'Loam' },
                  { id: 'sandy', ar: 'رملية', en: 'Sandy' },
                  { id: 'heavy_clay', ar: 'طينية ثقيلة', en: 'Heavy clay' },
                  { id: 'calcareous', ar: 'كلسية', en: 'Calcareous' },
                  { id: 'unknown', ar: 'لا أعرف', en: 'Not sure' },
                ],
              },
              {
                label: ar ? 'مشكلة معروفة تحت التربة *' : 'Known subsoil issue *',
                value: subsoilIssue,
                set: setSubsoilIssue,
                options: [
                  { id: 'none', ar: 'لا توجد مشكلة معروفة', en: 'None known' },
                  { id: 'hardpan', ar: 'طبقة صماء معروفة', en: 'Known hardpan' },
                  { id: 'salinity', ar: 'ملوحة معروفة', en: 'Known salinity' },
                  { id: 'unknown', ar: 'لا أعرف', en: 'Not sure' },
                ],
              },
            ] as const
          ).map((group) => (
            <div key={group.label}>
              <span className="mb-2 block text-xs font-bold text-[#576855]">{group.label}</span>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {group.options.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={group.value === option.id}
                    onClick={() => group.set(option.id)}
                    className={`min-h-[56px] rounded-[20px] px-4 py-3.5 text-center text-sm font-bold transition active:scale-95 ${
                      group.value === option.id
                        ? 'bg-[#384536] text-[#F8F5EE] shadow-[0_10px_28px_rgba(56,69,54,0.22)]'
                        : 'border border-[#384536]/10 bg-white/80 text-[#243023] shadow-[0_4px_18px_rgba(56,69,54,0.05)] backdrop-blur hover:bg-[#EFDFC8]/40'
                    }`}
                  >
                    {ar ? option.ar : option.en}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}

      {currentStep === 5 && (
        <section className="space-y-5">
          <h4 className="text-base font-bold text-[#243023] sm:text-lg">
            {ar ? 'المساحة والتسويق والمراجعة' : 'Area, market, and review'}
          </h4>

          <div className="rounded-[24px] border border-[#384536]/10 bg-white/80 p-5 shadow-[0_8px_30px_rgba(56,69,54,0.06)] backdrop-blur">
            <label htmlFor="wizard-area" className="mb-1.5 block text-xs font-bold text-[#576855]">
              {ar ? 'مساحة الحقل (فدان) *' : 'Field area (feddan) *'}
            </label>
            <input
              id="wizard-area"
              type="number"
              inputMode="decimal"
              step="any"
              min="0.01"
              value={areaInput}
              onChange={(e) => {
                setAreaInput(e.target.value);
                setAreaMismatchAcknowledged(false);
              }}
              placeholder={ar ? 'مثال: 12.5' : 'e.g. 12.5'}
              dir="ltr"
              className="min-h-[56px] w-full rounded-[16px] border border-[#384536]/15 bg-[#F8F5EE] px-4 py-3 text-start text-base tabular-nums text-[#243023] [unicode-bidi:isolate] focus:outline-none focus:ring-2 focus:ring-[#2F6E3E]"
            />
            {polygonAreaFeddan !== null ? (
              <div className="mt-2 space-y-2">
                <p className="text-xs leading-relaxed text-[#576855]">
                  {ar
                    ? `مساحة المضلع المعروض ${polygonAreaFeddan.toFixed(2)} فدان. لو المساحة المكتوبة مختلفة، الأرقام اللي بعد كده هتستخدم المكتوبة — فاختار بوعي.`
                    : `Displayed polygon area is ${polygonAreaFeddan.toFixed(2)} feddan. If the entered area differs, later numbers use the entered one — choose deliberately.`}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setAreaInput(String(Number(polygonAreaFeddan.toFixed(2))));
                    setAreaMismatchAcknowledged(false);
                  }}
                  className="min-h-11 rounded-full bg-[#EFDFC8]/70 px-4 text-xs font-bold text-[#384536] transition active:scale-95"
                >
                  {ar ? 'استخدم مساحة المضلع' : 'Use polygon area'}
                </button>
                {hasLargeAreaMismatch && (
                  <label className="flex min-h-11 cursor-pointer items-start gap-2 rounded-[16px] bg-[#EFDFC8]/50 px-4 py-3 text-xs font-bold leading-relaxed text-[#8A5A10] [unicode-bidi:isolate]">
                    <input
                      type="checkbox"
                      checked={areaMismatchAcknowledged}
                      onChange={(e) => setAreaMismatchAcknowledged(e.target.checked)}
                      className="mt-0.5 h-5 w-5 shrink-0 accent-[#2F6E3E]"
                    />
                    <span>
                      {ar
                        ? `أؤكد إن المساحة المكتوبة (${areaValidation.valid ? areaValidation.areaFeddan : '—'} فدان) مقصودة رغم اختلافها عن المضلع (${polygonAreaFeddan.toFixed(2)} فدان).`
                        : `I confirm the entered area (${areaValidation.valid ? areaValidation.areaFeddan : '—'} feddan) is intended despite differing from the polygon (${polygonAreaFeddan.toFixed(2)} feddan).`}
                    </span>
                  </label>
                )}
              </div>
            ) : (
              <p className="mt-2 text-xs leading-relaxed text-[#576855]">
                {ar
                  ? 'مفيش مضلع حدود لسه، فدي مساحة معلنة منك. ارسم الحدود على الخريطة عشان تقارنها بمساحة محسوبة.'
                  : 'No boundary polygon yet, so this is your declared area. Draw the boundary on the map to compare it with a computed area.'}
              </p>
            )}
          </div>

          <div>
            <span className="mb-2 block text-xs font-bold text-[#576855]">
              {ar ? 'وجهة التسويق المفضلة *' : 'Preferred market destination *'}
            </span>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  { id: 'local', ar: 'سوق محلي', en: 'Local market' },
                  { id: 'export', ar: 'تصدير', en: 'Export' },
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={marketTarget === option.id}
                  onClick={() => setMarketTarget(option.id)}
                  className={`min-h-[64px] rounded-[22px] px-5 py-4 text-center transition active:scale-95 ${
                    marketTarget === option.id
                      ? 'bg-[#384536] font-bold text-[#F8F5EE] shadow-[0_10px_28px_rgba(56,69,54,0.22)]'
                      : 'border border-[#384536]/10 bg-white/80 text-[#243023] shadow-[0_4px_18px_rgba(56,69,54,0.05)] backdrop-blur hover:bg-[#EFDFC8]/40'
                  }`}
                >
                  <span className="text-sm font-bold">{ar ? option.ar : option.en}</span>
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] text-[#576855]">
              {ar ? 'تفضيل بيتسجل مع الإعداد، مش عقد بيع ولا سعر مضمون.' : 'A recorded preference, not a sales contract or guaranteed price.'}
            </p>
          </div>

          <div className="rounded-[24px] bg-[#EFDFC8]/40 p-5">
            <h5 className="text-sm font-bold text-[#243023]">
              {ar ? 'إيه اللي هيحصل عند الحفظ؟ (محلي فقط)' : 'What happens on save? (local only)'}
            </h5>
            <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-[#576855]">
              <li>✓ {ar ? 'التحقق من إجاباتك وإحداثيات الحقل والمساحة.' : 'Validate your answers, field coordinates, and area.'}</li>
              <li>✓ {ar ? 'تحويل هدفك لأوزان ترتيب معلنة.' : 'Convert your objective into declared ranking weights.'}</li>
              <li>✓ {ar ? 'تسجيل المحصول السابق ومشكلة التربة اللي أعلنتها بنفسك فقط.' : 'Record only the previous crop and subsoil issue you reported.'}</li>
              <li>✕ {ar ? 'مش هيتم سحب تاريخ أقمار ولا بناء ذاكرة حقل من بيانات غير موجودة.' : 'No satellite history is fetched and no field memory is built from data that does not exist.'}</li>
            </ul>
          </div>
        </section>
      )}

      {stepError && (
        <p role="alert" className="rounded-[18px] bg-[#A8382B]/10 px-4 py-3 text-sm font-bold leading-relaxed text-[#A8382B]">
          {stepError}
        </p>
      )}
      {submitState === 'error' && submitError && (
        <p role="alert" className="rounded-[18px] bg-[#A8382B]/10 px-4 py-3 text-sm font-bold leading-relaxed text-[#A8382B]">
          {submitError}
        </p>
      )}
      {submitState === 'done' && (
        <p role="status" className="rounded-[18px] bg-[#2F6E3E]/10 px-4 py-3 text-sm font-bold leading-relaxed text-[#2F6E3E]">
          {ar ? 'تم حفظ إعداد الحقل محليًا.' : 'Field setup saved locally.'}
        </p>
      )}

      <div className="sticky bottom-0 flex items-center justify-between gap-3 border-t border-[#384536]/10 bg-[#F8F5EE]/90 py-3 backdrop-blur">
        {currentStep > 1 ? (
          <button
            type="button"
            onClick={() => {
              setStepError(null);
              setCurrentStep(currentStep - 1);
            }}
            className="min-h-[52px] rounded-[16px] bg-white/80 px-6 text-sm font-bold text-[#384536] shadow-[0_4px_18px_rgba(56,69,54,0.06)] transition active:scale-95"
          >
            {ar ? 'السابق' : 'Back'}
          </button>
        ) : (
          <span />
        )}

        {currentStep < TOTAL_STEPS ? (
          <button
            type="button"
            onClick={goNext}
            className="min-h-[52px] rounded-[16px] bg-[#384536] px-8 text-sm font-bold text-[#F8F5EE] shadow-[0_10px_28px_rgba(56,69,54,0.22)] transition hover:bg-[#253024] active:scale-95"
          >
            {ar ? 'التالي ' : 'Next '}
          </button>
        ) : (
          <button
            type="button"
            onClick={handleFinish}
            disabled={submitState === 'submitting' || submitState === 'done'}
            className="min-h-[52px] rounded-[16px] bg-[#384536] px-8 text-sm font-bold text-[#F8F5EE] shadow-[0_10px_28px_rgba(56,69,54,0.22)] transition hover:bg-[#253024] active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitState === 'submitting'
              ? ar
                ? 'جارٍ الحفظ محليًا…'
                : 'Saving locally…'
              : submitState === 'error'
                ? ar
                  ? 'حاول الحفظ تاني'
                  : 'Retry save'
                : ar
                  ? 'حفظ إعداد الحقل محليًا '
                  : 'Save field setup locally '}
          </button>
        )}
      </div>
    </div>
  );
}
