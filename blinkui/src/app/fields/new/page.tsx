'use client';

// Draw-your-boundary, r12 first-run: find your land first (GPS button +
// place search, both visible — not buried in the layers panel), tap
// corners, confirm in the map bar («تثبيت»), then one final save.
// Everything typed/tapped is kept as a device draft (owner-tagged) so
// leaving mid-draw resumes instead of restarting. Crop/date carry
// visible labels and the honest reason they matter: no crop, no
// irrigation decision. Nothing saves to the account until the final
// save; area comes only from the user's polygon.

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  calculatePolygonAreaFeddan,
  polygonCentroid,
  validatePolygonBoundary,
  type LatLon,
} from '@/lib/fieldPresets';
import { ImportBoundaryButton } from '@/components/BoundaryIO';
import type { BoundaryImportOk } from '@/lib/fieldIO';
import { FIELD_CROPS, goalRoute, parsePlantingDate, readOnboarding } from '@/lib/flow';
import {
  fieldSaveErrorMessage,
  newClientFieldId,
  saveBoundaryToAccount,
} from '@/lib/fieldSync';
import { clearFieldDraft, readFieldDraft, writeFieldDraft } from '@/lib/fieldDraft';
import type { PlaceResult } from '@/lib/geocode';
import { AppHeader, MobileNav, PageLoading, useAppGate } from '@/components/AppNav';
import { areaUnitLabel, formatAreaValue } from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';
import { CheckIcon, CrosshairIcon, MapIcon, MapPinIcon, TrashIcon } from '@/components/Icons';
import KeyboardPointsPanel from '@/components/KeyboardPointsPanel';
import { Alert, ErrorState } from '@/components/ui';
import { fmtDisplayDate } from '@/lib/i18n';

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
/** Above this, a first boundary is probably zoomed-out taps: ask, don't block. */
const LARGE_AREA_FEDDAN = 25;

