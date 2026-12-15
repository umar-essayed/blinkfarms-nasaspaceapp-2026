'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Language } from '@/lib/types';
import {
  DEMO_FIELDS,
  DEMO_FIELD_PROVENANCE,
  calculatePolygonAreaFeddan,
  validateAreaFeddan,
  validateCoordinates,
  type FieldPreset,
} from '@/lib/fieldPresets';

export interface CustomFieldSetup {
  lat: number;
  lon: number;
  name: string;
  /** Area the user declares. It is not a boundary and not a measurement. */
  declaredAreaFeddan: number;
  currentCropId: string;
  /** GPS/click supplies a point only; boundary stays undrawn until the map step. */
  boundary: null;
}

interface FarmSetupGatewayProps {
  lang: Language;
  onSelectPreset: (preset: FieldPreset) => void;
  onSelectCustom: (
    lat: number,
    lon: number,
    name: string,
    areaFeddan: number,
    currentCropId?: string,
  ) => void;
  /**
   * Optional dismiss. The dashboard currently does not pass one, so the
   * gateway falls back to leaving for /fields — it must never be a modal
   * with no way out (round 5). Pass onClose to dismiss in place instead.
   */
  onClose?: () => void;
}

const CROP_OPTIONS = [
  { id: '', ar: 'اختر المحصول الحالي أو السابق', en: 'Select current or previous crop' },
  { id: 'wheat', ar: 'قمح', en: 'Wheat' },
  { id: 'maize', ar: 'ذرة شامية', en: 'Maize' },
  { id: 'berseem', ar: 'برسيم', en: 'Berseem clover' },
  { id: 'rice', ar: 'أرز', en: 'Rice' },
  { id: 'cotton', ar: 'قطن', en: 'Cotton' },
  { id: 'vegetables', ar: 'خضروات', en: 'Vegetables' },
  { id: 'fallow', ar: 'بور / راحة', en: 'Fallow / rest' },
  { id: 'other', ar: 'محصول آخر', en: 'Other crop' },
  { id: 'unknown', ar: 'لا أعرف بعد', en: 'Not sure yet' },
];

