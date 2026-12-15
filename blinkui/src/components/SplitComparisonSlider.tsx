'use client';

import React, { useRef, useState } from 'react';
import { Language } from '@/lib/types';
import { fmtNum, t } from '@/lib/i18n';

interface SplitComparisonSliderProps {
  lang: Language;
  /** Engine-returned values, or null when unavailable. Never defaulted. */
  canopyTempAnomaly: number | null;
  esi?: number | null;
  ndvi?: number | null;
  isShockActive: boolean | null;
}

/**
 * Illustrative comparison diagram (explicitly not satellite imagery).
 * Values render only when passed in from a real engine response.
 * Keyboard accessible via the range input; pointer drag also works.
 */
export default function SplitComparisonSlider({
  lang,
  canopyTempAnomaly,
  esi = null,
  ndvi = null,
  isShockActive,
}: SplitComparisonSliderProps) {
  const d = t(lang);
  const ar = lang === 'ar';
  const [pos, setPos] = useState(50);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const moveTo = (clientX: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setPos(Math.max(5, Math.min(95, pct)));
  };

  return (
    <div className="space-y-3">
      <div>
        <h4 className="text-sm font-bold text-ink">
          {ar
            ? 'مقارنة توضيحية: مؤشر الإجهاد مقابل الخضرة'
            : 'Illustrative comparison: stress index vs greenness'}
        </h4>
        <p className="text-xs text-muted mt-0.5 leading-relaxed">
          {ar
            ? 'رسم توضيحي لشرح الفكرة — ليست صورة قمر صناعي ولا قياسًا لحقلك. القيم تظهر فقط لو رجعت من المحرك.'
            : 'An explanatory diagram — not satellite imagery and not a measurement of your field. Values show only when returned by the engine.'}
        </p>
      </div>

      <div
        ref={containerRef}
        className="relative w-full h-56 sm:h-64 rounded-[14px] overflow-hidden border-[1.5px] border-ink/30 select-none touch-none cursor-ew-resize"
        onPointerDown={(e) => {
          dragging.current = true;
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          moveTo(e.clientX);
        }}
        onPointerMove={(e) => {
          if (dragging.current) moveTo(e.clientX);
        }}
        onPointerUp={() => {
          dragging.current = false;
        }}
        onPointerCancel={() => {
          dragging.current = false;
        }}
      >
        {/* NDVI side (illustrative furrows) */}
        <div className="absolute inset-0 bg-leaf-soft" aria-hidden="true">
          <div className="absolute inset-0 opacity-40 bg-[repeating-linear-gradient(90deg,transparent_0,transparent_22px,rgba(23,40,29,0.25)_22px,rgba(23,40,29,0.25)_24px)]" />
        </div>
        <div className="absolute top-3 end-3 z-10 bg-paper-card border border-ink/25 rounded-[10px] px-2.5 py-1.5 text-xs font-bold text-ink">
          NDVI{' '}
          <span className="bf-num">
            {ndvi === null ? d.unavailable : fmtNum(ndvi, lang, 2)}
          </span>
        </div>

        {/* ESI side, clipped */}
        <div
          className="absolute inset-y-0 start-0 overflow-hidden z-20 border-e-2 border-paper-card"
          style={{ width: `${pos}%` }}
          aria-hidden="true"
        >
          <div
            className={`absolute inset-0 ${
              isShockActive ? 'bg-clay-soft' : 'bg-canal-soft'
            }`}
            style={{
              width: containerRef.current
                ? `${containerRef.current.clientWidth}px`
                : '100%',
            }}
          >
            <div className="absolute inset-0 opacity-40 bg-[repeating-linear-gradient(0deg,transparent_0,transparent_22px,rgba(23,40,29,0.22)_22px,rgba(23,40,29,0.22)_24px)]" />
          </div>
        </div>
        <div className="absolute top-3 start-3 z-30 bg-paper-card border border-ink/25 rounded-[10px] px-2.5 py-1.5 text-xs font-bold text-ink">
          ESI{' '}
          <span className="bf-num">
            {esi === null ? d.unavailable : fmtNum(esi, lang, 2)}
          </span>
          {canopyTempAnomaly !== null && (
            <span className="bf-num text-muted font-bold">
              {' '}· ΔT {fmtNum(canopyTempAnomaly, lang, 1)}°
            </span>
          )}
        </div>

        {/* Handle */}
        <div
          aria-hidden="true"
          className="absolute inset-y-0 z-30 -ms-4 w-8 flex items-center justify-center pointer-events-none"
          style={{ insetInlineStart: `${pos}%` }}
        >
          <div className="w-9 h-9 rounded-full bg-paper-card text-ink border-2 border-ink shadow-stamp-sm flex items-center justify-center font-bold text-sm">
            ↔
          </div>
        </div>

        <div className="absolute bottom-3 inset-x-3 z-30 bg-paper-card/95 border border-ink/20 rounded-[10px] px-3 py-2 text-[11px] font-bold text-ink-2">
          {isShockActive === null
            ? ar
              ? 'حالة التنبيه غير متاحة — لا توجد بيانات محرك حاليًا.'
              : 'Alert state unavailable — no engine data right now.'
            : isShockActive
              ? ar
                ? 'المحرك رافع تنبيه إجهاد بناءً على مؤشراته المحسوبة.'
                : 'The engine is raising a stress alert from its modelled indicators.'
              : ar
                ? 'المحرك مش رافع تنبيه إجهاد حاليًا.'
                : 'The engine is not raising a stress alert right now.'}
        </div>
      </div>

      <label className="flex items-center gap-3 text-xs font-bold text-muted">
        <span className="shrink-0">
          {ar ? 'موضع المقارنة' : 'Comparison position'}
        </span>
        <input
          type="range"
          min={5}
          max={95}
          value={Math.round(pos)}
          onChange={(e) => setPos(Number(e.target.value))}
          aria-valuetext={`${Math.round(pos)}%`}
          className="flex-1 accent-[#384536] h-11"
        />
        <span className="bf-num shrink-0">{Math.round(pos)}%</span>
      </label>
    </div>
  );
}
