'use client';

import React, { useState, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownMessageProps {
  content: string;
}

export function AnimatedStreamingMessage({
  content,
  isLatest = false,
}: {
  content: string;
  isLatest?: boolean;
}) {
  const [displayedLength, setDisplayedLength] = useState(() => (isLatest ? 0 : content.length));
  const [isDone, setIsDone] = useState(() => !isLatest);

  useEffect(() => {
    if (!isLatest) {
      setDisplayedLength(content.length);
      setIsDone(true);
      return;
    }

    setDisplayedLength(0);
    setIsDone(false);

    let currentIndex = 0;
    // Step size calculated for smooth, fluid typewriter animation (~1-2 seconds total)
    const step = Math.max(3, Math.ceil(content.length / 60));
    const interval = setInterval(() => {
      currentIndex += step;
      if (currentIndex >= content.length) {
        setDisplayedLength(content.length);
        setIsDone(true);
        clearInterval(interval);
      } else {
        setDisplayedLength(currentIndex);
      }
    }, 18);

    return () => clearInterval(interval);
  }, [content, isLatest]);

  const visibleContent = isDone ? content : content.slice(0, displayedLength);

  return (
    <div onClick={() => setIsDone(true)} className="cursor-default">
      <MarkdownMessage content={visibleContent} />
      {!isDone && (
        <span className="inline-block w-2 h-3.5 bg-emerald-400 ml-1 rtl:mr-1 animate-pulse align-middle rounded-sm shadow-sm" />
      )}
    </div>
  );
}

/**
 * Widget tags come from model text, so their values are UNVERIFIED — they are
 * never presented as sensor readings (no ECOSTRESS/SMAP/NASA labels, no fixed
 * "excellent" verdict). Parsing is strict: malformed or ambiguous tokens
 * (e.g. [WIDGET:SPRAY:unsafe] must never read as safe) render nothing.
 * The system prompt forbids emitting these tags at all; this is defense in
 * depth for old stored messages.
 */
function parseWidget(rawToken: string):
  | { type: 'SOIL_HEALTH'; value: number }
  | { type: 'MOISTURE'; value: number }
  | { type: 'SPRAY'; safe: boolean }
  | { type: 'ROTATION'; crop: string; profitK: number; waterPct: number }
  | null {
  const inner = rawToken.slice(1, -1); // strip [ ]
  const parts = inner.split(':');
  if (parts[0] !== 'WIDGET') return null;
  const type = parts[1];
  const pct = (v: string | undefined): number | null => {
    if (v === undefined || !/^\d{1,3}$/.test(v.trim())) return null;
    const n = Number(v);
    return n >= 0 && n <= 100 ? n : null;
  };
  if (type === 'SOIL_HEALTH' || type === 'MOISTURE') {
    if (parts.length !== 3) return null;
    const value = pct(parts[2]);
    return value === null ? null : { type, value };
  }
  if (type === 'SPRAY') {
    if (parts.length !== 3) return null;
    const token = (parts[2] || '').trim().toLowerCase();
    if (token === 'safe' || token === 'true') return { type, safe: true };
    if (token === 'unsafe' || token === 'false') return { type, safe: false };
    return null; // anything else is ambiguous -> render nothing
  }
  if (type === 'ROTATION') {
    if (parts.length !== 5) return null;
    const crop = (parts[2] || '').trim().slice(0, 40);
    const profitK = /^-?\d{1,4}$/.test((parts[3] || '').trim()) ? Number(parts[3]) : null;
    const waterPct = pct(parts[4]);
    if (!crop || profitK === null || waterPct === null) return null;
    return { type, crop, profitK, waterPct };
  }
  return null;
}

const UNVERIFIED_LABEL = 'قيمة وردت في نص الرد — ليست قياسًا موثقًا من حساس أو مصدر رسمي';

export default function MarkdownMessage({ content }: MarkdownMessageProps) {
  const renderInlineWidget = (rawToken: string, key: number) => {
    const w = parseWidget(rawToken);
    if (!w) return null;

    if (w.type === 'SOIL_HEALTH') {
      const radius = 24;
      const circ = 2 * Math.PI * radius;
      const offset = circ - (w.value / 100) * circ;
      const verdict = w.value >= 75 ? 'مرتفعة حسب الرقم المذكور' : w.value >= 50 ? 'متوسطة حسب الرقم المذكور' : 'منخفضة حسب الرقم المذكور';
      return (
        <div key={key} className="my-2.5 p-3 rounded-2xl bg-white border border-[#1F5C36]/15 flex items-center justify-between gap-3 shadow-xs not-prose">
          <div className="flex items-center gap-3">
            <div className="relative w-12 h-12 shrink-0 flex items-center justify-center">
              <svg className="w-12 h-12 transform -rotate-90">
                <circle cx="24" cy="24" r={radius} stroke="#EEF1EA" strokeWidth="4" fill="transparent" />
                <circle cx="24" cy="24" r={radius} stroke="#1F5C36" strokeWidth="4" fill="transparent"
                  strokeDasharray={circ} strokeDashoffset={offset} strokeLinecap="round" />
              </svg>
              <span className="absolute inset-0 flex items-center justify-center font-mono font-bold text-xs text-[#1A241C]">
                {w.value}%
              </span>
            </div>
            <div>
              <span className="text-[10px] text-[#5A6B5C] font-bold block">مؤشر صحة مذكور في الرد</span>
              <span className="text-xs font-bold text-[#1F5C36]">{verdict}</span>
              <span className="text-[9px] text-[#B3261E] block">{UNVERIFIED_LABEL}</span>
            </div>
          </div>
        </div>
      );
    }

    if (w.type === 'MOISTURE') {
      return (
        <div key={key} className="my-2.5 p-3 rounded-2xl bg-white border border-[#1F5C36]/15 space-y-1.5 shadow-xs not-prose">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-[#1A241C]"> رطوبة مذكورة في الرد</span>
            <span className="font-mono font-bold text-[#1F5C36]">{w.value}%</span>
          </div>
          <div className="relative w-full h-2 rounded-full bg-[#EEF1EA] overflow-hidden flex">
            <div className="h-full rounded-full bg-[#1F5C36]" style={{ width: `${w.value}%` }} />
          </div>
          <span className="text-[9px] text-[#B3261E] block">{UNVERIFIED_LABEL}</span>
        </div>
      );
    }

    if (w.type === 'SPRAY') {
      return (
        <div key={key} className="my-2.5 p-3 rounded-2xl bg-white border border-[#1F5C36]/15 space-y-1.5 shadow-xs not-prose">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-[#1A241C]"> حالة رش مذكورة في الرد</span>
            <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold border ${
              w.safe ? 'bg-[#EEF1EA] text-[#1F6B3A] border-[#1F6B3A]/30' : 'bg-[#B3261E]/10 text-[#B3261E] border-[#B3261E]/30'
            }`}>
              {w.safe ? 'ذُكر أنها آمنة' : 'ذُكر أنها غير آمنة '}
            </span>
          </div>
          <span className="text-[9px] text-[#B3261E] block">{UNVERIFIED_LABEL} — تحقق من الطقس الفعلي قبل الرش</span>
        </div>
      );
    }

    // ROTATION — bar widths derive from the stated values, profit may be negative.
    const profitWidth = Math.min(100, Math.abs(w.profitK));
    return (
      <div key={key} className="my-2.5 p-3.5 rounded-2xl bg-white border border-[#1F5C36]/15 space-y-2 shadow-xs not-prose text-[#1A241C]">
        <div>
          <span className="text-[10px] text-[#1F5C36] font-bold block">ترشيح دورة مذكور في الرد</span>
          <span className="text-xs font-bold text-[#1A241C]">{w.crop}</span>
        </div>
        <div className="space-y-1.5 pt-1 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-[#435144] text-[11px] font-bold"> المكسب المذكور:</span>
            <div className="flex-1 mx-2 h-2 rounded-full bg-[#EEF1EA] overflow-hidden">
              <div className={`h-full rounded-full ${w.profitK >= 0 ? 'bg-[#1F6B3A]' : 'bg-[#B3261E]'}`} style={{ width: `${profitWidth}%` }} />
            </div>
            <span className={`font-mono font-bold text-[11px] ${w.profitK >= 0 ? 'text-[#1F6B3A]' : 'text-[#B3261E]'}`}>
              {w.profitK >= 0 ? '+' : ''}{w.profitK}k ج/ف
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[#435144] text-[11px] font-bold"> توفير المياه المذكور:</span>
            <div className="flex-1 mx-2 h-2 rounded-full bg-[#EEF1EA] overflow-hidden">
              <div className="h-full rounded-full bg-[#1F5C36]" style={{ width: `${w.waterPct}%` }} />
            </div>
            <span className="font-mono font-bold text-[#1F5C36] text-[11px]">وفر {w.waterPct}%</span>
          </div>
        </div>
        <span className="text-[9px] text-[#B3261E] block">{UNVERIFIED_LABEL}</span>
      </div>
    );
  };

  const widgetRegex = /(\[WIDGET:[A-Z_]+:[^\]]+\])/g;
  const segments = content.split(widgetRegex);

  return (
    <div className="prose prose-sm sm:prose-base lg:prose-lg dark:prose-invert max-w-none text-inherit leading-relaxed font-sans">
      {segments.map((seg, idx) => {
        if (seg.startsWith('[WIDGET:') && seg.endsWith(']')) {
          return renderInlineWidget(seg, idx);
        }
        return (
          <ReactMarkdown
            key={idx}
            remarkPlugins={[remarkGfm]}
            components={{
              p: ({ children }) => <p className="mb-2.5 last:mb-0 leading-relaxed text-inherit text-xs sm:text-sm lg:text-[16px]">{children}</p>,
              strong: ({ children }) => <strong className="font-bold text-inherit">{children}</strong>,
              ul: ({ children }) => <ul className="list-disc pr-4 pl-4 mb-2.5 space-y-1 text-xs sm:text-sm lg:text-[16px]">{children}</ul>,
              ol: ({ children }) => <ol className="list-decimal pr-4 pl-4 mb-2.5 space-y-1 text-xs sm:text-sm lg:text-[16px]">{children}</ol>,
              li: ({ children }) => <li className="text-inherit leading-normal">{children}</li>,
              h3: ({ children }) => <h3 className="text-sm sm:text-base lg:text-lg font-bold text-inherit mt-3 mb-1.5 flex items-center gap-1.5">{children}</h3>,
              h4: ({ children }) => <h4 className="text-xs sm:text-sm lg:text-base font-bold text-[#1F5C36] mt-2 mb-1">{children}</h4>,
              blockquote: ({ children }) => (
                <blockquote className="border-r-2 rtl:border-r-2 rtl:border-l-0 ltr:border-l-2 ltr:border-r-0 border-[#1F5C36] px-3 py-1.5 my-2 italic bg-[#EEF1EA]/50 rounded-xl text-inherit text-xs sm:text-sm lg:text-[15px]">
                  {children}
                </blockquote>
              ),
              code: ({ children }) => (
                <code className="px-1.5 py-0.5 text-xs lg:text-sm font-mono rounded bg-[#EEF1EA] text-[#1F5C36]">
                  {children}
                </code>
              ),
              table: ({ children }) => (
                <div className="my-3 overflow-x-auto rounded-2xl border border-[#1F5C36]/15 bg-[#F7F8F5] shadow-sm not-prose">
                  <table className="w-full text-right rtl:text-right ltr:text-left text-xs lg:text-sm border-collapse font-sans">
                    {children}
                  </table>
                </div>
              ),
              thead: ({ children }) => (
                <thead className="bg-[#EEF1EA] border-b border-[#1F5C36]/15 text-[#1A241C] font-bold text-[11px] lg:text-xs uppercase tracking-wider">
                  {children}
                </thead>
              ),
              tbody: ({ children }) => (
                <tbody className="divide-y divide-[#1F5C36]/10 text-[#1A241C] font-medium">
                  {children}
                </tbody>
              ),
              tr: ({ children }) => (
                <tr className="hover:bg-[#EEF1EA]/30 transition-colors">
                  {children}
                </tr>
              ),
              th: ({ children }) => (
                <th className="px-3.5 py-2.5 lg:px-4 lg:py-3 font-bold text-[#1A241C] whitespace-nowrap text-xs lg:text-sm">
                  {children}
                </th>
              ),
              td: ({ children }) => (
                <td className="px-3.5 py-2.5 lg:px-4 lg:py-3 whitespace-nowrap text-[#435144] text-xs lg:text-sm">
                  {children}
                </td>
              ),
            }}
          >
            {seg}
          </ReactMarkdown>
        );
      })}
    </div>
  );
}
