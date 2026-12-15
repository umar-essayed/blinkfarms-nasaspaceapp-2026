'use client';

// Map page: current field at full width, with boundary provenance, area
// source, and save date next to it. Drawing/editing here saves the custom
// field; samples stay labelled samples and are never edited into "yours"
// silently — drawing over a sample creates your own field explicitly.

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { DEMO_FIELDS, calculatePolygonAreaFeddan, type LatLon } from '@/lib/fieldPresets';
import { SatelliteIcon } from '@/components/Icons';
import {
  clearCustomField,
  readCustomField,
  readSelectedPresetId,
  saveCustomField,
  type CustomFieldResult,
} from '@/lib/flow';
import { AppHeader, MobileNav, PageLoading, useAppGate } from '@/components/AppNav';
import { areaUnitLabel, formatAreaValue } from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';

const SplitFieldMap = dynamic(() => import('@/components/SplitFieldMap'), {
  ssr: false,
  loading: () => (
    <div className="w-full aspect-[16/9] min-h-[220px] max-h-[520px] rounded-3xl bg-neutral-900 animate-pulse flex flex-col items-center justify-center text-xs font-semibold text-neutral-400 gap-2" role="status" aria-busy="true">
      <SatelliteIcon className="w-8 h-8 animate-spin" />
      <span>تحميل الخريطة…</span>
    </div>
  ),
});

