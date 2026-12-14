'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { RotationStrategy, RotationSeason, Language } from '@/lib/types';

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
        <div className="rounded-3xl bg-white border border-[#1F5C36]/10 p-6 text-center space-y-2">
          <h2 className="text-base font-bold text-[#1A241C]">
            {lang === 'ar' ? 'نتائج الدورة الزراعية غير متاحة حاليًا' : 'Crop rotation results are currently unavailable'}
          </h2>
          <p className="text-xs text-[#5A6B5C]">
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

  // Accurate Agronomic Economics: Next Season & 3-Year Cumulative
  const nextSeasonEcon = activeStrategy?.economics?.seasonal_economics?.[0];
  // No invented defaults: missing economics render as unavailable, and a
  // loss keeps its negative sign everywhere.
  const nextSeasonProfitFeddan = nextSeasonEcon?.net_profit_per_feddan_egp
    ?? (activeStrategy?.seasons?.[0]?.netIncomeUsdHa !== undefined
      ? Math.round(activeStrategy.seasons[0].netIncomeUsdHa * (49 / 2.38095))
      : null);
  const cumulativeProfitFeddan = activeStrategy?.economics?.cumulative_net_profit_egp_feddan
    ?? (activeStrategy?.totalNetProfitUsdHa !== undefined
      ? Math.round(activeStrategy.totalNetProfitUsdHa * (49 / 2.38095))
      : null);
  const formatSignedK = (value: number | null): string => {
    if (value === null || !Number.isFinite(value)) return lang === 'ar' ? 'غير متاح' : 'N/A';
    const k = Math.round(value / 1000);
    return `${k > 0 ? '+' : ''}${k}k`;
  };
  const seasonProfitK = formatSignedK(nextSeasonProfitFeddan);
  const totalProfitK = formatSignedK(cumulativeProfitFeddan);
  const totalFarmK = cumulativeProfitFeddan === null
    ? (lang === 'ar' ? 'غير متاح' : 'N/A')
    : formatSignedK(cumulativeProfitFeddan * areaFeddan);
  const isSeasonLoss = (nextSeasonProfitFeddan ?? 0) < 0;
  const waterSavedPct = activeStrategy?.totalWaterSavedPercent ?? 0;
  const soilHealthScore = activeStrategy?.soilHealthIndexScore ?? null;

  // Verdict from the actual evaluated result, never fixed per tab.
  const computedVerdict = (() => {
    const profit = activeStrategy.totalNetProfitUsdHa;
    const hasLegume = activeStrategy.seasons?.some((s) => s.crop.family === 'fabaceae');
    const deepRoot = activeStrategy.seasons?.some((s) => (s.crop.rootDepthMaxM || 0) >= 1.4);
    if (lang === 'ar') {
      return `${profit < 0 ? `خسارة تقديرية ${Math.abs(Math.round(profit)).toLocaleString()} دولار/هكتار` : `ربح تقديري ${Math.round(profit).toLocaleString()} دولار/هكتار`} عبر 3 سنوات بأسعار كتالوج غير موثقة؛ `
        + `${waterSavedPct > 0 ? `توفير مياه ${waterSavedPct}%` : waterSavedPct < 0 ? `مياه أعلى من خط الأساس ${Math.abs(waterSavedPct)}%` : 'مياه مساوية لخط الأساس'}؛ `
        + `مخاطر فشل نموذجية ${activeStrategy.avgFailureRiskPercent}%`
        + `${hasLegume ? '؛ تتضمن بقوليات' : ''}${deepRoot ? '؛ تتضمن جذورًا عميقة في الكتالوج' : ''}.`;
    }
    return `${profit < 0 ? `Estimated loss ${Math.abs(Math.round(profit)).toLocaleString()} USD/ha` : `Estimated profit ${Math.round(profit).toLocaleString()} USD/ha`} over 3 years at unverified catalog prices; `
      + `${waterSavedPct > 0 ? `${waterSavedPct}% water saving` : waterSavedPct < 0 ? `${Math.abs(waterSavedPct)}% more water than baseline` : 'water equal to baseline'}; `
      + `model failure risk ${activeStrategy.avgFailureRiskPercent}%`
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
      ? `يا باشمهندس، النظام رشحلي زراعة ${targetCrop} (${targetCultivar}) لأرضي في ${fieldName} (${areaFeddan} فدان). قولي إيه أنسب ميعاد لبدر التقاوي وبرنامج التسميد والري؟`
      : `Based on the smart rotation recommendation for my farm in ${fieldName} (${areaFeddan} feddans), the system suggested ${targetCrop} (${targetCultivar}). What are the optimal sowing window, fertilizer schedule, and water quota?`;

    router.push(`/chat?prompt=${encodeURIComponent(promptText)}&crop=${encodeURIComponent(targetCrop)}`);
  };

  return (
    <section aria-label="Crop Rotation" className="w-full space-y-6 font-sans select-none pb-12">

      {/* =========================================================================
          1. CLEAN TOP STRIP: STRATEGY SWITCHER (AIRY & SIMPLE)
         ========================================================================= */}
      <div className="rounded-3xl bg-white border border-[#1F5C36]/10 p-4 sm:p-5 shadow-[0_4px_24px_rgba(56,69,54,0.04)] space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base sm:text-lg font-bold text-[#1A241C] flex items-center gap-1.5">
                <span></span>
                <span>{lang === 'ar' ? 'الدورة الزراعية الذكية' : 'Crop Succession'}</span>
              </h2>
              <span className="text-xs font-bold text-[#1F5C36] bg-[#EEF1EA] px-2.5 py-0.5 rounded-full">
                {fieldName} • {areaFeddan} {lang === 'ar' ? 'فدان' : 'fed'}
              </span>
            </div>
            <p className="text-xs text-[#5A6B5C] mt-0.5">
              {isLocalFallback
                ? (lang === 'ar' ? 'محاكاة محلية تقريبية في المتصفح — محرك Python غير متاح، والنتائج غير معايرة ميدانيًا' : 'Approximate local browser simulation — Python engine unavailable, results not field-calibrated')
                : (lang === 'ar' ? 'محاكاة نموذجية بمدخلات كتالوج غير معايرة ميدانيًا؛ ليست قياسًا ولا تحققًا ميدانيًا' : 'Model simulation from uncalibrated catalog inputs; not a measurement or field validation')}
            </p>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto">
            {/* Strategy Tabs */}
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-[#EEF1EA] border border-[#1F5C36]/10">
              {[
                { id: 'balanced', labelAr: 'متوازن ', labelEn: 'Balanced' },
                { id: 'water_saving', labelAr: 'موفّر ', labelEn: 'Water' },
                { id: 'current', labelAr: 'معتاد ', labelEn: 'Standard' },
              ].map((strat) => {
                const isSelected = selectedStrategyId === strat.id;
                return (
                  <button
                    key={strat.id}
                    onClick={() => onSelectStrategy(strat.id as any)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all text-center whitespace-nowrap ${
                      isSelected
                        ? 'bg-[#1F5C36] text-[#F7F8F5] shadow-sm'
                        : 'text-[#435144] hover:text-[#1A241C]'
                    }`}
                  >
                    {lang === 'ar' ? strat.labelAr : strat.labelEn}
                  </button>
                );
              })}
            </div>

            {/* Re-Tune Wizard Button */}
            {onOpenWizard && (
              <button
                onClick={onOpenWizard}
                className="p-2 rounded-2xl bg-[#EEF1EA] hover:bg-[#1F5C36] hover:text-[#F7F8F5] text-[#1A241C] text-xs font-bold transition-all shrink-0 active:scale-95 shadow-xs"
                title={lang === 'ar' ? 'تعديل محددات الأرض ونوع التربة' : 'Reconfigure Soil & Preferences'}
              >
                
              </button>
            )}
          </div>
        </div>

        {/* Optional Climate Stress Test Pills */}
        {(setWhatIfWaterCutPercent && setWhatIfHeatwaveC) && (
          <div className="pt-3 border-t border-[#1F5C36]/8 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[#435144] font-bold text-xs shrink-0">
               {lang === 'ar' ? 'اختبار الصمود المناخي:' : 'Climate Test:'}
            </span>
            <div className="flex flex-wrap gap-1.5">
              <button
                onClick={() => {
                  setWhatIfWaterCutPercent(0);
                  setWhatIfHeatwaveC(0);
                }}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${
                  whatIfWaterCutPercent === 0 && whatIfHeatwaveC === 0
                    ? 'bg-[#1F5C36] text-[#F7F8F5]'
                    : 'bg-[#F7F8F5] text-[#435144] border border-[#1F5C36]/10 hover:text-[#1A241C]'
                }`}
              >
                {lang === 'ar' ? 'معتدل ' : 'Baseline'}
              </button>

              <button
                onClick={() => setWhatIfWaterCutPercent(whatIfWaterCutPercent > 0 ? 0 : 25)}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${
                  whatIfWaterCutPercent > 0
                    ? 'bg-[#1F6B3A] text-white shadow-sm'
                    : 'bg-[#F7F8F5] text-[#435144] border border-[#1F5C36]/10 hover:text-[#1A241C]'
                }`}
              >
                {lang === 'ar' ? 'نقص مياه 25% ' : '-25% Water'}
              </button>

              <button
                onClick={() => setWhatIfHeatwaveC(whatIfHeatwaveC > 0 ? 0 : 3.0)}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${
                  whatIfHeatwaveC > 0
                    ? 'bg-[#B3261E] text-white shadow-sm'
                    : 'bg-[#F7F8F5] text-[#435144] border border-[#1F5C36]/10 hover:text-[#1A241C]'
                }`}
              >
                {lang === 'ar' ? 'موجة حارة ' : 'Heatwave'}
              </button>
            </div>
          </div>
        )}
      </div>

      {(isLocalFallback || (strategyMeta.warnings?.length || 0) > 0 || (strategyMeta.assumptions?.length || 0) > 0) && (
        <div className="rounded-2xl border border-amber-600/30 bg-amber-50 p-3.5 text-xs leading-relaxed text-[#435144] space-y-1">
          <p className="font-bold text-[#1A241C]">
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
      <div className="rounded-3xl bg-white border border-[#1F5C36]/10 p-5 sm:p-7 lg:p-8 shadow-[0_4px_24px_rgba(56,69,54,0.04)] space-y-6 lg:space-y-8">
        
        {/* Header: Recommended Crop with Icon */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4 lg:gap-5">
            <div className="w-16 h-16 sm:w-20 sm:h-20 lg:w-24 lg:h-24 rounded-2xl lg:rounded-3xl bg-[#F7F8F5] border border-[#1F5C36]/10 flex items-center justify-center text-4xl sm:text-5xl lg:text-6xl shadow-xs shrink-0">
              
            </div>

            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs lg:text-sm font-bold text-[#1F5C36]">
                  {lang === 'ar' ? 'المحصول المرشح للعروة القادمة' : 'Next Recommended Crop'}
                </span>
                <span className="text-[10px] lg:text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#EEF1EA] text-[#435144]">
                  {allSeasons[0]?.seasonType === 'winter' ? (lang === 'ar' ? 'عروة شتوية ' : 'Winter') : (lang === 'ar' ? 'عروة صيفية ' : 'Summer')}
                </span>
              </div>
              <h3 className="text-2xl sm:text-3xl lg:text-4xl xl:text-5xl font-bold text-[#1A241C] mt-0.5">
                {recommendedCropName}
              </h3>
              <p className="text-xs lg:text-sm text-[#5A6B5C] font-semibold mt-0.5">
                {cultivarName} • {areaFeddan} {lang === 'ar' ? 'فدان' : 'feddans'}
              </p>
            </div>
          </div>

          {/* Quick Rationale Callout */}
          <div className="max-w-xs lg:max-w-sm text-xs lg:text-sm text-[#435144] bg-[#F7F8F5] p-3.5 lg:p-4 rounded-2xl border border-[#1F5C36]/8 leading-relaxed">
            <span className="font-bold text-[#1F5C36] block mb-0.5"> {lang === 'ar' ? 'سبب الترشيح:' : 'Why:'}</span>
            {agronomicVerdict}
          </div>
        </div>

        {/* 3 Metric Pillars: Spacious & Uncluttered */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 lg:gap-6 pt-2">
          
          <div className="rounded-2xl lg:rounded-3xl bg-[#F7F8F5] p-4 lg:p-6 border border-[#1F5C36]/8 space-y-1 lg:space-y-2">
            <span className="text-xs lg:text-sm font-bold text-[#435144] block"> {lang === 'ar' ? (isSeasonLoss ? 'صافي خسارة العروة (تقديري)' : 'صافي ربح العروة (تقديري)') : (isSeasonLoss ? 'Next Season Loss (est.)' : 'Next Season Profit (est.)')}</span>
            <div className={`text-2xl sm:text-3xl lg:text-4xl font-bold font-mono ${isSeasonLoss ? 'text-[#B3261E]' : 'text-[#1F6B3A]'}`}>
              {seasonProfitK}
              <span className="text-xs lg:text-sm font-sans font-bold text-[#435144] mr-1.5 rtl:mr-1.5 rtl:ml-0">
                {lang === 'ar' ? 'ج/فدان' : 'EGP/fed'}
              </span>
            </div>
            <p className="text-[11px] lg:text-xs text-[#5A6B5C] font-medium">
              {lang === 'ar' ? `إجمالي ٣ سنوات: ${totalProfitK} ج/ف (${totalFarmK} للمزرعة) بأسعار كتالوج غير موثقة` : `3-Yr Total: ${totalProfitK}/fed (${totalFarmK} farm) at unverified catalog prices`}
            </p>
          </div>

          <div className="rounded-2xl lg:rounded-3xl bg-[#F7F8F5] p-4 lg:p-6 border border-[#1F5C36]/8 space-y-1 lg:space-y-2">
            <span className="text-xs lg:text-sm font-bold text-[#435144] block"> {lang === 'ar' ? 'ترشيد المياه' : 'Water Saved'}</span>
            <div className={`text-2xl sm:text-3xl lg:text-4xl font-bold font-mono ${waterSavedPct < 0 ? 'text-[#B3261E]' : 'text-[#1F5C36]'}`}>
              {waterSavedPct > 0
                ? (lang === 'ar' ? `وفر ${waterSavedPct}%` : `Save ${waterSavedPct}%`)
                : waterSavedPct < 0
                ? (lang === 'ar' ? `أعلى ${Math.abs(waterSavedPct)}%` : `${Math.abs(waterSavedPct)}% more`)
                : (lang === 'ar' ? 'مساوٍ للأساس' : 'Equal to baseline')}
            </div>
            <p className="text-[11px] lg:text-xs text-[#5A6B5C] font-medium">
              {lang === 'ar'
                ? `${activeStrategy.totalWaterSavedM3Feddan.toLocaleString()} م³/فدان مقابل خط الأساس المعلن`
                : `${activeStrategy.totalWaterSavedM3Feddan.toLocaleString()} m³/fed vs the declared baseline`}
            </p>
          </div>

          <div className="rounded-2xl lg:rounded-3xl bg-[#F7F8F5] p-4 lg:p-6 border border-[#1F5C36]/8 space-y-1 lg:space-y-2">
            <span className="text-xs lg:text-sm font-bold text-[#435144] block"> {lang === 'ar' ? 'مؤشر خصوبة التربة' : 'Soil Health'}</span>
            <div className="text-2xl sm:text-3xl lg:text-4xl font-bold font-mono text-[#1F5C36]">
              {soilHealthScore === null ? (lang === 'ar' ? 'غير متاح' : 'N/A') : `${soilHealthScore}%`}
            </div>
            <p className="text-[11px] lg:text-xs text-[#5A6B5C] font-medium">
              {lang === 'ar' ? 'مؤشر نموذجي غير معاير من خصائص الدورة' : 'Uncalibrated model index from rotation properties'}
            </p>
          </div>

        </div>

        {/* CTAs: Consult Advisor + TOPSIS */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
          <button
            onClick={() => handleAskAgronomist()}
            className="sm:col-span-3 py-3.5 px-6 rounded-2xl bg-[#1F5C36] hover:bg-[#184A2B] active:scale-[0.99] text-[#F7F8F5] text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all"
          >
            <span></span>
            <span>{lang === 'ar' ? `استشر المرشد الذكي في زراعة ${recommendedCropName}` : `Consult AI on Planting ${recommendedCropName}`}</span>
            <span></span>
          </button>

          {onOpenScienceModal && (
            <button
              onClick={() => onOpenScienceModal('topsis')}
              className="py-3.5 px-4 rounded-2xl bg-[#EEF1EA] hover:bg-[#E3E8DE] text-[#1F5C36] text-xs font-bold transition-all flex items-center justify-center gap-1.5 active:scale-95 shadow-xs"
              title={lang === 'ar' ? 'ترتيب TOPSIS للبدائل المقيمة' : 'TOPSIS ranking of evaluated alternatives'}
            >
              <span></span>
              <span>{lang === 'ar' ? 'ترتيب TOPSIS' : 'TOPSIS Rank'}</span>
            </button>
          )}
        </div>

      </div>

      {/* =========================================================================
          3. INTERACTIVE 3-YEAR / 6-SEASON ROADMAP & CROP BLUEPRINT
         ========================================================================= */}
      <div className="rounded-3xl bg-white border border-[#1F5C36]/10 p-5 sm:p-6 lg:p-8 shadow-[0_4px_24px_rgba(56,69,54,0.04)] space-y-4 lg:space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm sm:text-base lg:text-lg font-bold text-[#1A241C] flex items-center gap-2">
              <span></span>
              <span>{lang === 'ar' ? 'خطة تعاقب المحاصيل لـ ٣ سنوات (٦ مواسم)' : '3-Year Succession Roadmap (6 Seasons)'}</span>
            </h3>
            <p className="text-xs lg:text-sm text-[#5A6B5C] mt-0.5">
              {lang === 'ar' ? 'اضغط على أي عروة للاطلاع على دليل التسميد، التقاوي، ومواعيد الزراعة' : 'Click any season to view sowing dates, cultivars & fertilizer plan'}
            </p>
          </div>
          <span className="text-[11px] lg:text-xs font-bold text-[#1F5C36] bg-[#EEF1EA] px-3 py-1 rounded-full self-start sm:self-auto">
            {strategyMeta.topsisRank && strategyMeta.alternativesEvaluated
              ? (lang === 'ar'
                ? `ترتيب TOPSIS: ${strategyMeta.topsisRank} من ${strategyMeta.alternativesEvaluated} بديلًا مقيّمًا`
                : `TOPSIS rank ${strategyMeta.topsisRank} of ${strategyMeta.alternativesEvaluated} evaluated alternatives`)
              : (lang === 'ar' ? 'ترتيب TOPSIS للبدائل المقيمة' : 'TOPSIS ranking of evaluated alternatives')}
          </span>
        </div>

        {/* 3 Years Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 lg:gap-5 pt-1">
          {activeStrategy?.years?.map((yr) => {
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
                className="p-3.5 lg:p-5 rounded-2xl lg:rounded-3xl border border-[#1F5C36]/10 bg-[#F7F8F5] space-y-2.5 lg:space-y-3.5"
              >
                <div className="flex items-center justify-between text-xs lg:text-sm font-bold">
                  <span className="px-2.5 py-0.5 rounded-lg text-[10px] lg:text-xs bg-[#1F5C36] text-[#F7F8F5]">
                    {lang === 'ar' ? `السنة ${yr.year}` : `Year ${yr.year}`}
                  </span>
                  <span className={`font-mono text-xs lg:text-sm font-bold ${yr.netIncomeUsdHa < 0 ? 'text-[#B3261E]' : 'text-[#1F6B3A]'}`}>
                    {formatSignedK(Math.round(yr.netIncomeUsdHa * (49 / 2.38095)))} {lang === 'ar' ? 'ج/ف/سنة تقديري' : 'EGP/fed/yr est.'}
                  </span>
                </div>

                {/* Season Buttons */}
                <div className="space-y-1.5 lg:space-y-2 text-xs lg:text-sm">
                  {winterSeason && (
                    <button
                      onClick={() => setSelectedSeasonIdx(winterIdx)}
                      className={`w-full flex items-center justify-between p-2.5 rounded-xl border text-start transition-all ${
                        isWinterSelected
                          ? 'bg-[#1F5C36] text-[#F7F8F5] border-[#1F5C36] shadow-sm font-bold'
                          : 'bg-white hover:bg-[#EEF1EA]/50 text-[#1A241C] border-[#1F5C36]/10'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span></span>
                        <span>{winterName}</span>
                      </span>
                      <span className={`text-[10px] ${isWinterSelected ? 'text-[#EEF1EA]' : 'text-[#5A6B5C]'}`}>
                        {lang === 'ar' ? 'شتوي' : 'Winter'}
                      </span>
                    </button>
                  )}

                  {summerSeason && (
                    <button
                      onClick={() => setSelectedSeasonIdx(summerIdx)}
                      className={`w-full flex items-center justify-between p-2.5 rounded-xl border text-start transition-all ${
                        isSummerSelected
                          ? 'bg-[#1F5C36] text-[#F7F8F5] border-[#1F5C36] shadow-sm font-bold'
                          : 'bg-white hover:bg-[#EEF1EA]/50 text-[#1A241C] border-[#1F5C36]/10'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span></span>
                        <span>{summerName}</span>
                      </span>
                      <span className={`text-[10px] ${isSummerSelected ? 'text-[#EEF1EA]' : 'text-[#5A6B5C]'}`}>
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
          <div className="p-4 sm:p-5 lg:p-6 rounded-2xl lg:rounded-3xl bg-[#EEF1EA]/50 border border-[#1F5C36]/15 space-y-3.5 lg:space-y-4 mt-2 animate-fadeIn">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#1F5C36]/10 pb-3">
              <div>
                <span className="text-[10px] lg:text-xs font-bold text-[#5A6B5C] block uppercase tracking-wider">
                  {lang === 'ar' ? 'الدليل الإرشادي للعروة المختارة' : 'Agronomic Blueprint'}
                </span>
                <h4 className="text-base sm:text-lg lg:text-xl font-bold text-[#1A241C] flex items-center gap-2">
                  <span>{currentInspectSeason.seasonType === 'winter' ? '' : ''}</span>
                  <span>{inspectCropName}</span>
                  <span className="text-xs lg:text-sm font-bold text-[#1F5C36] bg-white px-3 py-0.5 rounded-full border border-[#1F5C36]/10">
                    {inspectCultivar}
                  </span>
                </h4>
              </div>

              <button
                onClick={() => handleAskAgronomist(inspectCropName, inspectCultivar)}
                className="self-start sm:self-auto px-5 py-2.5 rounded-xl bg-[#1F5C36] hover:bg-[#184A2B] text-[#F7F8F5] text-xs lg:text-sm font-bold active:scale-95 transition-all shadow-xs"
              >
                {lang === 'ar' ? `استشر المرشد في ${inspectCropName} ` : `Ask Advisor `}
              </button>
            </div>

            {/* 4 Pillars of Agronomic Blueprint */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2.5 lg:gap-4 text-xs lg:text-sm">
              <div className="p-3.5 lg:p-4 rounded-xl lg:rounded-2xl bg-white border border-[#1F5C36]/10 space-y-1 lg:space-y-1.5">
                <span className="text-[10px] lg:text-xs font-bold text-[#5A6B5C] block"> {lang === 'ar' ? 'ميعاد الزراعة' : 'Sowing Window'}</span>
                <span className="font-bold text-[#1A241C] block leading-tight text-xs lg:text-sm">
                  {lang === 'ar' ? (inspectProfile?.sowingWindows?.deltaAr || 'غير متوفر في البيانات') : (inspectProfile?.sowingWindows?.optimalRangeEn || 'Not in data')}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-xl lg:rounded-2xl bg-white border border-[#1F5C36]/10 space-y-1 lg:space-y-1.5">
                <span className="text-[10px] lg:text-xs font-bold text-[#5A6B5C] block"> {lang === 'ar' ? 'الصنف في الكتالوج' : 'Catalog Cultivar'}</span>
                <span className="font-bold text-[#1F5C36] block leading-tight text-xs lg:text-sm">
                  {inspectCultivar}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-xl lg:rounded-2xl bg-white border border-[#1F5C36]/10 space-y-1 lg:space-y-1.5">
                <span className="text-[10px] lg:text-xs font-bold text-[#5A6B5C] block"> {lang === 'ar' ? 'المقنن المائي' : 'Water Need'}</span>
                <span className="font-bold text-[#1A241C] block leading-tight text-xs lg:text-sm">
                  {currentInspectSeason.season ? `~${Math.round(currentInspectSeason.season.seasonalWaterNeedM3Ha / 2.38).toLocaleString()} ${lang === 'ar' ? 'م³/فدان (كتالوج)' : 'm³/fed (catalog)'}` : (lang === 'ar' ? 'غير متاح' : 'Unavailable')}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-xl lg:rounded-2xl bg-white border border-[#1F5C36]/10 space-y-1 lg:space-y-1.5">
                <span className="text-[10px] lg:text-xs font-bold text-[#5A6B5C] block"> {lang === 'ar' ? 'التسميد والتربة' : 'Soil Impact'}</span>
                <span className="font-bold text-[#1F6B3A] block leading-tight text-xs lg:text-sm">
                  {currentInspectSeason.season?.soilNitrogenDeltaKgHa && currentInspectSeason.season.soilNitrogenDeltaKgHa > 0
                    ? `+${currentInspectSeason.season.soilNitrogenDeltaKgHa} ${lang === 'ar' ? 'كجم N/هكتار' : 'kg N/ha'}`
                    : currentInspectSeason.season?.ureaBagsSavedPerFeddan && currentInspectSeason.season.ureaBagsSavedPerFeddan > 0
                    ? (lang === 'ar' ? `وفر ${currentInspectSeason.season.ureaBagsSavedPerFeddan} شيكارة يوريا` : `Saves ${currentInspectSeason.season.ureaBagsSavedPerFeddan} urea bags`)
                    : (lang === 'ar' ? 'لا رصيد نيتروجين محسوب' : 'No N credit computed')}
                </span>
              </div>
            </div>

            {(() => {
              const guidance = (currentInspectSeason.season as unknown as {
                fertilizerGuidance?: { noteAr?: string; noteEn?: string; requiresSoilAnalysis?: boolean };
              })?.fertilizerGuidance;
              if (!guidance) return null;
              return (
                <p className="text-xs text-[#435144] bg-amber-50 p-2.5 rounded-xl border border-amber-600/20 leading-relaxed">
                  <span className="font-bold text-[#1A241C]"> {lang === 'ar' ? 'الأسمدة (إرشادي):' : 'Fertilizer (advisory):'}</span>{' '}
                  {lang === 'ar' ? guidance.noteAr : guidance.noteEn}
                </p>
              );
            })()}

            {/* Transition Reason callout */}
            {currentInspectSeason.season?.transitionReasonAr && (
              <p className="text-xs text-[#435144] bg-white p-2.5 rounded-xl border border-[#1F5C36]/8 leading-relaxed">
                <span className="font-bold text-[#1F5C36]"> {lang === 'ar' ? 'الأثر الزراعي:' : 'Agronomic Impact:'}</span>{' '}
                {lang === 'ar' ? currentInspectSeason.season.transitionReasonAr : currentInspectSeason.season.transitionReasonEn}
              </p>
            )}
          </div>
        )}
      </div>

    </section>
  );
}
