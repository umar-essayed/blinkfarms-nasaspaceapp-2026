import React from 'react';
import { DataState, QualityStatus } from '@/lib/provenanceTypes';
import { t } from '@/lib/i18n';
import { cleanVisible } from '@/lib/ai/deterministicChat';
import type { Language } from '@/lib/types';
import { MapPinIcon } from './Icons';

/**
 * Badge states: the provenance contract states plus honest UI states.
 * The badge only ever describes what the caller actually knows —
 * there is no default "measured" quality and no default LIVE.
 */
export type BadgeState =
  | DataState
  | 'DEGRADED'
  | 'NOT_CONFIGURED'
  | 'UNAVAILABLE'
  | 'LOADING';

interface ProvenanceBadgeProps {
  state: BadgeState;
  quality?: QualityStatus;
  source?: string;
  /** Observation date/time (not retrieval time). */
  timestamp?: string | null;
  resolution?: string;
  lang?: Language;
}

const STYLES: Record<BadgeState, string> = {
  LIVE: 'bg-[#2F6E3E]/10 text-[#2F6E3E] border-[#2F6E3E]/40',
  DELAYED: 'bg-[#EDE6D9] text-[#384536] border-[#384536]/40',
  FORECAST: 'bg-[#EDE6D9] text-[#384536] border-[#384536]/40',
  HISTORICAL: 'bg-[#EDE6D9] text-[#384536] border-[#384536]/40',
  ESTIMATED: 'bg-[#B87314]/10 text-[#B87314] border-[#B87314]/60',
  SIMULATED: 'bg-[#B87314]/10 text-[#B87314] border-[#B87314]/60',
  USER_INPUT: 'bg-[#F6F2EA] text-[#243023] border-[#384536]/25',
  DEGRADED: 'bg-[#A8382B]/10 text-[#A8382B] border-[#A8382B]/40',
  NOT_CONFIGURED: 'bg-[#F6F2EA] text-[#576855] border-[#384536]/25',
  UNAVAILABLE: 'bg-[#F6F2EA] text-[#576855] border-[#384536]/25',
  LOADING: 'bg-[#F6F2EA] text-[#576855] border-[#384536]/25',
};

export default function ProvenanceBadge({
  state,
  quality,
  source,
  timestamp,
  resolution,
  lang = 'ar',
}: ProvenanceBadgeProps) {
  const d = t(lang);
  const label: Record<BadgeState, string> = {
    LIVE: d.live,
    DELAYED: lang === 'ar' ? 'متأخر' : 'Delayed',
    FORECAST: lang === 'ar' ? 'توقعات' : 'Forecast',
    HISTORICAL: d.historical,
    ESTIMATED: d.estimate,
    SIMULATED: d.simulation,
    USER_INPUT: d.userInput,
    DEGRADED: lang === 'ar' ? 'بيانات ناقصة' : 'Incomplete',
    NOT_CONFIGURED: d.statusNotConfigured,
    UNAVAILABLE: d.statusUnavailable,
    LOADING: lang === 'ar' ? 'جاري الجلب…' : 'Loading…',
  };

  // Numeric date only, inside a dir=ltr span — a locale month name inside
  // RTL text is what scrambled dates in earlier rounds.
  const parsed = timestamp ? new Date(timestamp) : null;
  const dateLabel =
    parsed && !Number.isNaN(parsed.getTime())
      ? parsed.toLocaleDateString('en-GB', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        })
      : null;

  return (
    <span className="inline-flex items-center gap-1.5 flex-wrap">
      <span
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${STYLES[state]}`}
      >
        {label[state]}
        {quality === 'synthetic_fixture' && (
          <span>({d.simulation})</span>
        )}
      </span>
      {source && (
        <span className="inline-flex items-center gap-1 text-[11px] text-[#576855] font-medium" title={d.source}>
          <MapPinIcon className="h-3.5 w-3.5 shrink-0" />
          <span dir="auto">{cleanVisible(source, lang)}</span>
          {resolution && (
            <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
              ({cleanVisible(resolution, lang, { isolate: false })})
            </span>
          )}
        </span>
      )}
      {dateLabel && (
        <span className="text-[11px] text-[#576855] font-medium" title={d.observationDate}>
          <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{dateLabel}</span>
        </span>
      )}
    </span>
  );
}