export default function MapPage() {
  const { ready, lang } = useAppGate('/map');
  const ar = lang === 'ar';
  const areaUnit = useAreaUnit();
  const [custom, setCustom] = useState<CustomFieldResult>({ kind: 'none' });
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState<React.ReactNode | null>(null);

  useEffect(() => {
    if (!ready) return;
    setCustom(readCustomField());
    setSelected(readSelectedPresetId());
  }, [ready]);

  const sample = useMemo(
    () => DEMO_FIELDS.find((f) => f.id === selected),
    [selected]
  );
  const isCustom = selected === 'custom' && custom.kind === 'ok';

  if (!ready) return <PageLoading lang={lang} />;

  const center: LatLon = isCustom
    ? [
        custom.field.polygon.reduce((a, p) => a + p[0], 0) / custom.field.polygon.length,
        custom.field.polygon.reduce((a, p) => a + p[1], 0) / custom.field.polygon.length,
      ]
    : sample
      ? sample.coordinates
      : [30.85, 31.05];
  const polygon = isCustom ? custom.field.polygon : sample?.polygonBoundary;
  const fieldName = isCustom
    ? custom.field.name || (ar ? 'حقلّي' : 'My field')
    : sample
      ? ar ? sample.nameAr : sample.nameEn
      : ar ? 'لا حقل مختار' : 'No field selected';

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] pb-24 sm:pb-12 w-full max-w-full overflow-x-hidden font-sans select-none">
      <AppHeader active="fields" lang={lang} />
      <main className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 lg:pt-8 pb-16 w-full min-w-0">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-[#243023]">{ar ? 'خريطة الحقل' : 'Field map'}</h1>
          <p className="mt-1.5 text-sm font-bold text-[#576855]">
            <bdi>{fieldName}</bdi>
            {polygon && (
              <>
                {' · '}
                <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums font-black text-[#2F6E3E]">
                  {formatAreaValue(calculatePolygonAreaFeddan(polygon), areaUnit)}
                </span>{' '}
                {areaUnitLabel(areaUnit, ar)}
              </>
            )}
          </p>
          {/* One plain provenance line — no capsule row. */}
          <p className="mt-1 text-[13px] font-black">
            {isCustom && (
              <span className="text-[#2F6E3E]">{ar ? 'رسمك' : 'Your drawing'}</span>
            )}
            {sample && !isCustom && (
              <span className="text-[#B87314]">{ar ? 'عينة — مش رسمية' : 'Sample — not official'}</span>
            )}
            {(isCustom || sample) && <span className="text-[#7E907C]">{' · '}</span>}
            <span className="text-[#576855]">
              {ar
                ? 'قمر صناعي افتراضيًا — بدّل الأساس والطبقات من زرار الطبقات'
                : 'Satellite by default — switch basemap and layers from the layers button'}
            </span>
          </p>
        </div>

        {custom.kind === 'corrupt' && (
          <div className="mt-5 border-t border-[#384536]/10 pt-4" role="alert">
            <p className="font-black text-[#A8382B]">{ar ? 'بيانات الحقل تالفة' : 'Field data is corrupt'}</p>
            <p className="mt-1 text-sm text-[#576855]">
              {ar ? 'مش هيتعرض. امسحه وارسم من جديد.' : 'It will not be shown. Clear and redraw.'}
            </p>
            <button
              type="button"
              className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/15 text-[#A8382B] text-xs font-bold active:scale-95 transition-all mt-3"
              onClick={() => {
                clearCustomField();
                setCustom({ kind: 'none' });
                setSelected(readSelectedPresetId());
              }}
            >
              {ar ? 'امسحها' : 'Clear it'}
            </button>
          </div>
        )}

        {!isCustom && !sample && custom.kind !== 'corrupt' && (
          <div className="mt-5 border-t border-[#384536]/10 pt-4">
            <p className="font-black text-[#243023]">{ar ? 'مفيش حقل مختار' : 'No field selected'}</p>
            <p className="mt-1 text-sm text-[#576855]">
              {ar
                ? 'نقطة بداية قرب طنطا بس.'
                : 'Just a starting point near Tanta.'}
            </p>
            <div className="mt-4 flex gap-2 flex-wrap">
              <Link href="/fields/new" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all">{ar ? 'ارسم حدودي' : 'Draw boundary'}</Link>
              <Link href="/fields" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-white hover:bg-[#EDE6D9] text-[#243023] text-xs font-bold border border-[#384536]/10 shadow-xs active:scale-95 transition-all">{ar ? 'حقولي' : 'My fields'}</Link>
            </div>
          </div>
        )}

        {notice && (
          <p className="mt-4 text-xs font-bold text-[#2F6E3E]" role="status">{notice}</p>
        )}

        <div className="mt-5 w-full min-w-0">
          <SplitFieldMap
            lat={center[0]}
            lon={center[1]}
            fieldName={fieldName}
            lang={lang}
            polygonBoundary={polygon}
            boundaryProvenance={isCustom ? 'user_drawn' : sample ? 'illustrative_sample' : 'unknown'}
            subParcels={sample && !isCustom ? sample.internalSubParcels : undefined}
            onLocationChange={() => {
              /* Point moves are orientation only; they never create a boundary. */
            }}
            onCustomPolygonChange={(coords, areaFeddan) => {
              saveCustomField({
                name: isCustom && custom.field.name ? custom.field.name : ar ? 'حقلّي' : 'My field',
                polygon: coords,
                areaFeddan,
              });
              setCustom(readCustomField());
              setSelected('custom');
              setNotice(
                ar ? (
                  <>
                    اتحفظت (<span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{coords.length}</span> نقاط،{' '}
                    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{formatAreaValue(areaFeddan, areaUnit)}</span> {areaUnitLabel(areaUnit, true)}) على الجهاز ده.
                  </>
                ) : (
                  <>
                    Saved (
                    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{coords.length}</span> points,{' '}
                    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{formatAreaValue(areaFeddan, areaUnit)}</span> {areaUnitLabel(areaUnit, false)}) on this device.
                  </>
                )
              );
            }}
            onBoundaryClear={
              isCustom
                ? () => {
                    clearCustomField();
                    setCustom({ kind: 'none' });
                    setSelected(null);
                    setNotice(ar ? 'اتمسحت الحدود.' : 'Boundary cleared.');
                  }
                : undefined
            }
          />
        </div>

        <dl className="mt-5 border-t border-[#384536]/10 grid grid-cols-2 sm:grid-cols-4 text-sm">
          {(
            [
              [
                ar ? 'الحدود' : 'Boundary',
                isCustom ? (ar ? 'رسمك' : 'Yours') : sample ? (ar ? 'عينة يدوية' : 'Hand-drawn sample') : '—',
              ],
              [
                ar ? 'اتحفظت' : 'Saved',
                isCustom && custom.field.savedAt ? (
                  <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                    {new Date(custom.field.savedAt).toLocaleDateString('en-GB', {
                      year: 'numeric',
                      month: '2-digit',
                      day: '2-digit',
                    })}
                  </span>
                ) : ar ? (
                  'غير مسجل'
                ) : (
                  'Not recorded'
                ),
              ],
              [
                ar ? 'الأساس' : 'Basemap',
                ar ? 'قمر / هجين / شوارع / تضاريس' : 'Satellite / hybrid / streets / topo',
              ],
              [
                ar ? 'الطبقات' : 'Layers',
                ar ? 'خضرة · رطوبة · طين · طرق' : 'Greenness · moisture · clay · roads',
              ],
            ] as [string, React.ReactNode][]
          ).map(([k, v]) => (
            <div key={k} className="py-3 pe-4 min-w-0">
              <dt className="text-[10px] font-bold text-[#7E907C]">{k}</dt>
              <dd className="font-black text-[#243023] mt-1">{v}</dd>
            </div>
          ))}
        </dl>
      </main>
      <MobileNav active="fields" lang={lang} />
    </div>
  );
}
