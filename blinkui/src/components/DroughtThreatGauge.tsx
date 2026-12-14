'use client';

import React from 'react';
import {
  DataAvailabilityStatus,
  FlashDroughtTelemetry,
  Language,
  UnifiedFarmVitals,
} from '@/lib/types';
import { fmtNum, t } from '@/lib/i18n';
import ProvenanceBadge from './ProvenanceBadge';

interface DroughtThreatGaugeProps {
  telemetry: FlashDroughtTelemetry | null;
  vitals?: UnifiedFarmVitals | null;
  status?: DataAvailabilityStatus;
  lang: Language;
  onQuickIrrigateClick?: () => void;
}

/**
 * Stress-alert gauge. Shows only engine-returned indicators, labelled as
 * model estimates. No lead-time claim: none is field-validated.
 */
export default function DroughtThreatGauge({
  telemetry,
  vitals,
  status = telemetry ? 'ready' : 'empty',
  lang,
  onQuickIrrigateClick,
}: DroughtThreatGaugeProps) {
  const d = t(lang);
  const title = lang === 'ar' ? 'تنبيه الإجهاد من المحرك' : 'Engine stress alert';

  if (!telemetry || status !== 'ready') {
    return (
      <div className="bf-card p-4 sm:p-5" role="status">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm font-black text-ink">{title}</h3>
          <ProvenanceBadge
            state={
              status === 'degraded'
                ? 'DEGRADED'
                : status === 'not_configured'
                  ? 'NOT_CONFIGURED'
                  : status === 'loading'
                    ? 'LOADING'
                    : 'UNAVAILABLE'
            }
            lang={lang}
          />
        </div>
        <p className="text-sm text-muted mt-2 leading-relaxed">
          {status === 'loading'
            ? d.statusLoading
            : status === 'degraded'
              ? d.degradedNote
              : status === 'not_configured'
                ? d.notConfiguredNote
                : d.errorNote}
        </p>
      </div>
    );
  }

  const level = vitals?.flashDroughtThreat.level ?? (telemetry.isFlashDroughtAlert ? 3 : telemetry.currentESI < 0.6 ? 2 : 1);
  const narrative =
    lang === 'ar'
      ? vitals?.flashDroughtThreat.warningNarrativeAr
      : vitals?.flashDroughtThreat.warningNarrativeEn;
  const obsDate =
    telemetry.provenance?.nasa_observation_date || telemetry.currentDate;

  const levelLabel =
    level === 3
      ? lang === 'ar'
        ? 'تنبيه نشط'
        : 'Alert active'
      : level === 2
        ? lang === 'ar'
          ? 'متابعة'
          : 'Watch'
        : lang === 'ar'
          ? 'لا تنبيه'
          : 'No alert';
  const levelColor =
    level === 3 ? 'text-clay' : level === 2 ? 'text-wheat' : 'text-leaf';
  const barColor =
    level === 3 ? 'bg-clay' : level === 2 ? 'bg-wheat-fill' : 'bg-leaf';

  return (
    <div className="bf-card p-4 sm:p-5 space-y-3">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div>
          <h3 className="text-sm font-black text-ink">{title}</h3>
          <p className="text-[11px] text-muted mt-0.5">
            {lang === 'ar'
              ? 'مبني على مؤشرات محسوبة في المحرك، مش قياس ميداني'
              : 'Based on engine-modelled indicators, not field measurement'}
          </p>
        </div>
        <ProvenanceBadge
          state="ESTIMATED"
          source={telemetry.provenance?.data_source}
          timestamp={obsDate}
          lang={lang}
        />
      </div>

      <div className="flex items-center justify-between gap-2">
        <span className={`text-base font-black ${levelColor}`}>{levelLabel}</span>
        <span className="text-[11px] text-muted bf-num">
          {lang === 'ar' ? `المستوى ${level} من ٣` : `Level ${level} of 3`}
        </span>
      </div>
      <div
        className="flex gap-1"
        role="img"
        aria-label={`${title}: ${levelLabel}`}
      >
        {[1, 2, 3].map((i) => (
          <div
            key={i}
            className={`h-2.5 flex-1 rounded-full border border-ink/15 ${
              i <= level ? barColor : 'bg-paper-2'
            }`}
          />
        ))}
      </div>

      {narrative && (
        <p className="bf-panel px-3 py-2.5 text-[13px] leading-relaxed text-ink-2">
          {narrative}
        </p>
      )}

      <div className="grid grid-cols-3 gap-2.5 text-center">
        <div className="bf-panel p-2.5">
          <div className="bf-label">ESI</div>
          <div className="bf-num text-base font-black text-ink">
            {fmtNum(telemetry.currentESI, lang, 2)}
          </div>
        </div>
        <div className="bf-panel p-2.5">
          <div className="bf-label">ΔESI 7d</div>
          <div className="bf-num text-base font-black text-ink">
            {fmtNum(telemetry.deltaESI7d, lang, 2)}
          </div>
        </div>
        <div className="bf-panel p-2.5">
          <div className="bf-label">NDVI</div>
          <div className="bf-num text-base font-black text-ink">
            {fmtNum(telemetry.currentNDVI, lang, 2)}
          </div>
        </div>
      </div>

      <p className="text-[11px] text-muted leading-relaxed">
        {lang === 'ar'
          ? 'لا يوجد زمن سبق (lead time) مثبت ميدانيًا لهذا التنبيه، فلا نعرض رقم أيام.'
          : 'No field-validated lead time exists for this alert, so no day count is shown.'}
      </p>

      {level === 3 && onQuickIrrigateClick && (
        <button
          type="button"
          onClick={onQuickIrrigateClick}
          className="px-4 py-2 rounded-[10px] bg-clay text-white text-sm font-bold shadow-stamp-sm"
        >
          {lang === 'ar' ? 'راجع قرار الري' : 'Review irrigation decision'}
        </button>
      )}
    </div>
  );
}
