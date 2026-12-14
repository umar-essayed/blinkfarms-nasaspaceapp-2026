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
    <div className="bf-card w-full aspect-[16/10] min-h-[280px] flex flex-col items-center justify-center gap-2 p-4" role="status" aria-busy="true">
      <div className="bf-skeleton h-8 w-40" />
      <span className="text-xs font-bold text-muted">جاري تحميل الخريطة… / Loading map…</span>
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

  if (!ready) return <PageLoading lang={lang} />;

  const area = polygon ? calculatePolygonAreaFeddan(polygon) : null;

  const save = () => {
    if (!polygon || polygon.length < 3 || !area) return;
    saveCustomField({
      name: name.trim() || (ar ? 'حقلّي' : 'My field'),
      polygon,
      areaFeddan: Number(area.toFixed(2)),
    });
    router.push(goalRoute(readOnboarding().goal));
  };

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="bf-ledger-bg min-h-dvh pb-24 md:pb-10">
      <AppHeader active="fields" lang={lang} onToggleLang={toggleLang} />
      <main className="max-w-6xl mx-auto px-4 sm:px-6 pt-6">
        <h1 className="text-2xl font-black text-ink">{ar ? 'ارسم حدود حقلّك' : 'Draw your field boundary'}</h1>
        <ol className="mt-3 flex flex-wrap gap-1.5 text-xs font-black" aria-label={ar ? 'خطوات الرسم' : 'Drawing steps'}>
          {[
            ar ? '١ · قرّب الخريطة لأرضك' : '1 · Zoom to your land',
            ar ? '٢ · انقر الزوايا بالترتيب' : '2 · Tap corners in order',
            ar ? '٣ · سمّي واحفظ' : '3 · Name and save',
          ].map((s, i) => (
            <li
              key={s}
              aria-current={polygon ? (i === 2 ? 'step' : undefined) : i < 2 ? 'step' : undefined}
              className={`bf-chip ${polygon && i === 2 ? 'bf-chip-ok' : ''}`}
            >
              {s}
            </li>
          ))}
        </ol>
        <p className="mt-3 text-sm text-muted leading-relaxed max-w-2xl">
          {ar
            ? 'الخريطة بتبدأ قرب طنطا كنقطة بداية بس — مش موقعك. صورة الخريطة من Esri وتاريخ التقاطها غير معروف، فتحقق من الحدود على الطبيعة. نقطة الموقع لوحدها مش حدود، والمساحة هتتحسب من المضلع اللي ترسمه بس.'
            : 'The map starts near Tanta as a starting point only — not your location. Imagery is from Esri with unknown capture date; verify boundaries on the ground. A location point alone is not a boundary, and area comes only from your polygon.'}
        </p>

        <div className="mt-5 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-8 min-w-0">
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

          <section className="lg:col-span-4 bf-card p-4 space-y-4" aria-labelledby="save-h">
            <h2 id="save-h" className="font-black text-ink">{ar ? 'حفظ الحقل' : 'Save the field'}</h2>
            {polygon && area ? (
              <div className="bf-panel px-3 py-2.5 text-sm" role="status">
                <p className="font-black text-ink">
                  <span className="bf-num">{area.toFixed(2)}</span> {ar ? 'فدان' : 'feddan'}
                </p>
                <p className="text-xs text-muted mt-0.5">
                  {ar
                    ? `محسوبة من مضلعك (${polygon.length} نقاط). لو الحدود غلط، عدّل الرسم قبل الحفظ.`
                    : `Computed from your polygon (${polygon.length} points). Fix the drawing before saving if it is wrong.`}
                </p>
              </div>
            ) : (
              <p className="text-sm text-muted leading-relaxed" role="status">
                {ar
                  ? 'لسه مفيش حدود مرسومة. اضغط «رسم حدود الحقل» على الخريطة وانقر ٣ زوايا على الأقل، وبعدها هيظهر الحفظ هنا.'
                  : 'No boundary drawn yet. Press “Draw field boundary” on the map and tap at least 3 corners; saving appears here after that.'}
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
              />
            </div>
            <button type="button" className="bf-btn bf-btn-primary bf-btn-block" disabled={!polygon} onClick={save}>
              {ar ? 'احفظ وافتح حقلّي' : 'Save and open my field'}
            </button>
            {!polygon && (
              <p className="text-[11px] font-bold text-wheat">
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
            <p className="text-[11px] text-muted leading-relaxed">
              {ar ? 'الحفظ على الجهاز ده بس حاليًا.' : 'Saved on this device only for now.'}
            </p>
          </section>
        </div>
      </main>
      <MobileNav active="fields" lang={lang} />
    </div>
  );
}
