'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import type { Language } from '@/lib/types';
import {
  CROP_CATEGORY_OPTIONS,
  GOAL_OPTIONS,
  IRRIGATION_OPTIONS,
  PREVIOUS_CROP_OPTIONS,
  SOIL_OPTIONS,
  SUBSOIL_OPTIONS,
  optionLabel,
  type EffectiveRotationInputs,
  type InlineRotationOverrides,
  type RotationInputSource,
  type RotationOption,
} from '@/lib/rotationDefaults';
import { areaUnitLabel, formatAreaValue } from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';
import {
  CheckIcon,
  CompassIcon,
  DropletsIcon,
  LayersIcon,
  LeafIcon,
  MountainIcon,
  RefreshIcon,
  RulerIcon,
  SlidersIcon,
  XIcon,
} from '@/components/Icons';

type OverrideKey = keyof InlineRotationOverrides;

interface RotationAssumptionsProps {
  lang: Language;
  inputs: EffectiveRotationInputs;
  overrides: InlineRotationOverrides;
  onOverride: (key: OverrideKey, value: string | null) => void;
  onOpenWizard: () => void;
  hasWizardAnswers: boolean;
  /** Current crop as already known for this field; null = not entered. */
  currentCrop: { label: string; source: 'known' | 'sample' } | null;
  areaFeddan: number;
}

interface Chip {
  key: OverrideKey;
  icon: React.ReactNode;
  labelAr: string;
  labelEn: string;
  valueLabel: string;
  source: RotationInputSource;
  options: RotationOption[];
  selectedId: string | null;
}

/**
 * The declared basis of the recommendation, above the planner. Known
 * field data and every assumption/default behind the numbers are shown
 * with their provenance, and each assumption edits in place — the
 * planner itself is never gated behind setup.
 */
