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
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-paper text-ink pb-24 md:pb-10">
      <AppHeader active="fields" lang={lang} onToggleLang={toggleLang} />
      <main className="max-w-3xl mx-auto px-4 sm:px-6 pt-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold">{ar ? 'حقولي' : 'My fields'}</h1>
            <p className="mt-1 text-sm text-muted">
              {ar ? 'حقلّك المرسوم محفوظ على الجهاز ده بس حاليًا.' : 'Your drawn field is stored on this device only for now.'}
            </p>
          </div>
          <Link href="/fields/new" className="bf-btn bf-btn-primary shrink-0">
            {custom.kind === 'ok' ? (ar ? 'حقل جديد' : 'New field') : ar ? 'ارسم حدود حقلّي' : 'Draw my boundary'}
          </Link>
        </div>

        <section aria-labelledby="mine" className="mt-8">
          <h2 id="mine" className="text-base font-bold">{ar ? 'حقلّي المرسوم' : 'My drawn field'}</h2>

          {custom.kind === 'none' && (
            <div className="mt-3 border-y border-ink/10 py-5">
              <p className="font-bold">{ar ? 'لسه ما رسمتش حدود حقل' : 'No field boundary drawn yet'}</p>
              <p className="mt-1 text-sm text-muted">
                {ar ? 'من غير حدود مرسومة، الأرقام عن عينات توضيحية مش عن أرضك.' : 'Without a drawn boundary, numbers are about samples, not your land.'}
              </p>
              <Link href="/fields/new" className="bf-btn bf-btn-primary mt-4">
                {ar ? 'ابدأ الرسم' : 'Start drawing'}
              </Link>
            </div>
          )}

          {custom.kind === 'corrupt' && (
            <div className="mt-3 border-y border-ink/10 py-5" role="alert">
              <p className="font-bold text-clay">{ar ? 'بيانات الحقل المحفوظة تالفة' : 'Saved field data is corrupt'}</p>
              <p className="mt-1 text-sm text-muted">
                {ar ? 'المضلع المحفوظ مش صالح، فمش هيتعرض ولا هيتبني عليه أرقام.' : 'The stored polygon is invalid, so it will not be shown or used.'}
              </p>
              <div className="mt-4 flex gap-2 flex-wrap">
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
            <article className="mt-3 border-y border-ink/10 py-5">
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-bold text-lg min-w-0">{custom.field.name || (ar ? 'حقلّي' : 'My field')}</h3>
                <p className="text-end shrink-0">
                  <span className="bf-num text-2xl font-bold">
                    {calculatePolygonAreaFeddan(custom.field.polygon).toFixed(2)}
                  </span>{' '}
                  <span className="text-sm text-muted">{ar ? 'فدان' : 'feddan'}</span>
                </p>
              </div>
              <p className="bf-caption mt-1">
                {selected === 'custom' ? (ar ? 'الحقل الحالي · ' : 'Current field · ') : ''}
                {ar
                  ? `حدود رسمتها على خريطة Esri · ${custom.field.polygon.length} نقطة · اتحفظ ${fmtDate(custom.field.savedAt)} · الجهاز ده بس`
                  : `Boundary you drew on Esri imagery · ${custom.field.polygon.length} points · saved ${fmtDate(custom.field.savedAt)} · this device only`}
              </p>
              <div className="mt-4 flex gap-2 flex-wrap">
                <button type="button" className="bf-btn bf-btn-primary" onClick={openCustom}>
                  {ar ? 'افتح الحقل' : 'Open field'}
                </button>
                <Link href="/map" className="bf-btn bf-btn-ghost">{ar ? 'عدّل الحدود' : 'Edit boundary'}</Link>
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
                  {ar ? 'الحذف نهائي؛ مفيش نسخة على خادم.' : 'Deletion is final; there is no server copy.'}
                </p>
              )}
            </article>
          )}
        </section>

        <section aria-labelledby="samples" className="mt-10">
          <h2 id="samples" className="text-base font-bold">{ar ? 'عينات للتجربة' : 'Samples to try'}</h2>
          <p className="mt-1 text-sm text-muted">
            {ar ? 'مضلعات يدوية بمحصول وتربة مفترضين — للتجربة بس، مش حدود رسمية.' : 'Hand-drawn polygons with assumed crop and soil — for trying only, not official boundaries.'}
          </p>
          <ul className="mt-3 divide-y divide-ink/10 border-y border-ink/10">
            {DEMO_FIELDS.map((f) => (
              <li key={f.id} className="py-4 flex items-start gap-3">
                <div className="flex-1 min-w-0">
                  <h3 className="font-bold leading-snug">
                    {ar ? f.nameAr : f.nameEn}{' '}
                    <span className="text-xs font-bold text-wheat">{ar ? 'عينة' : 'Sample'}</span>
                  </h3>
                  <p className="bf-caption mt-1">
                    {ar ? f.locationAr : f.locationEn} · {ar ? f.cropNameAr : f.cropNameEn} · {ar ? f.soilTypeAr : f.soilTypeEn} ·{' '}
                    <span className="bf-num">{calculatePolygonAreaFeddan(f.polygonBoundary).toFixed(1)}</span> {ar ? 'فدان' : 'feddan'}
                  </p>
                </div>
                <button
                  type="button"
                  className={`bf-btn shrink-0 ${selected === f.id ? 'bf-btn-ghost' : 'bf-btn-primary'}`}
                  onClick={() => openSample(f.id)}
                >
                  {selected === f.id ? (ar ? 'الحالي — افتحه' : 'Current — open') : ar ? 'جرّبها' : 'Try it'}
                </button>
              </li>
            ))}
          </ul>
        </section>
      </main>
      <MobileNav active="fields" lang={lang} />
    </div>
  );
}
