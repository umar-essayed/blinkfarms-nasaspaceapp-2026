'use client';

// Tool chip (r12): one quiet line — what ran and whether it worked.
// Expanding shows human label/value rows in the reply language, never
// raw JSON, English reason codes, or internal metadata.

import React, { useState } from 'react';
import { ToolInvocation, Language } from '@/lib/types';
import { cleanVisible, humanizeToolDetails } from '@/lib/ai/deterministicChat';
import {
  AlertTriangleIcon,
  CheckIcon,
  CompassIcon,
  DropletsIcon,
  GaugeIcon,
  LayersIcon,
  LeafIcon,
  LightningIcon,
  RefreshIcon,
  SatelliteIcon,
  SettingsIcon,
} from './Icons';

interface ToolExecutionBadgeProps {
  tool: ToolInvocation;
  lang: Language;
}

export default function ToolExecutionBadge({ tool, lang }: ToolExecutionBadgeProps) {
  const [isExpanded, setIsExpanded] = useState(false);
  const ar = lang === 'ar';

  const getToolIcon = (name: string) => {
    const cls = 'h-3.5 w-3.5 shrink-0';
    switch (name) {
      case 'simulate_crop_scenario':
        return <LeafIcon className={cls} />;
      case 'run_topsis_rotation_optimizer':
        return <RefreshIcon className={cls} />;
      case 'fetch_nasa_drought_telemetry':
        return <SatelliteIcon className={cls} />;
      case 'query_ithmar_knowledge_base':
        return <LayersIcon className={cls} />;
      case 'update_field_parameters':
        return <SettingsIcon className={cls} />;
      case 'explain_crop_decision_xai':
        return <CompassIcon className={cls} />;
      case 'get_smart_irrigation_prescription':
        return <DropletsIcon className={cls} />;
      case 'compute_field_intelligence_score':
        return <GaugeIcon className={cls} />;
      case 'fetch_5year_field_history':
        return <LayersIcon className={cls} />;
      default:
        return <LightningIcon className={cls} />;
    }
  };

  const label = cleanVisible(ar ? tool.labelAr : tool.labelEn, lang);
  const status = (tool as any).status as string | undefined;
  const statusText =
    status === 'success'
      ? ar ? 'تم' : 'done'
      : status === 'not_available'
        ? ar ? 'غير متاح' : 'unavailable'
        : status === 'error'
          ? ar ? 'فشل' : 'failed'
          : '';
  const statusClasses =
    status === 'success'
      ? 'text-[#2F6E3E]'
      : status === 'not_available'
        ? 'text-[#B87314]'
        : 'text-[#A8382B]';
  const details = humanizeToolDetails(tool as any, lang);
  const hasDetails = details.length > 0;

  return (
    <span className="inline-block max-w-full align-top">
      <button
        type="button"
        onClick={() => hasDetails && setIsExpanded(!isExpanded)}
        aria-expanded={hasDetails ? isExpanded : undefined}
        aria-label={hasDetails
          ? (ar ? `${label} — ${statusText}. التفاصيل` : `${label} — ${statusText}. Details`)
          : `${label} — ${statusText}`}
        className={`inline-flex items-center gap-1.5 px-2.5 min-h-[44px] rounded-full text-[11px] font-bold transition-all select-none active:scale-95 ${
          isExpanded
            ? 'bg-[#384536] text-[#FAF7F2]'
            : 'bg-[#EDE6D9]/80 hover:bg-[#E2D8C6] text-[#384536]'
        }`}
      >
        {getToolIcon(tool.name)}
        <span dir="auto" className="truncate">{label}</span>
        {statusText && (
          <span className={`inline-flex items-center gap-0.5 text-[11px] font-bold shrink-0 ${isExpanded ? 'text-[#EFDFC8]' : statusClasses}`}>
            {status === 'success' && <CheckIcon className="h-3 w-3" />}
            {status === 'error' && <AlertTriangleIcon className="h-3 w-3" />}
            {statusText}
          </span>
        )}
        {hasDetails && (
          <span aria-hidden="true" className="text-[11px] opacity-70">{isExpanded ? '▲' : '▼'}</span>
        )}
      </button>

      {isExpanded && hasDetails && (
        <span className="block mt-1.5 px-3 py-2 rounded-2xl bg-[#FAF7F2] text-[#243023] text-[11px] max-w-full">
          <dl className="space-y-1">
            {details.map((row) => (
              <span key={row.label} className="flex items-baseline justify-between gap-3">
                <dt className="font-semibold text-[#576855]">{row.label}</dt>
                <dd dir="auto" className="font-bold tabular-nums text-end">{row.value}</dd>
              </span>
            ))}
          </dl>
        </span>
      )}
    </span>
  );
}
