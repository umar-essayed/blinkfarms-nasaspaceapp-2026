'use client';

// Map page: current field at full width, with boundary provenance, area
// source, and save date next to it. Drawing/editing here saves the custom
// field; samples stay labelled samples and are never edited into "yours"
// silently — drawing over a sample creates your own field explicitly.

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { DEMO_FIELDS, calculatePolygonAreaFeddan, type LatLon } from '@/lib/fieldPresets';
import {
  clearCustomField,
  readCustomField,
  readSelectedPresetId,
  saveCustomField,
  type CustomFieldResult,
} from '@/lib/flow';
import { AppHeader, MobileNav, PageLoading, useAppGate } from '@/components/AppNav';

const SplitFieldMap = dynamic(() => import('@/components/SplitFieldMap'), {
  ssr: false,
  loading: () => (
    <div className="w-full aspect-[16/9] min-h-[220px] max-h-[520px] rounded-3xl bg-neutral-900 animate-pulse flex flex-col items-center justify-center text-xs font-semibold text-neutral-400 gap-2" role="status" aria-busy="true">
      <span className="text-3xl animate-spin" aria-hidden="true">🛰️</span>
      <span>تحميل خريطة الأقمار الصناعية...</span>
    </div>
  ),
});

export default function MapPage() {
  const { ready, lang, toggleLang } = useAppGate('/map');
  const ar = lang === 'ar';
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
      <AppHeader active="fields" lang={lang} onToggleLang={toggleLang} />
      <main className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 lg:pt-8 pb-16 w-full min-w-0">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-[#243023]">{ar ? 'خريطة الحقل' : 'Field map'}</h1>
          <p className="mt-1.5 text-sm font-bold text-[#576855]">
            <bdi>{fieldName}</bdi>
            {polygon && (
              <>
                {' · '}
                <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums font-black text-[#2F6E3E]">
                  {calculatePolygonAreaFeddan(polygon).toFixed(2)}
                </span>{' '}
                {ar ? 'فدان من المضلع' : 'feddan from polygon'}
              </>
            )}
          </p>
          {/* One plain provenance line — no capsule row. */}
          <p className="mt-1 text-[13px] font-black">
            {isCustom && (
              <span className="text-[#2F6E3E]">{ar ? 'حدود رسمتها بنفسك' : 'Your drawn boundary'}</span>
            )}
            {sample && !isCustom && (
              <span className="text-[#B87314]">{ar ? 'عينة توضيحية — مش حدود رسمية' : 'Illustrative sample — not official'}</span>
            )}
            {(isCustom || sample) && <span className="text-[#7E907C]">{' · '}</span>}
            <span className="text-[#576855]">
              {ar ? 'صور ' : ''}
              <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">Esri</span>
              {ar ? ' — تاريخها غير معروف' : ' imagery — date unknown'}
            </span>
          </p>
        </div>

        {custom.kind === 'corrupt' && (
          <div className="rounded-3xl bg-white border border-[#384536]/10 shadow-[0_4px_24px_rgba(56,69,54,0.04)] mt-5 p-4 sm:p-5" role="alert">
            <p className="font-black text-[#A8382B]">{ar ? 'بيانات الحقل المحفوظة تالفة' : 'Saved field data is corrupt'}</p>
            <p className="mt-1 text-sm text-[#576855]">
              {ar ? 'المضلع المحفوظ مش صالح ومش هيتعرض. امسحه وارسم من جديد.' : 'The stored polygon is invalid and will not be shown. Clear it and redraw.'}
            </p>
            <button
              type="button"
              className="inline-flex items-center justify-center px-4 py-2.5 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/15 text-[#A8382B] text-xs font-bold active:scale-95 transition-all mt-3"
              onClick={() => {
                clearCustomField();
                setCustom({ kind: 'none' });
                setSelected(readSelectedPresetId());
              }}
            >
              {ar ? 'امسح البيانات التالفة' : 'Clear corrupt data'}
            </button>
          </div>
        )}

        {!isCustom && !sample && custom.kind !== 'corrupt' && (
          <div className="rounded-3xl bg-white border border-[#384536]/10 shadow-[0_4px_24px_rgba(56,69,54,0.04)] mt-5 p-4 sm:p-5 text-center">
            <p className="font-black text-[#243023]">{ar ? 'مفيش حقل مختار لسه' : 'No field selected yet'}</p>
            <p className="mt-1.5 text-sm text-[#576855] max-w-md mx-auto leading-relaxed">
              {ar
                ? 'الخريطة تحت نقطة بداية قرب طنطا بس. ارسم حدود أرضك أو جرّب عينة موسومة من صفحة حقولي.'
                : 'The map below is only a starting point near Tanta. Draw your boundary or try a labelled sample from My fields.'}
            </p>
            <div className="mt-4 flex gap-2 justify-center flex-wrap">
              <Link href="/fields/new" className="inline-flex items-center justify-center px-4 py-2.5 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all">{ar ? 'ارسم حدود حقلّي' : 'Draw my boundary'}</Link>
              <Link href="/fields" className="inline-flex items-center justify-center px-4 py-2.5 rounded-2xl bg-white hover:bg-[#EDE6D9] text-[#243023] text-xs font-bold border border-[#384536]/10 shadow-xs active:scale-95 transition-all">{ar ? 'حقولي والعينات' : 'My fields & samples'}</Link>
            </div>
          </div>
        )}

        {notice && (
          <p className="rounded-3xl bg-white border border-[#384536]/10 shadow-[0_4px_24px_rgba(56,69,54,0.04)] mt-4 px-4 py-3 text-xs font-bold text-[#2F6E3E]" role="status">{notice}</p>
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
                    اتحفظت حدودك (<span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{coords.length}</span> نقاط،{' '}
                    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{areaFeddan.toFixed(2)}</span> فدان من
                    المضلع) على الجهاز ده.
                  </>
                ) : (
                  <>
                    Your boundary is saved (
                    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{coords.length}</span> points,{' '}
                    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{areaFeddan.toFixed(2)}</span> feddan
                    from polygon) on this device.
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
                    setNotice(ar ? 'اتمسحت الحدود المحفوظة من الجهاز ده.' : 'Saved boundary cleared from this device.');
                  }
                : undefined
            }
          />
        </div>

        <dl className="rounded-3xl bg-white border border-[#384536]/10 shadow-[0_4px_24px_rgba(56,69,54,0.04)] mt-5 grid grid-cols-2 sm:grid-cols-4 text-sm p-2">
          {(
            [
              [
                ar ? 'مصدر الحدود' : 'Boundary source',
                isCustom ? (ar ? 'رسمك' : 'Your drawing') : sample ? (ar ? 'عينة يدوية' : 'Hand-drawn sample') : '—',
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
                ar ? 'صورة الخريطة' : 'Imagery',
                <span key="esri" dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                  Esri World Imagery
                </span>,
              ],
              [ar ? 'تاريخ الصورة' : 'Imagery date', ar ? 'غير معروف' : 'Unknown'],
            ] as [string, React.ReactNode][]
          ).map(([k, v]) => (
            <div key={k} className="px-5 py-4">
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
