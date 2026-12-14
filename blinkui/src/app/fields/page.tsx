'use client';

// Fields: the user's own drawn field (stored on this device only) plus
// clearly-labelled illustrative samples. Empty / corrupt states are explicit;
// samples never masquerade as official boundaries or measurements.

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { DEMO_FIELDS, calculatePolygonAreaFeddan } from '@/lib/fieldPresets';
import {
  clearCustomField,
  readCustomField,
  readSelectedPresetId,
  selectSampleField,
  type CustomFieldResult,
} from '@/lib/flow';
import { AppHeader, MobileNav, PageLoading, useAppGate } from '@/components/AppNav';

export default function FieldsPage() {
  const router = useRouter();
  const { ready, lang, toggleLang } = useAppGate('/fields');
  const ar = lang === 'ar';
  const [custom, setCustom] = useState<CustomFieldResult>({ kind: 'none' });
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    if (!ready) return;
    setCustom(readCustomField());
    setSelected(readSelectedPresetId());
  }, [ready]);

  if (!ready) return <PageLoading lang={lang} />;

  const fmtDate = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleDateString(ar ? 'ar-EG' : 'en-US', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : ar
        ? 'تاريخ الحفظ غير مسجل (حفظ قديم)'
        : 'Save date not recorded (older save)';

  const openSample = (id: string) => {
    selectSampleField(id);
    router.push('/dashboard');
  };
  const openCustom = () => {
    selectSampleField('custom');
    router.push('/dashboard');
  };

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="bf-ledger-bg min-h-dvh pb-24 md:pb-10">
      <AppHeader active="fields" lang={lang} onToggleLang={toggleLang} />
      <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-6">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-2xl font-black text-ink">{ar ? 'حقولي' : 'My fields'}</h1>
            <p className="mt-1 text-sm text-muted max-w-xl leading-relaxed">
              {ar
                ? 'حقلّك المرسوم محفوظ على الجهاز ده بس حاليًا — مش متزامن على خادم ولا بيظهر على جهاز تاني.'
                : 'Your drawn field is stored on this device only for now — not synced to a server or other devices.'}
            </p>
          </div>
          <Link href="/fields/new" className="bf-btn bf-btn-primary">
            {custom.kind === 'ok' ? (ar ? 'ارسم حقل جديد' : 'Draw a new field') : ar ? 'ارسم حدود حقلّي' : 'Draw my boundary'}
          </Link>
        </div>

        <section aria-labelledby="mine" className="mt-7">
          <h2 id="mine" className="text-base font-black text-ink">{ar ? 'حقلّي المرسوم' : 'My drawn field'}</h2>

          {custom.kind === 'none' && (
            <div className="bf-state mt-3">
              <p className="font-black text-ink">{ar ? 'لسه ما رسمتش حدود حقل' : 'No field boundary drawn yet'}</p>
              <p className="mt-1.5 text-sm text-muted leading-relaxed max-w-md mx-auto">
                {ar
                  ? 'من غير حدود مرسومة، الأرقام اللي هتشوفها عن عينات توضيحية مش عن أرضك. الرسم بياخد دقيقة: زوايا الأرض نقطة نقطة.'
                  : 'Without a drawn boundary, numbers you see are about illustrative samples, not your land. Drawing takes a minute: corner by corner.'}
              </p>
              <Link href="/fields/new" className="bf-btn bf-btn-primary mt-4">
                {ar ? 'ابدأ الرسم' : 'Start drawing'}
              </Link>
            </div>
          )}

          {custom.kind === 'corrupt' && (
            <div className="bf-state bf-state-error mt-3" role="alert">
              <p className="font-black text-clay">{ar ? 'بيانات الحقل المحفوظة تالفة' : 'Saved field data is corrupt'}</p>
              <p className="mt-1.5 text-sm text-muted leading-relaxed max-w-md mx-auto">
                {ar
                  ? 'المضلع المحفوظ على الجهاز ده مش صالح، فمش هنعرضه ولا نبني عليه أرقام. امسحه وارسم الحدود من جديد.'
                  : 'The polygon stored on this device is invalid, so it will not be shown or used. Clear it and draw again.'}
              </p>
              <div className="mt-4 flex gap-2 justify-center flex-wrap">
                <button
                  type="button"
                  className="bf-btn bf-btn-danger"
                  onClick={() => {
                    clearCustomField();
                    setCustom({ kind: 'none' });
                    setSelected(readSelectedPresetId());
                  }}
                >
                  {ar ? 'امسح البيانات التالفة' : 'Clear corrupt data'}
                </button>
                <Link href="/fields/new" className="bf-btn bf-btn-ghost">{ar ? 'ارسم من جديد' : 'Draw again'}</Link>
              </div>
            </div>
          )}

          {custom.kind === 'ok' && (
            <article className="bf-card mt-3 p-4 sm:p-5">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div>
                  <h3 className="font-black text-ink text-lg">
                    {custom.field.name || (ar ? 'حقلّي' : 'My field')}
                  </h3>
                  <div className="mt-1.5 flex gap-1.5 flex-wrap">
                    <span className="bf-chip bf-chip-ok">{ar ? 'حدود رسمتها بنفسك' : 'Boundary you drew'}</span>
                    {selected === 'custom' && (
                      <span className="bf-chip bf-chip-info">{ar ? 'الحقل الحالي' : 'Current field'}</span>
                    )}
                  </div>
                </div>
                <p className="text-end">
                  <span className="bf-num block text-2xl font-black text-ink">
                    {calculatePolygonAreaFeddan(custom.field.polygon).toFixed(2)}
                  </span>
                  <span className="bf-label">{ar ? 'فدان — محسوبة من المضلع' : 'feddan — from polygon'}</span>
                </p>
              </div>
              <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                {[
                  [ar ? 'نقاط الحدود' : 'Boundary points', String(custom.field.polygon.length)],
                  [ar ? 'المصدر' : 'Source', ar ? 'رسمك على خريطة Esri' : 'Your drawing on Esri imagery'],
                  [ar ? 'اتحفظ' : 'Saved', fmtDate(custom.field.savedAt)],
                  [ar ? 'مكان الحفظ' : 'Stored', ar ? 'الجهاز ده بس' : 'This device only'],
                ].map(([k, v]) => (
                  <div key={k} className="bf-panel px-3 py-2">
                    <dt className="bf-label">{k}</dt>
                    <dd className="font-bold text-ink mt-0.5">{v}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-4 flex gap-2 flex-wrap">
                <button type="button" className="bf-btn bf-btn-primary" onClick={openCustom}>
                  {ar ? 'افتح في الحقل' : 'Open field'}
                </button>
                <Link href="/map" className="bf-btn bf-btn-ghost">{ar ? 'عدّل الحدود على الخريطة' : 'Edit boundary on map'}</Link>
                {confirmDelete ? (
                  <>
                    <button
                      type="button"
                      className="bf-btn bf-btn-danger"
                      onClick={() => {
                        clearCustomField();
                        setCustom({ kind: 'none' });
                        setConfirmDelete(false);
                        setSelected(readSelectedPresetId());
                      }}
                    >
                      {ar ? 'أيوه، امسح الحقل' : 'Yes, delete field'}
                    </button>
                    <button type="button" className="bf-btn bf-btn-ghost" onClick={() => setConfirmDelete(false)}>
                      {ar ? 'إلغاء' : 'Cancel'}
                    </button>
                  </>
                ) : (
                  <button type="button" className="bf-btn bf-btn-danger" onClick={() => setConfirmDelete(true)}>
                    {ar ? 'حذف' : 'Delete'}
                  </button>
                )}
              </div>
              {confirmDelete && (
                <p className="mt-2 text-xs font-bold text-clay" role="alert">
                  {ar ? 'الحذف من الجهاز ده نهائي ومفيش نسخة على خادم ترجع منها.' : 'Deletion on this device is final; there is no server copy to restore.'}
                </p>
              )}
            </article>
          )}
        </section>

        <section aria-labelledby="samples" className="mt-9">
          <h2 id="samples" className="text-base font-black text-ink">
            {ar ? 'عينات للتجربة' : 'Samples to try'}
          </h2>
          <p className="mt-1 text-sm text-muted leading-relaxed">
            {ar
              ? 'مضلعات مرسومة يدويًا قرب مناطق معروفة، بمحصول وتربة مفترضين. للتجربة بس — مش حدود رسمية ولا قياسات، وأي رقم عليها تقدير تجريبي.'
              : 'Hand-drawn polygons near known regions, with assumed crop and soil. For trying only — not official boundaries or measurements.'}
          </p>
          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {DEMO_FIELDS.map((f) => (
              <article key={f.id} className="bf-card p-4 flex flex-col">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-black text-ink leading-snug">{ar ? f.nameAr : f.nameEn}</h3>
                  <span className="bf-chip bf-chip-warn shrink-0">{ar ? 'عينة' : 'Sample'}</span>
                </div>
                <p className="mt-1 text-xs text-muted">{ar ? f.locationAr : f.locationEn}</p>
                <dl className="mt-3 space-y-1 text-xs">
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted font-bold">{ar ? 'المساحة من المضلع' : 'Area from polygon'}</dt>
                    <dd className="bf-num font-black text-ink">
                      {calculatePolygonAreaFeddan(f.polygonBoundary).toFixed(1)} {ar ? 'فدان' : 'feddan'}
                    </dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted font-bold">{ar ? 'المحصول' : 'Crop'}</dt>
                    <dd className="font-bold text-ink text-end">{ar ? f.cropNameAr : f.cropNameEn}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted font-bold">{ar ? 'التربة' : 'Soil'}</dt>
                    <dd className="font-bold text-ink text-end">{ar ? f.soilTypeAr : f.soilTypeEn}</dd>
                  </div>
                </dl>
                <button
                  type="button"
                  className={`bf-btn mt-4 ${selected === f.id ? 'bf-btn-ghost' : 'bf-btn-primary'}`}
                  onClick={() => openSample(f.id)}
                >
                  {selected === f.id
                    ? ar ? 'الحقل الحالي — افتحه' : 'Current field — open'
                    : ar ? 'جرّب العينة دي' : 'Try this sample'}
                </button>
              </article>
            ))}
          </div>
        </section>
      </main>
      <MobileNav active="fields" lang={lang} />
    </div>
  );
}
