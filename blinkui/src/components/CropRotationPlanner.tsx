'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { RotationStrategy, RotationSeason, Language } from '@/lib/types';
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
  const [selectedSeasonIdx, setSelectedSeasonIdx] = useState<number>(0);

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
      <section aria-label="Crop Rotation" className="w-full font-sans pb-12">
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

  // EGP figures either come from the engine's economics block or from a
  // fixed, undated 49 EGP/USD assumption applied to USD/ha. The second
  // path is labelled as such everywhere it is shown.
  const FX_EGP_PER_USD_ASSUMED = 49;
  const usdHaToEgpFeddan = (usdHa: number) =>
    Math.round(usdHa * (FX_EGP_PER_USD_ASSUMED / 2.38095));
  const fxNote = lang === 'ar'
    ? 'بسعر صرف افتراضي 49 ج/دولار غير مؤرخ'
    : 'at an assumed, undated 49 EGP/USD';
  const finiteOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;

  // Accurate Agronomic Economics: Next Season & 3-Year Cumulative
  const nextSeasonEcon = activeStrategy?.economics?.seasonal_economics?.[0];
  // No invented defaults: missing economics render as unavailable, and a
  // loss keeps its negative sign everywhere.
  const nextSeasonProfitFeddan =
    finiteOrNull(nextSeasonEcon?.net_profit_per_feddan_egp) ??
    (finiteOrNull(activeStrategy?.seasons?.[0]?.netIncomeUsdHa) !== null
      ? usdHaToEgpFeddan(activeStrategy.seasons[0].netIncomeUsdHa)
      : null);
  const cumulativeProfitFeddan =
    finiteOrNull(activeStrategy?.economics?.cumulative_net_profit_egp_feddan) ??
    (finiteOrNull(activeStrategy?.totalNetProfitUsdHa) !== null
      ? usdHaToEgpFeddan(activeStrategy.totalNetProfitUsdHa)
      : null);
  const profitUsesFxAssumption =
    finiteOrNull(nextSeasonEcon?.net_profit_per_feddan_egp) === null ||
    finiteOrNull(activeStrategy?.economics?.cumulative_net_profit_egp_feddan) === null;
  // Year rows use the same economics source as the cumulative total when
  // it exists, so the years sum to the headline instead of contradicting it.
  const seasonalEcon = activeStrategy?.economics?.seasonal_economics;
  const yearProfitEgpFeddan = (yearIdx: number, usdHa: number): number | null => {
    const a = finiteOrNull(seasonalEcon?.[yearIdx * 2]?.net_profit_per_feddan_egp);
    const b = finiteOrNull(seasonalEcon?.[yearIdx * 2 + 1]?.net_profit_per_feddan_egp);
    if (a !== null && b !== null) return a + b;
    return finiteOrNull(usdHa) !== null ? usdHaToEgpFeddan(usdHa) : null;
  };
  const formatSignedK = (value: number | null): string => {
    if (value === null || !Number.isFinite(value)) return lang === 'ar' ? 'غير متاح' : 'N/A';
    if (value === 0) return '0';
    // Below 10k the exact figure is shown: rounding 450 EGP (or a -450
    // loss) to "0k" hides both the amount and the sign.
    if (Math.abs(value) < 10000) {
      const rounded = Math.round(value);
      return `${rounded > 0 ? '+' : ''}${rounded.toLocaleString('en-US')}`;
    }
    const k = Math.round(value / 1000);
    return `${k > 0 ? '+' : ''}${k.toLocaleString('en-US')}k`;
  };
  const seasonProfitK = formatSignedK(nextSeasonProfitFeddan);
  const totalProfitK = formatSignedK(cumulativeProfitFeddan);
  const totalFarmK = cumulativeProfitFeddan === null
    ? (lang === 'ar' ? 'غير متاح' : 'N/A')
    : formatSignedK(cumulativeProfitFeddan * areaFeddan);
  const isSeasonLoss = (nextSeasonProfitFeddan ?? 0) < 0;
  const waterSavedPct = finiteOrNull(activeStrategy?.totalWaterSavedPercent);
  const soilHealthRaw = finiteOrNull(activeStrategy?.soilHealthIndexScore);
  const soilHealthScore =
    soilHealthRaw !== null && soilHealthRaw >= 0 && soilHealthRaw <= 100
      ? Math.round(soilHealthRaw)
      : null;

  // Verdict from the actual evaluated result, never fixed per tab.
  const computedVerdict = (() => {
    const profit = finiteOrNull(activeStrategy.totalNetProfitUsdHa);
    const risk = finiteOrNull(activeStrategy.avgFailureRiskPercent);
    if (profit === null) {
      return lang === 'ar'
        ? 'النتيجة الاقتصادية غير متاحة في بيانات المحرك.'
        : 'Economic result unavailable in engine data.';
    }
    const hasLegume = activeStrategy.seasons?.some((s) => s.crop.family === 'fabaceae');
    const deepRoot = activeStrategy.seasons?.some((s) => (s.crop.rootDepthMaxM || 0) >= 1.4);
    if (lang === 'ar') {
      return `${profit < 0 ? `خسارة تقديرية ${Math.abs(Math.round(profit)).toLocaleString('en-US')} دولار/هكتار` : `ربح تقديري ${Math.round(profit).toLocaleString('en-US')} دولار/هكتار`} عبر 3 سنوات بأسعار كتالوج غير موثقة؛ `
        + `${waterSavedPct === null ? 'توفير المياه غير متاح' : waterSavedPct > 0 ? `توفير مياه ${waterSavedPct}%` : waterSavedPct < 0 ? `مياه أعلى من خط الأساس ${Math.abs(waterSavedPct)}%` : 'مياه مساوية لخط الأساس'}؛ `
        + (risk === null ? 'مخاطر الفشل غير متاحة' : `مخاطر فشل نموذجية ${risk}%`)
        + `${hasLegume ? '؛ تتضمن بقوليات' : ''}${deepRoot ? '؛ تتضمن جذورًا عميقة في الكتالوج' : ''}.`;
    }
    return `${profit < 0 ? `Estimated loss ${Math.abs(Math.round(profit)).toLocaleString('en-US')} USD/ha` : `Estimated profit ${Math.round(profit).toLocaleString('en-US')} USD/ha`} over 3 years at unverified catalog prices; `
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
    const promptText = lang === 'ar'
      ? `يا باشمهندس، النظام رشحلي زراعة ${targetCrop} (${targetCultivar}) لأرضي في ${fieldName} (${Number(areaFeddan.toFixed(2))} فدان). قولي إيه أنسب ميعاد لبدر التقاوي وبرنامج التسميد والري؟`
      : `Based on the smart rotation recommendation for my farm in ${fieldName} (${Number(areaFeddan.toFixed(2))} feddans), the system suggested ${targetCrop} (${targetCultivar}). What are the optimal sowing window, fertilizer schedule, and water quota?`;

    router.push(`/chat?prompt=${encodeURIComponent(promptText)}&crop=${encodeURIComponent(targetCrop)}`);
  };

  return (
    <section aria-label="Crop Rotation" className="w-full space-y-6 font-sans select-none pb-12">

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
                  <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{Number(areaFeddan.toFixed(2))}</span>
                  <span>{lang === 'ar' ? 'فدان' : 'fed'}</span>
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
              ? (lang === 'ar' ? 'تنبيه مصدر النتائج: محاكاة محلية تقريبية، ليست مخرجات محرك Python.' : 'Source notice: approximate local simulation, not Python engine output.')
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
                <span className="text-[10px] lg:text-xs font-bold px-3 py-1 rounded-full bg-[#EFDFC8]/70 text-[#384536]">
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
                  <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{Number(areaFeddan.toFixed(2))}</span>
                  <span>{lang === 'ar' ? 'فدان' : 'feddans'}</span>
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
              {lang === 'ar' ? (isSeasonLoss ? 'صافي خسارة العروة (تقديري)' : 'صافي ربح العروة (تقديري)') : (isSeasonLoss ? 'Next season loss (est.)' : 'Next season profit (est.)')}
            </span>
            <div className={`flex items-baseline gap-1.5 text-2xl sm:text-3xl lg:text-4xl font-bold tabular-nums ${isSeasonLoss ? 'text-[#A8382B]' : 'text-[#2F6E3E]'}`}>
              <span dir="ltr" className="[unicode-bidi:isolate]">{seasonProfitK}</span>
              {nextSeasonProfitFeddan !== null && (
                <span className="text-xs lg:text-sm font-bold text-[#576855]">
                  {lang === 'ar' ? 'ج/فدان' : 'EGP/fed'}
                </span>
              )}
            </div>
            <p className="text-[11px] lg:text-xs text-[#576855] font-medium [unicode-bidi:isolate]">
              {lang === 'ar' ? 'إجمالي 3 سنوات: ' : '3-year total: '}
              <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{totalProfitK}</span>
              {lang === 'ar' ? ' ج/ف (' : '/fed ('}
              <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{totalFarmK}</span>
              {lang === 'ar' ? ' للمزرعة) بأسعار كتالوج غير موثقة' : ' farm) at unverified catalog prices'}
              {profitUsesFxAssumption ? ` · ${fxNote}` : ''}
            </p>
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
                    {Math.round(activeStrategy.totalWaterSavedM3Feddan).toLocaleString('en-US')}
                  </span>{' '}
                  {lang === 'ar' ? 'م³/فدان مقابل خط الأساس المعلن' : 'm³/fed vs the declared baseline'}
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
              title={lang === 'ar' ? 'ترتيب TOPSIS للبدائل المقيمة' : 'TOPSIS ranking of evaluated alternatives'}
            >
              <GaugeIcon className="w-4 h-4 shrink-0" size={16} />
              <span>{lang === 'ar' ? 'ترتيب TOPSIS' : 'TOPSIS rank'}</span>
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
                {lang === 'ar' ? 'ترتيب TOPSIS: ' : 'TOPSIS rank '}
                <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{strategyMeta.topsisRank}</span>
                {lang === 'ar' ? ' من ' : ' of '}
                <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{strategyMeta.alternativesEvaluated}</span>
                {lang === 'ar' ? ' بديلًا مقيّمًا' : ' evaluated alternatives'}
              </>
            ) : lang === 'ar' ? (
              'ترتيب TOPSIS للبدائل المقيمة'
            ) : (
              'TOPSIS ranking of evaluated alternatives'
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
                  <span className="px-3 py-1 rounded-full text-[10px] lg:text-xs bg-[#384536] text-[#F8F5EE] [unicode-bidi:isolate]">
                    {lang === 'ar' ? `السنة ${yr.year}` : `Year ${yr.year}`}
                  </span>
                  <span className={`inline-flex items-baseline gap-1 text-xs lg:text-sm font-bold tabular-nums ${(yearProfitEgpFeddan(yearIdx, yr.netIncomeUsdHa) ?? 0) < 0 ? 'text-[#A8382B]' : 'text-[#2F6E3E]'}`}>
                    <span dir="ltr" className="[unicode-bidi:isolate]">{formatSignedK(yearProfitEgpFeddan(yearIdx, yr.netIncomeUsdHa))}</span>
                    <span>{lang === 'ar' ? 'ج/ف/سنة تقديري' : 'EGP/fed/yr est.'}</span>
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
                      <span className={`text-[10px] ${isWinterSelected ? 'text-[#EDE6D9]' : 'text-[#576855]'}`}>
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
                      <span className={`text-[10px] ${isSummerSelected ? 'text-[#EDE6D9]' : 'text-[#576855]'}`}>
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
                <span className="text-[10px] lg:text-xs font-bold text-[#576855] block uppercase tracking-wider">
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
                <span className="text-[10px] lg:text-xs font-bold text-[#576855] flex items-center gap-1.5"><SunIcon className="w-3.5 h-3.5 shrink-0" size={14} />{lang === 'ar' ? 'ميعاد الزراعة' : 'Sowing window'}</span>
                <span className="font-black text-[#243023] block leading-tight text-xs lg:text-sm [unicode-bidi:isolate]">
                  {lang === 'ar' ? (inspectProfile?.sowingWindows?.deltaAr || 'غير متوفر في البيانات') : (inspectProfile?.sowingWindows?.optimalRangeEn || 'Not in data')}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-2xl bg-white border border-[#384536]/8 space-y-1 lg:space-y-1.5">
                <span className="text-[10px] lg:text-xs font-bold text-[#576855] flex items-center gap-1.5"><LeafIcon className="w-3.5 h-3.5 shrink-0" size={14} />{lang === 'ar' ? 'الصنف في الكتالوج' : 'Catalog cultivar'}</span>
                <span className="font-bold text-[#384536] block leading-tight text-xs lg:text-sm">
                  {inspectCultivar}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-2xl bg-white border border-[#384536]/8 space-y-1 lg:space-y-1.5">
                <span className="text-[10px] lg:text-xs font-bold text-[#576855] flex items-center gap-1.5"><DropletsIcon className="w-3.5 h-3.5 shrink-0" size={14} />{lang === 'ar' ? 'المقنن المائي' : 'Water need'}</span>
                <span className="font-black text-[#243023] block leading-tight text-xs lg:text-sm [unicode-bidi:isolate]">
                  {currentInspectSeason.season &&
                  finiteOrNull(currentInspectSeason.season.seasonalWaterNeedM3Ha) !== null ? (
                    <>
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                        ~{Math.round(currentInspectSeason.season.seasonalWaterNeedM3Ha / 2.38095).toLocaleString('en-US')}
                      </span>{' '}
                      {lang === 'ar' ? 'م³/فدان (كتالوج)' : 'm³/fed (catalog)'}
                    </>
                  ) : lang === 'ar' ? (
                    'غير متاح'
                  ) : (
                    'Unavailable'
                  )}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-2xl bg-white border border-[#384536]/8 space-y-1 lg:space-y-1.5">
                <span className="text-[10px] lg:text-xs font-bold text-[#576855] flex items-center gap-1.5"><LayersIcon className="w-3.5 h-3.5 shrink-0" size={14} />{lang === 'ar' ? 'التسميد والتربة' : 'Soil impact'}</span>
                <span className="font-bold text-[#2F6E3E] block leading-tight text-xs lg:text-sm [unicode-bidi:isolate]">
                  {finiteOrNull(currentInspectSeason.season?.soilNitrogenDeltaKgHa) !== null &&
                  currentInspectSeason.season.soilNitrogenDeltaKgHa !== 0 ? (
                    <>
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                        {currentInspectSeason.season.soilNitrogenDeltaKgHa > 0 ? '+' : ''}
                        {currentInspectSeason.season.soilNitrogenDeltaKgHa}
                      </span>{' '}
                      {lang === 'ar' ? 'كجم N/هكتار' : 'kg N/ha'}
                    </>
                  ) : finiteOrNull(currentInspectSeason.season?.ureaBagsSavedPerFeddan) !== null &&
                    currentInspectSeason.season.ureaBagsSavedPerFeddan > 0 ? (
                    <>
                      {lang === 'ar' ? 'وفر ' : 'Saves '}
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                        {currentInspectSeason.season.ureaBagsSavedPerFeddan}
                      </span>{' '}
                      {lang === 'ar' ? 'شيكارة يوريا/فدان' : 'urea bags/feddan'}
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
