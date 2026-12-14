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
    <div className="bf-card w-full aspect-[16/10] min-h-[300px] flex flex-col items-center justify-center gap-2 p-4" role="status" aria-busy="true">
      <div className="bf-skeleton h-8 w-40" />
      <span className="text-xs font-bold text-muted">جاري تحميل الخريطة… / Loading map…</span>
    </div>
  ),
});

export default function MapPage() {
  const { ready, lang, toggleLang } = useAppGate('/map');
  const ar = lang === 'ar';
  const [custom, setCustom] = useState<CustomFieldResult>({ kind: 'none' });
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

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
    <div dir={ar ? 'rtl' : 'ltr'} className="bf-ledger-bg min-h-dvh pb-24 md:pb-10">
      <AppHeader active="fields" lang={lang} onToggleLang={toggleLang} />
      <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-6">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-2xl font-black text-ink">{ar ? 'خريطة الحقل' : 'Field map'}</h1>
            <p className="mt-1 text-sm text-muted">
              {fieldName}
              {polygon && (
                <>
                  {' · '}
                  <span className="bf-num font-black text-ink">
                    {calculatePolygonAreaFeddan(polygon).toFixed(2)}
                  </span>{' '}
                  {ar ? 'فدان من المضلع' : 'feddan from polygon'}
                </>
              )}
            </p>
          </div>
          <div className="flex gap-1.5 flex-wrap">
            {isCustom && <span className="bf-chip bf-chip-ok">{ar ? 'حدود رسمتها بنفسك' : 'Your drawn boundary'}</span>}
            {sample && !isCustom && <span className="bf-chip bf-chip-warn">{ar ? 'عينة توضيحية — مش حدود رسمية' : 'Illustrative sample — not official'}</span>}
            <span className="bf-chip">{ar ? 'صور Esri — تاريخها غير معروف' : 'Esri imagery — date unknown'}</span>
          </div>
        </div>

        {custom.kind === 'corrupt' && (
          <div className="bf-state bf-state-error mt-5" role="alert">
            <p className="font-black text-clay">{ar ? 'بيانات الحقل المحفوظة تالفة' : 'Saved field data is corrupt'}</p>
            <p className="mt-1 text-sm text-muted">
              {ar ? 'المضلع المحفوظ مش صالح ومش هيتعرض. امسحه وارسم من جديد.' : 'The stored polygon is invalid and will not be shown. Clear it and redraw.'}
            </p>
            <button
              type="button"
              className="bf-btn bf-btn-danger mt-3"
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
          <div className="bf-state mt-5">
            <p className="font-black text-ink">{ar ? 'مفيش حقل مختار لسه' : 'No field selected yet'}</p>
            <p className="mt-1.5 text-sm text-muted max-w-md mx-auto leading-relaxed">
              {ar
                ? 'الخريطة تحت نقطة بداية قرب طنطا بس. ارسم حدود أرضك أو جرّب عينة موسومة من صفحة حقولي.'
                : 'The map below is only a starting point near Tanta. Draw your boundary or try a labelled sample from My fields.'}
            </p>
            <div className="mt-4 flex gap-2 justify-center flex-wrap">
              <Link href="/fields/new" className="bf-btn bf-btn-primary">{ar ? 'ارسم حدود حقلّي' : 'Draw my boundary'}</Link>
              <Link href="/fields" className="bf-btn bf-btn-ghost">{ar ? 'حقولي والعينات' : 'My fields & samples'}</Link>
            </div>
          </div>
        )}

        {notice && (
          <p className="bf-card mt-4 px-4 py-3 text-sm font-bold text-leaf" role="status">{notice}</p>
        )}

        <div className="mt-5">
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
                ar
                  ? `اتحفظت حدودك (${coords.length} نقاط، ${areaFeddan.toFixed(2)} فدان من المضلع) على الجهاز ده.`
                  : `Your boundary is saved (${coords.length} points, ${areaFeddan.toFixed(2)} feddan from polygon) on this device.`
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

        <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
          {[
            [ar ? 'مصدر الحدود' : 'Boundary source', isCustom ? (ar ? 'رسمك' : 'Your drawing') : sample ? (ar ? 'عينة يدوية' : 'Hand-drawn sample') : '—'],
            [ar ? 'اتحفظت' : 'Saved', isCustom && custom.field.savedAt ? new Date(custom.field.savedAt).toLocaleDateString(ar ? 'ar-EG' : 'en-US') : ar ? 'غير مسجل' : 'Not recorded'],
            [ar ? 'صورة الخريطة' : 'Imagery', 'Esri World Imagery'],
            [ar ? 'تاريخ الصورة' : 'Imagery date', ar ? 'غير معروف' : 'Unknown'],
          ].map(([k, v]) => (
            <div key={k} className="bf-panel px-3 py-2">
              <dt className="bf-label">{k}</dt>
              <dd className="font-bold text-ink mt-0.5">{v}</dd>
            </div>
          ))}
        </dl>
      </main>
      <MobileNav active="fields" lang={lang} />
    </div>
  );
}
