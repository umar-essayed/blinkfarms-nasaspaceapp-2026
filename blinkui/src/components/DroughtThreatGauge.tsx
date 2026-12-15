'use client';

import React from 'react';
import {
  DataAvailabilityStatus,
  FlashDroughtTelemetry,
  Language,
  UnifiedFarmVitals,
} from '@/lib/types';
import { fmtNum, t } from '@/lib/i18n';
import { conceptTooltip } from '@/lib/gis';
import { ageLabel, descriptiveSource } from './FarmerMorningVitals';
import {
  AlertTriangleIcon,
  GaugeIcon,
  InfoIcon,
  LeafIcon,
  RefreshIcon,
  ShieldCheckIcon,
} from './Icons';

interface DroughtThreatGaugeProps {
  telemetry: FlashDroughtTelemetry | null;
  vitals?: UnifiedFarmVitals | null;
  status?: DataAvailabilityStatus;
  lang: Language;
  onQuickIrrigateClick?: () => void;
}

/**
 * Stress alert, icon-first and fluid: level word + 3-segment bar +
 * icon numbers. Narrative and provenance sit behind an expansion.
 * No lead-time claim: none is field-validated. Unavailable is quiet.
 */
export default function DroughtThreatGauge({
  telemetry,
  vitals,
  status = telemetry ? 'ready' : 'empty',
  lang,
  onQuickIrrigateClick,
}: DroughtThreatGaugeProps) {
  const d = t(lang);
  const ar = lang === 'ar';
  const title = ar ? 'تنبيه الإجهاد' : 'Stress alert';

  if (!telemetry || status !== 'ready') {
    const loading = status === 'loading';
    const reason =
      status === 'degraded'
        ? d.degradedNote
        : status === 'not_configured'
          ? d.notConfiguredNote
          : d.errorNote;
    return (
      <section aria-label={title} className="w-full font-sans select-none">
        <div className="flex items-center gap-2.5 py-2" role="status" aria-busy={loading}>
          {loading ? (
            <RefreshIcon className="h-5 w-5 shrink-0 animate-spin text-[#576855]" />
          ) : (
            <AlertTriangleIcon className="h-5 w-5 shrink-0 text-[#B87314]" />
          )}
          <span className="text-sm font-black text-[#243023]">{title}</span>
          <span className="ms-auto text-xs font-bold text-[#7E907C]">
            {loading ? (ar ? 'بنقرأ…' : 'Reading…') : ar ? 'غير متاح' : 'Unavailable'}
          </span>
        </div>
        {!loading && (
          <details>
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-xs font-bold text-[#576855] [&::-webkit-details-marker]:hidden">
              <InfoIcon className="h-4 w-4" />
              {ar ? 'ليه؟' : 'Why?'}
            </summary>
            <p className="pb-2 text-xs leading-relaxed text-[#576855]">{reason}</p>
          </details>
        )}
      </section>
    );
  }

  const level =
    vitals?.flashDroughtThreat.level ??
    (telemetry.isFlashDroughtAlert ? 3 : telemetry.currentESI < 0.6 ? 2 : 1);
  const narrative = ar
    ? vitals?.flashDroughtThreat.warningNarrativeAr
    : vitals?.flashDroughtThreat.warningNarrativeEn;
  const obsDate = telemetry.provenance?.nasa_observation_date || telemetry.currentDate;

  const levelLabel =
    level === 3
      ? ar
        ? 'تنبيه نشط'
        : 'Alert active'
      : level === 2
        ? ar
          ? 'متابعة'
          : 'Watch'
        : ar
          ? 'لا تنبيه'
          : 'No alert';
  const levelColor =
    level === 3 ? 'text-[#A8382B]' : level === 2 ? 'text-[#B87314]' : 'text-[#2F6E3E]';
  const barColor =
    level === 3 ? 'bg-[#A8382B]' : level === 2 ? 'bg-[#B87314]' : 'bg-[#2F6E3E]';

  const num = (icon: React.ReactNode, value: string, label: string, title?: string) => (
    <div className="flex flex-col items-center gap-0.5 py-2 text-center" title={title}>
      <span className="text-[#576855]">{icon}</span>
      <span
        dir="ltr"
        className="[unicode-bidi:isolate] tabular-nums text-lg font-black leading-tight text-[#243023]"
      >
        {value}
      </span>
      <span className="text-[11px] font-bold text-[#7E907C]">{label}</span>
    </div>
  );

  return (
    <section aria-label={title} className="w-full font-sans select-none">
      <div className="flex items-center gap-2.5">
        <span className={levelColor}>
          {level === 1 ? (
            <ShieldCheckIcon className="h-6 w-6" />
          ) : (
            <AlertTriangleIcon className="h-6 w-6" />
          )}
        </span>
        <h3 className={`text-lg font-black ${levelColor}`}>{levelLabel}</h3>
        <span className="ms-auto text-xs font-bold text-[#7E907C]">
          {descriptiveSource(telemetry.provenance?.data_source, ar)} · {ageLabel(obsDate, ar)}
        </span>
      </div>

      <div
        className="mt-2.5 flex gap-1"
        role="img"
        aria-label={`${title}: ${levelLabel}`}
      >
        {[1, 2, 3].map((i) => (
          <div
            key={i}
            className={`h-2 flex-1 rounded-full ${i <= level ? barColor : 'bg-[#EDE6D9]'}`}
          />
        ))}
      </div>

      <div className="mt-1 grid grid-cols-3 divide-x divide-[#384536]/10 rtl:divide-x-reverse">
        {num(<GaugeIcon className="h-5 w-5" />, fmtNum(telemetry.currentESI, lang, 2), ar ? 'مؤشر العطش ESI' : 'ESI', conceptTooltip('esi', ar))}
        {num(
          <RefreshIcon className="h-5 w-5" />,
          fmtNum(telemetry.deltaESI7d, lang, 2),
          ar ? 'تغير ESI أسبوع' : 'ESI week change',
          conceptTooltip('esi', ar)
        )}
        {num(<LeafIcon className="h-5 w-5" />, fmtNum(telemetry.currentNDVI, lang, 2), ar ? 'خضرة NDVI' : 'NDVI', conceptTooltip('ndvi', ar))}
      </div>

      <details>
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-xs font-bold text-[#576855] [&::-webkit-details-marker]:hidden">
          <InfoIcon className="h-4 w-4" />
          {ar ? 'التفاصيل' : 'Details'}
        </summary>
        <div className="space-y-2 pb-2">
          {narrative && (
            <p className="text-[13px] leading-relaxed text-[#243023]">{narrative}</p>
          )}
          <p className="text-[11px] leading-relaxed text-[#7E907C]">
            {ar
              ? 'تقدير نموذج، مش قياس ميداني. مفيش زمن سبق مثبت، فمفيش رقم أيام.'
              : 'Model estimate, not field measurement. No validated lead time, so no day count.'}
          </p>
        </div>
      </details>

      {level === 3 && onQuickIrrigateClick && (
        <button
          type="button"
          onClick={onQuickIrrigateClick}
          className="min-h-11 rounded-full bg-[#A8382B] px-4 text-sm font-bold text-white shadow-sm transition active:scale-95"
        >
          {ar ? 'راجع الري' : 'Review irrigation'}
        </button>
      )}
    </section>
  );
}
