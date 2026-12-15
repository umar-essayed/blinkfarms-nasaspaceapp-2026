'use client';

// Round 6: one screen, icons over words. Pick a labelled sample or locate
// yourself (point only). No slides, no explanatory paragraphs.

import React, { useEffect } from 'react';
import type { Language } from '@/lib/types';
import {
  DEMO_FIELDS,
  calculatePolygonAreaFeddan,
  type FieldPreset,
} from '@/lib/fieldPresets';
import { LeafIcon, MapPinIcon, XIcon } from '@/components/Icons';

interface OnboardingModalProps {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  onSelectPreset: (preset: FieldPreset) => void;
  /** GPS supplies a point only; the parent must not invent a boundary. */
  onLocateMe: () => void;
}

export default function OnboardingModal({ isOpen, onClose, lang, onSelectPreset, onLocateMe }: OnboardingModalProps) {
  const ar = lang === 'ar';

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="fixed inset-0 z-[3000] flex items-end justify-center bg-[#1B241A]/80 p-0 sm:items-center sm:p-4">
      <div className="flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl bg-[#FAF7F2] shadow-2xl sm:rounded-3xl">
        <div className="flex shrink-0 items-center justify-between px-4 pt-4 sm:px-5">
          <h2 className="flex items-center gap-2 text-lg font-black text-[#243023]">
            <LeafIcon className="w-6 h-6 text-[#384536]" size={24} />
            {ar ? 'ابدأ منين؟' : 'Start where?'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={ar ? 'تخطي' : 'Skip'}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[#EDE6D9] text-[#576855] transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#384536]"
          >
            <XIcon className="w-5 h-5" size={20} />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4 sm:px-5">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-[11px] font-bold text-amber-900">
            <LeafIcon className="w-3.5 h-3.5" size={14} />
            {ar ? 'عينات توضيحية' : 'Illustrative samples'}
          </span>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {DEMO_FIELDS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => {
                  onSelectPreset(preset);
                  onClose();
                }}
                className="flex min-h-[64px] items-center gap-3 rounded-2xl border border-[#384536]/15 bg-[#F8F5EE] p-3.5 text-start transition hover:border-[#384536] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#384536]"
              >
                <LeafIcon className="w-6 h-6 shrink-0 text-[#384536]" size={24} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-extrabold text-[#243023]">
                    {ar ? preset.nameAr : preset.nameEn}
                  </span>
                  <span className="block truncate text-[11px] font-bold text-[#7E907C]">
                    {ar ? preset.locationAr : preset.locationEn} ·{' '}
                    <span dir="ltr" className="bf-num [unicode-bidi:isolate]">
                      {calculatePolygonAreaFeddan(preset.polygonBoundary).toFixed(2)}
                    </span>{' '}
                    {ar ? 'فدان' : 'feddan'}
                  </span>
                </span>
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              onLocateMe();
              onClose();
            }}
            className="flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl bg-[#384536] px-4 text-sm font-extrabold text-[#FAF7F2] shadow-md transition hover:bg-[#2F3C2E] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#384536]"
          >
            <MapPinIcon className="w-5 h-5" size={20} />
            {ar ? 'موقعي الحالي' : 'My location'}
          </button>
        </div>
      </div>
    </div>
  );
}