export default function NewFieldPage() {
  const router = useRouter();
  const { ready, lang } = useAppGate('/fields/new');
  const areaUnit = useAreaUnit();
  const ar = lang === 'ar';
  const [center, setCenter] = useState<LatLon>(START);
  const [polygon, setPolygon] = useState<LatLon[] | null>(null);
  const [draftPoints, setDraftPoints] = useState<LatLon[]>([]);
  const [initialDraft, setInitialDraft] = useState<LatLon[] | undefined>(undefined);
  const [mapKey, setMapKey] = useState(0);
  const [name, setName] = useState('');
  const [cropId, setCropId] = useState('');
  const [plantingDate, setPlantingDate] = useState('');
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [resumed, setResumed] = useState(false);
  const [focusPoint, setFocusPoint] = useState<{ lat: number; lon: number; zoom?: number; nonce: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PlaceResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  // One client id for this save intent: a retry after a lost response
  // returns the same record instead of creating a duplicate field.
  const clientFieldIdRef = useRef<string | null>(null);
  const restoredRef = useRef(false);

  // Resume a half-drawn field from this device (same account only).
  useEffect(() => {
    if (!ready || restoredRef.current) return;
    restoredRef.current = true;
    const draft = readFieldDraft();
    if (!draft) return;
    if (draft.center) setCenter(draft.center);
    if (draft.polygon) setPolygon(draft.polygon);
    if (draft.points.length > 0) {
      setDraftPoints(draft.points);
      setInitialDraft(draft.points);
    }
    setName(draft.name);
    setCropId(draft.cropId ?? '');
    setPlantingDate(draft.plantingDate ?? '');
    setResumed(true);
    // The map mounted before this effect ran; remount it so the
    // restored corners/boundary are actually drawn, not just counted.
    if (draft.points.length > 0 || draft.polygon) setMapKey((k) => k + 1);
  }, [ready]);

  // Persist every change as the resumable draft.
  useEffect(() => {
    if (!ready || !restoredRef.current || saving) return;
    writeFieldDraft({
      points: polygon ? [] : draftPoints,
      polygon,
      name,
      cropId: cropId || null,
      plantingDate: parsePlantingDate(plantingDate),
      center,
    });
  }, [ready, polygon, draftPoints, name, cropId, plantingDate, center, saving]);

  const hasUnsavedWork = Boolean(polygon || draftPoints.length > 0 || name.trim() || cropId || plantingDate);

  // Browser back / tab close with unsaved work: the draft survives, but
  // warn anyway — the user may not know resume exists yet.
  useEffect(() => {
    if (!hasUnsavedWork || saving) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasUnsavedWork, saving]);

  if (!ready) return <PageLoading lang={lang} />;

  const area = polygon ? calculatePolygonAreaFeddan(polygon) : null;
  const validation = polygon ? validatePolygonBoundary(polygon) : null;
  const boundaryInvalid = Boolean(polygon && validation && !validation.valid);
  const canSave = Boolean(polygon && validation?.valid);
  const largeArea = Boolean(area && area > LARGE_AREA_FEDDAN);

  const discardDraft = () => {
    clearFieldDraft();
    setPolygon(null);
    setDraftPoints([]);
    setInitialDraft(undefined);
    setName('');
    setCropId('');
    setPlantingDate('');
    setResumed(false);
    setConfirmLeave(false);
    setMapKey((k) => k + 1); // remount map with a clean draft
  };

  // Imported boundary (r14): validated ring previews on the same map and
  // flows into the same draft/save path as a hand-drawn one. Nothing is
  // saved until the final save button.
  const handleImported = (result: BoundaryImportOk) => {
    setPolygon(result.ring);
    setDraftPoints([]);
    setInitialDraft(result.ring);
    setSaveError(null);
    if (result.name && !name.trim()) setName(result.name);
    const centroid = polygonCentroid(result.ring);
    if (centroid) {
      setCenter(centroid);
      setFocusPoint({ lat: centroid[0], lon: centroid[1], zoom: 15, nonce: Date.now() });
    }
    setMapKey((k) => k + 1); // remount so the ring is drawn as the draft
  };

  const goToPlace = (lat: number, lon: number, zoom = 15) => {
    setCenter([lat, lon]);
    setFocusPoint({ lat, lon, zoom, nonce: Date.now() });
  };

  const locateMe = () => {
    if (!navigator.geolocation) {
      setLocateError(ar ? 'المتصفح مش بيدعم الموقع — ابحث عن مكانك بالاسم' : 'No location support — search by place name');
      return;
    }
    setLocating(true);
    setLocateError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        goToPlace(
          Number(pos.coords.latitude.toFixed(6)),
          Number(pos.coords.longitude.toFixed(6)),
          16
        );
      },
      (err) => {
        setLocating(false);
        setLocateError(
          err.code === err.PERMISSION_DENIED
            ? ar
              ? 'رفضت إذن الموقع — ابحث عن مكانك بالاسم أو قرّب يدويًا'
              : 'Location permission denied — search by name or zoom manually'
            : ar
              ? 'تعذر تحديد موقعك — ابحث عن مكانك بالاسم'
              : 'Could not get your location — search by place name'
        );
      },
      { timeout: 10_000, maximumAge: 60_000 }
    );
  };

  const searchPlaces = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    if (q.length < 2 || searching) return;
    setSearching(true);
    setSearchError(null);
    setResults(null);
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}&lang=${lang}`);
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) throw new Error('geocode');
      setResults(data.results as PlaceResult[]);
    } catch {
      setSearchError(
        ar ? 'بحث الأماكن مش متاح دلوقتي — قرّب يدويًا أو استخدم موقعك' : 'Place search unavailable — zoom manually or use your location'
      );
    } finally {
      setSearching(false);
    }
  };

  const save = async () => {
    if (!canSave || !polygon || saving) {
      if (boundaryInvalid) {
        setSaveError(
          ar
            ? 'الحدود متقاطعة مع نفسها — عدّل النقط.'
            : 'The boundary crosses itself — fix the points.');
      } else if (!canSave) {
        setSaveError(
          draftPoints.length >= 3
            ? ar
              ? 'اضغط «تثبيت» في شريط الخريطة الأول، وبعدين احفظ.'
              : 'Tap “Confirm” in the map bar first, then save.'
            : ar
              ? 'انقر زوايا أرضك على الخريطة الأول (3 على الأقل).'
              : 'Tap your field corners on the map first (3 minimum).');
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
    clearFieldDraft();
    router.push(goalRoute(readOnboarding().goal));
  };

  // Keyboard drawing (r13): same draft/polygon state as tapping, so
  // the map, the resumable draft, and saving all behave identically.
  const keyboardPoints = polygon ?? draftPoints;
  const handleKeyboardChange = (next: LatLon[]) => {
    setPolygon(null);
    setDraftPoints(next);
    setSaveError(null);
  };
  const handleKeyboardConfirm = (): string | null => {
    const v = validatePolygonBoundary(keyboardPoints);
    if (!v.valid) {
      return v.error === 'self_intersecting'
        ? ar
          ? 'الحدود متقاطعة مع نفسها — رتّب النقاط حول الأرض.'
          : 'The boundary crosses itself — order the points around the field.'
        : v.error === 'too_few_points'
          ? ar
            ? '3 نقاط على الأقل.'
            : 'At least 3 points.'
          : ar
            ? 'المساحة مش معقولة — راجع الإحداثيات.'
            : 'Implausible area — check the coordinates.';
    }
    setPolygon(v.ring);
    setDraftPoints([]);
    setSaveError(null);
    return null;
  };
  // The pinned save bar only earns its overlay once there is something
  // to act on; while drawing (<3 points) it covered the map's bottom
  // controls for a disabled button (r13).
  const saveBarVisible = Boolean(polygon) || draftPoints.length >= 3;

  const steps = [
    { Icon: MapPinIcon, label: ar ? 'وصّل لأرضك' : 'Find your land' },
    { Icon: MapIcon, label: ar ? 'انقر الزوايا' : 'Tap corners' },
    { Icon: CheckIcon, label: ar ? 'احفظ' : 'Save' },
  ];
  const activeStep = polygon ? 2 : draftPoints.length > 0 ? 1 : 0;

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className={`min-h-dvh bg-[#F8F5EE] text-[#243023] md:pb-10 overflow-x-hidden ${saveBarVisible ? 'pb-60' : 'pb-28'}`}>
      <AppHeader active="fields" lang={lang} />
      <main className="max-w-7xl mx-auto px-3 sm:px-6 pt-4 sm:pt-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="text-2xl sm:text-3xl font-black text-[#243023]">
            {ar ? 'ارسم حقلّك' : 'Draw your field'}
          </h1>
          <p className="flex items-center gap-2 rounded-full bg-[#EFDFC8]/60 px-3 py-1.5 text-xs font-bold text-[#384536]">
            {steps.map(({ Icon, label }, i) => (
              <span
                key={label}
                aria-current={i === activeStep ? 'step' : undefined}
                className={`flex items-center gap-1 ${i < activeStep ? 'opacity-50' : ''} ${
                  i === activeStep ? 'font-black text-[#2F6E3E]' : ''
                }`}
              >
                {i > 0 && <span aria-hidden="true" className="me-1 opacity-40">·</span>}
                <Icon className="w-4 h-4" size={16} />
                {label}
              </span>
            ))}
          </p>
        </div>

        {resumed && (
          <Alert tone="info" className="mt-3">
            <span className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 font-extrabold">
                {ar ? 'مسودتك محفوظة على الجهاز — كمّل من مكان ما وقفت.' : 'Your draft is saved on this device — pick up where you left off.'}
              </span>
            <button
              type="button"
              onClick={discardDraft}
              className="ms-auto inline-flex min-h-[44px] items-center gap-1.5 rounded-full px-3 text-xs font-black text-[#A8382B] hover:bg-white/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#384536]"
            >
              <TrashIcon className="w-4 h-4" size={16} />
              {ar ? 'ابدأ من جديد' : 'Start over'}
            </button>
            </span>
          </Alert>
        )}

        {/* Find your land: GPS + place search, visible before the map */}
        <div className="mt-4 flex items-start gap-2">
          <button
            type="button"
            onClick={locateMe}
            disabled={locating}
            aria-busy={locating}
            className="bf-btn bf-btn-secondary min-h-[52px] shrink-0 px-4 text-sm font-black disabled:opacity-60"
          >
            <CrosshairIcon className={`w-5 h-5 ${locating ? 'animate-pulse' : ''}`} size={20} />
            {locating ? (ar ? 'بيحدد موقعك…' : 'Locating…') : ar ? 'موقعي' : 'My location'}
          </button>
          <form onSubmit={searchPlaces} className="min-w-0 flex-1" role="search">
            <label htmlFor="place-search" className="sr-only">
              {ar ? 'ابحث عن مكان (مدينة أو قرية)' : 'Search a place (town or village)'}
            </label>
            <div className="flex gap-2">
              <input
                id="place-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={ar ? 'ابحث عن مكان… طنطا، ميت غمر' : 'Search a place… Tanta, Mit Ghamr'}
                autoComplete="off"
                maxLength={80}
                className="bf-input min-h-[52px] min-w-0 flex-1 text-base"
              />
              <button
                type="submit"
                disabled={searching || query.trim().length < 2}
                aria-busy={searching}
                className="bf-btn bf-btn-secondary min-h-[52px] shrink-0 px-5 text-sm font-black disabled:opacity-50"
              >
                {searching ? (ar ? 'بيبحث…' : 'Searching…') : ar ? 'ابحث' : 'Search'}
              </button>
            </div>
            {searchError && (
              <Alert tone="danger" className="mt-1.5">{searchError}</Alert>
            )}
            {results !== null && results.length === 0 && !searchError && (
              <p role="status" className="mt-1.5 text-xs font-bold text-[#576855]">
                {ar ? 'مفيش مكان بالاسم ده في مصر — جرّب أقرب مدينة.' : 'No place by that name in Egypt — try the nearest town.'}
              </p>
            )}
            {results && results.length > 0 && (
              <ul className="mt-2 divide-y divide-[#384536]/10 rounded-2xl border border-[#384536]/10 bg-white/80" aria-label={ar ? 'نتائج البحث' : 'Search results'}>
                {results.map((r) => (
                  <li key={`${r.lat},${r.lon},${r.detail}`}>
                    <button
                      type="button"
                      className="flex min-h-[52px] w-full items-center gap-2 px-4 py-2 text-start hover:bg-[#EFDFC8]/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#384536]"
                      onClick={() => {
                        goToPlace(r.lat, r.lon, 14);
                        setResults(null);
                      }}
                    >
                      <MapPinIcon className="w-5 h-5 shrink-0 text-[#576855]" size={20} />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-black">{r.name}</span>
                        <span className="block truncate text-xs font-semibold text-[#576855]">{r.detail}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1 text-[11px] font-semibold text-[#576855]">
              {ar ? 'بحث الأماكن: OpenStreetMap' : 'Place search: OpenStreetMap'}
            </p>
          </form>
        </div>
        {locateError && (
          <Alert tone="danger" className="mt-2">{locateError}</Alert>
        )}

        <div className="mt-3">
          <ImportBoundaryButton ar={ar} onImported={handleImported} />
        </div>

        <div className="mt-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-9 min-w-0 -mx-3 sm:mx-0 scroll-mb-56">
            <SplitFieldMap
              key={mapKey}
              lat={center[0]}
              lon={center[1]}
              fieldName={name.trim() || (ar ? 'حقل جديد' : 'New field')}
              lang={lang}
              polygonBoundary={polygon ?? undefined}
              boundaryProvenance="user_drawn"
              initialMode="draw"
              initialDraft={initialDraft}
              draftPoints={draftPoints}
              onDraftChange={setDraftPoints}
              focusPoint={focusPoint}
              hideCoordsReadout
              onLocationChange={(lat, lon) => setCenter([lat, lon])}
              onCustomPolygonChange={(coords) => setPolygon(coords)}
              onBoundaryClear={() => setPolygon(null)}
            />
            <div className="px-3 sm:px-0">
              <KeyboardPointsPanel
                ar={ar}
                points={keyboardPoints}
                confirmed={Boolean(polygon)}
                canSave={canSave}
                saving={saving}
                onChange={handleKeyboardChange}
                onConfirm={handleKeyboardConfirm}
                onSave={() => void save()}
              />
            </div>
          </div>

          <section className="lg:col-span-3 space-y-3 [&_input]:scroll-mb-56 [&_select]:scroll-mb-56 [&_button]:scroll-mb-56" aria-label={ar ? 'حفظ الحقل' : 'Save the field'}>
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
                  <p className="mt-1 text-[11px] font-bold text-[#576855]">
                    <span dir="ltr" className="bf-num [unicode-bidi:isolate]">{polygon.length}</span>{' '}
                    {ar ? 'نقاط · من مضلعك' : 'points · your polygon'}
                  </p>
                  {largeArea && (
                    <p className="mt-2 text-xs font-black text-[#A8382B]" role="alert">
                      {ar
                        ? 'دي مساحة كبيرة — متأكد إن الزوايا على حدود أرضك؟ قرّب أكتر لو شاكك.'
                        : 'That is a large area — sure the corners sit on your boundary? Zoom in if unsure.'}
                    </p>
                  )}
                  <p className="mt-2 text-xs font-extrabold text-[#384536]">
                    {ar ? 'الخطوة الجاية: سمّي الحقل واضغط احفظ.' : 'Next: name the field and tap Save.'}
                  </p>
                </>
              ) : draftPoints.length >= 3 ? (
                <p className="text-sm font-extrabold text-[#384536]">
                  {ar
                    ? 'اضغط «تثبيت» في شريط الخريطة عشان تقفل الحدود، وبعدين احفظ هنا.'
                    : 'Tap “Confirm” in the map bar to close the boundary, then save here.'}
                </p>
              ) : (
                <p className="flex items-center justify-center gap-2 text-sm font-extrabold text-[#576855]">
                  <MapIcon className="w-5 h-5" size={20} />
                  {ar ? (
                    <>
                      انقر زوايا أرضك بالترتيب —{' '}
                      <span dir="ltr" className="bf-num [unicode-bidi:isolate]">3</span> على الأقل
                    </>
                  ) : (
                    <>
                      Tap your corners in order —{' '}
                      <span dir="ltr" className="bf-num [unicode-bidi:isolate]">3</span> minimum
                    </>
                  )}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="field-name" className="mb-1 block text-xs font-bold text-[#576855]">
                {ar ? 'اسم الحقل (اختياري)' : 'Field name (optional)'}
              </label>
              <input
                id="field-name"
                className="bf-input min-h-[52px] text-base"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={ar ? 'هنسميه «حقلّي» لو سيبته فاضي' : 'Defaults to “My field”'}
                autoComplete="off"
                maxLength={60}
              />
            </div>

            {/* Optional but decisive: without a crop there is no
                irrigation decision, and the page says so before saving
                instead of the dashboard saying «غير متاح» after. */}
            <div>
              <label htmlFor="field-crop" className="mb-1 block text-xs font-bold text-[#576855]">
                {ar ? 'المحصول الحالي (اختياري)' : 'Current crop (optional)'}
              </label>
              <select
                id="field-crop"
                className="bf-input min-h-[52px] w-full text-base"
                value={cropId}
                onChange={(e) => setCropId(e.target.value)}
              >
                <option value="">{ar ? 'اختر المحصول…' : 'Choose a crop…'}</option>
                {FIELD_CROPS.map((c) => (
                  <option key={c.id} value={c.id}>{ar ? c.ar : c.en}</option>
                ))}
              </select>
              <p className="mt-1 text-[11px] font-semibold text-[#576855]">
                {ar
                  ? 'من غير محصول مفيش قرار ري — هنعرض «غير متاح» بدل ما نخترع رقم.'
                  : 'Without a crop there is no irrigation decision — we show “unavailable”, never an invented number.'}
              </p>
            </div>

            <div>
              <label htmlFor="field-planting-date" className="mb-1 block text-xs font-bold text-[#576855]">
                {ar ? 'تاريخ الزراعة (اختياري)' : 'Planting date (optional)'}
              </label>
              <input
                id="field-planting-date"
                type="date"
                lang={ar ? 'ar-EG' : 'en-GB'}
                className="bf-input min-h-[52px] w-full text-base"
                value={plantingDate}
                max={new Date().toISOString().slice(0, 10)}
                onChange={(e) => setPlantingDate(e.target.value)}
              />
              {plantingDate && fmtDisplayDate(plantingDate, lang) && (
                <p className="mt-1 text-[11px] font-semibold text-[#576855]">
                  <bdi>{fmtDisplayDate(plantingDate, lang)}</bdi>
                </p>
              )}
            </div>

            <button
              type="button"
              className="bf-btn bf-btn-primary bf-btn-block min-h-[56px] text-base hidden md:flex"
              disabled={!canSave || saving}
              aria-busy={saving}
              onClick={save}
            >
              <CheckIcon className="w-5 h-5" size={20} />
              {saving ? (ar ? 'بيحفظ…' : 'Saving…') : ar ? 'احفظ وافتح حقلّي' : 'Save and open my field'}
            </button>

            {saveError && <ErrorState title={saveError} />}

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
                onClick={() => (hasUnsavedWork ? setConfirmLeave(true) : router.push('/fields'))}
              >
                {ar ? 'حقولي' : 'My fields'}
              </button>
            )}
            {hasUnsavedWork && (
              <p className="text-center text-[11px] font-semibold text-[#576855]">
                {ar ? 'مسودتك بتتحفظ على الجهاز تلقائيًا — ارجع كمّل أي وقت.' : 'Your draft auto-saves on this device — come back anytime.'}
              </p>
            )}
          </section>
        </div>
      </main>

      {/* Pinned mobile save bar — appears once 3+ corners exist, so it
          never covers the map's bottom controls while drawing (r13). */}
      {saveBarVisible && (
      <div className="fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-40 flex items-center gap-3 rounded-[20px] border border-[rgba(56,69,54,0.15)] bg-[#FAF7F2]/95 p-3 shadow-[0_10px_30px_rgba(56,69,54,0.18)] backdrop-blur md:hidden">
        <p className="min-w-0 flex-1 text-sm font-black text-[#243023]" role="status">
          {area && polygon ? (
            <>
              <span dir="ltr" className="bf-num text-xl text-[#2F6E3E] [unicode-bidi:isolate]">{formatAreaValue(area, areaUnit)}</span>{' '}
              {areaUnitLabel(areaUnit, ar)}
            </>
          ) : (
            <span className="flex items-center gap-1.5 text-[#576855]">
              <MapIcon className="w-5 h-5" size={20} />
              {draftPoints.length >= 3
                ? ar ? 'اضغط «تثبيت» فوق' : 'Tap “Confirm” above'
                : ar ? 'ارسم الحدود' : 'Draw first'}
            </span>
          )}
          <span className="block truncate text-[11px] font-bold text-[#576855]">
            {name.trim() || (ar ? 'حقلّي' : 'My field')}
          </span>
        </p>
        <button
          type="button"
          className="bf-btn bf-btn-primary shrink-0 min-h-[52px] px-6 text-base"
          disabled={!canSave || saving}
          aria-busy={saving}
          onClick={save}
        >
          <CheckIcon className="w-5 h-5" size={20} />
          {saving ? (ar ? 'بيحفظ…' : 'Saving…') : ar ? 'احفظ' : 'Save'}
        </button>
      </div>
      )}
      <MobileNav active="fields" lang={lang} />
    </div>
  );
}
