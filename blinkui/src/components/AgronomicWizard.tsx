'use client';

import React, { useMemo, useState } from 'react';
import type { Language, UserPriorities, FieldMemoryState } from '@/lib/types';
import { CheckIcon, CompassIcon, DropletsIcon, LayersIcon, LeafIcon, MapPinIcon, RefreshIcon, XIcon } from '@/components/Icons';
import {
  calculatePolygonAreaFeddan,
  isValidCoordinate,
  normalizePolygonBoundary,
  validateAreaFeddan,
  type BoundaryProvenance,
  type LatLon,
} from '@/lib/fieldPresets';
import {
  areaInputValue,
  areaUnitLabel,
  convertAreaToFeddan,
  formatAreaValue,
} from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';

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

// Profit weight is always 0: catalog prices are unverified estimates (no
// source, no date), so profit is unavailable and never enters the rotation
// ranking. The 'profit' goal keeps its id for saved answers but ranks on
// its former non-financial shares, renormalised — and says so in the UI.
const PRIORITY_WEIGHTS: Record<Priority, UserPriorities> = {
  profit: { profitWeight: 0, waterWeight: 0.2 / 0.45, soilHealthWeight: 0.15 / 0.45, climateRiskWeight: 0.1 / 0.45 },
  water: { profitWeight: 0, waterWeight: 0.55 / 0.85, soilHealthWeight: 0.15 / 0.85, climateRiskWeight: 0.15 / 0.85 },
  soil: { profitWeight: 0, waterWeight: 0.2 / 0.85, soilHealthWeight: 0.55 / 0.85, climateRiskWeight: 0.1 / 0.85 },
  resilience: { profitWeight: 0, waterWeight: 0.25 / 0.85, soilHealthWeight: 0.15 / 0.85, climateRiskWeight: 0.45 / 0.85 },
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
  const areaUnit = useAreaUnit();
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

  const initialAreaFeddanValue =
    initialAnswers?.areaFeddan ?? initialAreaFeddan ?? polygonAreaFeddan;
  const [areaInput, setAreaInput] = useState<string>('');
  const areaTouchedRef = React.useRef(false);
  // Seed in the display unit (hook reads the device copy on mount, so
  // the unit can change right after first render); re-seed while the
  // user has not typed. An untouched seed submits the exact original
  // feddan, no round-trip drift.
  React.useEffect(() => {
    if (!areaTouchedRef.current) {
      setAreaInput(areaInputValue(initialAreaFeddanValue, areaUnit));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areaUnit]);
  const areaSeed = areaInputValue(initialAreaFeddanValue, areaUnit);
  const [areaMismatchAcknowledged, setAreaMismatchAcknowledged] = useState(false);
  const [stepError, setStepError] = useState<string | null>(null);
  const [submitState, setSubmitState] = useState<SubmitState>('idle');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [draftRestored, setDraftRestored] = useState(false);
  const draftKey = `blinkfarms_wizard_draft:${fieldName || 'field'}:${lat ?? ''},${lon ?? ''}`;
  const draftLoadedRef = React.useRef(false);
  React.useEffect(() => {
    if (draftLoadedRef.current) return;
    draftLoadedRef.current = true;
    if (initialAnswers) return; // saved answers win over a stale draft
    try {
      const raw = localStorage.getItem(draftKey);
      if (!raw) return;
      const d = JSON.parse(raw) as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === 'string' ? v : '');
      if (str(d.cropCategory)) setCropCategory(str(d.cropCategory));
      if (str(d.primaryPriority)) setPrimaryPriority(str(d.primaryPriority) as Priority);
      if (str(d.previousCrop)) setPreviousCrop(str(d.previousCrop));
      if (str(d.soilType)) setSoilType(str(d.soilType));
      if (str(d.irrigationType)) setIrrigationType(str(d.irrigationType));
      if (str(d.subsoilIssue)) setSubsoilIssue(str(d.subsoilIssue));
      if (str(d.marketTarget)) setMarketTarget(str(d.marketTarget) as 'local' | 'export');
      const step = typeof d.step === 'number' ? Math.min(TOTAL_STEPS, Math.max(1, d.step)) : 1;
      if (step > 1) setCurrentStep(step);
      setDraftRestored(true);
    } catch { /* corrupt draft: start clean */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  React.useEffect(() => {
    if (!draftLoadedRef.current || submitState === 'done') return;
    const hasAny = cropCategory || primaryPriority || previousCrop || soilType ||
      irrigationType || subsoilIssue || marketTarget;
    try {
      if (!hasAny && currentStep === 1) localStorage.removeItem(draftKey);
      else {
        localStorage.setItem(draftKey, JSON.stringify({
          cropCategory, primaryPriority, previousCrop, soilType,
          irrigationType, subsoilIssue, marketTarget, step: currentStep,
        }));
      }
    } catch { /* storage unavailable */ }
  }, [cropCategory, primaryPriority, previousCrop, soilType, irrigationType,
      subsoilIssue, marketTarget, currentStep, draftKey, submitState]);

  const coordsValid = lat !== undefined && lon !== undefined && isValidCoordinate(lat, lon);
  const parsedAreaInput = areaInput.trim() === '' ? NaN : Number(areaInput);
  const parsedArea =
    areaInput === areaSeed && initialAreaFeddanValue
      ? initialAreaFeddanValue
      : (convertAreaToFeddan(parsedAreaInput, areaUnit) ?? NaN);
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
            ? 'اختر المحصول.'
            : 'Pick a crop.';
      case 2:
        return primaryPriority
          ? null
          : ar
            ? 'اختر هدفك.'
            : 'Pick a goal.';
      case 3:
        return previousCrop
          ? null
          : ar
            ? 'اختر المحصول السابق.'
            : 'Pick previous crop.';
      case 4:
        if (!irrigationType) return ar ? 'طريقة الري؟' : 'Irrigation?';
        if (!soilType) return ar ? 'نوع التربة؟' : 'Soil?';
        if (!subsoilIssue) return ar ? 'مشكلة تحت التربة؟' : 'Subsoil issue?';
        return null;
      case 5:
        if (!coordsValid) {
          return ar
            ? 'إحداثيات غير صالحة.'
            : 'Invalid coordinates.';
        }
        if (!areaValidation.valid) {
          return ar
            ? 'مساحة غير صالحة.'
            : 'Invalid area.';
        }
        if (!marketTarget) return ar ? 'وجهة التسويق؟' : 'Market?';
        if (hasLargeAreaMismatch && !areaMismatchAcknowledged) {
          return ar
            ? 'المساحة مختلفة عن المضلع — أكّدها.'
            : 'Area differs from polygon — confirm it.';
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
      try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
      setSubmitState('done');
    } catch (err) {
      // Failure is shown as failure. Answers stay editable; nothing is
      // marked complete and no success state is faked.
      setSubmitState('error');
      setSubmitError(
        ar
          ? `فشل الحفظ${err instanceof Error && err.message ? `: ${err.message}` : ''}`
          : `Save failed${err instanceof Error && err.message ? `: ${err.message}` : ''}`,
      );
    }
  };

  const boundaryLabel =
    boundary.length < 3
      ? ar
        ? 'لا حدود بعد'
        : 'No boundary yet'
      : boundaryProvenance === 'user_drawn'
        ? ar
          ? 'حدودك'
          : 'Your boundary'
        : boundaryProvenance === 'illustrative_sample'
          ? ar
            ? 'عينة توضيحية'
            : 'Illustrative sample'
          : ar
            ? 'مصدر غير مؤكد'
            : 'Unverified origin';

  const optionClass = (selected: boolean) =>
    `flex min-h-[52px] w-full items-center justify-between gap-2 rounded-full px-4 py-2.5 text-start transition active:scale-[0.98] ${
      selected
        ? 'bg-[#384536] text-[#F8F5EE]'
        : 'bg-[#EFDFC8]/45 text-[#243023] hover:bg-[#EFDFC8]/80'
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
              {ar ? 'إعداد الحقل' : 'Field setup'}
            </h3>
          </div>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              aria-label={ar ? 'إلغاء الإعداد' : 'Cancel setup'}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-full bg-white/80 text-sm font-bold text-[#576855] shadow-[0_4px_14px_rgba(56,69,54,0.06)] transition active:scale-95"
            >
              <XIcon className="w-5 h-5" size={20} />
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

        <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[11px] font-bold" aria-label={ar ? 'خطوات الإعداد' : 'Setup steps'}>
          {(ar
            ? ['المحصول', 'الهدف', 'السابق', 'الري والتربة', 'المساحة']
            : ['Crop', 'Goal', 'Previous', 'Water & soil', 'Area']
          ).map((label, i) => (
            <li
              key={label}
              aria-current={currentStep === i + 1 ? 'step' : undefined}
              className={currentStep === i + 1
                ? 'rounded-full bg-[#384536] px-2.5 py-1 text-[#FAF7F2]'
                : currentStep > i + 1
                  ? 'rounded-full bg-[#2F6E3E]/15 px-2.5 py-1 text-[#2F6E3E]'
                  : 'rounded-full bg-[#EFDFC8]/60 px-2.5 py-1 text-[#576855]'}
            >
              {label}
            </li>
          ))}
        </ol>
        {draftRestored && (
          <p role="status" className="px-1 text-[11px] font-bold text-[#2F6E3E]">
            {ar
              ? 'رجعنا لإجاباتك المحفوظة على الجهاز — كمّل من حيث وقفت.'
              : 'Your saved answers on this device are back — continue where you left off.'}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[11px] text-[#576855]">
          <span className="font-black text-[#243023] min-w-0 max-w-full truncate">
            <bdi>{fieldName || (ar ? 'حقل' : 'Field')}</bdi>
          </span>
          <span className="inline-flex items-center gap-1 font-semibold">
            <MapPinIcon className="w-3.5 h-3.5 shrink-0" size={14} />
            {coordsValid ? (
              <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                {lat!.toFixed(4)}, {lon!.toFixed(4)}
              </span>
            ) : ar ? (
              'إحداثيات غير متاحة'
            ) : (
              'Coordinates unavailable'
            )}
          </span>
          <span className="font-semibold">{boundaryLabel}</span>
          {polygonAreaFeddan !== null && (
            <span className="inline-flex items-center gap-1 font-semibold">
              <LayersIcon className="w-3.5 h-3.5 shrink-0" size={14} />
              <span className="inline-flex items-baseline gap-1">
                <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{formatAreaValue(polygonAreaFeddan, areaUnit)}</span>
                <span>{areaUnitLabel(areaUnit, ar)}</span>
              </span>
            </span>
          )}
        </div>
      </div>

      {currentStep === 1 && (
        <section className="space-y-4">
          <div>
            <h4 className="flex items-center gap-2 text-lg font-black text-[#243023]">
              <LeafIcon className="w-6 h-6 text-[#384536]" size={24} />{ar ? 'محصولك الجاي؟' : 'Next crop?'}
            </h4>
          </div>
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-3">
            {[
              { id: 'all', ar: 'الكل', en: 'All' },
              { id: 'cereals', ar: 'حبوب', en: 'Cereals' },
              { id: 'vegetables', ar: 'خضروات', en: 'Vegetables' },
              { id: 'fruits', ar: 'فاكهة وبساتين', en: 'Fruits & orchards' },
              { id: 'legumes', ar: 'بقوليات', en: 'Legumes' },
              { id: 'forages', ar: 'أعلاف', en: 'Forages' },
              { id: 'sugar_crops', ar: 'محاصيل سكرية', en: 'Sugar crops' },
              { id: 'oil_fiber', ar: 'زيتية وألياف', en: 'Oil & fiber' },
              { id: 'medicinal_aromatic', ar: 'طبية وعطرية', en: 'Medicinal & aromatic' },
            ].map((cat) => (
              <button key={cat.id} type="button" aria-pressed={cropCategory === cat.id} onClick={() => setCropCategory(cat.id)} className={optionClass(cropCategory === cat.id)}>
                <span className="text-sm font-bold leading-tight">{ar ? cat.ar : cat.en}</span>
                {cropCategory === cat.id && <CheckIcon className="w-4 h-4 shrink-0" size={16} />}
              </button>
            ))}
          </div>
        </section>
      )}

      {currentStep === 2 && (
        <section className="space-y-4">
          <div>
            <h4 className="flex items-center gap-2 text-lg font-black text-[#243023]">
              <CompassIcon className="w-6 h-6 text-[#384536]" size={24} />{ar ? 'هدفك؟' : 'Your goal?'}
            </h4>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {(
              [
                { id: 'profit', ar: 'أعلى عائد — غير متاح', en: 'Top return — unavailable', descAr: 'يحتاج سعرك وتكلفتك ومحصولك؛ الترتيب بمياه/تربة/مخاطر', descEn: 'Needs your price/cost/yield; ranked on water/soil/risk' },
                { id: 'water', ar: 'توفير المياه', en: 'Save water', descAr: 'مياه أولًا', descEn: 'Water first' },
                { id: 'soil', ar: 'تحسين التربة', en: 'Soil improvement', descAr: 'تربة أولًا', descEn: 'Soil first' },
                { id: 'resilience', ar: 'صمود', en: 'Resilience', descAr: 'مخاطر أقل أولًا', descEn: 'Lower risk first' },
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
                {primaryPriority === p.id && <CheckIcon className="w-4 h-4 shrink-0" size={16} />}
              </button>
            ))}
          </div>
        </section>
      )}

      {currentStep === 3 && (
        <section className="space-y-4">
          <div>
            <h4 className="flex items-center gap-2 text-lg font-black text-[#243023]">
              <RefreshIcon className="w-6 h-6 text-[#384536]" size={24} />{ar ? 'المحصول السابق؟' : 'Previous crop?'}
            </h4>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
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
                {previousCrop === c.id && <CheckIcon className="w-4 h-4 shrink-0" size={16} />}
              </button>
            ))}
          </div>
        </section>
      )}

      {currentStep === 4 && (
        <section className="space-y-5">
          <div>
            <h4 className="flex items-center gap-2 text-lg font-black text-[#243023]">
              <DropletsIcon className="w-6 h-6 text-[#384536]" size={24} />{ar ? 'الري والتربة' : 'Water & soil'}
            </h4>
          </div>

          {(
            [
              {
                label: ar ? 'الري *' : 'Irrigation *',
                value: irrigationType,
                set: setIrrigationType,
                options: [
                  { id: 'drip', ar: 'تنقيط', en: 'Drip' },
                  { id: 'pivot', ar: 'محوري', en: 'Pivot' },
                  { id: 'sprinkler', ar: 'رش ثابت', en: 'Sprinkler' },
                  { id: 'flood', ar: 'غمر', en: 'Flood' },
                  { id: 'other', ar: 'طريقة أخرى', en: 'Other' },
                  { id: 'unknown', ar: 'لا أعرف', en: 'Not sure' },
                ],
              },
              {
                label: ar ? 'التربة *' : 'Soil *',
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
                label: ar ? 'تحت التربة *' : 'Subsoil *',
                value: subsoilIssue,
                set: setSubsoilIssue,
                options: [
                  { id: 'none', ar: 'سليم', en: 'None' },
                  { id: 'hardpan', ar: 'طبقة صماء', en: 'Hardpan' },
                  { id: 'salinity', ar: 'ملوحة', en: 'Salinity' },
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
          <h4 className="flex items-center gap-2 text-lg font-black text-[#243023]">
            <CheckIcon className="w-6 h-6 text-[#384536]" size={24} />{ar ? 'المساحة والتسويق' : 'Area & market'}
          </h4>

          <div className="rounded-[24px] border border-[#384536]/10 bg-white/80 p-5 shadow-[0_8px_30px_rgba(56,69,54,0.06)] backdrop-blur">
            <label htmlFor="wizard-area" className="mb-1.5 block text-xs font-bold text-[#576855]">
              {areaUnitLabel(areaUnit, ar)} *
            </label>
            <input
              id="wizard-area"
              type="number"
              inputMode="decimal"
              step="any"
              min="0.01"
              value={areaInput}
              onChange={(e) => {
                areaTouchedRef.current = true;
                setAreaInput(e.target.value);
                setAreaMismatchAcknowledged(false);
              }}
              placeholder="12.5"
              dir="ltr"
              className="min-h-[56px] w-full rounded-[16px] border border-[#384536]/15 bg-[#F8F5EE] px-4 py-3 text-start text-base tabular-nums text-[#243023] [unicode-bidi:isolate] focus:outline-none focus:ring-2 focus:ring-[#2F6E3E]"
            />
            {polygonAreaFeddan !== null ? (
              <div className="mt-2 space-y-2">
                <p className="text-xs leading-relaxed text-[#576855]">
                  {ar ? 'المضلع: ' : 'Polygon: '}
                  <span className="inline-flex items-baseline gap-1">
                    <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{formatAreaValue(polygonAreaFeddan, areaUnit)}</span>
                    <span>{areaUnitLabel(areaUnit, ar)}</span>
                  </span>
                </p>
                <button
                  type="button"
                  onClick={() => {
                    areaTouchedRef.current = true;
                    setAreaInput(areaInputValue(polygonAreaFeddan, areaUnit));
                    setAreaMismatchAcknowledged(false);
                  }}
                  className="min-h-11 rounded-full bg-[#EFDFC8]/70 px-4 text-xs font-bold text-[#384536] transition active:scale-95"
                >
                  {ar ? 'مساحة المضلع' : 'Polygon area'}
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
                      {ar ? 'المكتوبة (' : 'Entered ('}
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                        {areaValidation.valid ? formatAreaValue(areaValidation.areaFeddan, areaUnit) : '—'}
                      </span>
                      {ar ? ') مقصودة، مش المضلع (' : ') intended, not polygon ('}
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{formatAreaValue(polygonAreaFeddan, areaUnit)}</span>
                      {').'}
                    </span>
                  </label>
                )}
              </div>
            ) : (
              <p className="mt-2 text-xs leading-relaxed text-[#576855]">
                {ar
                  ? 'مساحة معلنة — لا مضلع بعد.'
                  : 'Declared area — no polygon yet.'}
              </p>
            )}
          </div>

          <div>
            <span className="mb-2 block text-xs font-bold text-[#576855]">
              {ar ? 'التسويق *' : 'Market *'}
            </span>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  { id: 'local', ar: 'محلي', en: 'Local' },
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
          </div>

          <div className="flex flex-wrap gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#EFDFC8]/60 px-3 py-1.5 text-[11px] font-bold text-[#384536]">
              <CheckIcon className="w-3.5 h-3.5" size={14} />
              {ar ? 'حفظ محلي' : 'Local save'}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#EFDFC8]/60 px-3 py-1.5 text-[11px] font-bold text-[#384536]">
              <LeafIcon className="w-3.5 h-3.5" size={14} />
              {ar ? 'إجاباتك بس' : 'Your answers only'}
            </span>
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
          {ar ? 'اتحفظ' : 'Saved'}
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
            {ar ? 'التالي' : 'Next'}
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
                ? 'جارٍ الحفظ…'
                 : 'Saving…'
              : submitState === 'error'
                ? ar
                  ? 'حاول تاني'
                  : 'Retry'
                : ar
                  ? 'احفظ'
                  : 'Save'}
          </button>
        )}
      </div>
    </div>
  );
}
