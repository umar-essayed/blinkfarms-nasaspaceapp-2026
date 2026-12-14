'use client';

import React, { useState } from 'react';
import { ToolInvocation, Language } from '@/lib/types';

interface ToolExecutionBadgeProps {
  tool: ToolInvocation;
  lang: Language;
}

export default function ToolExecutionBadge({ tool, lang }: ToolExecutionBadgeProps) {
  const [isExpanded, setIsExpanded] = useState(false);

  const getToolIcon = (name: string) => {
    switch (name) {
      case 'simulate_crop_scenario':
        return '🧬';
      case 'run_topsis_rotation_optimizer':
        return '⚖️';
      case 'fetch_nasa_drought_telemetry':
        return '🛰️';
      case 'query_ithmar_knowledge_base':
        return '🌱';
      case 'update_field_parameters':
        return '⚙️';
      case 'explain_crop_decision_xai':
        return '🧠';
      case 'simulate_what_if_scenario':
        return '⚡';
      case 'get_smart_irrigation_prescription':
        return '💧';
      case 'compute_field_intelligence_score':
        return '🏅';
      case 'fetch_5year_field_history':
        return '📜';
      default:
        return '⚡';
    }
  };

  const label = lang === 'ar' ? tool.labelAr : tool.labelEn;
  const summary = lang === 'ar' ? tool.summaryAr : tool.summaryEn;
  // Honest status: success / not_available / error are visually distinct and
  // a failed or unavailable tool never looks like a successful execution.
  const status = (tool as any).status as string | undefined;
  const statusText =
    status === 'success'
      ? lang === 'ar' ? 'تم التنفيذ' : 'executed'
      : status === 'not_available'
        ? lang === 'ar' ? 'غير متاح' : 'not available'
        : status === 'error'
          ? lang === 'ar' ? 'فشل التنفيذ' : 'failed'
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
        title={lang === 'ar' ? 'اضغط لعرض مدخلات ومخرجات الأداة' : 'Click to inspect tool telemetry'}
      >
        <span className="text-xs">{getToolIcon(tool.name)}</span>
        <span className="truncate">{label}</span>
        {statusText && (
          <span className={`text-[9px] px-1.5 py-0.5 rounded-full border font-bold shrink-0 ${statusClasses}`}>
            {statusText}
          </span>
        )}
        <span className="text-[9px] opacity-70 ml-0.5">{isExpanded ? '▲' : '▼'}</span>
      </button>

      {/* Expandable Parameter & Telemetry Drawer */}
      {isExpanded && (
        <div className="mt-1.5 p-3 rounded-2xl bg-[#FAF7F2] border border-[#384536]/15 text-[#243023] text-[11px] space-y-2 animate-fadeIn max-w-full overflow-hidden shadow-xs">
          {summary && (
            <p className={`font-semibold leading-snug ${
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
              <pre className="p-2 rounded-xl bg-white border border-[#384536]/10 text-[10px] font-mono overflow-x-auto text-[#243023]">
                {JSON.stringify(tool.input, null, 2)}
              </pre>
            </div>
          )}

          {tool.output && Object.keys(tool.output).length > 0 && (
            <div className="space-y-1">
              <span className="font-bold text-[#7E907C] block text-[10px] uppercase">
                {lang === 'ar' ? 'المخرجات:' : 'Outputs:'}
              </span>
              <pre className="p-2 rounded-xl bg-white border border-[#384536]/10 text-[10px] font-mono overflow-x-auto text-[#243023]">
                {JSON.stringify(tool.output, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}