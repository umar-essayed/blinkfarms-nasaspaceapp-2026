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

  // Numeric date only, rendered inside a dir=ltr span — a locale month
  // name inside RTL text is what scrambled dates in r3.
  const fmtDate = (iso: string | null) =>
    iso
      ? new Date(iso).toLocaleDateString('en-GB', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        })
      : null;

  const openSample = (id: string) => {
    selectSampleField(id);
    router.push('/dashboard');
  };
  const openCustom = () => {
    selectSampleField('custom');
    router.push('/dashboard');
  };

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] pb-24 md:pb-10">
      <AppHeader active="fields" lang={lang} onToggleLang={toggleLang} />
      <main className="max-w-4xl mx-auto px-4 sm:px-6 pt-6 sm:pt-8">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-3xl font-black">{ar ? 'حقولي' : 'My fields'}</h1>
            <p className="mt-1 text-sm text-[var(--bf-text-2)]">
              {ar ? 'حقلّك المرسوم محفوظ على الجهاز ده بس حاليًا.' : 'Your drawn field is stored on this device only for now.'}
            </p>
          </div>
          <Link href="/fields/new" className="bf-btn bf-btn-primary shrink-0">
            {custom.kind === 'ok' ? (ar ? 'حقل جديد' : 'New field') : ar ? 'ارسم حدود حقلّي' : 'Draw my boundary'}
          </Link>
        </div>

        <section aria-labelledby="mine" className="mt-9">
          <h2 id="mine" className="text-lg font-black">{ar ? 'حقلّي المرسوم' : 'My drawn field'}</h2>

          {custom.kind === 'none' && (
            <div className="bf-card mt-4 p-6" style={{ borderRadius: 24 }}>
              <p className="font-black text-lg">{ar ? 'لسه ما رسمتش حدود حقل' : 'No field boundary drawn yet'}</p>
              <p className="mt-1 text-sm text-[var(--bf-text-2)]">
                {ar ? 'من غير حدود مرسومة، الأرقام عن عينات توضيحية مش عن أرضك.' : 'Without a drawn boundary, numbers are about samples, not your land.'}
              </p>
              <Link href="/fields/new" className="bf-btn bf-btn-primary mt-4">
                {ar ? 'ابدأ الرسم' : 'Start drawing'}
              </Link>
            </div>
          )}

          {custom.kind === 'corrupt' && (
            <div className="bf-card mt-4 p-6" style={{ borderRadius: 24 }} role="alert">
              <p className="font-black text-lg text-[#A8382B]">{ar ? 'بيانات الحقل المحفوظة تالفة' : 'Saved field data is corrupt'}</p>
              <p className="mt-1 text-sm text-[var(--bf-text-2)]">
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
            <article className="bf-card mt-4 p-6" style={{ borderRadius: 24 }}>
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-black text-xl min-w-0">
                  <bdi>{custom.field.name || (ar ? 'حقلّي' : 'My field')}</bdi>
                </h3>
                <p className="text-end shrink-0">
                  <span dir="ltr" className="bf-num text-3xl font-black text-[#2F6E3E]">
                    {calculatePolygonAreaFeddan(custom.field.polygon).toFixed(2)}
                  </span>{' '}
                  <span className="text-sm font-bold text-[var(--bf-text-2)]">{ar ? 'فدان' : 'feddan'}</span>
                </p>
              </div>
              <p className="bf-caption mt-2">
                {selected === 'custom' ? (ar ? 'الحقل الحالي · ' : 'Current field · ') : ''}
                {ar ? 'حدود رسمتها على خريطة ' : 'Boundary you drew on '}
                <span dir="ltr" className="bf-num">Esri</span>
                {' · '}
                <span dir="ltr" className="bf-num">{custom.field.polygon.length}</span>{' '}
                {ar ? 'نقطة' : 'points'}
                {' · '}
                {fmtDate(custom.field.savedAt) ? (
                  <>
                    {ar ? 'اتحفظ ' : 'saved '}
                    <span dir="ltr" className="bf-num">{fmtDate(custom.field.savedAt)}</span>
                  </>
                ) : ar ? (
                  'تاريخ الحفظ غير مسجل (حفظ قديم)'
                ) : (
                  'Save date not recorded (older save)'
                )}
                {ar ? ' · الجهاز ده بس' : ' · this device only'}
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
                <p className="mt-2 text-xs font-bold text-[#A8382B]" role="alert">
                  {ar ? 'الحذف نهائي؛ مفيش نسخة على خادم.' : 'Deletion is final; there is no server copy.'}
                </p>
              )}
            </article>
          )}
        </section>

        <section aria-labelledby="samples" className="mt-10">
          <h2 id="samples" className="text-lg font-black">{ar ? 'عينات للتجربة' : 'Samples to try'}</h2>
          <p className="mt-1 text-sm text-[var(--bf-text-2)]">
            {ar ? 'مضلعات يدوية بمحصول وتربة مفترضين — للتجربة بس، مش حدود رسمية.' : 'Hand-drawn polygons with assumed crop and soil — for trying only, not official boundaries.'}
          </p>
          <ul className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
            {DEMO_FIELDS.map((f) => (
              <li
                key={f.id}
                className="bf-card p-5 flex flex-col gap-4"
                style={{ borderRadius: 20 }}
              >
                <div className="min-w-0">
                  <h3 className="font-black leading-snug">
                    <bdi>{ar ? f.nameAr : f.nameEn}</bdi>{' '}
                    <span className="text-xs font-black text-[#B87314]">{ar ? 'عينة' : 'Sample'}</span>
                  </h3>
                  <p className="bf-caption mt-1.5">
                    {ar ? f.locationAr : f.locationEn} · {ar ? f.cropNameAr : f.cropNameEn} · {ar ? f.soilTypeAr : f.soilTypeEn}
                  </p>
                  <p className="mt-3">
                    <span dir="ltr" className="bf-num text-2xl font-black text-[#2F6E3E]">
                      {calculatePolygonAreaFeddan(f.polygonBoundary).toFixed(1)}
                    </span>{' '}
                    <span className="text-sm font-bold text-[var(--bf-text-2)]">{ar ? 'فدان' : 'feddan'}</span>
                  </p>
                </div>
                <button
                  type="button"
                  className={`bf-btn mt-auto self-start ${selected === f.id ? 'bf-btn-secondary' : 'bf-btn-primary'}`}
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
