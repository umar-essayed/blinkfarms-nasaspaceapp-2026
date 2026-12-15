'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  DataAvailabilityStatus,
  FlashDroughtTelemetry,
  Language,
  UnifiedFarmVitals,
} from '@/lib/types';
import { fmtNum, t } from '@/lib/i18n';
import ProvenanceBadge from './ProvenanceBadge';

export type DiagnosticTargetMetric =
  | 'health'
  | 'irrigation'
  | 'spray'
  | 'temp'
  | 'drought'
  | 'rotation';

interface NasaScienceLabModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: 'diagnostic' | 'satellites' | 'equations' | 'topsis';
  focusEquationId?: number;
  targetMetric?: DiagnosticTargetMetric;
  lang: Language;
  telemetry?: FlashDroughtTelemetry | null;
  vitals?: UnifiedFarmVitals | null;
  status?: DataAvailabilityStatus;
}

type Tab = 'diagnostic' | 'satellites' | 'equations' | 'topsis';

/**
 * Details inspector. It displays only values that were actually returned
 * for this field, each with source/state/date when the contract carries
 * them. Anything else is "unavailable" — no fixed diagnostic, no
 * satellite fleet theatre, no invented rotation winner.
 */
export default function NasaScienceLabModal({
  isOpen,
  onClose,
  initialTab = 'diagnostic',
  focusEquationId,
  targetMetric = 'health',
  lang,
  telemetry,
  vitals,
  status = telemetry ? 'ready' : 'empty',
}: NasaScienceLabModalProps) {
  const d = t(lang);
  const [activeTab, setActiveTab] = useState<Tab>(initialTab);
  const [selectedMetric, setSelectedMetric] =
    useState<DiagnosticTargetMetric>(targetMetric);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      setSelectedMetric(targetMetric);
      closeRef.current?.focus();
    }
  }, [isOpen, initialTab, targetMetric]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const ar = lang === 'ar';
  const ready = status === 'ready' && telemetry != null;
  const prov = telemetry?.provenance;
  const obsDate = prov?.nasa_observation_date || telemetry?.currentDate;

  const row = (label: string, value: string) => (
    <div
      key={label}
      className="flex items-baseline justify-between gap-3 py-2 border-b border-[#384536]/10 last:border-0"
    >
      <span className="text-[13px] font-bold text-[#243023]">{label}</span>
      <span className="[direction:ltr] [unicode-bidi:isolate] tabular-nums text-[13px] font-bold text-[#243023] text-end">{value}</span>
    </div>
  );

  const metricRows: Record<DiagnosticTargetMetric, React.ReactNode> = {
    health: ready ? (
      <>
        {row(d.esi, fmtNum(telemetry.currentESI, lang, 2))}
        {row(d.deltaEsi, fmtNum(telemetry.deltaESI7d, lang, 2))}
        {row(d.ndvi, fmtNum(telemetry.currentNDVI, lang, 2))}
        {row(
          d.rootMoisture,
          `${fmtNum(telemetry.rootZoneMoistureMm, lang, 0)} ${ar ? 'مم' : 'mm'}`
        )}
      </>
    ) : null,
    drought: ready ? (
      <>
        {row(ar ? 'حالة التنبيه' : 'Alert state', telemetry.isFlashDroughtAlert ? d.alertActive : d.alertNone)}
        {row(d.esi, fmtNum(telemetry.currentESI, lang, 2))}
        {row(d.deltaEsi, fmtNum(telemetry.deltaESI7d, lang, 2))}
        {row(
          ar ? 'زمن السبق (lead time)' : 'Lead time',
          ar ? 'غير مثبت ميدانيًا — لا رقم' : 'Not field-validated — no figure'
        )}
      </>
    ) : null,
    irrigation: ready && vitals ? (
      <>
        {row(d.irrigationDepth, `${fmtNum(vitals.irrigationPrescription.depthMm, lang, 1)} ${ar ? 'مم' : 'mm'}`)}
        {row(d.perFeddan, fmtNum(vitals.irrigationPrescription.volumePerFeddanM3, lang, 0))}
        {row(
          d.totalForField,
          `${fmtNum(vitals.irrigationPrescription.volumeTotalFieldM3, lang, 0)} ${ar ? 'م³' : 'm³'}`
        )}
        {row(
          ar ? 'موعد الري الأمثل' : 'Optimal timing',
          ar ? vitals.irrigationPrescription.optimalWindowAr : vitals.irrigationPrescription.optimalWindowEn
        )}
      </>
    ) : null,
    spray: ready && vitals ? (
      <>
        {row(
          d.sprayWindow,
          vitals.sprayWindow.isSafeToSpray === null
            ? d.sprayUnknown
            : vitals.sprayWindow.isSafeToSpray
              ? d.spraySafe
              : d.sprayUnsafe
        )}
        {row(d.wind, vitals.sprayWindow.windSpeedKmH === null ? d.unavailable : `${fmtNum(vitals.sprayWindow.windSpeedKmH, lang, 0)} ${ar ? 'كم/س' : 'km/h'}`)}
        {row(d.humidity, vitals.sprayWindow.relativeHumidityPct === null ? d.unavailable : `${fmtNum(vitals.sprayWindow.relativeHumidityPct, lang, 0)}%`)}
        {row(d.rain, vitals.sprayWindow.rainMm === null ? d.unavailable : `${fmtNum(vitals.sprayWindow.rainMm, lang, 1)} ${ar ? 'مم' : 'mm'}`)}
      </>
    ) : null,
    temp: ready ? (
      <>
        {row(d.canopyTemp, `${fmtNum(telemetry.canopyTempC, lang, 1)}°`)}
        {row(d.airTemp, `${fmtNum(telemetry.airTempC, lang, 1)}°`)}
        {row(d.tempDiff, `${fmtNum(telemetry.canopyTempAnomalyC, lang, 1)}°`)}
      </>
    ) : null,
    rotation: (
      <p className="text-sm text-[#576855] leading-relaxed py-2">
        {ar
          ? 'أرقام الدورة تظهر في تبويب الدورة مع مصدرها (محرك أو محاكاة محلية). لا نعرض هنا فائزًا أو ربحًا ثابتًا.'
          : 'Rotation figures live in the Rotation tab with their source (engine or local simulation). No fixed winner or profit is shown here.'}
      </p>
    ),
  };

  const metricLabels: Record<DiagnosticTargetMetric, string> = {
    health: ar ? 'المؤشرات' : 'Indicators',
    drought: ar ? 'التنبيه' : 'Alert',
    irrigation: ar ? 'الري' : 'Irrigation',
    spray: ar ? 'الرش' : 'Spray',
    temp: ar ? 'الحرارة' : 'Temperature',
    rotation: ar ? 'الدورة' : 'Rotation',
  };

  const equations = [
    {
      id: 11,
      name: ar ? 'مؤشر الإجهاد التبخري' : 'Evaporative stress index',
      formula: 'ESI = ETa / PET',
      note: ar
        ? 'تعريف المؤشر؛ قيمته هنا مخرج نموذج المحرك، مش قياس مباشر.'
        : 'Definition of the index; its value here is an engine model output, not a direct measurement.',
    },
    {
      id: 14,
      name: ar ? 'تحويل عمق الري لحجم' : 'Irrigation depth to volume',
      formula: 'V (m³/feddan) = depth (mm) / 1000 × 4200.83',
      note: ar
        ? 'تحويل وحدات فقط (الفدان = ٤٢٠٠٫٨٣ م²).'
        : 'Unit conversion only (1 feddan = 4200.83 m²).',
    },
    {
      id: 1,
      name: 'NDVI',
      formula: 'NDVI = (ρNIR − ρRed) / (ρNIR + ρRed)',
      note: ar
        ? 'تعريف المؤشر. مصدر الانعكاسات غير موثق في عقد البيانات الحالي.'
        : 'Definition of the index. Reflectance source is not documented in the current data contract.',
    },
    {
      id: 20,
      name: 'TOPSIS',
      formula: 'Ci = Di− / (Di+ + Di−)',
      note: ar
        ? 'طريقة ترتيب متعددة المعايير؛ نتيجتها تعتمد على أوزان ومدخلات تبويب الدورة.'
        : 'Multi-criteria ranking method; its result depends on Rotation-tab weights and inputs.',
    },
  ];

  const tabs: { id: Tab; label: string }[] = [
    { id: 'diagnostic', label: ar ? '🔍 القيم والسبب' : '🔍 Values & cause' },
    { id: 'satellites', label: ar ? '🛰️ المصادر وحالتها' : '🛰️ Sources & state' },
    { id: 'equations', label: `📐 ${d.equations}` },
    { id: 'topsis', label: ar ? '🔄 الدورة' : '🔄 Rotation' },
  ];

  return (
    <div
      className="fixed inset-0 z-[3000] flex items-center justify-center p-3 sm:p-5 md:p-6 bg-black/40 backdrop-blur-xl animate-fadeIn"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={d.details}
        className="relative w-full max-w-4xl max-h-[92dvh] flex flex-col rounded-3xl bg-[#FAF7F2] border border-[#384536]/15 shadow-2xl overflow-hidden text-[#243023] font-sans"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#384536]/10 bg-white/80">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="p-2 rounded-2xl bg-[#EDE6D9] text-[#384536] text-base border border-[#384536]/15 shrink-0" aria-hidden="true">
              🔬
            </span>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-black text-[#243023] flex items-center gap-2 flex-wrap">
                <span>{d.details}</span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-[#EDE6D9] text-[#384536] font-bold border border-[#384536]/15">
                  {ar ? 'بالمصدر والحالة' : 'SOURCED'}
                </span>
              </h2>
              <p className="text-[11px] text-[#576855] hidden sm:block">
                {ar
                  ? 'كل رقم بمصدره وحالته وتاريخه، أو «غير متاح»'
                  : 'Every number with its source, state, and date — or “unavailable”'}
              </p>
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={ar ? 'إغلاق' : 'Close'}
            className="shrink-0 w-8 h-8 rounded-full bg-[#EDE6D9] hover:bg-[#E3D9C9] active:scale-95 text-[#576855] hover:text-[#243023] flex items-center justify-center transition-all text-sm font-bold"
          >
            ✕
          </button>
        </div>

        <div className="px-5 pt-3 pb-2 bg-[#EDE6D9]/50 border-b border-[#384536]/10">
          <div
            role="tablist"
            aria-label={d.details}
            className="flex p-1 rounded-2xl bg-[#EDE6D9] border border-[#384536]/10 max-w-2xl mx-auto overflow-x-auto no-scrollbar"
          >
            {tabs.map((tab) => (
              <button
                key={tab.id}
                role="tab"
                aria-selected={activeTab === tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex-1 shrink-0 px-2 py-1.5 text-xs font-bold rounded-xl transition-all whitespace-nowrap ${
                  activeTab === tab.id
                    ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold'
                    : 'text-[#576855] hover:text-[#243023]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 text-xs sm:text-sm">
          {activeTab === 'diagnostic' && (
            <div className="space-y-3">
              <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-1">
                {(Object.keys(metricLabels) as DiagnosticTargetMetric[]).map(
                  (key) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={selectedMetric === key}
                      onClick={() => setSelectedMetric(key)}
                      className={`shrink-0 px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${
                        selectedMetric === key
                          ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold'
                          : 'bg-white text-[#576855] border border-[#384536]/10 hover:text-[#243023]'
                      }`}
                    >
                      {metricLabels[key]}
                    </button>
                  )
                )}
              </div>

              <ProvenanceBadge
                state={
                  ready
                    ? 'ESTIMATED'
                    : status === 'degraded'
                      ? 'DEGRADED'
                      : status === 'not_configured'
                        ? 'NOT_CONFIGURED'
                        : 'UNAVAILABLE'
                }
                source={prov?.data_source}
                timestamp={obsDate}
                lang={lang}
              />

              {ready || selectedMetric === 'rotation' ? (
                <div className="rounded-2xl bg-white border border-[#384536]/10 px-3.5 py-1.5">
                  {metricRows[selectedMetric]}
                </div>
              ) : (
                <p className="rounded-2xl bg-white border border-[#384536]/10 px-3.5 py-3 text-sm text-[#576855] leading-relaxed" role="status">
                  {status === 'degraded'
                    ? d.degradedNote
                    : status === 'not_configured'
                      ? d.notConfiguredNote
                      : d.errorNote}
                </p>
              )}
              <p className="text-[11px] text-[#576855] leading-relaxed">
                {d.modelEstimateNote}
              </p>
            </div>
          )}

          {activeTab === 'satellites' && (
            <div className="space-y-2.5">
              {[
                {
                  name: 'NASA POWER (طقس يومي)',
                  state: prov?.data_source?.includes('NASA_POWER')
                    ? ar
                      ? `مستخدم في هذا الرد${obsDate ? ` — رصد ${obsDate}` : ''}`
                      : `Used in this response${obsDate ? ` — observed ${obsDate}` : ''}`
                    : ar
                      ? 'غير مؤكد في هذا الرد'
                      : 'Not confirmed in this response',
                },
                {
                  name: 'ECOSTRESS / SMAP / HLS',
                  state: ar
                    ? 'غير مهيأة كمصدر رصد مباشر حاليًا — لا أرقام منها'
                    : 'Not configured as a direct observation source yet — no figures from them',
                },
                {
                  name: ar ? 'محرك الحساب' : 'Calculation engine',
                  state: ready
                    ? ar
                      ? 'رد بقيم محسوبة لهذا الحقل'
                      : 'Responded with computed values for this field'
                    : status === 'degraded'
                      ? d.degradedNote
                      : d.errorNote,
                },
              ].map((src) => (
                <div key={src.name} className="rounded-2xl bg-white border border-[#384536]/10 px-3.5 py-3">
                  <div className="text-[13px] font-bold text-[#243023]" dir="auto">
                    {src.name}
                  </div>
                  <p className="text-[12px] text-[#576855] mt-0.5 leading-relaxed">
                    {src.state}
                  </p>
                </div>
              ))}
              {prov?.warning && (
                <p className="rounded-2xl bg-white border border-[#384536]/10 border-[#B87314]/70 bg-[#B87314]/10/60 px-3.5 py-2.5 text-[12px] font-bold text-[#B87314]" role="status">
                  {prov.warning}
                </p>
              )}
              {prov?.nasa_parameters && prov.nasa_parameters.length > 0 && (
                <p className="text-[11px] text-[#576855] [direction:ltr] [unicode-bidi:isolate] tabular-nums" dir="ltr">
                  {prov.nasa_parameters.join(' · ')}
                </p>
              )}
            </div>
          )}

          {activeTab === 'equations' && (
            <div className="space-y-2.5">
              {equations.map((eq) => (
                <div
                  key={eq.id}
                  className={`rounded-2xl bg-white border border-[#384536]/10 px-3.5 py-3 ${
                    focusEquationId === eq.id ? 'border-[#384536] border-2' : ''
                  }`}
                >
                  <div className="text-[13px] font-bold text-[#243023]">{eq.name}</div>
                  <div className="[direction:ltr] [unicode-bidi:isolate] tabular-nums text-[13px] text-[#384536] font-bold mt-1" dir="ltr">
                    {eq.formula}
                  </div>
                  <p className="text-[12px] text-[#576855] mt-1 leading-relaxed">{eq.note}</p>
                </div>
              ))}
              <p className="text-[11px] text-[#576855] leading-relaxed">
                {ar
                  ? 'دي تعريفات مرجعية، مش إثبات إن كل مدخلاتها مرصودة فعليًا لحقلك.'
                  : 'These are reference definitions, not proof that every input was actually observed for your field.'}
              </p>
            </div>
          )}

          {activeTab === 'topsis' && (
            <div className="rounded-2xl bg-white border border-[#384536]/10 px-3.5 py-3">{metricRows.rotation}</div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-[#384536]/10 bg-white/80 flex items-center justify-between gap-3">
          <p className="text-[11px] text-[#576855] leading-snug">{d.disclaimer}</p>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 px-4 py-2 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all"
          >
            {ar ? 'إغلاق' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}
