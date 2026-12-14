import React from 'react';
import { DataState, QualityStatus } from '@/lib/provenanceTypes';
import { t } from '@/lib/i18n';
import type { Language } from '@/lib/types';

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
  LIVE: 'bg-leaf-soft text-leaf border-leaf/40',
  DELAYED: 'bg-canal-soft text-canal border-canal/40',
  FORECAST: 'bg-canal-soft text-canal border-canal/40',
  HISTORICAL: 'bg-canal-soft text-canal border-canal/40',
  ESTIMATED: 'bg-wheat-soft text-wheat border-wheat-fill/60',
  SIMULATED: 'bg-wheat-soft text-wheat border-wheat-fill/60',
  USER_INPUT: 'bg-paper-2 text-ink-2 border-ink/25',
  DEGRADED: 'bg-clay-soft text-clay border-clay/40',
  NOT_CONFIGURED: 'bg-paper-2 text-muted border-ink/25',
  UNAVAILABLE: 'bg-paper-2 text-muted border-ink/25',
  LOADING: 'bg-paper-2 text-muted border-ink/25',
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
    FORECAST: lang === 'ar' ? 'توقعات نموذج' : 'Model forecast',
    HISTORICAL: d.historical,
    ESTIMATED: d.estimate,
    SIMULATED: d.simulation,
    USER_INPUT: d.userInput,
    DEGRADED: d.statusDegraded,
    NOT_CONFIGURED: d.statusNotConfigured,
    UNAVAILABLE: d.statusUnavailable,
    LOADING: d.statusLoading,
  };

  const dateLabel = timestamp
    ? new Date(timestamp).toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-US')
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
        <span className="text-[11px] text-muted font-medium">
          {d.source}: {source}
          {resolution ? ` (${resolution})` : ''}
        </span>
      )}
      {dateLabel && (
        <span className="text-[11px] text-muted bf-num">
          {d.observationDate}: {dateLabel}
        </span>
      )}
    </span>
  );
}
