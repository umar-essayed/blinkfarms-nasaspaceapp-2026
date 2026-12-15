'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  DataAvailabilityStatus,
  FlashDroughtTelemetry,
  Language,
  UnifiedFarmVitals,
} from '@/lib/types';
import { fmtNum, t } from '@/lib/i18n';
import { areaUnitLabel, formatPerAreaValue, perAreaLabel, unitSquareMeters } from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';
import { ageLabel, descriptiveSource } from './FarmerMorningVitals';
import {
  AlertTriangleIcon,
  GaugeIcon,
  InfoIcon,
  RefreshIcon,
  SatelliteIcon,
  SlidersIcon,
  XIcon,
} from './Icons';

export type DiagnosticTargetMetric =
  | 'health'
  | 'irrigation'
  | 'spray'
  | 'temp'
  | 'drought'
  | 'rotation';

interface ScienceLabModalProps {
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
 * Details inspector behind the dashboard's icon stats. Only values
 * actually returned for this field, each with descriptive source and
 * data age; anything else is «غير متاح». No agency names, no theatre.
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
}: ScienceLabModalProps) {
  const d = t(lang);
  const areaUnit = useAreaUnit();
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
  const source = descriptiveSource(prov?.data_source, ar);
  const historicalUsed = (prov?.data_source ?? '').toUpperCase().includes('POWER');

  const row = (label: string, value: React.ReactNode) => (
    <div
      key={label}
      className="flex items-baseline justify-between gap-3 border-b border-[#384536]/8 py-2 last:border-0"
    >
      <span className="text-[13px] font-bold text-[#576855]">{label}</span>
      <span className="text-end text-[13px] font-black text-[#243023]">{value}</span>
    </div>
  );

  const num = (v: string) => (
    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
      {v}
    </span>
  );

  const metricRows: Record<DiagnosticTargetMetric, React.ReactNode> = {
    health: ready ? (
      <>
        {row(ar ? 'مؤشر ESI (الأعلى = إجهاد أقل)' : 'ESI (higher = less stress)', num(fmtNum(telemetry.currentESI, lang, 2)))}
        {row(ar ? 'تغير الإجهاد — أسبوع' : 'Stress change — week', num(fmtNum(telemetry.deltaESI7d, lang, 2)))}
        {row(ar ? 'خضرة المحصول' : 'Crop greenness', num(fmtNum(telemetry.currentNDVI, lang, 2)))}
        {row(
          ar ? 'رطوبة الجذور' : 'Root moisture',
          <>
            {num(fmtNum(telemetry.rootZoneMoistureMm, lang, 0))} {ar ? 'مم' : 'mm'}
          </>
        )}
      </>
    ) : null,
    drought: ready ? (
      <>
        {row(
          ar ? 'التنبيه' : 'Alert',
          telemetry.isFlashDroughtAlert === null ||
          telemetry.isFlashDroughtAlert === undefined
            ? ar
              ? 'غير متاح'
              : 'Unavailable'
            : telemetry.isFlashDroughtAlert
              ? ar
                ? 'نشط'
                : 'Active'
              : ar
                ? 'لا تنبيه'
                : 'None'
        )}
        {row(ar ? 'مؤشر ESI (الأعلى = إجهاد أقل)' : 'ESI (higher = less stress)', num(fmtNum(telemetry.currentESI, lang, 2)))}
        {row(ar ? 'تغير الإجهاد — أسبوع' : 'Stress change — week', num(fmtNum(telemetry.deltaESI7d, lang, 2)))}
        {row(ar ? 'زمن السبق' : 'Lead time', ar ? 'غير مثبت — لا رقم' : 'Not validated — no figure')}
      </>
    ) : null,
    irrigation: ready && vitals ? (
      <>
        {row(
          vitals.irrigationPrescription.depthMm !== null &&
            vitals.irrigationPrescription.depthMm > 100
            ? ar
              ? 'عمق المياه — تقدير متدهور'
              : 'Water depth — degraded estimate'
            : ar
              ? 'عمق المياه'
              : 'Water depth',
          <>
            {num(fmtNum(vitals.irrigationPrescription.depthMm, lang, 1))} {ar ? 'مم' : 'mm'}
          </>
        )}
        {row(
          vitals.irrigationPrescription.depthMm !== null &&
            vitals.irrigationPrescription.depthMm > 100
            ? `${perAreaLabel('م³', 'm³', areaUnit, ar)} — ${ar ? 'تقدير متدهور' : 'degraded estimate'}`
            : perAreaLabel('م³', 'm³', areaUnit, ar),
          num(formatPerAreaValue(vitals.irrigationPrescription.volumePerFeddanM3, areaUnit) ?? '—')
        )}
        {row(
          vitals.irrigationPrescription.depthMm !== null &&
            vitals.irrigationPrescription.depthMm > 100
            ? ar
              ? 'إجمالي الحقل — تقدير متدهور'
              : 'Field total — degraded estimate'
            : ar
              ? 'إجمالي الحقل'
              : 'Field total',
          <>
            {num(fmtNum(vitals.irrigationPrescription.volumeTotalFieldM3, lang, 0))}{' '}
            {ar ? 'م³' : 'm³'}
          </>
        )}
        {row(
          ar ? 'الموعد الأمثل' : 'Optimal timing',
          ar ? 'غير محسوب' : 'Not computed'
        )}
      </>
    ) : null,
    spray: ready && vitals ? (
      <>
        {row(
          ar ? 'الرش' : 'Spray',
          vitals.sprayWindow.isSafeToSpray === null
            ? ar
              ? 'غير محسوب'
              : 'Unknown'
            : vitals.sprayWindow.isSafeToSpray
              ? ar
                ? 'ينفع'
                : 'OK'
              : ar
                ? 'لأ'
                : 'No'
        )}
        {row(
          ar ? 'الرياح' : 'Wind',
          vitals.sprayWindow.windSpeedKmH === null ? (
            ar ? 'غير متاح' : 'Unavailable'
          ) : (
            <>
              {num(fmtNum(vitals.sprayWindow.windSpeedKmH, lang, 0))} {ar ? 'كم/س' : 'km/h'}
            </>
          )
        )}
        {row(
          ar ? 'الرطوبة' : 'Humidity',
          vitals.sprayWindow.relativeHumidityPct === null
            ? ar
              ? 'غير متاح'
              : 'Unavailable'
            : num(`${fmtNum(vitals.sprayWindow.relativeHumidityPct, lang, 0)}%`)
        )}
        {row(
          ar ? 'مطر متوقع 24 ساعة' : 'Rain forecast 24h',
          vitals.sprayWindow.rainMm === null ? (
            ar ? 'غير متاح' : 'Unavailable'
          ) : (
            <>
              {num(fmtNum(vitals.sprayWindow.rainMm, lang, 1))} {ar ? 'مم' : 'mm'}
            </>
          )
        )}
      </>
    ) : null,
    temp: ready ? (
      <>
        {row(
          ar ? 'حرارة الورق' : 'Canopy temp',
          telemetry.canopyTempC === null
            ? ar ? 'غير متاح' : 'Unavailable'
            : num(`${fmtNum(telemetry.canopyTempC, lang, 1)}°`)
        )}
        {row(
          ar ? 'حرارة الهواء' : 'Air temp',
          telemetry.airTempC === null
            ? ar ? 'غير متاح' : 'Unavailable'
            : num(`${fmtNum(telemetry.airTempC, lang, 1)}°`)
        )}
        {row(
          ar ? 'الفرق' : 'Difference',
          telemetry.canopyTempAnomalyC === null
            ? ar ? 'غير متاح' : 'Unavailable'
            : num(`${fmtNum(telemetry.canopyTempAnomalyC, lang, 1)}°`)
        )}
      </>
    ) : null,
    rotation: (
      <p className="py-2 text-sm leading-relaxed text-[#576855]">
        {ar
          ? 'أرقام الدورة في تبويب الدورة، بمصدرها.'
          : 'Rotation figures are in the Rotation tab, with their source.'}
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
      name: ar ? 'مؤشر الإجهاد التبخري ESI' : 'Evaporative stress index (ESI)',
      formula: 'ESI = ETa / PET',
      note: ar ? 'الأعلى = إجهاد أقل. القيمة هنا تقدير نموذج.' : 'Higher = less stress. The value here is a model estimate.',
    },
    {
      id: 14,
      name: ar ? 'عمق الري ← حجم' : 'Depth to volume',
      formula: `V (m³/${areaUnitLabel(areaUnit, false)}) = depth (mm) / 1000 × ${unitSquareMeters(areaUnit).toLocaleString('en-US')}`, 
      note: ar ? 'تحويل وحدات فقط.' : 'Unit conversion only.',
    },
    {
      id: 1,
      name: ar ? 'خضرة المحصول' : 'Crop greenness',
      formula: 'NDVI = (ρNIR − ρRed) / (ρNIR + ρRed)',
      note: ar
        ? 'تعريف؛ مصدر الانعكاسات غير موثق في العقد الحالي.'
        : 'Definition; reflectance source undocumented in the current contract.',
    },
    {
      id: 20,
      name: ar ? 'ترتيب الدورة' : 'Rotation ranking',
      formula: 'Ci = Di− / (Di+ + Di−)',
      note: ar
        ? 'ترتيب متعدد المعايير؛ يعتمد على أوزان تبويب الدورة.'
        : 'Multi-criteria ranking; depends on Rotation-tab weights.',
    },
  ];

  const tabs: { id: Tab; label: string; icon: React.ReactNode }[] = [
    { id: 'diagnostic', label: ar ? 'القيم' : 'Values', icon: <GaugeIcon className="h-4 w-4" /> },
    { id: 'satellites', label: ar ? 'المصادر' : 'Sources', icon: <SatelliteIcon className="h-4 w-4" /> },
    { id: 'equations', label: ar ? 'المعادلات' : 'Equations', icon: <SlidersIcon className="h-4 w-4" /> },
    { id: 'topsis', label: ar ? 'الدورة' : 'Rotation', icon: <RefreshIcon className="h-4 w-4" /> },
  ];

  const sourceRow = (name: string, state: React.ReactNode, ok: boolean) => (
    <div key={name} className="flex min-h-[52px] items-center gap-3 border-b border-[#384536]/8 py-2 last:border-0">
      <span className={ok ? 'text-[#2F6E3E]' : 'text-[#B87314]'}>
        {ok ? <SatelliteIcon className="h-5 w-5" /> : <AlertTriangleIcon className="h-5 w-5" />}
      </span>
      <span className="flex-1 text-sm font-bold text-[#243023]">{name}</span>
      <span className="text-xs font-bold text-[#7E907C]">{state}</span>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-[3000] flex items-end justify-center bg-black/40 backdrop-blur-xl animate-fadeIn sm:items-center sm:p-5"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={ar ? 'التفاصيل' : 'Details'}
        className="relative flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-[#384536]/15 bg-[#FAF7F2] font-sans text-[#243023] shadow-2xl sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-5 py-3.5">
          <InfoIcon className="h-5 w-5 text-[#576855]" />
          <h2 className="flex-1 text-base font-black">{ar ? 'التفاصيل' : 'Details'}</h2>
          <span className="min-w-0 max-w-[45%] truncate text-xs font-bold text-[#7E907C]">
            {ready ? (
              <>
                {source} · {ageLabel(obsDate, ar)}
              </>
            ) : ar ? (
              'غير متاح'
            ) : (
              'Unavailable'
            )}
          </span>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={ar ? 'إغلاق' : 'Close'}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[#EDE6D9] text-[#576855] transition active:scale-95"
          >
            <XIcon className="h-5 w-5" />
          </button>
        </div>

        <div
          role="tablist"
          aria-label={ar ? 'التفاصيل' : 'Details'}
          className="flex gap-1 overflow-x-auto px-4 pb-3 no-scrollbar"
        >
          {tabs.map((tab) => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={activeTab === tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition active:scale-95 ${
                activeTab === tab.id
                  ? 'bg-[#384536] text-[#FAF7F2]'
                  : 'bg-[#EDE6D9] text-[#576855]'
              }`}
            >
              {tab.icon}
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-5 pb-5 text-sm">
          {activeTab === 'diagnostic' && (
            <div>
              <div className="flex gap-1.5 overflow-x-auto pb-2 no-scrollbar">
                {(Object.keys(metricLabels) as DiagnosticTargetMetric[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={selectedMetric === key}
                    onClick={() => setSelectedMetric(key)}
                    className={`min-h-11 shrink-0 rounded-full px-3.5 text-xs font-bold transition active:scale-95 ${
                      selectedMetric === key
                        ? 'bg-[#384536] text-[#FAF7F2]'
                        : 'border border-[#384536]/10 bg-white text-[#576855]'
                    }`}
                  >
                    {metricLabels[key]}
                  </button>
                ))}
              </div>

              {ready || selectedMetric === 'rotation' ? (
                <div>{metricRows[selectedMetric]}</div>
              ) : (
                <div className="flex items-center gap-2.5 py-3" role="status">
                  <AlertTriangleIcon className="h-5 w-5 shrink-0 text-[#B87314]" />
                  <span className="text-sm font-bold text-[#576855]">
                    {ar ? 'غير متاح' : 'Unavailable'}
                  </span>
                </div>
              )}
              <details>
                <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-xs font-bold text-[#576855] [&::-webkit-details-marker]:hidden">
                  <InfoIcon className="h-4 w-4" />
                  {ar ? 'ملحوظة' : 'Note'}
                </summary>
                <p className="pb-2 text-[11px] leading-relaxed text-[#7E907C]">
                  {ready ? d.modelEstimateNote : status === 'degraded' ? d.degradedNote : status === 'not_configured' ? d.notConfiguredNote : d.errorNote}
                </p>
              </details>
            </div>
          )}

          {activeTab === 'satellites' && (
            <div>
              {sourceRow(
                ar ? 'طقس تاريخي' : 'Historical weather',
                historicalUsed ? ageLabel(obsDate, ar) : ar ? 'غير مؤكد' : 'Not confirmed',
                historicalUsed
              )}
              {sourceRow(
                ar ? 'رصد قمري مباشر' : 'Direct satellite observation',
                ar ? 'غير مهيأ' : 'Not configured',
                false
              )}
              {sourceRow(
                ar ? 'محرك الحساب' : 'Calculation engine',
                ready ? (ar ? 'ردّ' : 'Responded') : ar ? 'غير متاح' : 'Unavailable',
                ready
              )}
              {prov?.warning && (
                <p className="flex items-start gap-2 py-3 text-xs font-bold leading-relaxed text-[#B87314]" role="status">
                  <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  {/* Server strings are sanitized: agency names never render. */}
                  {prov.warning.replace(/nasa( power)?|space apps|challenge|ناسا/gi, ar ? 'المصدر' : 'the source')}
                </p>
              )}
            </div>
          )}

          {activeTab === 'equations' && (
            <div className="divide-y divide-[#384536]/8">
              {equations.map((eq) => (
                <div
                  key={eq.id}
                  className={`py-3 ${focusEquationId === eq.id ? 'rounded-xl bg-[#EDE6D9]/60 px-3' : ''}`}
                >
                  <div className="text-[13px] font-bold">{eq.name}</div>
                  <div
                    dir="ltr"
                    className="[unicode-bidi:isolate] tabular-nums mt-0.5 text-start text-[13px] font-bold text-[#384536]"
                  >
                    {eq.formula}
                  </div>
                  <p className="mt-0.5 text-[12px] leading-relaxed text-[#7E907C]">{eq.note}</p>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'topsis' && <div>{metricRows.rotation}</div>}
        </div>
      </div>
    </div>
  );
}