export default function FarmSetupGateway({ lang, onSelectPreset, onSelectCustom, onClose }: FarmSetupGatewayProps) {
  const router = useRouter();
  const close = onClose ?? (() => router.push('/fields'));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose]);
  const ar = lang === 'ar';
  // The user's own field is the primary path; samples are for trying the UI.
  const [tab, setTab] = useState<'custom' | 'presets'>('custom');
  const [customName, setCustomName] = useState('');
  const [customLat, setCustomLat] = useState('');
  const [customLon, setCustomLon] = useState('');
  const [customArea, setCustomArea] = useState('');
  const [currentCropId, setCurrentCropId] = useState('');
  const [isGpsLocating, setIsGpsLocating] = useState(false);
  const [gpsNote, setGpsNote] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const handleGps = () => {
    if (!navigator.geolocation) {
      setFormError(ar ? 'المتصفح لا يدعم تحديد الموقع. أدخل الإحداثيات يدويًا.' : 'Geolocation is not supported. Enter coordinates manually.');
      return;
    }
    setIsGpsLocating(true);
    setFormError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsGpsLocating(false);
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lon = Number(pos.coords.longitude.toFixed(6));
        if (!validateCoordinates(lat, lon).valid) {
          setFormError(ar ? 'رجع الـ GPS بإحداثيات غير صالحة.' : 'GPS returned invalid coordinates.');
          return;
        }
        setCustomLat(String(lat));
        setCustomLon(String(lon));
        const accuracy = Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null;
        setGpsNote(
          ar
            ? `تم ملء نقطة الموقع فقط${accuracy ? ` (دقة تقريبية ±${accuracy} م)` : ''}. لم يتم إنشاء حدود أو مساحة — ارسم الحدود على الخريطة بعد الحفظ.`
            : `Point filled only${accuracy ? ` (approx. ±${accuracy} m)` : ''}. No boundary or area was created — draw the boundary on the map after saving.`,
        );
      },
      (geoError) => {
        setIsGpsLocating(false);
        setFormError(
          ar
            ? `فشل تحديد الموقع: ${geoError.message || 'تم رفض الإذن أو انتهت المهلة'}. أدخل الإحداثيات يدويًا.`
            : `Location failed: ${geoError.message || 'permission denied or timed out'}. Enter coordinates manually.`,
        );
      },
      { timeout: 10_000, maximumAge: 60_000 },
    );
  };

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const name = customName.trim();
    if (!name) {
      setFormError(ar ? 'اكتب اسمًا للحقل عشان تقدر تميّزه بعدين.' : 'Give the field a name so you can recognise it later.');
      return;
    }
    // No silent fallback to a default city: bad input is an error, full stop.
    const coords = validateCoordinates(
      customLat.trim() === '' ? NaN : Number(customLat),
      customLon.trim() === '' ? NaN : Number(customLon),
    );
    if (!coords.valid) {
      setFormError(
        ar
          ? 'إحداثيات غير صالحة: خط العرض رقم بين -90 و90، وخط الطول رقم بين -180 و180.'
          : 'Invalid coordinates: latitude must be -90..90 and longitude -180..180.',
      );
      return;
    }
    const area = validateAreaFeddan(customArea.trim() === '' ? NaN : Number(customArea));
    if (!area.valid) {
      setFormError(
        ar
          ? 'مساحة غير صالحة: اكتب مساحة الحقل المعلنة بالفدان (أكبر من صفر). دي مساحة بتعلنها بنفسك، وهنقارنها بمساحة المضلع لما ترسم الحدود.'
          : 'Invalid area: enter your declared field area in feddan (greater than zero). It will be compared with the polygon area once you draw the boundary.',
      );
      return;
    }
    if (!currentCropId) {
      setFormError(ar ? 'اختر المحصول الحالي أو السابق (أو «لا أعرف بعد»).' : 'Select the current or previous crop (or “Not sure yet”).');
      return;
    }
    setFormError(null);
    onSelectCustom(coords.lat, coords.lon, name, area.areaFeddan, currentCropId);
  };

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="fixed inset-0 z-[3200] flex items-end justify-center bg-[#1B241A]/50 p-0 sm:items-center sm:p-6">
      <div className="flex max-h-[94dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl border border-[#384536]/15 bg-[#FAF7F2] text-[#243023] shadow-[0_16px_50px_rgba(56,69,54,0.12)] sm:rounded-3xl">
        <div className="relative shrink-0 space-y-2 border-b border-[#384536]/10 px-5 pb-4 pt-5 text-center sm:px-8">
          <button
            type="button"
            onClick={close}
            aria-label={ar ? 'إغلاق إعداد الحقل' : 'Close field setup'}
            className="absolute end-3 top-3 flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[#EDE6D9] text-sm font-bold text-[#384536] transition active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#384536]"
          >
            ✕
          </button>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="mx-auto h-11 w-11 object-contain" />
          <h2 className="text-lg font-bold tracking-tight sm:text-2xl">
            {ar ? 'إعداد حقلك' : 'Set up your field'}
          </h2>
          <p className="mx-auto max-w-md text-xs leading-relaxed text-[#576855] sm:text-sm">
            {ar
              ? 'ابدأ بنقطة موقع ومساحة تعلنها بنفسك، وبعدها ارسم حدود الأرض على الخريطة. أو جرّب عينة توضيحية الأول.'
              : 'Start with a location point and an area you declare, then draw the boundary on the map. Or try an illustrative sample first.'}
          </p>
          <div className="flex items-center justify-center pt-1">
            <div className="flex items-center rounded-2xl border border-[#384536]/10 bg-[#EDE6D9] p-1 text-xs font-bold">
              <button
                type="button"
                onClick={() => setTab('custom')}
                aria-pressed={tab === 'custom'}
                className={`min-h-11 rounded-xl px-4 transition ${tab === 'custom' ? 'bg-[#384536] text-[#FAF7F2] shadow-sm' : 'text-[#576855]'}`}
              >
                {ar ? 'حقلي' : 'My field'}
              </button>
              <button
                type="button"
                onClick={() => setTab('presets')}
                aria-pressed={tab === 'presets'}
                className={`min-h-11 rounded-xl px-4 transition ${tab === 'presets' ? 'bg-[#384536] text-[#FAF7F2] shadow-sm' : 'text-[#576855]'}`}
              >
                {ar ? 'عينات توضيحية' : 'Illustrative samples'}{' '}
                <span dir="ltr" className="bf-num">({DEMO_FIELDS.length})</span>
              </button>
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 sm:px-8">
          {tab === 'presets' ? (
            <div className="space-y-3">
              <p className="rounded-2xl bg-amber-50 px-3 py-2 text-xs font-bold leading-relaxed text-amber-900">
                {ar
                  ? `${DEMO_FIELD_PROVENANCE.labelAr}. المضلعات مرسومة يدويًا للتجربة قرب المناطق المذكورة، و${DEMO_FIELD_PROVENANCE.memoryLabelAr}. المساحة المعروضة محسوبة من مضلع العينة نفسه.`
                  : `${DEMO_FIELD_PROVENANCE.labelEn}. Polygons are hand-drawn examples near the named regions, and sample memory is assumed, not measured. Shown area is computed from the sample polygon itself.`}
              </p>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {DEMO_FIELDS.map((preset) => {
                  const feddan = calculatePolygonAreaFeddan(preset.polygonBoundary);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onSelectPreset(preset)}
                      className="flex min-h-11 items-center justify-between gap-2 rounded-2xl border border-[#384536]/10 bg-[#FAF7F2] p-3.5 text-start shadow-xs transition hover:border-[#384536] active:scale-[0.98]"
                    >
                      <span className="min-w-0">
                        <span className="block text-xs font-bold sm:text-sm">{ar ? preset.nameAr : preset.nameEn}</span>
                        <span className="mt-0.5 block text-[11px] text-[#7E907C]">{ar ? preset.locationAr : preset.locationEn}</span>
                        <span className="mt-1 block text-[11px] font-bold text-[#2F6E3E]">
                          {ar ? preset.cropNameAr : preset.cropNameEn}
                        </span>
                        <span className="mt-1 block text-[11px] font-semibold text-[#576855]">
                          {ar ? 'مساحة مضلع العينة: ' : 'Sample polygon area: '}
                          <span dir="ltr" className="bf-num">{feddan.toFixed(2)}</span>
                          {ar ? ' فدان (' : ' feddan ('}
                          <span dir="ltr" className="bf-num">{preset.areaHa.toFixed(2)}</span>
                          {ar ? ' هكتار)' : ' ha)'}
                        </span>
                      </span>
                      <span aria-hidden className="shrink-0 text-xs font-bold text-[#384536]"></span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <form onSubmit={handleCustomSubmit} className="space-y-4" noValidate>
              <button
                type="button"
                onClick={handleGps}
                disabled={isGpsLocating}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl border border-[#384536]/15 bg-[#EDE6D9] px-4 py-3 text-sm font-bold text-[#384536] shadow-xs transition active:scale-[0.98] disabled:opacity-60"
              >
                <span aria-hidden></span>
                {isGpsLocating
                  ? ar
                    ? 'جارٍ تحديد نقطة موقعك…'
                    : 'Locating your point…'
                  : ar
                    ? 'استخدم موقعي الحالي (نقطة فقط)'
                    : 'Use my current location (point only)'}
              </button>
              {gpsNote && (
                <p role="status" className="rounded-2xl bg-emerald-50 px-3 py-2 text-xs font-bold leading-relaxed text-emerald-900">
                  {gpsNote}
                </p>
              )}

              <div className="space-y-1.5">
                <label htmlFor="farm-name" className="block text-xs font-bold text-[#576855]">
                  {ar ? 'اسم الحقل *' : 'Field name *'}
                </label>
                <input
                  id="farm-name"
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder={ar ? 'مثال: أرض الترعة الشمالية' : 'e.g. North canal field'}
                  autoComplete="off"
                  className="min-h-11 w-full rounded-2xl border border-[#384536]/15 bg-[#FAF7F2] px-4 py-2.5 text-base text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="farm-lat" className="block text-xs font-bold text-[#576855]">
                    {ar ? 'خط العرض (Lat) *' : 'Latitude *'}
                  </label>
                  <input
                    id="farm-lat"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="-90"
                    max="90"
                    value={customLat}
                    onChange={(e) => setCustomLat(e.target.value)}
                    placeholder="30.850000"
                    className="min-h-11 w-full rounded-xl border border-[#384536]/15 bg-[#FAF7F2] px-3 py-2 font-mono text-base text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]"
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="farm-lon" className="block text-xs font-bold text-[#576855]">
                    {ar ? 'خط الطول (Lon) *' : 'Longitude *'}
                  </label>
                  <input
                    id="farm-lon"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="-180"
                    max="180"
                    value={customLon}
                    onChange={(e) => setCustomLon(e.target.value)}
                    placeholder="31.050000"
                    className="min-h-11 w-full rounded-xl border border-[#384536]/15 bg-[#FAF7F2] px-3 py-2 font-mono text-base text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="farm-area" className="block text-xs font-bold text-[#576855]">
                    {ar ? 'المساحة المعلنة (فدان) *' : 'Declared area (feddan) *'}
                  </label>
                  <input
                    id="farm-area"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="0.01"
                    value={customArea}
                    onChange={(e) => setCustomArea(e.target.value)}
                    placeholder={ar ? 'مثال: 12.5' : 'e.g. 12.5'}
                    className="min-h-11 w-full rounded-xl border border-[#384536]/15 bg-[#FAF7F2] px-3 py-2 font-mono text-base text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]"
                  />
                  <p className="text-[11px] leading-relaxed text-[#7E907C]">
                    {ar
                      ? 'مساحة بتعلنها بنفسك، مش قياس. بعد رسم الحدود هنقارنها بمساحة المضلع.'
                      : 'Your declared area, not a measurement. It will be compared with the drawn polygon area.'}
                  </p>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="farm-crop" className="block text-xs font-bold text-[#576855]">
                    {ar ? 'المحصول الحالي أو السابق *' : 'Current or previous crop *'}
                  </label>
                  <select
                    id="farm-crop"
                    value={currentCropId}
                    onChange={(e) => setCurrentCropId(e.target.value)}
                    className="min-h-11 w-full rounded-xl border border-[#384536]/15 bg-[#FAF7F2] px-3 py-2 text-base text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]"
                  >
                    {CROP_OPTIONS.map((crop) => (
                      <option key={crop.id || 'empty'} value={crop.id}>
                        {ar ? crop.ar : crop.en}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {formError && (
                <p role="alert" className="rounded-2xl bg-red-50 px-3 py-2 text-xs font-bold leading-relaxed text-red-800">
                  {formError}
                </p>
              )}

              <button
                type="submit"
                className="min-h-[52px] w-full rounded-2xl bg-[#384536] px-4 py-3 text-sm font-bold text-[#FAF7F2] shadow-md transition hover:bg-[#2F3C2E] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#384536] focus-visible:ring-offset-2"
              >
                {ar ? 'حفظ النقطة والمتابعة لرسم الحدود ' : 'Save point and continue to draw the boundary '}
              </button>
              <p className="text-center text-[11px] leading-relaxed text-[#7E907C]">
                {ar
                  ? 'الخطوة الجاية على الخريطة: ارسم حدود أرضك بنفسك (3 نقاط على الأقل). من غير رسم، مفيش حدود.'
                  : 'Next step on the map: draw your own boundary (at least 3 points). Without drawing, there is no boundary.'}
              </p>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
