'use client';

import React from 'react';
import {
  DataAvailabilityStatus,
  FlashDroughtTelemetry,
  Language,
  UnifiedFarmVitals,
} from '@/lib/types';
import { fmtNum, t } from '@/lib/i18n';
import ProvenanceBadge, { BadgeState } from './ProvenanceBadge';
import { DiagnosticTargetMetric } from './NasaScienceLabModal';
import { DropletsIcon, LeafIcon, WindIcon } from './Icons';

interface FarmerMorningVitalsProps {
  telemetry: FlashDroughtTelemetry | null;
  vitals?: UnifiedFarmVitals | null;
  status: DataAvailabilityStatus;
  areaFeddan: number;
  lang: Language;
  mode?: 'all' | 'side_decisions' | 'bottom_gauges';
  onOpenScienceModal?: (
    tab?: 'diagnostic' | 'satellites' | 'equations' | 'topsis',
    eqId?: number,
    targetMetric?: DiagnosticTargetMetric
  ) => void;
  onRetry?: () => void;
}

function badgeFor(status: DataAvailabilityStatus): BadgeState {
  switch (status) {
    case 'ready':
      return 'ESTIMATED'; // plant indicators are model outputs
    case 'degraded':
      return 'DEGRADED';
    case 'not_configured':
      return 'NOT_CONFIGURED';
    case 'loading':
      return 'LOADING';
    default:
      return 'UNAVAILABLE';
  }
}

