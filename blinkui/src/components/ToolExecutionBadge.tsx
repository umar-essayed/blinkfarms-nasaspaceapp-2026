'use client';

import React, { useState } from 'react';
import { ToolInvocation, Language } from '@/lib/types';

interface ToolExecutionBadgeProps {
  tool: ToolInvocation;
  lang: Language;
}

export default function ToolExecutionBadge({ tool, lang }: ToolExecutionBadgeProps) {
  const [isExpanded, setIsExpanded] = useState(false);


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
      ? 'bg-[#1F6B3A]/10 text-[#1F6B3A] border-[#1F6B3A]/30'
      : status === 'not_available'
        ? 'bg-[#7A4E00]/10 text-[#7A4E00] border-[#7A4E00]/40'
        : 'bg-[#B3261E]/10 text-[#B3261E] border-[#B3261E]/40';

  return (
    <div className="inline-block max-w-full">
      {/* Clickable Pill Badge */}
      <button
        type="button"
        onClick={() => setIsExpanded(!isExpanded)}
        className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[10px] sm:text-[11px] font-bold transition-all border select-none active:scale-95 ${
          isExpanded
            ? 'bg-[#1F5C36] text-[#F7F8F5] border-[#1F5C36] shadow-xs'
            : 'bg-[#EEF1EA] hover:bg-[#E3E8DE] text-[#1F5C36] border-[#1F5C36]/15'
        }`}
        title={lang === 'ar' ? 'اضغط لعرض مدخلات ومخرجات الأداة' : 'Click to inspect tool telemetry'}
      >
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
        <div className="mt-1.5 p-3 rounded-2xl bg-[#F7F8F5] border border-[#1F5C36]/15 text-[#1A241C] text-[11px] space-y-2 animate-fadeIn max-w-full overflow-hidden shadow-xs">
          {summary && (
            <p className={`font-semibold leading-snug ${
              status === 'success' ? 'text-[#1F6B3A]' : status === 'not_available' ? 'text-[#7A4E00]' : 'text-[#B3261E]'
            }`}>
              {summary}
            </p>
          )}

          {tool.input && Object.keys(tool.input).length > 0 && (
            <div className="space-y-1">
              <span className="font-bold text-[#5A6B5C] block text-[10px] uppercase">
                {lang === 'ar' ? 'المدخلات:' : 'Inputs:'}
              </span>
              <pre className="p-2 rounded-xl bg-white border border-[#1F5C36]/10 text-[10px] font-mono overflow-x-auto text-[#1A241C]">
                {JSON.stringify(tool.input, null, 2)}
              </pre>
            </div>
          )}

          {tool.output && Object.keys(tool.output).length > 0 && (
            <div className="space-y-1">
              <span className="font-bold text-[#5A6B5C] block text-[10px] uppercase">
                {lang === 'ar' ? 'المخرجات:' : 'Outputs:'}
              </span>
              <pre className="p-2 rounded-xl bg-white border border-[#1F5C36]/10 text-[10px] font-mono overflow-x-auto text-[#1A241C]">
                {JSON.stringify(tool.output, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}