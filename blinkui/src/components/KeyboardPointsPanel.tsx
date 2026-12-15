'use client';

// Keyboard alternative to tapping map corners (r13): type each corner's
// coordinates in order, delete mistakes, confirm the boundary, and save
// — the full drawing flow without touching the map. Points are the
// page's own draft/polygon state, so the map redraws as you type and
// the resumable draft persists them like tapped corners.

import React, { useRef, useState } from 'react';
import {
  calculatePolygonAreaFeddan,
  validatePolygonBoundary,
  type LatLon,
} from '@/lib/fieldPresets';
import { parseCoordinatePair } from '@/lib/gis';
import { areaUnitLabel, formatAreaValue } from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';
import { Alert } from './ui';
import { CheckIcon, MapPinIcon, TrashIcon } from './Icons';

export const MAX_KEYBOARD_POINTS = 64;

export default function KeyboardPointsPanel({
  ar,
  points,
  confirmed,
  canSave,
  saving,
  onChange,
  onConfirm,
  onSave,
}: {
  ar: boolean;
  /** Current corners: the confirmed polygon, else the draft. */
  points: LatLon[];
  confirmed: boolean;
  canSave: boolean;
  saving: boolean;
  /** Replace the corner list (un-confirms a confirmed boundary). */
  onChange: (points: LatLon[]) => void;
  /** Confirm points as the boundary; returns an error message or null. */
  onConfirm: () => string | null;
  onSave: () => void;
}) {
  const areaUnit = useAreaUnit();
  const [latInput, setLatInput] = useState('');
  const [lonInput, setLonInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const latRef = useRef<HTMLInputElement>(null);

  const validation = points.length >= 3 ? validatePolygonBoundary(points) : null;
  const area = validation?.valid ? calculatePolygonAreaFeddan(points) : null;

  const addPoint = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseCoordinatePair(latInput, lonInput);
    if (!parsed.ok) {
      setError(
        parsed.error === 'empty'
          ? ar
            ? 'اكتب خط العرض وخط الطول الاتنين.'
            : 'Enter both latitude and longitude.'
          : parsed.error === 'out_of_range'
            ? ar
              ? 'إحداثيات بره النطاق — العرض من -90 لـ90 والطول من -180 لـ180.'
              : 'Out of range — latitude -90…90, longitude -180…180.'
            : ar
              ? 'دي مش أرقام — مثال: 30.850650 و 31.051078'
              : 'Not numbers — e.g. 30.850650 and 31.051078'
      );
      return;
    }
    if (points.length >= MAX_KEYBOARD_POINTS) {
      setError(ar ? 'وصلت لحد 64 نقطة.' : '64-point limit reached.');
      return;
    }
    if (points.some(([la, lo]) => la === parsed.point[0] && lo === parsed.point[1])) {
      setError(ar ? 'النقطة دي موجودة أصلًا.' : 'That point is already in the list.');
      return;
    }
    setError(null);
    onChange([...points, parsed.point]);
    setLatInput('');
    setLonInput('');
    latRef.current?.focus();
  };

  const deletePoint = (index: number) => {
    setError(null);
    onChange(points.filter((_, i) => i !== index));
  };

  const confirm = () => {
    setError(onConfirm());
  };

  return (
    <details
      data-keyboard-points
      className="mt-3 rounded-[24px] border border-[#384536]/10 bg-white/60 [&_input]:scroll-mb-56 [&_button]:scroll-mb-56"
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 py-2 text-sm font-black text-[#243023] [&::-webkit-details-marker]:hidden">
        <MapPinIcon className="h-5 w-5 shrink-0 text-[#576855]" size={20} />
        {ar
          ? 'من غير لمس الخريطة: إدخال النقاط بالإحداثيات'
          : 'Without touching the map: enter points by coordinates'}
      </summary>
      <div className="space-y-3 px-4 pb-4">
        <p className="text-xs font-semibold leading-relaxed text-[#576855]">
          {ar
            ? 'اكتب إحداثيات كل زاوية بالترتيب حول الأرض (من تطبيق GPS أو خريطة)، 3 نقاط على الأقل، وبعدين ثبّت الحدود واحفظ. النقاط بتترسم على الخريطة وبتتحفظ في المسودة زي النقر بالظبط.'
            : 'Type each corner in order around the field (from a GPS app or map), at least 3 points, then confirm the boundary and save. Points draw on the map and persist in the draft exactly like tapped corners.'}
        </p>

        <form onSubmit={addPoint} className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1 basis-[130px]">
            <label htmlFor="kb-lat" className="mb-1 block text-xs font-bold text-[#576855]">
              {ar ? 'خط العرض (Lat)' : 'Latitude'}
            </label>
            <input
              id="kb-lat"
              ref={latRef}
              dir="ltr"
              inputMode="decimal"
              autoComplete="off"
              value={latInput}
              onChange={(e) => setLatInput(e.target.value)}
              placeholder="30.850650"
              className="bf-input min-h-[52px] w-full text-base"
            />
          </div>
          <div className="min-w-0 flex-1 basis-[130px]">
            <label htmlFor="kb-lon" className="mb-1 block text-xs font-bold text-[#576855]">
              {ar ? 'خط الطول (Lon)' : 'Longitude'}
            </label>
            <input
              id="kb-lon"
              dir="ltr"
              inputMode="decimal"
              autoComplete="off"
              value={lonInput}
              onChange={(e) => setLonInput(e.target.value)}
              placeholder="31.051078"
              className="bf-input min-h-[52px] w-full text-base"
            />
          </div>
          <button
            type="submit"
            className="bf-btn bf-btn-secondary min-h-[52px] shrink-0 px-5 text-sm font-black"
          >
            {ar ? 'ضيف نقطة' : 'Add point'}
          </button>
        </form>

        {error && <Alert tone="danger">{error}</Alert>}

        <p role="status" aria-live="polite" className="text-xs font-black text-[#384536]">
          <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{points.length}</span>{' '}
          {ar ? 'نقاط' : 'points'}
          {area !== null && (
            <>
              {' · '}
              <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                {formatAreaValue(area, areaUnit)}
              </span>{' '}
              {areaUnitLabel(areaUnit, ar)}
            </>
          )}
          {confirmed
            ? ar
              ? ' · الحدود مثبّتة'
              : ' · boundary confirmed'
            : points.length >= 3 && validation && !validation.valid
              ? ar
                ? ' · الحدود لسه مش صالحة — راجع ترتيب النقاط'
                : ' · boundary not valid yet — check point order'
              : ''}
        </p>

        {points.length > 0 && (
          <ol className="divide-y divide-[#384536]/10">
            {points.map(([la, lo], i) => (
              <li key={`${la},${lo},${i}`} className="flex items-center gap-2 py-1">
                <span
                  dir="ltr"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 border-[#2F6E3E] bg-[#FAF7F2] text-[11px] font-black text-[#2F6E3E] tabular-nums"
                >
                  {i + 1}
                </span>
                <span dir="ltr" className="min-w-0 flex-1 truncate text-sm font-bold tabular-nums [unicode-bidi:isolate]">
                  {la.toFixed(6)}, {lo.toFixed(6)}
                </span>
                <button
                  type="button"
                  onClick={() => deletePoint(i)}
                  aria-label={ar ? `احذف النقطة ${i + 1}` : `Delete point ${i + 1}`}
                  className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-[#A8382B] transition hover:bg-[#A8382B]/10 active:scale-95"
                >
                  <TrashIcon className="h-5 w-5" size={20} />
                </button>
              </li>
            ))}
          </ol>
        )}

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={confirm}
            disabled={points.length < 3 || confirmed}
            className="bf-btn bf-btn-secondary min-h-[52px] flex-1 px-5 text-sm font-black disabled:opacity-50"
          >
            <CheckIcon className="h-5 w-5" size={20} />
            {confirmed
              ? ar
                ? 'الحدود مثبّتة'
                : 'Boundary confirmed'
              : ar
                ? 'تثبيت الحدود'
                : 'Confirm boundary'}
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={!canSave || saving}
            aria-busy={saving}
            className="bf-btn bf-btn-primary min-h-[52px] flex-1 px-5 text-sm font-black disabled:opacity-50"
          >
            {saving ? (ar ? 'بيحفظ…' : 'Saving…') : ar ? 'احفظ الحقل' : 'Save the field'}
          </button>
        </div>
      </div>
    </details>
  );
}
