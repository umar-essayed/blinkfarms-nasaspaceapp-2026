'use client';

// Draw-your-boundary step of the flow. The map component owns drawing;
// this page owns naming, the honest area readout, and saving. Nothing is
// saved until the user drew >= 3 points and presses save.

import React, { useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { calculatePolygonAreaFeddan, type LatLon } from '@/lib/fieldPresets';
import { goalRoute, readOnboarding, saveCustomField } from '@/lib/flow';
import { AppHeader, MobileNav, PageLoading, useAppGate } from '@/components/AppNav';

const SplitFieldMap = dynamic(() => import('@/components/SplitFieldMap'), {
  ssr: false,
  loading: () => (
    <div className="bf-card w-full aspect-[16/10] min-h-[280px] flex flex-col items-center justify-center gap-2 p-4" style={{ borderRadius: 24 }} role="status" aria-busy="true">
      <div className="bf-skeleton h-8 w-40" />
      <span className="text-xs font-bold text-[var(--bf-text-2)]">جاري تحميل الخريطة… / Loading map…</span>
    </div>
  ),
});

// Map starting point only (near Tanta). It is not the user's location and
// creates no boundary; the user moves/draws from here.
const START: LatLon = [30.85, 31.05];

export default function NewFieldPage() {
  const router = useRouter();
  const { ready, lang, toggleLang } = useAppGate('/fields/new');
  const ar = lang === 'ar';
  const [center, setCenter] = useState<LatLon>(START);
  const [polygon, setPolygon] = useState<LatLon[] | null>(null);
  const [name, setName] = useState('');
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  if (!ready) return <PageLoading lang={lang} />;

  const area = polygon ? calculatePolygonAreaFeddan(polygon) : null;

  const save = () => {
    if (!polygon || polygon.length < 3 || !area || area <= 0) {
      setSaveError(
        ar
          ? 'المساحة المحسوبة صفر أو غير صالحة — راجع نقاط الحدود قبل الحفظ.'
          : 'Computed area is zero or invalid — check the boundary points before saving.',
      );
      return;
    }
    setSaveError(null);
    saveCustomField({
      name: name.trim() || (ar ? 'حقلّي' : 'My field'),
      polygon,
      areaFeddan: Number(area.toFixed(2)),
    });
    router.push(goalRoute(readOnboarding().goal));
  };

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className={`min-h-dvh bg-[#F8F5EE] text-[#243023] md:pb-10 ${polygon ? 'pb-44' : 'pb-24'}`}>
      <AppHeader active="fields" lang={lang} onToggleLang={toggleLang} />
      <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-6">
        <h1 className="text-3xl font-black text-[#243023]">{ar ? 'ارسم حدود حقلّك' : 'Draw your field boundary'}</h1>
        <ol className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm font-black" aria-label={ar ? 'خطوات الرسم' : 'Drawing steps'}>
          {[
            { n: '1', label: ar ? 'قرّب الخريطة لأرضك' : 'Zoom to your land' },
            { n: '2', label: ar ? 'انقر الزوايا بالترتيب' : 'Tap corners in order' },
            { n: '3', label: ar ? 'سمّي واحفظ' : 'Name and save' },
          ].map((s, i) => {
            const current = polygon ? i === 2 : i < 2;
            return (
              <li
                key={s.n}
                aria-current={current ? 'step' : undefined}
                className={`flex items-center gap-2 ${current ? 'text-[#384536]' : 'text-[var(--bf-text-3)]'}`}
              >
                <span
                  dir="ltr"
                  className={`bf-num flex h-7 w-7 items-center justify-center rounded-[10px] text-[13px] ${
                    current ? 'bg-[#384536] text-[#F8F5EE]' : 'bg-[#EFDFC8]/70 text-[var(--bf-text-2)]'
                  }`}
                >
                  {s.n}
                </span>
                {s.label}
              </li>
            );
          })}
        </ol>
        <p className="mt-3 text-sm text-[var(--bf-text-2)] leading-relaxed max-w-2xl">
          {ar
            ? 'الخريطة بتبدأ قرب طنطا كنقطة بداية بس — مش موقعك. صورة الخريطة من Esri وتاريخ التقاطها غير معروف، فتحقق من الحدود على الطبيعة. نقطة الموقع لوحدها مش حدود، والمساحة هتتحسب من المضلع اللي ترسمه بس.'
            : 'The map starts near Tanta as a starting point only — not your location. Imagery is from Esri with unknown capture date; verify boundaries on the ground. A location point alone is not a boundary, and area comes only from your polygon.'}
        </p>

        <div className="mt-6 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-8 min-w-0 rounded-[24px] overflow-hidden border border-[rgba(56,69,54,0.12)] shadow-[0_4px_20px_-2px_rgba(56,69,54,0.08)]">
            <SplitFieldMap
              lat={center[0]}
              lon={center[1]}
              fieldName={name.trim() || (ar ? 'حقل جديد' : 'New field')}
              lang={lang}
              polygonBoundary={polygon ?? undefined}
              boundaryProvenance="user_drawn"
              onLocationChange={(lat, lon) => setCenter([lat, lon])}
              onCustomPolygonChange={(coords) => setPolygon(coords)}
              onBoundaryClear={() => setPolygon(null)}
            />
          </div>

          <section className="lg:col-span-4 bf-card p-6 space-y-4" style={{ borderRadius: 24 }} aria-labelledby="save-h">
            <h2 id="save-h" className="text-lg font-black text-[#243023]">{ar ? 'حفظ الحقل' : 'Save the field'}</h2>
            {polygon && area ? (
              <div className="rounded-[16px] bg-[#EFDFC8]/60 px-4 py-3.5 text-sm" role="status">
                <p className="font-black text-[#243023]">
                  <span dir="ltr" className="bf-num text-2xl text-[#2F6E3E]">{area.toFixed(2)}</span>{' '}
                  {ar ? 'فدان' : 'feddan'}
                </p>
                <p className="text-xs font-bold text-[var(--bf-text-2)] mt-1">
                  {ar ? 'محسوبة من مضلعك (' : 'Computed from your polygon ('}
                  <span dir="ltr" className="bf-num">{polygon.length}</span>
                  {ar ? ' نقاط). لو الحدود غلط، عدّل الرسم قبل الحفظ.' : ' points). Fix the drawing before saving if it is wrong.'}
                </p>
              </div>
            ) : (
              <p className="text-sm text-[var(--bf-text-2)] leading-relaxed" role="status">
                {ar ? (
                  <>
                    لسه مفيش حدود مرسومة. اضغط «رسم حدود الحقل» على الخريطة وانقر{' '}
                    <span dir="ltr" className="bf-num">3</span> زوايا على الأقل، وبعدها هيظهر الحفظ هنا.
                  </>
                ) : (
                  <>
                    No boundary drawn yet. Press “Draw field boundary” on the map and tap at
                    least <span dir="ltr" className="bf-num">3</span> corners; saving appears
                    here after that.
                  </>
                )}
              </p>
            )}
            <div>
              <label htmlFor="field-name" className="bf-label block mb-1.5">
                {ar ? 'اسم الحقل' : 'Field name'}
              </label>
              <input
                id="field-name"
                className="bf-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={ar ? 'مثال: أرض الترعة' : 'e.g. Canal plot'}
                autoComplete="off"
                maxLength={60}
              />
            </div>
            <button type="button" className="bf-btn bf-btn-primary bf-btn-block" disabled={!polygon} onClick={save}>
              {ar ? 'احفظ وافتح حقلّي' : 'Save and open my field'}
            </button>
            {saveError && (
              <p role="alert" className="rounded-[14px] bg-red-50 px-3 py-2 text-xs font-bold leading-relaxed text-red-800">
                {saveError}
              </p>
            )}
            {!polygon && (
              <p className="text-[11px] font-bold text-[#B87314]">
                {ar ? 'الحفظ مقفول لحد ما ترسم الحدود — مفيش حدود افتراضية.' : 'Saving is locked until you draw — there is no default boundary.'}
              </p>
            )}
            {confirmLeave ? (
              <div className="flex gap-2" role="alert">
                <Link href="/fields" className="bf-btn bf-btn-danger flex-1">{ar ? 'اخرج وسيب الرسم' : 'Leave and drop drawing'}</Link>
                <button type="button" className="bf-btn bf-btn-ghost flex-1" onClick={() => setConfirmLeave(false)}>
                  {ar ? 'كمّل رسم' : 'Keep drawing'}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="bf-btn bf-btn-ghost bf-btn-block"
                onClick={() => (polygon ? setConfirmLeave(true) : router.push('/fields'))}
              >
                {ar ? 'رجوع لحقولي' : 'Back to my fields'}
              </button>
            )}
            <p className="text-[11px] text-[var(--bf-text-2)] leading-relaxed">
              {ar ? 'الحفظ على الجهاز ده بس حاليًا.' : 'Saved on this device only for now.'}
            </p>
          </section>
        </div>
      </main>
      {polygon && area ? (
        <div className="fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-40 flex items-center gap-3 rounded-[20px] border border-[rgba(56,69,54,0.15)] bg-[#FAF7F2]/95 p-3 shadow-[0_10px_30px_rgba(56,69,54,0.18)] backdrop-blur md:hidden">
          <p className="min-w-0 flex-1 text-sm font-black text-[#243023]">
            <span dir="ltr" className="bf-num text-lg text-[#2F6E3E]">{area.toFixed(2)}</span>{' '}
            {ar ? 'فدان' : 'feddan'}
            <span className="block truncate text-[11px] font-bold text-[var(--bf-text-2)]">
              {name.trim() || (ar ? 'حقلّي' : 'My field')}
            </span>
          </p>
          <button type="button" className="bf-btn bf-btn-primary shrink-0" onClick={save}>
            {ar ? 'احفظ وافتح' : 'Save and open'}
          </button>
        </div>
      ) : null}
      <MobileNav active="fields" lang={lang} />
    </div>
  );
}
