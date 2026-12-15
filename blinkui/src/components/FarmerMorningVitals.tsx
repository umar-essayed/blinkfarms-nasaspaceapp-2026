'use client';

// Round 5: Omar's original composition restored exactly (d8cfd16) —
// side card = health ring header + 3 decision rows (irrigation / spray /
// canopy), bottom banner = 3 gauge columns. Honest data only: the ring
// shows the engine ESI (model estimate, labelled), the "NASA Sync" pill
// became the real provenance (source + observation date), the fake
// spray-hours / 14-day-safe gauges became ESI / root-moisture / NDVI
// gauges in the same shapes. No invented health score, no fixed times.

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

interface FarmerMorningVitalsProps {
  telemetry: FlashDroughtTelemetry | null;
  vitals?: UnifiedFarmVitals | null;
  status: DataAvailabilityStatus;
  areaFeddan: number;
  lang: Language;
  mode?: 'all' | 'side_decisions' | 'bottom_gauges';
  /** Today's decision headline from the dashboard (derived from vitals). */
  headline?: string;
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

/** Number isolated LTR so RTL text never reorders it. */
function N({ children }: { children: React.ReactNode }) {
  return (
    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
      {children}
    </span>
  );
}

export default function FarmerMorningVitals({
  telemetry,
  vitals,
  status,
  areaFeddan,
  lang,
  mode = 'all',
  headline,
  onOpenScienceModal,
  onRetry,
}: FarmerMorningVitalsProps) {
  const d = t(lang);
  const ar = lang === 'ar';
  const ready = status === 'ready' && telemetry !== null && vitals != null;

  const card =
    'rounded-3xl bg-white border border-[#384536]/10 shadow-[0_4px_24px_rgba(56,69,54,0.04)]';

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
      <section aria-label={d.decisionsTitle} className="w-full h-full font-sans select-none">
        <div className={`${card} p-4 sm:p-5 h-full flex flex-col justify-center space-y-3`} role="status">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h2 className="text-sm sm:text-base font-black text-[#243023]">
              {headline || d.decisionsTitle}
            </h2>
            <ProvenanceBadge state={badgeFor(status)} lang={lang} />
          </div>
          {status === 'loading' ? (
            <div aria-busy="true" className="space-y-2.5">
              <p className="text-xs font-bold text-[#576855]">{d.statusLoading}</p>
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="rounded-2xl bg-[#FAF7F2] p-3 border border-[#384536]/8 h-[62px] animate-pulse"
                />
              ))}
            </div>
          ) : (
            <>
              <p className="text-sm font-black text-[#243023]">{title}</p>
              <p className="text-xs leading-relaxed text-[#576855]">{note}</p>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="self-start px-4 py-2 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all"
                >
                  {d.retry}
                </button>
              )}
            </>
          )}
        </div>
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

  // Ring = engine ESI (0..1 model estimate), not an invented health score.
  const esi = hydro.evaporativeStressIndex;
  const esiPct =
    esi === null || esi === undefined || !Number.isFinite(esi)
      ? null
      : Math.max(0, Math.min(100, Math.round(esi * 100)));
  const ringRadius = 26;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset =
    ringCircumference - ((esiPct ?? 0) / 100) * ringCircumference;

  const eqButton = (metric: DiagnosticTargetMetric) =>
    onOpenScienceModal ? (
      <button
        type="button"
        onClick={() => onOpenScienceModal('diagnostic', undefined, metric)}
        className="text-[9px] text-[#576855] bg-[#EDE6D9] px-1.5 py-0.5 rounded-full hover:bg-[#384536] hover:text-white transition-colors shrink-0"
      >
        {ar ? 'التفاصيل' : 'Details'}
      </button>
    ) : null;

  const decisionCard = (
    emoji: string,
    label: string,
    sub: React.ReactNode,
    value: React.ReactNode,
    chip: React.ReactNode,
    metric: DiagnosticTargetMetric
  ) => (
    <div className="rounded-2xl bg-[#FAF7F2] p-3 border border-[#384536]/8 flex items-center justify-between gap-2 hover:border-[#384536]/20 transition-all min-w-0">
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="text-xl shrink-0" aria-hidden="true">{emoji}</span>
        <div className="min-w-0">
          <div className="text-xs font-bold text-[#576855] flex items-center gap-1.5">
            <span className="truncate">{label}</span>
            {eqButton(metric)}
          </div>
          <div className="text-[10px] text-[#7E907C] font-medium leading-snug">{sub}</div>
        </div>
      </div>
      <div className="text-end shrink-0">
        {value}
        {chip}
      </div>
    </div>
  );

  const renderSideDecisions = () => (
    <div className={`${card} p-4 sm:p-5 flex flex-col justify-between h-full space-y-3`}>
      {/* Top Header: ESI Ring & Field Status (original health-ring slot) */}
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#384536]/8">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative w-14 h-14 shrink-0 flex items-center justify-center">
            <svg className="w-14 h-14 transform -rotate-90" viewBox="0 0 64 64" aria-hidden="true">
              <circle cx="32" cy="32" r={ringRadius} stroke="#EDE6D9" strokeWidth="5" fill="transparent" />
              <circle
                cx="32"
                cy="32"
                r={ringRadius}
                stroke={
                  esiPct === null
                    ? '#EDE6D9'
                    : esiPct >= 60
                      ? '#2F6E3E'
                      : esiPct >= 40
                        ? '#B87314'
                        : '#A8382B'
                }
                strokeWidth="5"
                fill="transparent"
                strokeDasharray={ringCircumference}
                strokeDashoffset={ringOffset}
                strokeLinecap="round"
                className="transition-all duration-1000 ease-out"
              />
            </svg>
            <span className="absolute font-mono font-black text-sm text-[#243023]">
              <N>{esiPct === null ? '—' : `${esiPct}%`}</N>
            </span>
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[11px] font-bold text-[#576855]">
                {ar ? 'مؤشر الإجهاد التبخري ESI (تقدير نموذج)' : 'Evaporative stress ESI (model)'}
              </span>
              {eqButton('health')}
            </div>
            <h2
              className={`text-sm sm:text-base font-black mt-0.5 ${
                isAlert ? 'text-[#A8382B]' : 'text-[#243023]'
              }`}
            >
              {headline || (isAlert ? d.alertActive : d.alertNone)}
            </h2>
            <p className="text-[10px] text-[#7E907C] font-medium mt-0.5">
              {d.deltaEsi}: <N>{fmtNum(hydro.deltaESI7d, lang, 2)}</N>
            </p>
          </div>
        </div>

        <div className="shrink-0">
          <ProvenanceBadge
            state="ESTIMATED"
            source={sourceLabel}
            timestamp={obsDate}
            lang={lang}
          />
        </div>
      </div>

      {/* 3 Core Decisions: Vertical Stack with Horizontal Row Cards */}
      <div className="flex-1 flex flex-col justify-between gap-2.5">
        {decisionCard(
          '💧',
          d.irrigationToday,
          <>
            {d.irrigationDepth} <N>{fmtNum(irr.depthMm, lang, 1)}</N> {ar ? 'مم' : 'mm'}
            {areaFeddan > 0 && (
              <>
                {' · '}
                {d.totalForField} <N>{fmtNum(irr.volumeTotalFieldM3, lang, 0)}</N>{' '}
                {ar ? 'م³' : 'm³'}
              </>
            )}
          </>,
          <div className="text-lg sm:text-xl font-black font-mono text-[#243023]">
            <N>{fmtNum(irr.volumePerFeddanM3, lang, 0)}</N>{' '}
            <span className="text-[11px] font-sans font-bold text-[#576855]">{d.perFeddan}</span>
          </div>,
          <span className="text-[9px] text-[#576855] bg-[#EDE6D9] px-1.5 py-0.5 rounded font-bold">
            {ar ? 'تقدير نموذج' : 'Model estimate'}
          </span>,
          'irrigation'
        )}

        {decisionCard(
          '💨',
          d.sprayWindow,
          spray.windSpeedKmH === null ? (
            d.sprayUnknown
          ) : (
            <>
              {d.wind} <N>{fmtNum(spray.windSpeedKmH, lang, 0)}</N> {ar ? 'كم/س' : 'km/h'}
              {spray.relativeHumidityPct !== null && (
                <>
                  {' · '}
                  {d.humidity} <N>{fmtNum(spray.relativeHumidityPct, lang, 0)}%</N>
                </>
              )}
              {spray.rainMm !== null && (
                <>
                  {' · '}
                  {d.rain} <N>{fmtNum(spray.rainMm, lang, 1)}</N> {ar ? 'مم' : 'mm'}
                </>
              )}
            </>
          ),
          <div
            className={`text-sm sm:text-base font-black ${
              spray.isSafeToSpray === null
                ? 'text-[#576855]'
                : spray.isSafeToSpray
                  ? 'text-[#2F6E3E]'
                  : 'text-[#A8382B]'
            }`}
          >
            {spray.isSafeToSpray === null
              ? d.notComputed
              : spray.isSafeToSpray
                ? d.spraySafe
                : d.sprayUnsafe}
          </div>,
          <span className="text-[9px] text-[#7E907C] font-medium">
            {ar ? 'من ظروف مقاسة، مش مواعيد ثابتة' : 'From measured conditions'}
          </span>,
          'spray'
        )}

        {decisionCard(
          '🌿',
          d.canopyTemp,
          <>
            {d.airTemp} <N>{fmtNum(temp.ambientAirC, lang, 1)}°</N>
            {' · '}
            {d.tempDiff} <N>{fmtNum(temp.deltaTC, lang, 1)}°</N>
          </>,
          <div className="text-lg sm:text-xl font-black font-mono text-[#243023]">
            <N>{fmtNum(temp.canopyTempC, lang, 1)}°</N>{' '}
            <span className="text-[11px] font-sans font-bold text-[#576855]">
              {ar ? 'مئوية' : '°C'}
            </span>
          </div>,
          <span className="text-[9px] text-[#576855] bg-[#EDE6D9] px-1.5 py-0.5 rounded font-bold">
            {ar ? 'تقدير نموذج' : 'Model estimate'}
          </span>,
          'temp'
        )}
      </div>

      <p className="text-[10px] text-[#7E907C] leading-relaxed">{d.modelEstimateNote}</p>
    </div>
  );

  const gauge = (
    emoji: string,
    label: string,
    value: React.ReactNode,
    fraction: number | null,
    sub: React.ReactNode,
    metric: DiagnosticTargetMetric
  ) => (
    <div className="bg-[#FAF7F2] p-3.5 rounded-2xl border border-[#384536]/8 space-y-2 min-w-0">
      <div className="flex justify-between items-center gap-2 text-xs font-bold text-[#576855]">
        <span className="flex items-center gap-1.5 min-w-0">
          <span aria-hidden="true">{emoji}</span>
          <span className="truncate">{label}</span>
          {eqButton(metric)}
        </span>
        <span className="font-mono text-[#243023] font-black text-sm shrink-0">{value}</span>
      </div>
      {fraction !== null ? (
        <div
          className="w-full h-2 rounded-full bg-[#EDE6D9] overflow-hidden"
          role="img"
          aria-label={label}
        >
          <div
            className="h-full bg-[#384536] rounded-full transition-all duration-500"
            style={{ width: `${Math.max(0, Math.min(100, fraction * 100))}%` }}
          />
        </div>
      ) : (
        <div className="w-full h-2 rounded-full bg-[#EDE6D9]" aria-hidden="true" />
      )}
      <div className="text-[10px] text-[#7E907C] leading-snug">{sub}</div>
    </div>
  );

  const renderBottomGauges = () => (
    <div className={`${card} p-4 sm:p-5 lg:p-6 space-y-4`}>
      {/* Banner Header */}
      <div className="flex items-center justify-between gap-2 flex-wrap pb-3 border-b border-[#384536]/8">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-base" aria-hidden="true">📊</span>
          <h3 className="text-sm font-black text-[#243023]">{d.indicatorsTitle}</h3>
        </div>
        <ProvenanceBadge
          state="ESTIMATED"
          source={sourceLabel}
          timestamp={obsDate}
          lang={lang}
        />
      </div>

      {/* 3 Spacious Columns Across the Full Width */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4">
        {gauge(
          '🌱',
          d.rootMoisture,
          <>
            <N>{fmtNum(hydro.rootZoneMoistureMm, lang, 0)}</N>{' '}
            <span className="text-[11px] font-sans font-bold text-[#576855]">
              {ar ? 'مم' : 'mm'}
            </span>
          </>,
          hydro.rootZoneMoisturePercent === null
            ? null
            : hydro.rootZoneMoisturePercent / 100,
          hydro.rootZoneMoisturePercent === null ? (
            ar
              ? 'النسبة غير متاحة: السعة الحقلية مش في العقد'
              : 'Percent unavailable: field capacity not in contract'
          ) : (
            <>
              <N>{fmtNum(hydro.rootZoneMoisturePercent, lang, 0)}%</N>
              {ar ? ' من السعة الحقلية (نموذج)' : ' of field capacity (model)'}
            </>
          ),
          'irrigation'
        )}

        {gauge(
          '🛡️',
          d.esi,
          <N>{fmtNum(esi, lang, 2)}</N>,
          esi,
          <>
            {d.deltaEsi}: <N>{fmtNum(hydro.deltaESI7d, lang, 2)}</N>
            {' · '}
            {isAlert ? d.alertActive : d.alertNone}
          </>,
          'drought'
        )}

        {gauge(
          '🌿',
          d.ndvi,
          <N>{fmtNum(vitals.flashDroughtThreat.currentNDVI, lang, 2)}</N>,
          vitals.flashDroughtThreat.currentNDVI,
          ar
            ? 'قيمة مرجعة من المحرك؛ مصدر الرصد في التفاصيل إن وُثّق'
            : 'Engine-returned value; source in details when documented',
          'health'
        )}
      </div>

      <p className="text-[10px] text-[#7E907C] leading-relaxed">{d.modelEstimateNote}</p>
    </div>
  );

  if (mode === 'side_decisions') {
    return (
      <section aria-label={d.decisionsTitle} className="w-full h-full font-sans select-none">
        {renderSideDecisions()}
      </section>
    );
  }
  if (mode === 'bottom_gauges') {
    return (
      <section aria-label={d.indicatorsTitle} className="w-full font-sans select-none">
        {renderBottomGauges()}
      </section>
    );
  }
  return (
    <section aria-label={d.decisionsTitle} className="w-full space-y-4 font-sans select-none">
      {renderSideDecisions()}
      {renderBottomGauges()}
    </section>
  );
}
