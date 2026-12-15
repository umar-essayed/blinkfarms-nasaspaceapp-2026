'use client';

// Draw-your-boundary, round 6: map first and wide, words near zero.
// Icon chips carry the steps; the save bar is pinned on mobile with the
// real computed area. Logic unchanged: nothing saves until the user drew
// >= 3 points and presses save; area comes only from their polygon.

import React, { useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  calculatePolygonAreaFeddan,
  validatePolygonBoundary,
  type LatLon,
} from '@/lib/fieldPresets';
import { FIELD_CROPS, goalRoute, parsePlantingDate, readOnboarding } from '@/lib/flow';
import {
  fieldSaveErrorMessage,
  newClientFieldId,
  saveBoundaryToAccount,
} from '@/lib/fieldSync';
import { AppHeader, MobileNav, PageLoading, useAppGate } from '@/components/AppNav';
import { areaUnitLabel, formatAreaValue } from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';
import { CheckIcon, MapIcon, MapPinIcon } from '@/components/Icons';

const SplitFieldMap = dynamic(() => import('@/components/SplitFieldMap'), {
  ssr: false,
  loading: () => (
    <div className="w-full aspect-[16/10] min-h-[320px] flex items-center justify-center bg-[#EFDFC8]/40" role="status" aria-busy="true">
      <MapIcon className="w-10 h-10 text-[#384536]/50 animate-pulse" size={40} />
    </div>
  ),
});

// Map starting point only (near Tanta). Not the user's location.
const START: LatLon = [30.85, 31.05];


