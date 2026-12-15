'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { RotationStrategy, RotationSeason, Language } from '@/lib/types';
import {
  areaUnitLabel,
  convertPerArea,
  formatAreaValue,
  formatPerAreaValue,
  formatQuantity,
  perAreaLabel,
} from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';
import {
  computeUserEconomics,
  parseUserEconomicsInputs,
} from '@/lib/userEconomics';
import {
  CompassIcon,
  DropletsIcon,
  GaugeIcon,
  InfoIcon,
  LayersIcon,
  LeafIcon,
  MessageCircleIcon,
  RefreshIcon,
  SlidersIcon,
  SunIcon,
  ThermometerIcon,
  WindIcon,
} from '@/components/Icons';

interface CropRotationPlannerProps {
  strategies: RotationStrategy[];
  selectedStrategyId: 'balanced' | 'water_saving' | 'current';
  onSelectStrategy: (id: 'balanced' | 'water_saving' | 'current') => void;
  areaFeddan: number;
  fieldName: string;
  lang: Language;
  onOpenWizard?: () => void;
  onOpenScienceModal?: (tab?: 'diagnostic' | 'satellites' | 'equations' | 'topsis', eqId?: number, targetMetric?: any) => void;
  whatIfWaterCutPercent?: number;
  setWhatIfWaterCutPercent?: (val: number) => void;
  whatIfHeatwaveC?: number;
  setWhatIfHeatwaveC?: (val: number) => void;
}

