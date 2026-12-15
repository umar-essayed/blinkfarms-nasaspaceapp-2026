'use client';

import React from 'react';
import { Language } from '@/lib/types';
import { t } from '@/lib/i18n';
import { XIcon } from './Icons';

export interface TelemetryPipelineHUDProps {
  lang: Language;
  isVisible: boolean;
  /** 1..4 — request lifecycle step, not a measured completion percent. */
  currentPhase: number;
  error?: string | null;
  onDismiss?: () => void;
}

/**
 * Request-status HUD. It describes the actual client request lifecycle
 * only — it does not claim satellite ingestion steps that may not be
 * happening server-side.
 */
export default function TelemetryPipelineHUD({
  lang,
  isVisible,
  currentPhase,
  error,
  onDismiss,
}: TelemetryPipelineHUDProps) {
  const d = t(lang);
  const ar = lang === 'ar';
  if (!isVisible) return null;

  const phases = ar
    ? ['إرسال طلب بيانات الحقل', 'انتظار رد المحرك', 'فحص مصدر الرد وحالته', 'عرض النتيجة أو «غير متاح»']
    : ['Sending field-data request', 'Waiting for engine response', 'Checking response source & state', 'Showing result or “unavailable”'];
  const phase = Math.max(1, Math.min(phases.length, currentPhase));

  return (
    <div className="fixed top-20 inset-x-3 sm:inset-x-auto sm:end-6 sm:w-80 z-[3000] animate-slideUp">
      <div
        role="status"
        aria-live="polite"
        className="rounded-3xl bg-white border border-[#384536]/10 shadow-[0_4px_24px_rgba(56,69,54,0.04)] p-4 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-[13px] font-bold text-[#243023]">
            {error ? d.statusError : d.statusLoading}
          </h4>
          <span className="flex items-center gap-2">
            <span className="text-[11px] text-[#576855] [direction:ltr] [unicode-bidi:isolate] tabular-nums">
              {ar ? `خطوة ${phase} من ${phases.length}` : `Step ${phase} of ${phases.length}`}
            </span>
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                aria-label={ar ? 'إخفاء' : 'Dismiss'}
                className="w-7 h-7 rounded-lg bg-[#F6F2EA] border border-[#384536]/15 flex items-center justify-center text-[#243023]"
              >
                <XIcon className="w-4 h-4" />
              </button>
            )}
          </span>
        </div>

        {error ? (
          <p className="text-[12px] text-[#A8382B] font-bold leading-relaxed">{error}</p>
        ) : (
          <ol className="space-y-1.5">
            {phases.map((label, i) => {
              const step = i + 1;
              const state =
                step < phase ? 'done' : step === phase ? 'current' : 'pending';
              return (
                <li
                  key={label}
                  aria-current={state === 'current' ? 'step' : undefined}
                  className={`flex items-center gap-2 text-[12px] ${
                    state === 'pending' ? 'text-[#576855]/70' : 'text-[#243023]'
                  } ${state === 'current' ? 'font-bold' : 'font-medium'}`}
                >
                  <span
                    aria-hidden="true"
                    className={`shrink-0 w-5 h-5 rounded-full border flex items-center justify-center text-[10px] font-bold ${
                      state === 'done'
                        ? 'bg-[#2F6E3E] text-white border-[#2F6E3E]'
                        : state === 'current'
                          ? 'bg-[#384536] text-white border-[#384536]'
                          : 'bg-[#F6F2EA] text-[#576855] border-[#384536]/20'
                    }`}
                  >
                    {state === 'done' ? '✓' : step}
                  </span>
                  {label}
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
