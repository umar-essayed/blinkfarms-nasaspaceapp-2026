'use client';

import React, { useState } from 'react';
import { ToolInvocation, Language } from '@/lib/types';
import { cleanVisible } from '@/lib/ai/deterministicChat';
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

  const label = cleanVisible(lang === 'ar' ? tool.labelAr : tool.labelEn, lang);
  const rawSummary = lang === 'ar' ? tool.summaryAr : tool.summaryEn;
  const summary = rawSummary ? cleanVisible(rawSummary, lang) : rawSummary;
  // Honest status: success / not_available / error are visually distinct and
  // a failed or unavailable tool never looks like a successful execution.
  const status = (tool as any).status as string | undefined;
  const statusText =
    status === 'success'
      ? lang === 'ar' ? 'تم' : 'done'
      : status === 'not_available'
        ? lang === 'ar' ? 'غير متاح' : 'unavailable'
        : status === 'error'
          ? lang === 'ar' ? 'فشل' : 'failed'
          : '';
  const statusClasses =
    status === 'success'
      ? 'bg-[#2F6E3E]/10 text-[#2F6E3E] border-[#2F6E3E]/30'
      : status === 'not_available'
        ? 'bg-[#B87314]/10 text-[#B87314] border-[#B87314]/40'
        : 'bg-[#A8382B]/10 text-[#A8382B] border-[#A8382B]/40';

  return (
    <div className="inline-block max-w-full">
      {/* Clickable Pill Badge */}
      <button
        type="button"
        onClick={() => setIsExpanded(!isExpanded)}
        className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[10px] sm:text-[11px] font-bold transition-all border select-none active:scale-95 ${
          isExpanded
            ? 'bg-[#384536] text-[#FAF7F2] border-[#384536] shadow-xs'
            : 'bg-[#EDE6D9] hover:bg-[#E2D8C6] text-[#384536] border-[#384536]/15'
        }`}
        title={lang === 'ar' ? 'التفاصيل' : 'Details'}
      >
        {getToolIcon(tool.name)}
        <span dir="auto" className="truncate">{label}</span>
        {statusText && (
          <span className={`inline-flex items-center gap-0.5 text-[9px] px-1.5 py-0.5 rounded-full border font-bold shrink-0 ${statusClasses}`}>
            {status === 'success' && <CheckIcon className="h-2.5 w-2.5" />}
            {status === 'error' && <AlertTriangleIcon className="h-2.5 w-2.5" />}
            {statusText}
          </span>
        )}
        <span aria-hidden="true" className="text-[9px] opacity-70 ms-0.5">{isExpanded ? '▲' : '▼'}</span>
      </button>

      {/* Expandable Parameter & Telemetry Drawer */}
      {isExpanded && (
        <div className="mt-1.5 p-3 rounded-2xl bg-[#FAF7F2] border border-[#384536]/15 text-[#243023] text-[11px] space-y-2 animate-fadeIn max-w-full overflow-hidden shadow-xs">
          {summary && (
            <p dir="auto" className={`font-semibold leading-snug text-start ${
              status === 'success' ? 'text-[#2F6E3E]' : status === 'not_available' ? 'text-[#B87314]' : 'text-[#A8382B]'
            }`}>
              {summary}
            </p>
          )}

          {tool.input && Object.keys(tool.input).length > 0 && (
            <div className="space-y-1">
              <span className="font-bold text-[#7E907C] block text-[10px] uppercase">
                {lang === 'ar' ? 'المدخلات:' : 'Inputs:'}
              </span>
              <pre dir="ltr" className="p-2 rounded-xl bg-white border border-[#384536]/10 text-[10px] font-mono overflow-x-auto text-left text-[#243023]">
                {cleanVisible(JSON.stringify(tool.input, null, 2), lang, { isolate: false })}
              </pre>
            </div>
          )}

          {tool.output && Object.keys(tool.output).length > 0 && (
            <div className="space-y-1">
              <span className="font-bold text-[#7E907C] block text-[10px] uppercase">
                {lang === 'ar' ? 'المخرجات:' : 'Outputs:'}
              </span>
              <pre dir="ltr" className="p-2 rounded-xl bg-white border border-[#384536]/10 text-[10px] font-mono overflow-x-auto text-left text-[#243023]">
                {cleanVisible(JSON.stringify(tool.output, null, 2), lang, { isolate: false })}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}