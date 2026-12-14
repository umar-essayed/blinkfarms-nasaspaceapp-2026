'use client';

import React, { useEffect, useRef } from 'react';
import { FlashDroughtTelemetry, Language } from '@/lib/types';
import { fmtNum, t } from '@/lib/i18n';
import { XIcon } from './Icons';

interface EquationsSheetProps {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  telemetry: FlashDroughtTelemetry | null;
  memory?: Record<string, unknown> | null;
}

/**
 * Reference definitions only. A value is shown solely when it was
 * returned for this field; derived-looking constants (SAVI from NDVI,
 * fixed soil-health/TOPSIS scores) are not fabricated here.
 */
export default function EquationsSheet({
  isOpen,
  onClose,
  lang,
  telemetry,
  memory,
}: EquationsSheetProps) {
  const d = t(lang);
  const ar = lang === 'ar';
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const memoryNum = (key: string): string => {
    const v = memory?.[key];
    return typeof v === 'number' && Number.isFinite(v)
      ? fmtNum(v, lang, 2)
      : d.unavailable;
  };

  const equations: { name: string; formula: string; value: string; note: string }[] = [
    {
      name: 'NDVI',
      formula: 'NDVI = (ρNIR − ρRed) / (ρNIR + ρRed)',
      value: telemetry ? fmtNum(telemetry.currentNDVI, lang, 2) : d.unavailable,
      note: ar ? 'قيمة مرجعة من المحرك إن وُجدت' : 'Engine-returned value when present',
    },
    {
      name: 'SAVI',
      formula: 'SAVI = 1.5(ρNIR − ρRed) / (ρNIR + ρRed + 0.5)',
      value: d.unavailable,
      note: ar ? 'مش في عقد البيانات الحالي' : 'Not in the current data contract',
    },
    {
      name: ar ? 'مؤشر الإجهاد التبخري ESI' : 'Evaporative stress index (ESI)',
      formula: 'ESI = ETa / PET',
      value: telemetry ? fmtNum(telemetry.currentESI, lang, 2) : d.unavailable,
      note: ar ? 'مخرج نموذج المحرك' : 'Engine model output',
    },
    {
      name: ar ? 'تغير ESI في ٧ أيام' : '7-day ESI change',
      formula: 'ΔESI7d = ESIt − ESIt−7',
      value: telemetry ? fmtNum(telemetry.deltaESI7d, lang, 2) : d.unavailable,
      note: ar ? 'كما حسبه المحرك' : 'As computed by the engine',
    },
    {
      name: ar ? 'حرارة المجموع الخضري' : 'Canopy temperature',
      formula: 'ΔT = Tcanopy − Tair',
      value: telemetry
        ? `${fmtNum(telemetry.canopyTempC, lang, 1)}° (Δ ${fmtNum(telemetry.canopyTempAnomalyC, lang, 1)}°)`
        : d.unavailable,
      note: ar ? 'تقدير نموذج، مش قياس حراري مباشر موثق' : 'Model estimate, not a documented direct thermal measurement',
    },
    {
      name: ar ? 'رطوبة منطقة الجذور' : 'Root-zone moisture',
      formula: 'θroot (mm) — engine output',
      value: telemetry
        ? `${fmtNum(telemetry.rootZoneMoistureMm, lang, 0)} ${ar ? 'مم' : 'mm'}`
        : d.unavailable,
      note: ar ? 'مخرج نموذج المحرك' : 'Engine model output',
    },
    {
      name: ar ? 'عمق وحجم الري' : 'Irrigation depth & volume',
      formula: 'V (m³/feddan) = depth (mm) / 1000 × 4200.83',
      value: telemetry
        ? `${fmtNum(telemetry.prescribedIrrigationMm, lang, 1)} ${ar ? 'مم' : 'mm'}`
        : d.unavailable,
      note: ar ? 'العمق من المحرك؛ الحجم تحويل وحدات' : 'Depth from engine; volume is a unit conversion',
    },
    {
      name: 'TOPSIS',
      formula: 'Ci = Di− / (Di+ + Di−)',
      value: d.unavailable,
      note: ar ? 'نتيجته في تبويب الدورة بمصدرها' : 'Its result lives in the Rotation tab with its source',
    },
    {
      name: ar ? 'ذاكرة الحقل (محلية)' : 'Field memory (local)',
      formula: 'Fstate = [Φcarryover, Sfreq, Haccum, Ξsoil]',
      value: memory
        ? `[${memoryNum('carryoverWaterFraction')}, ${memoryNum('stressFrequency36m')}, ${memoryNum('accumulatedHeatLoad')}, ${memoryNum('soilErrorIndex')}]`
        : d.unavailable,
      note: ar
        ? 'قيم محلية/مدخلة غير موثقة المصدر هنا'
        : 'Local/input values, source not documented here',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-[2000] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-ink/50 animate-fadeIn"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={d.equations}
        className="bf-card w-full max-w-2xl max-h-[90dvh] flex flex-col overflow-hidden rounded-b-none sm:rounded-b-[14px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b-2 border-ink/10">
          <div>
            <h3 className="text-base font-black text-ink">{d.equations}</h3>
            <p className="text-[11px] text-muted">
              {ar
                ? 'تعريفات مرجعية؛ القيمة تظهر فقط لو رجعت لحقلك فعلًا'
                : 'Reference definitions; a value shows only if it was actually returned for your field'}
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

        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-2.5">
          {equations.map((eq) => (
            <div
              key={eq.name}
              className="bf-panel px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="text-[13px] font-black text-ink">{eq.name}</div>
                <div className="bf-num text-[12px] text-canal font-bold" dir="ltr">
                  {eq.formula}
                </div>
                <div className="text-[11px] text-muted mt-0.5">{eq.note}</div>
              </div>
              <span className="bf-num shrink-0 text-[13px] font-black text-ink bg-paper-card border border-ink/15 rounded-lg px-2.5 py-1">
                {eq.value}
              </span>
            </div>
          ))}
        </div>

        <div className="px-4 sm:px-5 py-3 border-t-2 border-ink/10 flex items-center justify-between gap-3">
          <p className="text-[11px] text-muted">{d.modelEstimateNote}</p>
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