export default function RotationAssumptions({
  lang,
  inputs,
  overrides,
  onOverride,
  onOpenWizard,
  hasWizardAnswers,
  currentCrop,
  areaFeddan,
}: RotationAssumptionsProps) {
  const ar = lang === 'ar';
  const areaUnit = useAreaUnit();
  const [openKey, setOpenKey] = useState<OverrideKey | null>(null);

  const sourceTag = (source: RotationInputSource | 'known' | 'sample') => {
    switch (source) {
      case 'wizard':
      case 'inline':
        return ar ? 'إجابتك' : 'Your answer';
      case 'known':
        return ar ? 'معروف' : 'Known';
      case 'sample':
        return ar ? 'عينة' : 'Sample';
      case 'default':
        return ar ? 'افتراضي' : 'Default';
      default:
        return ar ? 'افتراض' : 'Assumption';
    }
  };
  const tagClass = (source: RotationInputSource | 'known' | 'sample') =>
    source === 'assumption' || source === 'default' || source === 'sample'
      ? 'bg-[#EFDFC8] text-[#8A5A10]'
      : 'bg-[#2F6E3E]/12 text-[#2F6E3E]';

  const chips: Chip[] = [
    {
      key: 'goal',
      icon: <CompassIcon className="h-4 w-4 shrink-0" size={16} />,
      labelAr: 'الهدف', labelEn: 'Goal',
      valueLabel: inputs.goal.value
        ? (optionLabel(GOAL_OPTIONS, inputs.goal.value, ar) ?? '')
        : (ar ? 'متوازن' : 'Balanced'),
      source: inputs.goal.source,
      options: GOAL_OPTIONS,
      selectedId: inputs.goal.value,
    },
    {
      key: 'previousCrop',
      icon: <RefreshIcon className="h-4 w-4 shrink-0" size={16} />,
      labelAr: 'السابق', labelEn: 'Previous',
      valueLabel: optionLabel(PREVIOUS_CROP_OPTIONS, inputs.previousCrop.value, ar)
        ?? inputs.previousCrop.value,
      source: inputs.previousCrop.source,
      options: PREVIOUS_CROP_OPTIONS,
      selectedId: inputs.previousCrop.value,
    },
    {
      key: 'irrigationType',
      icon: <DropletsIcon className="h-4 w-4 shrink-0" size={16} />,
      labelAr: 'الري', labelEn: 'Irrigation',
      valueLabel: inputs.irrigationType.value
        ? (optionLabel(IRRIGATION_OPTIONS, inputs.irrigationType.value, ar) ?? '')
        : (ar ? 'غير محدد' : 'Not set'),
      source: inputs.irrigationType.source,
      options: IRRIGATION_OPTIONS,
      selectedId: inputs.irrigationType.value,
    },
    {
      key: 'soilType',
      icon: <LayersIcon className="h-4 w-4 shrink-0" size={16} />,
      labelAr: 'التربة', labelEn: 'Soil',
      // Unstated soil: both engines fall back to a loam/clay default —
      // declared here as the assumption it is, editable in place.
      valueLabel: inputs.soilType.value
        ? (optionLabel(SOIL_OPTIONS, inputs.soilType.value, ar) ?? '')
        : (ar ? 'طميية' : 'Loam'),
      source: inputs.soilType.source,
      options: SOIL_OPTIONS,
      selectedId: inputs.soilType.value,
    },
    {
      key: 'subsoilIssue',
      icon: <MountainIcon className="h-4 w-4 shrink-0" size={16} />,
      labelAr: 'تحت التربة', labelEn: 'Subsoil',
      valueLabel: optionLabel(SUBSOIL_OPTIONS, inputs.subsoilIssue.value, ar)
        ?? inputs.subsoilIssue.value,
      source: inputs.subsoilIssue.source,
      options: SUBSOIL_OPTIONS,
      selectedId: inputs.subsoilIssue.value,
    },
    {
      key: 'cropCategory',
      icon: <LeafIcon className="h-4 w-4 shrink-0" size={16} />,
      labelAr: 'فئة الجاي', labelEn: 'Next category',
      valueLabel: optionLabel(CROP_CATEGORY_OPTIONS, inputs.cropCategory.value, ar)
        ?? inputs.cropCategory.value,
      source: inputs.cropCategory.source,
      options: CROP_CATEGORY_OPTIONS,
      selectedId: inputs.cropCategory.value,
    },
  ];

  const openChip = chips.find((c) => c.key === openKey) ?? null;

  // Compact tiles: 3 across on mobile so the recommendation itself
  // stays on the first screen; a wrapping row on wider screens.
  const chipClass = (active: boolean) =>
    `flex min-h-[60px] w-full flex-col items-start justify-center gap-0.5 rounded-2xl border px-2.5 py-2 text-start transition active:scale-95 sm:min-h-[44px] sm:w-auto sm:flex-row sm:items-center sm:gap-1.5 sm:rounded-full sm:px-3 sm:py-1.5 ${
      active
        ? 'border-[#384536] bg-[#384536] text-[#FAF7F2]'
        : 'border-[#384536]/12 bg-white/80 text-[#243023] hover:bg-[#EFDFC8]/50'
    }`;
  const chipHead = (icon: React.ReactNode, label: string, active: boolean) => (
    <span className={`flex items-center gap-1 text-[10px] font-bold ${active ? 'text-[#EFDFC8]' : 'text-[#576855]'}`}>
      <span className={active ? 'text-[#EFDFC8]' : 'text-[#384536]'}>{icon}</span>
      {label}
    </span>
  );
  const chipTag = (source: RotationInputSource | 'known' | 'sample', active: boolean) => (
    <span className={`rounded-full px-1.5 py-px text-[9px] font-black leading-tight ${
      active ? 'bg-[#FAF7F2]/20 text-[#FAF7F2]' : tagClass(source)
    }`}>
      {sourceTag(source)}
    </span>
  );

  return (
    <section
      aria-label={ar ? 'أساس التوصية وافتراضاتها' : 'Recommendation basis and assumptions'}
      className="space-y-2.5"
    >
      {!hasWizardAnswers && (
        <p className="text-xs font-bold leading-relaxed text-[#576855]">
          {ar
            ? 'توصية مبدئية من بيانات حقلّك — عدّل أي افتراض في مكانه.'
            : 'A first recommendation from your field data — edit any assumption in place.'}
        </p>
      )}

      <div className="grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap sm:items-center">
        {/* Known field data first: current crop + area, not assumptions. */}
        {currentCrop ? (
          <span className={chipClass(false)} aria-label={`${ar ? 'المحصول الحالي' : 'Current crop'}: ${currentCrop.label} (${sourceTag(currentCrop.source)})`}>
            {chipHead(<LeafIcon className="h-3.5 w-3.5 shrink-0" size={14} />, ar ? 'الحالي' : 'Current', false)}
            <bdi className="max-w-full truncate text-xs font-black">{currentCrop.label}</bdi>
            {chipTag(currentCrop.source, false)}
          </span>
        ) : (
          <Link href="/fields" className={chipClass(false)}>
            {chipHead(<LeafIcon className="h-3.5 w-3.5 shrink-0" size={14} />, ar ? 'الحالي' : 'Current', false)}
            <span className="text-xs font-black underline underline-offset-4">
              {ar ? 'غير معروف — أضفه' : 'Unknown — add it'}
            </span>
          </Link>
        )}
        <span className={chipClass(false)}>
          {chipHead(<RulerIcon className="h-3.5 w-3.5 shrink-0" size={14} />, ar ? 'المساحة' : 'Area', false)}
          <span className="inline-flex items-baseline gap-1 text-xs font-black">
            <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
              {formatAreaValue(areaFeddan, areaUnit)}
            </span>
            <span>{areaUnitLabel(areaUnit, ar)}</span>
          </span>
          {chipTag('known', false)}
        </span>

        {chips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            aria-expanded={openKey === chip.key}
            aria-label={`${ar ? chip.labelAr : chip.labelEn}: ${chip.valueLabel} (${sourceTag(chip.source)}) — ${ar ? 'عدّل' : 'edit'}`}
            onClick={() => setOpenKey(openKey === chip.key ? null : chip.key)}
            className={chipClass(openKey === chip.key)}
          >
            {chipHead(chip.icon, ar ? chip.labelAr : chip.labelEn, openKey === chip.key)}
            <span className="max-w-full truncate text-xs font-black">{chip.valueLabel}</span>
            {chipTag(chip.source, openKey === chip.key)}
          </button>
        ))}

        <button
          type="button"
          onClick={onOpenWizard}
          className="flex min-h-[60px] w-full flex-col items-start justify-center gap-0.5 rounded-2xl bg-[#384536] px-2.5 py-2 text-start text-xs font-black text-[#FAF7F2] shadow-sm transition hover:bg-[#253024] active:scale-95 sm:min-h-[44px] sm:w-auto sm:flex-row sm:items-center sm:gap-1.5 sm:rounded-full sm:px-4 sm:py-1.5"
        >
          <SlidersIcon className="h-4 w-4 shrink-0" size={16} />
          {ar ? 'دقّق التوصية' : 'Refine'}
        </button>
      </div>

      {openChip && (
        <div className="rounded-3xl border border-[#384536]/10 bg-white/80 p-3.5 shadow-[0_4px_24px_rgba(56,69,54,0.04)]">
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="text-xs font-black text-[#243023]">
              {ar ? openChip.labelAr : openChip.labelEn}
              <span className="ms-1.5 font-bold text-[#576855]">
                {openChip.source === 'assumption' || openChip.source === 'default'
                  ? (ar ? '— ده افتراض، مش قياس لحقلّك. اختر الصح ويتعدل فورًا.' : '— an assumption, not a field measurement. Pick the right value and it updates now.')
                  : (ar ? '— إجابتك الحالية، غيّرها لو اتغيرت.' : '— your current answer; change it if it changed.')}
              </span>
            </p>
            <button
              type="button"
              onClick={() => setOpenKey(null)}
              aria-label={ar ? 'إغلاق' : 'Close'}
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full bg-[#EDE6D9] text-[#384536] transition active:scale-95"
            >
              <XIcon className="h-4 w-4" size={16} />
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {openChip.options.map((option) => {
              const selected = openChip.selectedId === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    onOverride(openChip.key, option.id);
                    setOpenKey(null);
                  }}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3.5 text-xs font-bold transition active:scale-95 ${
                    selected
                      ? 'bg-[#384536] text-[#FAF7F2]'
                      : 'bg-[#EFDFC8]/45 text-[#243023] hover:bg-[#EFDFC8]/80'
                  }`}
                >
                  {ar ? option.ar : option.en}
                  {selected && <CheckIcon className="h-3.5 w-3.5 shrink-0" size={14} />}
                </button>
              );
            })}
            {overrides[openChip.key] !== undefined && (
              <button
                type="button"
                onClick={() => {
                  onOverride(openChip.key, null);
                  setOpenKey(null);
                }}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-white px-3.5 text-xs font-bold text-[#8A5A10] ring-1 ring-[#384536]/15 transition active:scale-95"
              >
                <RefreshIcon className="h-3.5 w-3.5 shrink-0" size={14} />
                {ar ? 'رجوع للافتراض' : 'Back to assumption'}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
