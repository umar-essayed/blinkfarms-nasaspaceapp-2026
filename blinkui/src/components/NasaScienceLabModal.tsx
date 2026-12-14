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
import { XIcon } from './Icons';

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
      className="flex items-baseline justify-between gap-3 py-2 border-b border-ink/10 last:border-0"
    >
      <span className="text-[13px] font-bold text-ink-2">{label}</span>
      <span className="bf-num text-[13px] font-black text-ink text-end">{value}</span>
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
      <p className="text-sm text-muted leading-relaxed py-2">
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
    { id: 'diagnostic', label: ar ? 'القيم' : 'Values' },
    { id: 'satellites', label: ar ? 'المصادر وحالتها' : 'Sources & state' },
    { id: 'equations', label: d.equations },
    { id: 'topsis', label: ar ? 'الدورة' : 'Rotation' },
  ];

  return (
    <div
      className="fixed inset-0 z-[3000] flex items-end sm:items-center justify-center p-0 sm:p-5 bg-ink/50 animate-fadeIn"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={d.details}
        className="bf-card w-full max-w-2xl max-h-[92dvh] flex flex-col overflow-hidden rounded-b-none sm:rounded-b-[14px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b-2 border-ink/10">
          <div className="min-w-0">
            <h2 className="text-base font-black text-ink">{d.details}</h2>
            <p className="text-[11px] text-muted">
              {ar
                ? 'كل رقم بمصدره وحالته وتاريخه، أو «غير متاح»'
                : 'Every number with its source, state, and date — or “unavailable”'}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={ar ? 'إغلاق' : 'Close'}
            className="shrink-0 w-9 h-9 rounded-[10px] bg-paper-2 border border-ink/20 flex items-center justify-center text-ink"
          >
            <XIcon className="w-5 h-5" />
          </button>
        </div>

        <div
          role="tablist"
          aria-label={d.details}
          className="flex gap-1 px-3 sm:px-4 pt-3 overflow-x-auto no-scrollbar"
        >
          {tabs.map((tab) => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={activeTab === tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-black border ${
                activeTab === tab.id
                  ? 'bg-ink text-paper border-ink'
                  : 'bg-paper-card text-muted border-ink/20'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4">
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
                      className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-bold border ${
                        selectedMetric === key
                          ? 'bg-canal text-white border-canal'
                          : 'bg-paper-2 text-muted border-ink/15'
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
                <div className="bf-panel px-3.5 py-1.5">
                  {metricRows[selectedMetric]}
                </div>
              ) : (
                <p className="bf-panel px-3.5 py-3 text-sm text-muted leading-relaxed" role="status">
                  {status === 'degraded'
                    ? d.degradedNote
                    : status === 'not_configured'
                      ? d.notConfiguredNote
                      : d.errorNote}
                </p>
              )}
              <p className="text-[11px] text-muted leading-relaxed">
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
                <div key={src.name} className="bf-panel px-3.5 py-3">
                  <div className="text-[13px] font-black text-ink" dir="auto">
                    {src.name}
                  </div>
                  <p className="text-[12px] text-muted mt-0.5 leading-relaxed">
                    {src.state}
                  </p>
                </div>
              ))}
              {prov?.warning && (
                <p className="bf-panel border-wheat-fill/70 bg-wheat-soft/60 px-3.5 py-2.5 text-[12px] font-bold text-wheat" role="status">
                  {prov.warning}
                </p>
              )}
              {prov?.nasa_parameters && prov.nasa_parameters.length > 0 && (
                <p className="text-[11px] text-muted bf-num" dir="ltr">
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
                  className={`bf-panel px-3.5 py-3 ${
                    focusEquationId === eq.id ? 'border-canal border-2' : ''
                  }`}
                >
                  <div className="text-[13px] font-black text-ink">{eq.name}</div>
                  <div className="bf-num text-[13px] text-canal font-bold mt-1" dir="ltr">
                    {eq.formula}
                  </div>
                  <p className="text-[12px] text-muted mt-1 leading-relaxed">{eq.note}</p>
                </div>
              ))}
              <p className="text-[11px] text-muted leading-relaxed">
                {ar
                  ? 'دي تعريفات مرجعية، مش إثبات إن كل مدخلاتها مرصودة فعليًا لحقلك.'
                  : 'These are reference definitions, not proof that every input was actually observed for your field.'}
              </p>
            </div>
          )}

          {activeTab === 'topsis' && (
            <div className="bf-panel px-3.5 py-3">{metricRows.rotation}</div>
          )}
        </div>

        <div className="px-4 sm:px-5 py-3 border-t-2 border-ink/10 flex items-center justify-between gap-3">
          <p className="text-[11px] text-muted leading-snug">{d.disclaimer}</p>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 px-4 py-2 rounded-[10px] bg-ink text-paper text-sm font-bold shadow-stamp-sm"
          >
            {ar ? 'إغلاق' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}