export default function NewFieldPage() {
  const router = useRouter();
  const { ready, lang } = useAppGate('/fields/new');
  const areaUnit = useAreaUnit();
  const ar = lang === 'ar';
  const [center, setCenter] = useState<LatLon>(START);
  const [polygon, setPolygon] = useState<LatLon[] | null>(null);
  const [name, setName] = useState('');
  const [cropId, setCropId] = useState('');
  const [plantingDate, setPlantingDate] = useState('');
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // One client id for this save intent: a retry after a lost response
  // returns the same record instead of creating a duplicate field.
  const clientFieldIdRef = useRef<string | null>(null);

  if (!ready) return <PageLoading lang={lang} />;

  const area = polygon ? calculatePolygonAreaFeddan(polygon) : null;
  // Client-side gate mirrors the server: a self-intersecting (bowtie)
  // boundary can never be saved, and the reason is shown, not hidden
  // behind a disabled button.
  const validation = polygon ? validatePolygonBoundary(polygon) : null;
  const boundaryInvalid = Boolean(polygon && validation && !validation.valid);
  const canSave = Boolean(polygon && validation?.valid);

  const save = async () => {
    if (!canSave || !polygon || saving) {
      if (boundaryInvalid) {
        setSaveError(
          ar
            ? 'الحدود متقاطعة مع نفسها — عدّل النقط.'
            : 'The boundary crosses itself — fix the points.');
      } else if (!canSave) {
        setSaveError(ar ? 'ارسم الحدود الأول.' : 'Draw the boundary first.');
      }
      return;
    }
    setSaveError(null);
    setSaving(true);
    const fieldName = name.trim() || (ar ? 'حقلّي' : 'My field');
    if (!clientFieldIdRef.current) {
      clientFieldIdRef.current = newClientFieldId();
    }
    try {
      // One step: server first (validation + derived area), then the
      // device copy with the account id. On failure nothing is saved
      // anywhere and the drawing stays for retry.
      await saveBoundaryToAccount({
        polygon,
        name: fieldName,
        clientFieldId: clientFieldIdRef.current,
        cropId: cropId || null,
        plantingDate: parsePlantingDate(plantingDate),
      });
    } catch (err) {
      setSaving(false);
      setSaveError(fieldSaveErrorMessage(err, ar));
      return;
    }
    router.push(goalRoute(readOnboarding().goal));
  };

  const steps = [
    { Icon: MapPinIcon, label: ar ? 'قرّب لأرضك' : 'Zoom in' },
    { Icon: MapIcon, label: ar ? 'انقر الزوايا' : 'Tap corners' },
    { Icon: CheckIcon, label: ar ? 'احفظ' : 'Save' },
  ];

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] pb-44 md:pb-10 overflow-x-hidden">
      <AppHeader active="fields" lang={lang} />
      <main className="max-w-7xl mx-auto px-3 sm:px-6 pt-4 sm:pt-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="text-2xl sm:text-3xl font-black text-[#243023]">
            {ar ? 'ارسم حقلّك' : 'Draw your field'}
          </h1>
          {/* Steps in one quiet pill; imagery source/date sits on the map. */}
          <p className="flex items-center gap-2 rounded-full bg-[#EFDFC8]/60 px-3 py-1.5 text-xs font-bold text-[#384536]">
            {steps.map(({ Icon, label }, i) => (
              <span
                key={label}
                className={`flex items-center gap-1 ${polygon && i < 2 ? 'opacity-50' : ''} ${
                  polygon && i === 2 ? 'font-black text-[#2F6E3E]' : ''
                }`}
              >
                {i > 0 && <span aria-hidden="true" className="me-1 opacity-40">·</span>}
                <Icon className="w-4 h-4" size={16} />
                {label}
              </span>
            ))}
          </p>
        </div>

        <div className="mt-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-9 min-w-0 -mx-3 sm:mx-0 overflow-hidden">
            <SplitFieldMap
              lat={center[0]}
              lon={center[1]}
              fieldName={name.trim() || (ar ? 'حقل جديد' : 'New field')}
              lang={lang}
              polygonBoundary={polygon ?? undefined}
              boundaryProvenance="user_drawn"
              initialMode="draw"
              onLocationChange={(lat, lon) => setCenter([lat, lon])}
              onCustomPolygonChange={(coords) => setPolygon(coords)}
              onBoundaryClear={() => setPolygon(null)}
            />
          </div>

          <section className="lg:col-span-3 space-y-3" aria-label={ar ? 'حفظ الحقل' : 'Save the field'}>
            <div className="rounded-[24px] bg-[#EFDFC8]/50 px-5 py-4 text-center" role="status">
              {boundaryInvalid ? (
                <p className="flex items-center justify-center gap-2 text-sm font-extrabold text-[#A8382B]" role="alert">
                  {ar ? 'الحدود متقاطعة — عدّل النقط' : 'Boundary crosses itself — fix points'}
                </p>
              ) : area && polygon ? (
                <>
                  <p className="font-black text-[#243023]">
                    <span dir="ltr" className="bf-num text-4xl text-[#2F6E3E] [unicode-bidi:isolate]">{formatAreaValue(area, areaUnit)}</span>{' '}
                    {areaUnitLabel(areaUnit, ar)}
                  </p>
                  <p className="mt-1 text-[11px] font-bold text-[var(--bf-text-2)]">
                    <span dir="ltr" className="bf-num [unicode-bidi:isolate]">{polygon.length}</span>{' '}
                    {ar ? 'نقاط · من مضلعك' : 'points · your polygon'}
                  </p>
                </>
              ) : (
                <p className="flex items-center justify-center gap-2 text-sm font-extrabold text-[var(--bf-text-2)]">
                  <MapIcon className="w-5 h-5" size={20} />
                  {ar ? (
                    <>
                      <span dir="ltr" className="bf-num [unicode-bidi:isolate]">3</span> زوايا على الأقل
                    </>
                  ) : (
                    <>
                      <span dir="ltr" className="bf-num [unicode-bidi:isolate]">3</span> corners minimum
                    </>
                  )}
                </p>
              )}
            </div>

            <input
              id="field-name"
              aria-label={ar ? 'اسم الحقل' : 'Field name'}
              className="bf-input min-h-[52px] text-base"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={ar ? 'اسم الحقل' : 'Field name'}
              autoComplete="off"
              maxLength={60}
            />

            {/* Optional, one quiet row: crop + planting date unlock the
                irrigation depth and ETc. Empty stays empty — no guess. */}
            <div className="flex gap-2">
              <select
                id="field-crop"
                aria-label={ar ? 'المحصول الحالي (اختياري)' : 'Current crop (optional)'}
                className="bf-input min-h-[52px] min-w-0 flex-1 text-sm"
                value={cropId}
                onChange={(e) => setCropId(e.target.value)}
              >
                <option value="">{ar ? 'المحصول الحالي (اختياري)' : 'Current crop (optional)'}</option>
                {FIELD_CROPS.map((c) => (
                  <option key={c.id} value={c.id}>{ar ? c.ar : c.en}</option>
                ))}
              </select>
              <input
                id="field-planting-date"
                type="date"
                aria-label={ar ? 'تاريخ الزراعة (اختياري)' : 'Planting date (optional)'}
                title={ar ? 'تاريخ الزراعة (اختياري)' : 'Planting date (optional)'}
                className="bf-input min-h-[52px] w-[150px] shrink-0 text-sm"
                value={plantingDate}
                max={new Date().toISOString().slice(0, 10)}
                onChange={(e) => setPlantingDate(e.target.value)}
              />
            </div>

            <button
              type="button"
              className="bf-btn bf-btn-primary bf-btn-block min-h-[56px] text-base hidden md:flex"
              disabled={!canSave || saving}
              onClick={save}
            >
              <CheckIcon className="w-5 h-5" size={20} />
              {ar ? 'احفظ وافتح' : 'Save and open'}
            </button>

            {saveError && (
              <p role="alert" className="rounded-[14px] bg-red-50 px-3 py-2 text-xs font-bold text-red-800">
                {saveError}
              </p>
            )}

            {confirmLeave ? (
              <div className="flex gap-2" role="alert">
                <Link href="/fields" className="bf-btn bf-btn-danger flex-1 min-h-[48px]">{ar ? 'اخرج' : 'Leave'}</Link>
                <button type="button" className="bf-btn bf-btn-ghost flex-1 min-h-[48px]" onClick={() => setConfirmLeave(false)}>
                  {ar ? 'كمّل' : 'Keep drawing'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="bf-btn bf-btn-ghost bf-btn-block min-h-[48px]"
                onClick={() => (polygon ? setConfirmLeave(true) : router.push('/fields'))}
              >
                {ar ? 'حقولي' : 'My fields'}
              </button>
            )}
          </section>
        </div>
      </main>

      {/* Pinned mobile save bar — always there, real area, disabled until drawn */}
      <div className="fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-40 flex items-center gap-3 rounded-[20px] border border-[rgba(56,69,54,0.15)] bg-[#FAF7F2]/95 p-3 shadow-[0_10px_30px_rgba(56,69,54,0.18)] backdrop-blur md:hidden">
        <p className="min-w-0 flex-1 text-sm font-black text-[#243023]" role="status">
          {area && polygon ? (
            <>
              <span dir="ltr" className="bf-num text-xl text-[#2F6E3E] [unicode-bidi:isolate]">{formatAreaValue(area, areaUnit)}</span>{' '}
              {areaUnitLabel(areaUnit, ar)}
            </>
          ) : (
            <span className="flex items-center gap-1.5 text-[var(--bf-text-2)]">
              <MapIcon className="w-5 h-5" size={20} />
              {ar ? 'ارسم الحدود' : 'Draw first'}
            </span>
          )}
          <span className="block truncate text-[11px] font-bold text-[var(--bf-text-2)]">
            {name.trim() || (ar ? 'حقلّي' : 'My field')}
          </span>
        </p>
        <button
          type="button"
          className="bf-btn bf-btn-primary shrink-0 min-h-[52px] px-6 text-base"
          disabled={!canSave || saving}
          onClick={save}
        >
          <CheckIcon className="w-5 h-5" size={20} />
          {ar ? 'احفظ' : 'Save'}
        </button>
      </div>
      <MobileNav active="fields" lang={lang} />
    </div>
  );
}
