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
      <div className="rounded-3xl bg-white border border-[#384536]/10 p-4 sm:p-5 shadow-[0_4px_24px_rgba(56,69,54,0.04)] space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base sm:text-lg font-black text-[#243023] flex items-center gap-1.5">
                <span></span>
                <span>{lang === 'ar' ? 'الدورة الزراعية الذكية' : 'Crop Succession'}</span>
              </h2>
              <span className="text-xs font-bold text-[#384536] bg-[#EDE6D9] px-2.5 py-0.5 rounded-full">
                {fieldName} • <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{areaFeddan}</span> {lang === 'ar' ? 'فدان' : 'fed'}
              </span>
            </div>
            <p className="text-xs text-[#576855] mt-0.5">
              {isLocalFallback
                ? (lang === 'ar' ? 'محاكاة محلية تقريبية في المتصفح — محرك Python غير متاح، والنتائج غير معايرة ميدانيًا' : 'Approximate local browser simulation — Python engine unavailable, results not field-calibrated')
                : (lang === 'ar' ? 'محاكاة نموذجية بمدخلات كتالوج غير معايرة ميدانيًا؛ ليست قياسًا ولا تحققًا ميدانيًا' : 'Model simulation from uncalibrated catalog inputs; not a measurement or field validation')}
            </p>
          </div>

          <div className="flex max-w-full flex-wrap items-center gap-2 self-start sm:self-auto">
            {/* Strategy Tabs */}
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-[#EDE6D9] border border-[#384536]/10">
              {[
                { id: 'balanced', labelAr: 'متوازن ⚖️', labelEn: 'Balanced' },
                { id: 'water_saving', labelAr: 'موفّر 💧', labelEn: 'Water' },
                { id: 'current', labelAr: 'معتاد 🔄', labelEn: 'Standard' },
              ].map((strat) => {
                const isSelected = selectedStrategyId === strat.id;
                return (
                  <button
                    key={strat.id}
                    onClick={() => onSelectStrategy(strat.id as any)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all text-center whitespace-nowrap ${
                      isSelected
                        ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold'
                        : 'text-[#576855] hover:text-[#243023]'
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
                className="p-2 rounded-2xl bg-[#EDE6D9] hover:bg-[#384536] hover:text-[#FAF7F2] text-[#243023] shadow-xs text-xs font-bold transition-all shrink-0 active:scale-95"
                title={lang === 'ar' ? 'تعديل محددات الأرض ونوع التربة' : 'Reconfigure Soil & Preferences'}
              >
                ⚙️
              </button>
            )}
          </div>
        </div>

        {/* Optional Climate Stress Test Pills */}
        {(setWhatIfWaterCutPercent && setWhatIfHeatwaveC) && (
          <div className="pt-3 border-t border-[#384536]/8 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-[#576855] font-bold text-xs shrink-0">
              🧪 {lang === 'ar' ? 'اختبار الصمود المناخي:' : 'Climate Test:'}
            </span>
            <div className="flex flex-wrap gap-1.5">
              <button
                onClick={() => {
                  setWhatIfWaterCutPercent(0);
                  setWhatIfHeatwaveC(0);
                }}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${
                  whatIfWaterCutPercent === 0 && whatIfHeatwaveC === 0
                    ? 'bg-[#384536] text-[#FAF7F2]'
                    : 'bg-[#FAF7F2] text-[#576855] border border-[#384536]/10 hover:text-[#243023]'
                }`}
              >
                {lang === 'ar' ? 'معتدل 🌤️' : 'Baseline'}
              </button>

              <button
                onClick={() => setWhatIfWaterCutPercent(whatIfWaterCutPercent > 0 ? 0 : 25)}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${
                  whatIfWaterCutPercent > 0
                    ? 'bg-[#2F6E3E] text-white shadow-sm'
                    : 'bg-[#FAF7F2] text-[#576855] border border-[#384536]/10 hover:text-[#243023]'
                }`}
              >
                {lang === 'ar' ? 'نقص مياه 25% 💧' : '-25% Water'}
              </button>

              <button
                onClick={() => setWhatIfHeatwaveC(whatIfHeatwaveC > 0 ? 0 : 3.0)}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition-all ${
                  whatIfHeatwaveC > 0
                    ? 'bg-[#A8382B] text-white shadow-sm'
                    : 'bg-[#FAF7F2] text-[#576855] border border-[#384536]/10 hover:text-[#243023]'
                }`}
              >
                {lang === 'ar' ? 'موجة حارة 🔥' : 'Heatwave'}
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
            <div className="w-16 h-16 sm:w-20 sm:h-20 lg:w-24 lg:h-24 rounded-2xl lg:rounded-3xl bg-[#FAF7F2] border border-[#384536]/10 shadow-xs flex items-center justify-center text-4xl sm:text-5xl lg:text-6xl shrink-0">
              
            </div>

            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs lg:text-sm font-bold text-[#384536]">
                  {lang === 'ar' ? 'المحصول المرشح للعروة القادمة' : 'Next Recommended Crop'}
                </span>
                <span className="text-[10px] lg:text-xs font-bold px-3 py-1 rounded-full bg-[#EFDFC8]/70 text-[#384536]">
                  {allSeasons[0]?.seasonType === 'winter' ? (lang === 'ar' ? 'عروة شتوية ' : 'Winter') : (lang === 'ar' ? 'عروة صيفية ' : 'Summer')}
                </span>
              </div>
              <h3 className="text-2xl sm:text-3xl lg:text-4xl xl:text-5xl font-black text-[#243023] mt-0.5">
                {recommendedCropName}
              </h3>
              <p className="text-xs lg:text-sm text-[#576855] font-semibold mt-0.5">
                {cultivarName} • <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{areaFeddan}</span> {lang === 'ar' ? 'فدان' : 'feddans'}
              </p>
            </div>
          </div>

          {/* Quick Rationale Callout */}
          <div className="max-w-xs lg:max-w-sm text-xs lg:text-sm text-[#576855] bg-[#FAF7F2] p-3.5 lg:p-4 rounded-2xl border border-[#384536]/8 leading-relaxed [unicode-bidi:isolate]">
            <span className="font-bold text-[#384536] block mb-0.5">💡 {lang === 'ar' ? 'سبب الترشيح:' : 'Why:'}</span>
            {agronomicVerdict}
          </div>
        </div>

        {/* 3 Metric Pillars: Spacious & Uncluttered */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 lg:gap-6 pt-2">
          
          <div className="rounded-2xl lg:rounded-3xl bg-[#FAF7F2] p-4 lg:p-6 border border-[#384536]/8 space-y-1 lg:space-y-2">
            <span className="text-xs lg:text-sm font-bold text-[#576855] block">💰 {lang === 'ar' ? (isSeasonLoss ? 'صافي خسارة العروة (تقديري)' : 'صافي ربح العروة (تقديري)') : (isSeasonLoss ? 'Next Season Loss (est.)' : 'Next Season Profit (est.)')}</span>
            <div dir="ltr" className={`text-2xl sm:text-3xl lg:text-4xl font-bold tabular-nums text-start [unicode-bidi:isolate] ${isSeasonLoss ? 'text-[#A8382B]' : 'text-[#2F6E3E]'}`}>
              {seasonProfitK}
              <span className="text-xs lg:text-sm font-sans font-bold text-[#576855] mr-1.5 rtl:mr-1.5 rtl:ml-0">
                {lang === 'ar' ? 'ج/فدان' : 'EGP/fed'}
              </span>
            </div>
            <p className="text-[11px] lg:text-xs text-[#576855] font-medium [unicode-bidi:isolate]">
              {lang === 'ar' ? `إجمالي ٣ سنوات: ${totalProfitK} ج/ف (${totalFarmK} للمزرعة) بأسعار كتالوج غير موثقة` : `3-Yr Total: ${totalProfitK}/fed (${totalFarmK} farm) at unverified catalog prices`}
            </p>
          </div>

          <div className="rounded-2xl lg:rounded-3xl bg-[#FAF7F2] p-4 lg:p-6 border border-[#384536]/8 space-y-1 lg:space-y-2">
            <span className="text-xs lg:text-sm font-bold text-[#576855] block">💧 {lang === 'ar' ? 'ترشيد المياه' : 'Water Saved'}</span>
            <div className={`text-2xl sm:text-3xl lg:text-4xl font-bold tabular-nums [unicode-bidi:isolate] ${waterSavedPct < 0 ? 'text-[#A8382B]' : 'text-[#384536]'}`}>
              {waterSavedPct > 0
                ? (lang === 'ar' ? `وفر ${waterSavedPct}%` : `Save ${waterSavedPct}%`)
                : waterSavedPct < 0
                ? (lang === 'ar' ? `أعلى ${Math.abs(waterSavedPct)}%` : `${Math.abs(waterSavedPct)}% more`)
                : (lang === 'ar' ? 'مساوٍ للأساس' : 'Equal to baseline')}
            </div>
            <p className="text-[11px] lg:text-xs text-[#576855] font-medium [unicode-bidi:isolate]">
              {lang === 'ar'
                ? `${activeStrategy.totalWaterSavedM3Feddan.toLocaleString()} م³/فدان مقابل خط الأساس المعلن`
                : `${activeStrategy.totalWaterSavedM3Feddan.toLocaleString()} m³/fed vs the declared baseline`}
            </p>
          </div>

          <div className="rounded-2xl lg:rounded-3xl bg-[#FAF7F2] p-4 lg:p-6 border border-[#384536]/8 space-y-1 lg:space-y-2">
            <span className="text-xs lg:text-sm font-bold text-[#576855] block">🌱 {lang === 'ar' ? 'مؤشر خصوبة التربة' : 'Soil Health'}</span>
            <div dir="ltr" className="text-2xl sm:text-3xl lg:text-4xl font-bold tabular-nums text-start text-[#384536] [unicode-bidi:isolate]">
              {soilHealthScore === null ? (lang === 'ar' ? 'غير متاح' : 'N/A') : `${soilHealthScore}%`}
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
            className="sm:col-span-3 py-3 px-6 rounded-2xl bg-[#384536] hover:bg-[#253024] active:scale-95 text-[#FAF7F2] text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all"
          >
            <span></span>
            <span>{lang === 'ar' ? `استشر المرشد الذكي في زراعة ${recommendedCropName}` : `Consult AI on Planting ${recommendedCropName}`}</span>
            <span></span>
          </button>

          {onOpenScienceModal && (
            <button
              onClick={() => onOpenScienceModal('topsis')}
              className="py-3 px-4 rounded-2xl bg-[#EDE6D9] hover:bg-[#E4DBCB] text-[#243023] border border-[#384536]/10 shadow-sm text-xs font-bold transition-all flex items-center justify-center gap-1.5 active:scale-95"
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
      <div className="rounded-3xl bg-white border border-[#384536]/10 p-4 sm:p-5 lg:p-6 shadow-[0_4px_24px_rgba(56,69,54,0.04)] space-y-5 lg:space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-sm sm:text-base lg:text-lg font-black text-[#243023] flex items-center gap-2">
              <span></span>
              <span>{lang === 'ar' ? 'خطة تعاقب المحاصيل لـ ٣ سنوات (٦ مواسم)' : '3-Year Succession Roadmap (6 Seasons)'}</span>
            </h3>
            <p className="text-xs lg:text-sm text-[#576855] mt-0.5">
              {lang === 'ar' ? 'اضغط على أي عروة للاطلاع على دليل التسميد، التقاوي، ومواعيد الزراعة' : 'Click any season to view sowing dates, cultivars & fertilizer plan'}
            </p>
          </div>
          <span className="text-[11px] lg:text-xs font-bold text-[#384536] bg-[#EDE6D9] px-2.5 py-0.5 rounded-full self-start sm:self-auto [unicode-bidi:isolate]">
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
                className="p-4 lg:p-5 rounded-2xl bg-[#FAF7F2] border border-[#384536]/8 space-y-3 lg:space-y-3.5"
              >
                <div className="flex items-center justify-between text-xs lg:text-sm font-bold">
                  <span className="px-3 py-1 rounded-full text-[10px] lg:text-xs bg-[#384536] text-[#F8F5EE] [unicode-bidi:isolate]">
                    {lang === 'ar' ? `السنة ${yr.year}` : `Year ${yr.year}`}
                  </span>
                  <span className={`text-xs lg:text-sm font-bold tabular-nums [unicode-bidi:isolate] ${yr.netIncomeUsdHa < 0 ? 'text-[#A8382B]' : 'text-[#2F6E3E]'}`}>
                    {formatSignedK(Math.round(yr.netIncomeUsdHa * (49 / 2.38095)))} {lang === 'ar' ? 'ج/ف/سنة تقديري' : 'EGP/fed/yr est.'}
                  </span>
                </div>

                {/* Season Buttons */}
                <div className="space-y-1.5 lg:space-y-2 text-xs lg:text-sm">
                  {winterSeason && (
                    <button
                      onClick={() => setSelectedSeasonIdx(winterIdx)}
                      className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-2xl text-start transition-all ${
                        isWinterSelected
                          ? 'bg-[#384536] text-[#F8F5EE] shadow-[0_8px_22px_rgba(56,69,54,0.20)] font-bold'
                          : 'bg-white hover:bg-[#EDE6D9]/50 text-[#243023] border border-[#384536]/10 shadow-xs'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span></span>
                        <span>{winterName}</span>
                      </span>
                      <span className={`text-[10px] ${isWinterSelected ? 'text-[#EDE6D9]' : 'text-[#576855]'}`}>
                        {lang === 'ar' ? 'شتوي' : 'Winter'}
                      </span>
                    </button>
                  )}

                  {summerSeason && (
                    <button
                      onClick={() => setSelectedSeasonIdx(summerIdx)}
                      className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-2xl text-start transition-all ${
                        isSummerSelected
                          ? 'bg-[#384536] text-[#F8F5EE] shadow-[0_8px_22px_rgba(56,69,54,0.20)] font-bold'
                          : 'bg-white hover:bg-[#EDE6D9]/50 text-[#243023] border border-[#384536]/10 shadow-xs'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        <span></span>
                        <span>{summerName}</span>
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
                <h4 className="text-base sm:text-lg lg:text-xl font-black text-[#243023] flex items-center gap-2">
                  <span>{currentInspectSeason.seasonType === 'winter' ? '' : ''}</span>
                  <span>{inspectCropName}</span>
                  <span className="text-xs lg:text-sm font-bold text-[#384536] bg-[#EDE6D9] px-2.5 py-0.5 rounded-full">
                    {inspectCultivar}
                  </span>
                </h4>
              </div>

              <button
                onClick={() => handleAskAgronomist(inspectCropName, inspectCultivar)}
                className="self-start sm:self-auto px-5 py-2.5 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs lg:text-sm font-bold active:scale-95 transition-all shadow-sm"
              >
                {lang === 'ar' ? `استشر المرشد في ${inspectCropName} ` : `Ask Advisor `}
              </button>
            </div>

            {/* 4 Pillars of Agronomic Blueprint */}
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-2.5 lg:gap-4 text-xs lg:text-sm">
              <div className="p-3.5 lg:p-4 rounded-2xl bg-white border border-[#384536]/8 space-y-1 lg:space-y-1.5">
                <span className="text-[10px] lg:text-xs font-bold text-[#576855] block"> {lang === 'ar' ? 'ميعاد الزراعة' : 'Sowing Window'}</span>
                <span className="font-black text-[#243023] block leading-tight text-xs lg:text-sm [unicode-bidi:isolate]">
                  {lang === 'ar' ? (inspectProfile?.sowingWindows?.deltaAr || 'غير متوفر في البيانات') : (inspectProfile?.sowingWindows?.optimalRangeEn || 'Not in data')}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-2xl bg-white border border-[#384536]/8 space-y-1 lg:space-y-1.5">
                <span className="text-[10px] lg:text-xs font-bold text-[#576855] block"> {lang === 'ar' ? 'الصنف في الكتالوج' : 'Catalog Cultivar'}</span>
                <span className="font-bold text-[#384536] block leading-tight text-xs lg:text-sm">
                  {inspectCultivar}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-2xl bg-white border border-[#384536]/8 space-y-1 lg:space-y-1.5">
                <span className="text-[10px] lg:text-xs font-bold text-[#576855] block"> {lang === 'ar' ? 'المقنن المائي' : 'Water Need'}</span>
                <span className="font-black text-[#243023] block leading-tight text-xs lg:text-sm [unicode-bidi:isolate]">
                  {currentInspectSeason.season ? `~${Math.round(currentInspectSeason.season.seasonalWaterNeedM3Ha / 2.38).toLocaleString()} ${lang === 'ar' ? 'م³/فدان (كتالوج)' : 'm³/fed (catalog)'}` : (lang === 'ar' ? 'غير متاح' : 'Unavailable')}
                </span>
              </div>

              <div className="p-3.5 lg:p-4 rounded-2xl bg-white border border-[#384536]/8 space-y-1 lg:space-y-1.5">
                <span className="text-[10px] lg:text-xs font-bold text-[#576855] block"> {lang === 'ar' ? 'التسميد والتربة' : 'Soil Impact'}</span>
                <span className="font-bold text-[#2F6E3E] block leading-tight text-xs lg:text-sm [unicode-bidi:isolate]">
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
                <p className="text-xs text-[#576855] bg-[#FAF7F2] border border-[#384536]/8 p-3.5 rounded-2xl leading-relaxed [unicode-bidi:isolate]">
                  <span className="font-black text-[#243023]"> {lang === 'ar' ? 'الأسمدة (إرشادي):' : 'Fertilizer (advisory):'}</span>{' '}
                  {lang === 'ar' ? guidance.noteAr : guidance.noteEn}
                </p>
              );
            })()}

            {/* Transition Reason callout */}
            {currentInspectSeason.season?.transitionReasonAr && (
              <p className="text-xs text-[#576855] bg-white border border-[#384536]/8 p-3.5 rounded-2xl leading-relaxed [unicode-bidi:isolate]">
                <span className="font-bold text-[#384536]"> {lang === 'ar' ? 'الأثر الزراعي:' : 'Agronomic Impact:'}</span>{' '}
                {lang === 'ar' ? currentInspectSeason.season.transitionReasonAr : currentInspectSeason.season.transitionReasonEn}
              </p>
            )}
          </div>
        )}
      </div>

    </section>
  );
}