export default function FarmerMorningVitals({
  telemetry,
  vitals,
  status,
  areaFeddan,
  lang,
  mode = 'all',
  onOpenScienceModal,
  onRetry,
}: FarmerMorningVitalsProps) {
  const d = t(lang);
  const ready = status === 'ready' && telemetry !== null && vitals != null;

  const statePanel = (title: string, note: string, showRetry: boolean) => (
    <div className="bf-card p-5 h-full flex flex-col justify-center gap-3" role="status">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h2 className="text-base font-black text-ink">{d.decisionsTitle}</h2>
        <ProvenanceBadge state={badgeFor(status)} lang={lang} />
      </div>
      {status === 'loading' ? (
        <div aria-busy="true" className="space-y-2">
          <p className="text-sm font-bold text-muted">{d.statusLoading}</p>
          <div className="bf-skeleton h-10 w-full" />
          <div className="bf-skeleton h-10 w-4/5" />
          <div className="bf-skeleton h-10 w-3/5" />
        </div>
      ) : (
        <>
          <p className="text-sm font-black text-ink">{title}</p>
          <p className="text-sm leading-relaxed text-muted">{note}</p>
          {showRetry && onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="self-start px-4 py-2 rounded-[10px] bg-ink text-paper text-sm font-bold shadow-stamp-sm active:translate-x-px active:translate-y-px"
            >
              {d.retry}
            </button>
          )}
        </>
      )}
    </div>
  );

  if (!ready) {
    if (mode === 'bottom_gauges') return null;
    const title =
      status === 'degraded'
        ? d.statusDegraded
        : status === 'not_configured'
          ? d.statusNotConfigured
          : status === 'empty'
            ? d.emptyNote
            : d.statusError;
    const note =
      status === 'degraded'
        ? d.degradedNote
        : status === 'not_configured'
          ? d.notConfiguredNote
          : status === 'empty'
            ? d.emptyNote
            : d.errorNote;
    return (
      <section aria-label={d.decisionsTitle} className="w-full h-full">
        {statePanel(title, note, status !== 'loading')}
      </section>
    );
  }

  const irr = vitals.irrigationPrescription;
  const spray = vitals.sprayWindow;
  const temp = vitals.temperature;
  const hydro = vitals.hydrology;
  const isAlert = telemetry.isFlashDroughtAlert;
  const obsDate =
    telemetry.provenance?.nasa_observation_date || telemetry.currentDate;
  const sourceLabel = telemetry.provenance?.data_source;

  const decisionRow = (
    icon: React.ReactNode,
    label: string,
    sub: string,
    value: React.ReactNode,
    metric: DiagnosticTargetMetric
  ) => (
    <div className="bf-panel p-3 flex items-center justify-between gap-3 min-w-0">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="shrink-0 w-9 h-9 rounded-[10px] bg-paper-card border border-ink/20 flex items-center justify-center text-canal">
          {icon}
        </span>
        <div className="min-w-0">
          <div className="text-[13px] font-black text-ink leading-tight">{label}</div>
          <div className="text-[11px] text-muted leading-tight mt-0.5">{sub}</div>
        </div>
      </div>
      <div className="text-end shrink-0">
        {value}
        {onOpenScienceModal && (
          <button
            type="button"
            onClick={() => onOpenScienceModal('diagnostic', undefined, metric)}
            className="block ms-auto mt-1 text-[11px] font-bold text-canal underline underline-offset-2"
          >
            {d.details}
          </button>
        )}
      </div>
    </div>
  );

  const sideDecisions = (
    <div className="bf-card p-4 sm:p-5 h-full flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3 pb-3 border-b-2 border-ink/10">
        <div className="min-w-0">
          <p className="bf-label">{d.decisionsTitle}</p>
          <h2
            className={`text-base sm:text-lg font-black leading-snug mt-1 ${
              isAlert ? 'text-clay' : 'text-ink'
            }`}
          >
            {isAlert ? d.alertActive : d.alertNone}
          </h2>
          <p className="text-[11px] text-muted mt-1 leading-relaxed">
            {d.modelEstimateNote}
          </p>
        </div>
        <div className="shrink-0 text-center bf-panel px-3 py-2">
          <div className="bf-label">ESI</div>
          <div className="bf-num text-xl font-black text-ink">
            {fmtNum(hydro.evaporativeStressIndex, lang, 2)}
          </div>
          <div className="text-[10px] text-muted bf-num">
            Δ7d {fmtNum(hydro.deltaESI7d, lang, 2)}
          </div>
        </div>
      </div>

      <ProvenanceBadge
        state="ESTIMATED"
        source={sourceLabel}
        timestamp={obsDate}
        lang={lang}
      />

      <div className="flex-1 flex flex-col justify-between gap-2.5">
        {decisionRow(
          <DropletsIcon className="w-5 h-5" />,
          d.irrigationToday,
          `${d.irrigationDepth}: ${fmtNum(irr.depthMm, lang, 1)} ${lang === 'ar' ? 'مم' : 'mm'}` +
            (areaFeddan > 0
              ? ` · ${d.totalForField}: ${fmtNum(irr.volumeTotalFieldM3, lang, 0)} ${lang === 'ar' ? 'م³' : 'm³'}`
              : ''),
          <div className="bf-num text-lg sm:text-xl font-black text-ink">
            {fmtNum(irr.volumePerFeddanM3, lang, 0)}{' '}
            <span className="text-[11px] font-bold text-muted">{d.perFeddan}</span>
          </div>,
          'irrigation'
        )}

        {decisionRow(
          <WindIcon className="w-5 h-5" />,
          d.sprayWindow,
          spray.windSpeedKmH === null
            ? d.sprayUnknown
            : `${d.wind}: ${fmtNum(spray.windSpeedKmH, lang, 0)} ${lang === 'ar' ? 'كم/س' : 'km/h'}` +
              (spray.relativeHumidityPct !== null
                ? ` · ${d.humidity}: ${fmtNum(spray.relativeHumidityPct, lang, 0)}%`
                : '') +
              (spray.rainMm !== null
                ? ` · ${d.rain}: ${fmtNum(spray.rainMm, lang, 1)} ${lang === 'ar' ? 'مم' : 'mm'}`
                : ''),
          <div
            className={`text-sm sm:text-base font-black ${
              spray.isSafeToSpray === null
                ? 'text-muted'
                : spray.isSafeToSpray
                  ? 'text-leaf'
                  : 'text-clay'
            }`}
          >
            {spray.isSafeToSpray === null
              ? d.notComputed
              : spray.isSafeToSpray
                ? d.spraySafe
                : d.sprayUnsafe}
          </div>,
          'spray'
        )}

        {decisionRow(
          <LeafIcon className="w-5 h-5" />,
          d.canopyTemp,
          `${d.airTemp}: ${fmtNum(temp.ambientAirC, lang, 1)}° · ${d.tempDiff}: ${fmtNum(temp.deltaTC, lang, 1)}°`,
          <div className="bf-num text-lg sm:text-xl font-black text-ink">
            {fmtNum(temp.canopyTempC, lang, 1)}°
          </div>,
          'temp'
        )}
      </div>
    </div>
  );

  const gauge = (
    label: string,
    value: string,
    sub: string,
    fraction: number | null,
    metric: DiagnosticTargetMetric
  ) => (
    <div className="bf-panel p-3.5 space-y-2 min-w-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-black text-ink">{label}</span>
        <span className="bf-num text-base font-black text-ink">{value}</span>
      </div>
      {fraction !== null && (
        <div
          className="h-2.5 rounded-full bg-paper-2 border border-ink/15 overflow-hidden"
          role="img"
          aria-label={`${label}: ${value}`}
        >
          <div
            className="h-full bg-canal"
            style={{ width: `${Math.max(0, Math.min(100, fraction * 100))}%` }}
          />
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] text-muted leading-snug">{sub}</p>
        {onOpenScienceModal && (
          <button
            type="button"
            onClick={() => onOpenScienceModal('diagnostic', undefined, metric)}
            className="shrink-0 text-[11px] font-bold text-canal underline underline-offset-2"
          >
            {d.details}
          </button>
        )}
      </div>
    </div>
  );

  const bottomGauges = (
    <div className="bf-card p-4 sm:p-5 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap pb-2 border-b-2 border-ink/10">
        <h3 className="text-sm font-black text-ink">{d.indicatorsTitle}</h3>
        <ProvenanceBadge
          state="ESTIMATED"
          source={sourceLabel}
          timestamp={obsDate}
          lang={lang}
        />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {gauge(
          d.esi,
          fmtNum(hydro.evaporativeStressIndex, lang, 2),
          `${d.deltaEsi}: ${fmtNum(hydro.deltaESI7d, lang, 2)}`,
          hydro.evaporativeStressIndex,
          'drought'
        )}
        {gauge(
          d.rootMoisture,
          `${fmtNum(hydro.rootZoneMoistureMm, lang, 0)} ${lang === 'ar' ? 'مم' : 'mm'}`,
          hydro.rootZoneMoisturePercent === null
            ? lang === 'ar'
              ? 'النسبة غير متاحة: السعة الحقلية مش في العقد'
              : 'Percent unavailable: field capacity not in contract'
            : `${fmtNum(hydro.rootZoneMoisturePercent, lang, 0)}%`,
          hydro.rootZoneMoisturePercent === null
            ? null
            : hydro.rootZoneMoisturePercent / 100,
          'irrigation'
        )}
        {gauge(
          d.ndvi,
          fmtNum(vitals.flashDroughtThreat.currentNDVI, lang, 2),
          lang === 'ar'
            ? 'قيمة مرجعة من المحرك؛ مصدر الرصد يظهر في التفاصيل إن وُثّق'
            : 'Engine-returned value; observation source shown in details when documented',
          vitals.flashDroughtThreat.currentNDVI,
          'health'
        )}
      </div>
      <p className="text-[11px] text-muted leading-relaxed">{d.modelEstimateNote}</p>
    </div>
  );

  if (mode === 'side_decisions') {
    return (
      <section aria-label={d.decisionsTitle} className="w-full h-full">
        {sideDecisions}
      </section>
    );
  }
  if (mode === 'bottom_gauges') {
    return (
      <section aria-label={d.indicatorsTitle} className="w-full">
        {bottomGauges}
      </section>
    );
  }
  return (
    <section aria-label={d.decisionsTitle} className="w-full space-y-4">
      {sideDecisions}
      {bottomGauges}
    </section>
  );
}