export default function CropRotationPlanner({
  strategies,
  selectedStrategyId,
  onSelectStrategy,
  areaFeddan,
  fieldName,
  lang,
  onOpenWizard,
  onOpenScienceModal,
  whatIfWaterCutPercent = 0,
  setWhatIfWaterCutPercent,
  whatIfHeatwaveC = 0,
  setWhatIfHeatwaveC,
}: CropRotationPlannerProps) {
  const router = useRouter();
  const areaUnit = useAreaUnit();
  const ar = lang === 'ar';
  const [selectedSeasonIdx, setSelectedSeasonIdx] = useState<number>(0);
  // User-entered economics (r11/r12): never prefilled from the catalog.
  // Empty = profit stays unavailable. The user's own three numbers are
  // kept on this device per field so navigating away does not erase
  // them; they are labelled as device-saved and clearable.
  const [econPrice, setEconPrice] = useState('');
  const [econCost, setEconCost] = useState('');
  const [econYield, setEconYield] = useState('');
  const [econOpen, setEconOpen] = useState(false);
  const econKey = `blinkfarms_econ:${fieldName}`;
  useEffect(() => {
    try {
      const raw = localStorage.getItem(econKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as { price?: string; cost?: string; yield?: string };
      if (typeof saved.price === 'string') setEconPrice(saved.price);
      if (typeof saved.cost === 'string') setEconCost(saved.cost);
      if (typeof saved.yield === 'string') setEconYield(saved.yield);
      if (saved.price || saved.cost || saved.yield) setEconOpen(true);
    } catch { /* corrupt device copy: start empty, never invent */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [econKey]);
  const saveEcon = (price: string, cost: string, yld: string) => {
    try {
      if (!price && !cost && !yld) localStorage.removeItem(econKey);
      else localStorage.setItem(econKey, JSON.stringify({ price, cost, yield: yld }));
    } catch { /* storage unavailable: inputs still work this session */ }
  };

  const activeStrategy =
    strategies.find((s) => s.id === selectedStrategyId) || strategies[0];

  // Flatten all seasons sequentially
  const allSeasons: { season: RotationSeason; yearNum: number; seasonType: 'winter' | 'summer'; index: number }[] = [];
  let globalSeasonIdx = 0;
  activeStrategy?.years?.forEach((y) => {
    if (y.seasons?.[0]) {
      allSeasons.push({ season: y.seasons[0], yearNum: y.year, seasonType: 'winter', index: globalSeasonIdx++ });
    }
    if (y.seasons?.[1]) {
      allSeasons.push({ season: y.seasons[1], yearNum: y.year, seasonType: 'summer', index: globalSeasonIdx++ });
    }
  });

  // Honest empty/error state: no invented crop, profit or soil score.
  if (!activeStrategy || allSeasons.length === 0) {
    return (
      <section aria-label={lang === 'ar' ? 'الدورة الزراعية' : 'Crop rotation'} className="w-full font-sans pb-12">
        <div className="rounded-3xl bg-white border border-[#384536]/10 p-4 sm:p-5 text-center space-y-2 shadow-[0_4px_24px_rgba(56,69,54,0.04)]">
          <h2 className="text-base font-black text-[#243023]">
            {lang === 'ar' ? 'نتائج الدورة الزراعية غير متاحة حاليًا' : 'Crop rotation results are currently unavailable'}
          </h2>
          <p className="text-xs text-[#576855]">
            {lang === 'ar'
              ? 'لم يصل أي بديل مقيّم من محرك الدورة، ولا تُعرض أرقام بديلة مخترعة.'
              : 'No evaluated alternative arrived from the rotation engine, and no substitute numbers are shown.'}
          </p>
        </div>
      </section>
    );
  }

  const strategyMeta = activeStrategy as typeof activeStrategy & {
    simulationSource?: string;
    verdictAr?: string;
    verdictEn?: string;
    topsisRank?: number;
    alternativesEvaluated?: number;
    baselineLabelAr?: string;
    baselineLabelEn?: string;
    warnings?: Array<{ code: string; messageAr: string; messageEn: string }>;
    assumptions?: Array<{ code: string; messageAr: string; messageEn: string }>;
    isLoss?: boolean;
  };
  const isLocalFallback = strategyMeta.simulationSource === 'local_fallback_simulation';

  // A catalog cultivar name is not a verified certification; absence of a
  // cultivar must never render as "certified".
  const cultivarLabel = (season: RotationSeason | undefined): string => {
    const cultivar = season?.selectedCultivar
      || season?.crop.egyptianProfile?.certifiedCultivars?.[0];
    const name = lang === 'ar' ? cultivar?.nameAr : cultivar?.nameEn;
    if (!name) return lang === 'ar' ? 'لا صنف موثق في البيانات' : 'No verified cultivar in data';
    const verified = (cultivar as { verificationStatus?: string } | undefined)
      ?.verificationStatus === 'verified';
    return verified ? name : `${name} (${lang === 'ar' ? 'غير موثق الاعتماد' : 'certification unverified'})`;
  };

  const nextSeason = allSeasons[0]?.season;
  const recommendedCropName = lang === 'ar'
    ? (nextSeason?.crop.nameAr || 'غير متاح')
    : (nextSeason?.crop.nameEn || 'Unavailable');
  const cultivarName = cultivarLabel(nextSeason);

  // Profit is unavailable: catalog prices/costs are unverified estimates
  // (source unknown, no date), so no profit figure is shown anywhere and
  // none entered the ranking. The declared assumptions ride along in the
  // strategy's economics block / assumptions list.
  const finiteOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  const economicsMeta = activeStrategy?.economics;
  const profitAssumptionNote = lang === 'ar'
    ? 'الربح يحتاج سعرك وتكلفتك ومحصولك — لا يُحسب من الكتالوج'
    : 'Profit needs your price/cost/yield — never from the catalog';
  const userEconInputs = parseUserEconomicsInputs(econPrice, econCost, econYield);
  const userEcon = userEconInputs
    ? computeUserEconomics(userEconInputs, areaFeddan > 0 ? areaFeddan : null)
    : null;
  const waterSavedPct = finiteOrNull(activeStrategy?.totalWaterSavedPercent);
  const soilHealthRaw = finiteOrNull(activeStrategy?.soilHealthIndexScore);
  const soilHealthScore =
    soilHealthRaw !== null && soilHealthRaw >= 0 && soilHealthRaw <= 100
      ? Math.round(soilHealthRaw)
      : null;

  // Verdict from the actual evaluated result, never fixed per tab. It
  // carries no profit figure: profit is unavailable and unranked.
  const computedVerdict = (() => {
    const risk = finiteOrNull(activeStrategy.avgFailureRiskPercent);
    const hasLegume = activeStrategy.seasons?.some((s) => s.crop.family === 'fabaceae');
    const deepRoot = activeStrategy.seasons?.some((s) => (s.crop.rootDepthMaxM || 0) >= 1.4);
    if (lang === 'ar') {
      return 'الربح غير متاح (لا يُحسب من أسعار الكتالوج؛ يحتاج سعرك وتكلفتك ومحصولك) وغير داخل في الترتيب؛ '
        + `${waterSavedPct === null ? 'توفير المياه غير متاح' : waterSavedPct > 0 ? `توفير مياه ${waterSavedPct}%` : waterSavedPct < 0 ? `مياه أعلى من خط الأساس ${Math.abs(waterSavedPct)}%` : 'مياه مساوية لخط الأساس'}؛ `
        + (risk === null ? 'مخاطر الفشل غير متاحة' : `مخاطر فشل نموذجية ${risk}%`)
        + `${hasLegume ? '؛ تتضمن بقوليات' : ''}${deepRoot ? '؛ تتضمن جذورًا عميقة في الكتالوج' : ''}.`;
    }
    return 'Profit unavailable (never computed from catalog prices; needs your price, cost, and yield) and excluded from ranking; '
      + `${waterSavedPct === null ? 'water saving unavailable' : waterSavedPct > 0 ? `${waterSavedPct}% water saving` : waterSavedPct < 0 ? `${Math.abs(waterSavedPct)}% more water than baseline` : 'water equal to baseline'}; `
      + (risk === null ? 'failure risk unavailable' : `model failure risk ${risk}%`)
      + `${hasLegume ? '; includes legumes' : ''}${deepRoot ? '; includes deep-rooted catalog crops' : ''}.`;
  })();
  const agronomicVerdict = (lang === 'ar' ? strategyMeta.verdictAr : strategyMeta.verdictEn)
    || computedVerdict;

  // Selected season blueprint details
  const currentInspectSeason = allSeasons[selectedSeasonIdx] || allSeasons[0];
  const inspectCrop = currentInspectSeason?.season?.crop;
  const inspectProfile = inspectCrop?.egyptianProfile;
  const inspectCultivar = cultivarLabel(currentInspectSeason?.season);
  const inspectCropName = lang === 'ar' ? (inspectCrop?.nameAr || 'محصول الحقل') : (inspectCrop?.nameEn || 'Crop');

  const handleAskAgronomist = (customCropName?: string, customCultivar?: string) => {
    const targetCrop = customCropName || recommendedCropName;
    const targetCultivar = customCultivar || cultivarName;
    const areaText = `${formatAreaValue(areaFeddan, areaUnit)} ${areaUnitLabel(areaUnit, ar)}`;
    const promptText = lang === 'ar'
      ? `يا باشمهندس، النظام رشحلي زراعة ${targetCrop} (${targetCultivar}) لأرضي في ${fieldName} (${areaText}). قولي إيه أنسب ميعاد لبدر التقاوي وبرنامج التسميد والري؟`
      : `Based on the smart rotation recommendation for my farm in ${fieldName} (${areaText}), the system suggested ${targetCrop} (${targetCultivar}). What are the optimal sowing window, fertilizer schedule, and water quota?`;

    router.push(`/chat?prompt=${encodeURIComponent(promptText)}&crop=${encodeURIComponent(targetCrop)}`);
  };

  return (
    <section aria-label={lang === 'ar' ? 'الدورة الزراعية' : 'Crop rotation'} className="w-full space-y-6 font-sans select-none pb-12">

      {/* =========================================================================
          1. CLEAN TOP STRIP: STRATEGY SWITCHER (AIRY & SIMPLE)
         ========================================================================= */}
      <div className="rounded-3xl bg-white border border-[#384536]/10 p-4 sm:p-5 shadow-[0_4px_24px_rgba(56,69,54,0.04)] space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base sm:text-lg font-black text-[#243023] flex items-center gap-1.5">
                <RefreshIcon className="w-5 h-5 text-[#384536]" size={20} />
                <span>{lang === 'ar' ? 'الدورة الزراعية' : 'Crop rotation'}</span>
              </h2>
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#384536] bg-[#EDE6D9] px-2.5 py-0.5 rounded-full max-w-full">
                <bdi className="truncate">{fieldName}</bdi>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-baseline gap-1 shrink-0">
                  <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{formatAreaValue(areaFeddan, areaUnit)}</span>
                  <span>{areaUnitLabel(areaUnit, ar)}</span>
                </span>
              </span>
            </div>
            <p className="text-xs text-[#576855] mt-0.5">
              {isLocalFallback
                ? (lang === 'ar' ? 'محاكاة محلية تقريبية — المحرك غير متاح، غير معايرة' : 'Approximate local simulation — engine unavailable, uncalibrated')
                : (lang === 'ar' ? 'محاكاة كتالوج غير معايرة — مش قياس ميداني' : 'Uncalibrated catalog simulation — not a field measurement')}
            </p>
          </div>

          <div className="flex w-full sm:w-auto max-w-full items-center gap-2 self-start sm:self-auto">
            {/* Strategy Tabs */}
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-[#EDE6D9] border border-[#384536]/10 flex-1 min-w-0">
              {[
                { id: 'balanced', labelAr: 'متوازن', labelEn: 'Balanced', Icon: CompassIcon },
                { id: 'water_saving', labelAr: 'موفّر', labelEn: 'Water', Icon: DropletsIcon },
                { id: 'current', labelAr: 'معتاد', labelEn: 'Standard', Icon: RefreshIcon },
              ].map((strat) => {
                const isSelected = selectedStrategyId === strat.id;
                const StratIcon = strat.Icon;
                return (
                  <button
                    key={strat.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectStrategy(strat.id as any)}
                    className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] px-2 sm:px-3 rounded-xl text-xs font-bold transition-all text-center whitespace-nowrap ${
                      isSelected
                        ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold'
                        : 'text-[#576855] hover:text-[#243023]'
                    }`}
                  >
                    <StratIcon className="w-4 h-4 shrink-0" size={16} />
                    {lang === 'ar' ? strat.labelAr : strat.labelEn}
                  </button>
                );
              })}
            </div>

            {/* Re-Tune Wizard Button */}
            {onOpenWizard && (
              <button
                type="button"
                onClick={onOpenWizard}
                className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-2xl bg-[#EDE6D9] hover:bg-[#384536] hover:text-[#FAF7F2] text-[#243023] shadow-xs transition-all shrink-0 active:scale-95"
                aria-label={lang === 'ar' ? 'تعديل محددات الأرض ونوع التربة' : 'Reconfigure soil and preferences'}
                title={lang === 'ar' ? 'تعديل محددات الأرض ونوع التربة' : 'Reconfigure soil and preferences'}
              >
                <SlidersIcon className="w-5 h-5" size={20} />
              </button>
            )}
          </div>
        </div>

        {/* Optional Climate Stress Test Pills */}
        {(setWhatIfWaterCutPercent && setWhatIfHeatwaveC) && (
          <div className="pt-3 border-t border-[#384536]/8 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[#576855] font-bold text-xs shrink-0">
              {lang === 'ar' ? 'الصمود:' : 'Stress test:'}
            </span>
            <div className="flex flex-wrap gap-1.5">
              <button
                onClick={() => {
                  setWhatIfWaterCutPercent(0);
                  setWhatIfHeatwaveC(0);
                }}
                className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl text-xs font-bold transition-all ${
                  whatIfWaterCutPercent === 0 && whatIfHeatwaveC === 0
                    ? 'bg-[#384536] text-[#FAF7F2]'
                    : 'bg-[#FAF7F2] text-[#576855] border border-[#384536]/10 hover:text-[#243023]'
                }`}
              >
                <SunIcon className="w-4 h-4 shrink-0" size={16} />{lang === 'ar' ? 'معتدل' : 'Baseline'}
              </button>

              <button
                onClick={() => setWhatIfWaterCutPercent(whatIfWaterCutPercent > 0 ? 0 : 25)}
                className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl text-xs font-bold transition-all ${
                  whatIfWaterCutPercent > 0
                    ? 'bg-[#2F6E3E] text-white shadow-sm'
                    : 'bg-[#FAF7F2] text-[#576855] border border-[#384536]/10 hover:text-[#243023]'
                }`}
              >
                <DropletsIcon className="w-4 h-4 shrink-0" size={16} />
                {lang === 'ar' ? 'نقص مياه' : 'Water'} <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">-25%</span>
              </button>

              <button
                onClick={() => setWhatIfHeatwaveC(whatIfHeatwaveC > 0 ? 0 : 3.0)}
                className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl text-xs font-bold transition-all ${
                  whatIfHeatwaveC > 0
                    ? 'bg-[#A8382B] text-white shadow-sm'
                    : 'bg-[#FAF7F2] text-[#576855] border border-[#384536]/10 hover:text-[#243023]'
                }`}
              >
                <ThermometerIcon className="w-4 h-4 shrink-0" size={16} />
                {lang === 'ar' ? 'موجة حارة' : 'Heatwave'} <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">+3°</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {(isLocalFallback || (strategyMeta.warnings?.length || 0) > 0 || (strategyMeta.assumptions?.length || 0) > 0) && (
        <div className="rounded-2xl bg-[#FAF7F2] border border-[#384536]/8 p-3.5 text-xs leading-relaxed text-[#576855] space-y-1 [unicode-bidi:isolate]">
          <p className="font-black text-[#243023]">
            {isLocalFallback
              ? (lang === 'ar' ? 'تنبيه مصدر النتائج: محاكاة محلية تقريبية، ليست مخرجات المحرك.' : 'Source notice: approximate local simulation, not engine output.')
              : (lang === 'ar' ? 'حدود النتيجة وافتراضاتها:' : 'Result limits and assumptions:')}
          </p>
          {(strategyMeta.assumptions || []).slice(0, 3).map((a) => (
            <p key={a.code}>• {lang === 'ar' ? a.messageAr : a.messageEn}</p>
          ))}
          {(strategyMeta.warnings || []).slice(0, 3).map((w, i) => (
            <p key={`${w.code}-${i}`}>• {lang === 'ar' ? w.messageAr : w.messageEn}</p>
          ))}
          {strategyMeta.baselineLabelAr && (
            <p>• {lang === 'ar' ? `خط أساس المياه: ${strategyMeta.baselineLabelAr}` : `Water baseline: ${strategyMeta.baselineLabelEn}`}</p>
          )}
        </div>
      )}

      {/* =========================================================================
          2. HERO RECOMMENDATION CARD: BEAUTIFUL, CLEAN & AIRY
         ========================================================================= */}
      <div className="rounded-3xl bg-white border border-[#384536]/10 p-5 sm:p-7 lg:p-8 shadow-[0_4px_24px_rgba(56,69,54,0.04)] space-y-6 lg:space-y-8">
        
        {/* Header: Recommended Crop with Icon */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4 lg:gap-5">
            <div aria-hidden="true" className="w-16 h-16 sm:w-20 sm:h-20 lg:w-24 lg:h-24 rounded-2xl lg:rounded-3xl bg-[#FAF7F2] border border-[#384536]/10 shadow-xs flex items-center justify-center text-[#384536] shrink-0">
              <LeafIcon className="w-9 h-9 sm:w-11 sm:h-11" size={44} />
            </div>

            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs lg:text-sm font-bold text-[#384536]">
                  {lang === 'ar' ? 'المحصول المرشح للعروة القادمة' : 'Next Recommended Crop'}
                </span>
                <span className="text-[11px] lg:text-xs font-bold px-3 py-1 rounded-full bg-[#EFDFC8]/70 text-[#384536]">
                  {allSeasons[0]?.seasonType === 'winter' ? (lang === 'ar' ? 'عروة شتوية' : 'Winter') : (lang === 'ar' ? 'عروة صيفية' : 'Summer')}
                </span>
              </div>
              <h3 className="text-2xl sm:text-3xl lg:text-4xl xl:text-5xl font-black text-[#243023] mt-0.5">
                {recommendedCropName}
              </h3>
              <p className="flex flex-wrap items-center gap-x-1.5 text-xs lg:text-sm text-[#576855] font-semibold mt-0.5">
                <bdi>{cultivarName}</bdi>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-baseline gap-1">
                  <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{formatAreaValue(areaFeddan, areaUnit)}</span>
                  <span>{areaUnitLabel(areaUnit, ar)}</span>
                </span>
              </p>
            </div>
          </div>

          {/* Quick Rationale Callout */}
          <div className="max-w-xs lg:max-w-sm text-xs lg:text-sm text-[#576855] bg-[#FAF7F2] p-3.5 lg:p-4 rounded-2xl border border-[#384536]/8 leading-relaxed [unicode-bidi:isolate]">
            <span className="font-bold text-[#384536] flex items-center gap-1.5 mb-0.5">
              <InfoIcon className="w-4 h-4 shrink-0" size={16} />
              {lang === 'ar' ? 'سبب الترشيح:' : 'Why:'}
            </span>
            {agronomicVerdict}
          </div>
        </div>

        {/* 3 Metric Pillars: Spacious & Uncluttered */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 lg:gap-6 pt-2">
          
          <div className="rounded-2xl lg:rounded-3xl bg-[#FAF7F2] p-4 lg:p-6 border border-[#384536]/8 space-y-1 lg:space-y-2">
            <span className="text-xs lg:text-sm font-bold text-[#576855] flex items-center gap-1.5">
              <GaugeIcon className="w-4 h-4 shrink-0" size={16} />
              {lang === 'ar' ? 'الربح' : 'Profit'}
            </span>
            <div className="text-2xl sm:text-3xl lg:text-4xl font-bold text-[#384536]">
              {userEcon ? (
                <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                  {formatQuantity(convertPerArea(userEcon.profitEgpPerFeddan, 'feddan', areaUnit))}
                </span>
              ) : (
                lang === 'ar' ? 'غير متاح' : 'Unavailable'
              )}
            </div>
            {userEcon ? (
              /* Readable rows instead of one dense formula line (r13):
                 same honest numbers, inputs echoed per row. */
              <div className="text-[11px] lg:text-xs text-[#576855] font-medium">
                <p>
                  {perAreaLabel('جنيه', 'EGP', areaUnit, ar)}
                  {' · '}
                  {ar ? 'من أرقامك فقط' : 'from your numbers only'}
                </p>
                <dl className="mt-1.5 space-y-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <dt>
                      {ar ? 'الإيراد' : 'Revenue'}{' '}
                      <span className="font-normal">
                        (<span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{formatQuantity(userEcon.inputs.expectedYieldTonPerFeddan)}</span>{' '}
                        {ar ? 'طن/فدان ×' : 't/feddan ×'}{' '}
                        <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{formatQuantity(userEcon.inputs.priceEgpPerTon)}</span>{' '}
                        {ar ? 'جنيه/طن' : 'EGP/t'})
                      </span>
                    </dt>
                    <dd dir="ltr" className="shrink-0 font-black tabular-nums [unicode-bidi:isolate]">
                      {formatQuantity(userEcon.revenueEgpPerFeddan)}
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-2">
                    <dt>{ar ? 'ناقص التكلفة (جنيه/فدان)' : 'Minus cost (EGP/feddan)'}</dt>
                    <dd dir="ltr" className="shrink-0 font-black tabular-nums [unicode-bidi:isolate]">
                      −{formatQuantity(userEcon.inputs.costEgpPerFeddan)}
                    </dd>
                  </div>
                  {userEcon.profitTotalEgp !== null && (
                    <div className="flex items-baseline justify-between gap-2 border-t border-[#384536]/10 pt-1">
                      <dt className="font-black text-[#384536]">{ar ? 'إجمالي الحقل (جنيه)' : 'Field total (EGP)'}</dt>
                      <dd dir="ltr" className="shrink-0 font-black text-[#384536] tabular-nums [unicode-bidi:isolate]">
                        {formatQuantity(userEcon.profitTotalEgp)}
                      </dd>
                    </div>
                  )}
                </dl>
                <p className="mt-1.5">
                  {ar ? 'الترتيب بمياه/تربة/مخاطر فقط — الربح مش داخل فيه' : 'Ranked on water/soil/risk only — profit excluded'}
                </p>
              </div>
            ) : (
              <p className="text-[11px] lg:text-xs text-[#576855] font-medium [unicode-bidi:isolate]">
                {profitAssumptionNote}
                {economicsMeta?.excludedCosts?.length
                  ? (lang === 'ar' ? ' · تكاليف مستبعدة غير محسوبة أصلًا' : ' · excluded costs not counted at all')
                  : ''}
                {lang === 'ar' ? ' · الترتيب بمياه/تربة/مخاطر فقط' : ' · ranked on water/soil/risk only'}
              </p>
            )}
            <button
              type="button"
              aria-expanded={econOpen}
              onClick={() => setEconOpen((v) => !v)}
              className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-2xl bg-[#384536] px-4 text-xs font-black text-[#FAF7F2] shadow-sm transition-all active:scale-95 hover:bg-[#253024]"
            >
              <GaugeIcon className="w-4 h-4 shrink-0" size={16} />
              {econOpen
                ? (ar ? 'اخفي حساب الربح' : 'Hide profit inputs')
                : userEcon
                  ? (ar ? 'عدّل سعرك وتكلفتك ومحصولك' : 'Edit your price, cost, yield')
                  : (ar ? 'احسب ربحك من أرقامك' : 'Compute your profit from your numbers')}
            </button>
            {econOpen && (
              <div className="grid grid-cols-1 gap-2 pt-3">
                {([
                  [econPrice, (v: string) => { setEconPrice(v); saveEcon(v, econCost, econYield); },
                    ar ? 'السعر (جنيه/طن)' : 'Price (EGP/ton)', ar ? 'مثال: 12000' : 'e.g. 12000'],
                  [econCost, (v: string) => { setEconCost(v); saveEcon(econPrice, v, econYield); },
                    ar ? 'التكلفة (جنيه/فدان)' : 'Cost (EGP/feddan)', ar ? 'مثال: 30000' : 'e.g. 30000'],
                  [econYield, (v: string) => { setEconYield(v); saveEcon(econPrice, econCost, v); },
                    ar ? 'المحصول المتوقع (طن/فدان)' : 'Expected yield (ton/feddan)', ar ? 'مثال: 3.5' : 'e.g. 3.5'],
                ] as const).map(([value, setter, label, placeholder]) => (
                  <label key={label} className="block text-[11px] font-bold text-[#576855]">
                    {label}
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      value={value}
                      placeholder={placeholder}
                      onChange={(e) => setter(e.target.value)}
                      className="mt-0.5 min-h-[44px] w-full min-w-0 rounded-xl border border-[#384536]/15 bg-white px-3 text-sm font-bold text-[#243023] placeholder:font-medium placeholder:text-[#576855] focus:outline-none focus:ring-2 focus:ring-[#2F6E3E]"
                      dir="ltr"
                    />
                  </label>
                ))}
                {!userEcon && (econPrice || econCost || econYield) && (
                  <p className="text-[11px] font-bold text-[#8A5A10]" role="status">
                    {ar ? 'لسه ناقص: ' : 'Still missing: '}
                    {[
                      !econPrice && (ar ? 'السعر' : 'price'),
                      !econCost && (ar ? 'التكلفة' : 'cost'),
                      !econYield && (ar ? 'المحصول المتوقع' : 'expected yield'),
                    ].filter(Boolean).join(ar ? '، ' : ', ')}
                    {ar ? ' — الربح يظهر لما التلاتة يكملوا.' : ' — profit appears when all three are in.'}
                  </p>
                )}
                <p className="text-[11px] leading-relaxed text-[#576855]">
                  {ar
                    ? 'أرقامك بس، محفوظة على الجهاز ده للحقل ده، ولا تدخل ترتيب البدائل.'
                    : 'Your numbers only, saved on this device for this field, never in the ranking.'}
                </p>
                {(econPrice || econCost || econYield) && (
                  <button
                    type="button"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-2xl bg-[#EDE6D9] px-4 text-xs font-bold text-[#243023] transition-all active:scale-95 hover:bg-[#E4DBCB]"
                    onClick={() => {
                      setEconPrice(''); setEconCost(''); setEconYield('');
                      saveEcon('', '', '');
                    }}
                  >
                    {ar ? 'امسح أرقامي' : 'Clear my numbers'}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="rounded-2xl lg:rounded-3xl bg-[#FAF7F2] p-4 lg:p-6 border border-[#384536]/8 space-y-1 lg:space-y-2">
            <span className="text-xs lg:text-sm font-bold text-[#576855] flex items-center gap-1.5">
              <DropletsIcon className="w-4 h-4 shrink-0" size={16} />
              {lang === 'ar' ? 'ترشيد المياه' : 'Water saved'}
            </span>
            <div className={`flex items-baseline gap-1.5 text-2xl sm:text-3xl lg:text-4xl font-bold tabular-nums ${waterSavedPct !== null && waterSavedPct < 0 ? 'text-[#A8382B]' : 'text-[#384536]'}`}>
              {waterSavedPct === null ? (
                <span>{lang === 'ar' ? 'غير متاح' : 'Unavailable'}</span>
              ) : waterSavedPct !== 0 ? (
                <>
                  <span className="text-base lg:text-lg">{waterSavedPct > 0 ? (lang === 'ar' ? 'وفر' : 'Save') : lang === 'ar' ? 'أعلى' : 'More'}</span>
                  <span dir="ltr" className="[unicode-bidi:isolate]">{Math.abs(waterSavedPct)}%</span>
                </>
              ) : (
                <span>{lang === 'ar' ? 'مساوٍ للأساس' : 'Equal to baseline'}</span>
              )}
            </div>
            <p className="text-[11px] lg:text-xs text-[#576855] font-medium [unicode-bidi:isolate]">
              {finiteOrNull(activeStrategy.totalWaterSavedM3Feddan) === null ? (
                lang === 'ar' ? 'الحجم غير متاح' : 'Volume unavailable'
              ) : (
                <>
                  <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                    {formatPerAreaValue(activeStrategy.totalWaterSavedM3Feddan, areaUnit)}
                  </span>{' '}
                  {perAreaLabel('م³', 'm³', areaUnit, ar)}{lang === 'ar' ? ' مقابل خط الأساس المعلن' : ' vs the declared baseline'}
                </>
              )}
            </p>
          </div>

          <div className="rounded-2xl lg:rounded-3xl bg-[#FAF7F2] p-4 lg:p-6 border border-[#384536]/8 space-y-1 lg:space-y-2">
            <span className="text-xs lg:text-sm font-bold text-[#576855] flex items-center gap-1.5">
              <LeafIcon className="w-4 h-4 shrink-0" size={16} />
              {lang === 'ar' ? 'مؤشر خصوبة التربة' : 'Soil health'}
            </span>
            <div className="text-2xl sm:text-3xl lg:text-4xl font-bold tabular-nums text-[#384536]">
              {soilHealthScore === null ? (
                lang === 'ar' ? 'غير متاح' : 'N/A'
              ) : (
                <span dir="ltr" className="[unicode-bidi:isolate]">{soilHealthScore}/100</span>
              )}
            </div>
            <p className="text-[11px] lg:text-xs text-[#576855] font-medium [unicode-bidi:isolate]">
              {lang === 'ar' ? 'مؤشر نموذجي غير معاير من خصائص الدورة' : 'Uncalibrated model index from rotation properties'}
            </p>
          </div>

        </div>

        {/* CTAs: Consult Advisor + TOPSIS */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
          <button
            onClick={() => handleAskAgronomist()}
            className="sm:col-span-3 min-h-[48px] py-3 px-6 rounded-2xl bg-[#384536] hover:bg-[#253024] active:scale-95 text-[#FAF7F2] text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all"
          >
            <MessageCircleIcon className="w-5 h-5 shrink-0" size={20} />
            <span>{lang === 'ar' ? `استشر المرشد في زراعة ${recommendedCropName}` : `Ask the advisor about ${recommendedCropName}`}</span>
          </button>

          {onOpenScienceModal && (
            <button
              onClick={() => onOpenScienceModal('topsis')}
              className="min-h-[48px] py-3 px-4 rounded-2xl bg-[#EDE6D9] hover:bg-[#E4DBCB] text-[#243023] border border-[#384536]/10 shadow-sm text-xs font-bold transition-all flex items-center justify-center gap-1.5 active:scale-95"
              title={lang === 'ar' ? 'ترتيب البدائل المقيمة' : 'Ranking of evaluated alternatives'}
            >
              <GaugeIcon className="w-4 h-4 shrink-0" size={16} />
              <span>{lang === 'ar' ? 'ترتيب البدائل' : 'Alternatives rank'}</span>
            </button>
          )}
        </div>

      </div>

      {/* =========================================================================
          3. INTERACTIVE 3-YEAR / 6-SEASON ROADMAP & CROP BLUEPRINT
         ========================================================================= */}
      <div className="rounded-3xl bg-white border border-[#384536]/10 p-4 sm:p-5 lg:p-6 shadow-[0_4px_24px_rgba(56,69,54,0.04)] space-y-5 lg:space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm sm:text-base lg:text-lg font-black text-[#243023] flex items-center gap-2">
              <RefreshIcon className="w-5 h-5 text-[#384536] shrink-0" size={20} />
              <span>
                {lang === 'ar' ? (
                  <>خطة <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{activeStrategy.years?.length ?? 0}</span> سنوات · <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{allSeasons.length}</span> مواسم</>
                ) : (
                  `${activeStrategy.years?.length ?? 0}-year plan · ${allSeasons.length} seasons`
                )}
              </span>
            </h3>
            <p className="text-xs lg:text-sm text-[#576855] mt-0.5">
              {lang === 'ar' ? 'اضغط عروة لتفاصيلها' : 'Tap a season for details'}
            </p>
          </div>
          <span className="text-[11px] lg:text-xs font-bold text-[#384536] bg-[#EDE6D9] px-2.5 py-0.5 rounded-full self-start sm:self-auto [unicode-bidi:isolate]">
            {strategyMeta.topsisRank && strategyMeta.alternativesEvaluated ? (
              <>
                {lang === 'ar' ? 'ترتيب البدائل: ' : 'Alternatives rank '}
                <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{strategyMeta.topsisRank}</span>
                {lang === 'ar' ? ' من ' : ' of '}
                <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{strategyMeta.alternativesEvaluated}</span>
                {lang === 'ar' ? ' بديلًا مقيّمًا' : ' evaluated alternatives'}
              </>
            ) : lang === 'ar' ? (
              'ترتيب البدائل المقيمة'
            ) : (
              'Ranking of evaluated alternatives'
            )}
          </span>
        </div>

        {/* 3 Years Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 lg:gap-5 pt-1">
          {activeStrategy?.years?.map((yr, yearIdx) => {
            const winterSeason = yr.seasons?.[0];
            const summerSeason = yr.seasons?.[1];
            const winterIdx = allSeasons.findIndex(s => s.season === winterSeason);
            const summerIdx = allSeasons.findIndex(s => s.season === summerSeason);

            const isWinterSelected = selectedSeasonIdx === winterIdx;
            const isSummerSelected = selectedSeasonIdx === summerIdx;

            const winterName = lang === 'ar' ? (winterSeason?.crop.nameAr || 'محصول شتوي') : (winterSeason?.crop.nameEn || 'Winter Crop');
            const summerName = lang === 'ar' ? (summerSeason?.crop.nameAr || 'محصول صيفي') : (summerSeason?.crop.nameEn || 'Summer Crop');

            return (
              <div
                key={yr.year}
                className="p-4 lg:p-5 rounded-2xl bg-[#FAF7F2] border border-[#384536]/8 space-y-3 lg:space-y-3.5"
              >
                <div className="flex items-center justify-between text-xs lg:text-sm font-bold">
                  <span className="px-3 py-1 rounded-full text-[11px] lg:text-xs bg-[#384536] text-[#F8F5EE] [unicode-bidi:isolate]">
                    {lang === 'ar' ? `السنة ${yr.year}` : `Year ${yr.year}`}
                  </span>
                  <span className="inline-flex items-baseline gap-1 text-xs lg:text-sm font-bold tabular-nums text-[#2F6E3E]">
                    <span dir="ltr" className="[unicode-bidi:isolate]">
                      {finiteOrNull(yr.soilNitrogenDeltaKgHa) === null
                        ? '—'
                        : `${yr.soilNitrogenDeltaKgHa > 0 ? '+' : ''}${formatQuantity(convertPerArea(yr.soilNitrogenDeltaKgHa, 'hectare', areaUnit))}`}
                    </span>
                    <span>{perAreaLabel('كجم N', 'kg N', areaUnit, ar)}</span>
                  </span>
                </div>

                {/* Season Buttons */}
                <div className="space-y-1.5 lg:space-y-2 text-xs lg:text-sm">
                  {winterSeason && (
                    <button
                      onClick={() => setSelectedSeasonIdx(winterIdx)}
                      className={`w-full min-h-[44px] flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl text-start transition-all ${
                        isWinterSelected
                          ? 'bg-[#384536] text-[#F8F5EE] shadow-[0_8px_22px_rgba(56,69,54,0.20)] font-bold'
                          : 'bg-white hover:bg-[#EDE6D9]/50 text-[#243023] border border-[#384536]/10 shadow-xs'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <WindIcon className="w-4 h-4 shrink-0" size={16} />
                        <bdi className="truncate">{winterName}</bdi>
                      </span>
                      <span className={`text-[11px] ${isWinterSelected ? 'text-[#EDE6D9]' : 'text-[#576855]'}`}>
                        {lang === 'ar' ? 'شتوي' : 'Winter'}
                      </span>
                    </button>
                  )}

                  {summerSeason && (
                    <button
                      onClick={() => setSelectedSeasonIdx(summerIdx)}
                      className={`w-full min-h-[44px] flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl text-start transition-all ${
                        isSummerSelected
                          ? 'bg-[#384536] text-[#F8F5EE] shadow-[0_8px_22px_rgba(56,69,54,0.20)] font-bold'
                          : 'bg-white hover:bg-[#EDE6D9]/50 text-[#243023] border border-[#384536]/10 shadow-xs'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <SunIcon className="w-4 h-4 shrink-0" size={16} />
                        <bdi className="truncate">{summerName}</bdi>
                      </span>
                      <span className={`text-[11px] ${isSummerSelected ? 'text-[#EDE6D9]' : 'text-[#576855]'}`}>
                        {lang === 'ar' ? 'صيفي' : 'Summer'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Selected Season Detail Blueprint Card */}
        {currentInspectSeason && (
          <div className="p-4 sm:p-5 rounded-2xl bg-[#FAF7F2] border border-[#384536]/8 space-y-4 mt-2 animate-fadeIn">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#384536]/10 pb-3">
              <div>
                <span className="text-[11px] lg:text-xs font-bold text-[#576855] block uppercase tracking-wider">
                  {lang === 'ar' ? 'الدليل الإرشادي للعروة المختارة' : 'Agronomic Blueprint'}
                </span>
                <h4 className="text-base sm:text-lg lg:text-xl font-black text-[#243023] flex flex-wrap items-center gap-2">
                  {currentInspectSeason.seasonType === 'winter' ? (
                    <WindIcon className="w-5 h-5 text-[#384536] shrink-0" size={20} />
                  ) : (
                    <SunIcon className="w-5 h-5 text-[#384536] shrink-0" size={20} />
                  )}
                  <bdi>{inspectCropName}</bdi>
                  <span className="text-xs lg:text-sm font-bold text-[#384536] bg-[#EDE6D9] px-2.5 py-0.5 rounded-full">
                    <bdi>{inspectCultivar}</bdi>
                  </span>
                </h4>
              </div>

              <button
                onClick={() => handleAskAgronomist(inspectCropName, inspectCultivar)}
                className="self-start sm:self-auto inline-flex items-center justify-center min-h-[44px] px-5 py-2.5 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs lg:text-sm font-bold active:scale-95 transition-all shadow-sm"
              >
                {lang === 'ar' ? `استشر المرشد في ${inspectCropName}` : 'Ask the advisor'}
              </button>
            </div>

            {/* 4 Pillars of Agronomic Blueprint */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2.5 lg:gap-4 text-xs lg:text-sm">
              <div className="p-3.5 lg:p-4 rounded-2xl bg-white border border-[#384536]/8 space-y-1 lg:space-y-1.5">
                <span className="text-[11px] lg:text-xs font-bold text-[#576855] flex items-center gap-1.5"><SunIcon className="w-3.5 h-3.5 shrink-0" size={14} />{lang === 'ar' ? 'ميعاد الزراعة' : 'Sowing window'}</span>
                <span className="font-black text-[#243023] block leading-tight text-xs lg:text-sm [unicode-bidi:isolate]">
                  {lang === 'ar' ? (inspectProfile?.sowingWindows?.deltaAr || 'غير متوفر في البيانات') : (inspectProfile?.sowingWindows?.optimalRangeEn || 'Not in data')}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-2xl bg-white border border-[#384536]/8 space-y-1 lg:space-y-1.5">
                <span className="text-[11px] lg:text-xs font-bold text-[#576855] flex items-center gap-1.5"><LeafIcon className="w-3.5 h-3.5 shrink-0" size={14} />{lang === 'ar' ? 'الصنف في الكتالوج' : 'Catalog cultivar'}</span>
                <span className="font-bold text-[#384536] block leading-tight text-xs lg:text-sm">
                  {inspectCultivar}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-2xl bg-white border border-[#384536]/8 space-y-1 lg:space-y-1.5">
                <span className="text-[11px] lg:text-xs font-bold text-[#576855] flex items-center gap-1.5"><DropletsIcon className="w-3.5 h-3.5 shrink-0" size={14} />{lang === 'ar' ? 'المقنن المائي' : 'Water need'}</span>
                <span className="font-black text-[#243023] block leading-tight text-xs lg:text-sm [unicode-bidi:isolate]">
                  {currentInspectSeason.season &&
                  finiteOrNull(currentInspectSeason.season.seasonalWaterNeedM3Ha) !== null ? (
                    <>
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                        ~{formatQuantity(convertPerArea(currentInspectSeason.season.seasonalWaterNeedM3Ha, 'hectare', areaUnit))}
                      </span>{' '}
                      {perAreaLabel('م³', 'm³', areaUnit, ar)}{lang === 'ar' ? ' (كتالوج)' : ' (catalog)'}
                    </>
                  ) : lang === 'ar' ? (
                    'غير متاح'
                  ) : (
                    'Unavailable'
                  )}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-2xl bg-white border border-[#384536]/8 space-y-1 lg:space-y-1.5">
                <span className="text-[11px] lg:text-xs font-bold text-[#576855] flex items-center gap-1.5"><LayersIcon className="w-3.5 h-3.5 shrink-0" size={14} />{lang === 'ar' ? 'التسميد والتربة' : 'Soil impact'}</span>
                <span className="font-bold text-[#2F6E3E] block leading-tight text-xs lg:text-sm [unicode-bidi:isolate]">
                  {finiteOrNull(currentInspectSeason.season?.soilNitrogenDeltaKgHa) !== null &&
                  currentInspectSeason.season.soilNitrogenDeltaKgHa !== 0 ? (
                    <>
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                        {currentInspectSeason.season.soilNitrogenDeltaKgHa > 0 ? '+' : ''}
                        {formatQuantity(convertPerArea(currentInspectSeason.season.soilNitrogenDeltaKgHa, 'hectare', areaUnit))}
                      </span>{' '}
                      {perAreaLabel('كجم N', 'kg N', areaUnit, ar)}
                    </>
                  ) : finiteOrNull(currentInspectSeason.season?.ureaBagsSavedPerFeddan) !== null &&
                    currentInspectSeason.season.ureaBagsSavedPerFeddan > 0 ? (
                    <>
                      {lang === 'ar' ? 'وفر ' : 'Saves '}
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                        {formatPerAreaValue(currentInspectSeason.season.ureaBagsSavedPerFeddan, areaUnit)}
                      </span>{' '}
                      {perAreaLabel('شيكارة يوريا', 'urea bags', areaUnit, ar)}
                    </>
                  ) : lang === 'ar' ? (
                    'لا رصيد نيتروجين محسوب'
                  ) : (
                    'No N credit computed'
                  )}
                </span>
              </div>
            </div>

            {(() => {
              const guidance = (currentInspectSeason.season as unknown as {
                fertilizerGuidance?: { noteAr?: string; noteEn?: string; requiresSoilAnalysis?: boolean };
              })?.fertilizerGuidance;
              if (!guidance) return null;
              return (
                <p className="text-xs text-[#576855] bg-[#FAF7F2] border border-[#384536]/8 p-3.5 rounded-2xl leading-relaxed [unicode-bidi:isolate]">
                  <span className="font-black text-[#243023] inline-flex items-center gap-1.5">
                    <InfoIcon className="w-3.5 h-3.5 shrink-0" size={14} />
                    {lang === 'ar' ? 'الأسمدة (إرشادي):' : 'Fertilizer (advisory):'}
                  </span>{' '}
                  {lang === 'ar' ? guidance.noteAr : guidance.noteEn}
                </p>
              );
            })()}

            {/* Transition Reason callout */}
            {currentInspectSeason.season?.transitionReasonAr && (
              <p className="text-xs text-[#576855] bg-white border border-[#384536]/8 p-3.5 rounded-2xl leading-relaxed [unicode-bidi:isolate]">
                <span className="font-bold text-[#384536] inline-flex items-center gap-1.5">
                  <LeafIcon className="w-3.5 h-3.5 shrink-0" size={14} />
                  {lang === 'ar' ? 'الأثر الزراعي:' : 'Agronomic impact:'}
                </span>{' '}
                {lang === 'ar' ? currentInspectSeason.season.transitionReasonAr : currentInspectSeason.season.transitionReasonEn}
              </p>
            )}
          </div>
        )}
      </div>

    </section>
  );
}
