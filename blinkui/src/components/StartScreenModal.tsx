'use client';

import React, { useState } from 'react';
import type { Language } from '@/lib/types';
import { XIcon } from './Icons';
import {
  DEMO_FIELDS,
  DEMO_FIELD_PROVENANCE,
  calculatePolygonAreaFeddan,
  validateAreaFeddan,
  validateCoordinates,
  type FieldPreset,
} from '@/lib/fieldPresets';

interface StartScreenModalProps {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  onSelectPreset: (preset: FieldPreset) => void;
  /** GPS supplies a point only; the parent must not invent a boundary. */
  onLocateMe: () => void;
  onCustomCoords: (
    lat: number,
    lon: number,
    name?: string,
    declaredAreaFeddan?: number,
    currentCropId?: string,
  ) => void;
  currentFieldId: string;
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

export default function StartScreenModal({
  isOpen,
  onClose,
  lang,
  onSelectPreset,
  onLocateMe,
  onCustomCoords,
  currentFieldId,
}: StartScreenModalProps) {
  const ar = lang === 'ar';
  const [activeTab, setActiveTab] = useState<'custom' | 'presets'>('custom');
  const [customLat, setCustomLat] = useState('');
  const [customLon, setCustomLon] = useState('');
  const [customName, setCustomName] = useState('');
  const [customArea, setCustomArea] = useState('');
  const [currentCropId, setCurrentCropId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const coords = validateCoordinates(
      customLat.trim() === '' ? NaN : Number(customLat),
      customLon.trim() === '' ? NaN : Number(customLon),
    );
    if (!coords.valid) {
      setFormError(
        ar
          ? 'إحداثيات غير صالحة: خط العرض بين -90 و90، وخط الطول بين -180 و180.'
          : 'Invalid coordinates: latitude must be -90..90 and longitude -180..180.',
      );
      return;
    }
    const area = validateAreaFeddan(customArea.trim() === '' ? NaN : Number(customArea));
    if (!area.valid) {
      setFormError(
        ar
          ? 'اكتب المساحة المعلنة بالفدان (أكبر من صفر). دي مساحة بتعلنها، مش قياس ولا حدود.'
          : 'Enter your declared area in feddan (greater than zero). It is neither a measurement nor a boundary.',
      );
      return;
    }
    if (!currentCropId) {
      setFormError(ar ? 'اختر المحصول الحالي أو السابق (أو «لا أعرف بعد»).' : 'Select the current or previous crop (or “Not sure yet”).');
      return;
    }
    setFormError(null);
    onCustomCoords(coords.lat, coords.lon, customName.trim() || undefined, area.areaFeddan, currentCropId);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[2000] flex items-center justify-center p-4 sm:p-6 bg-black/60 backdrop-blur-md animate-fadeIn">
      <div className="relative w-full max-w-2xl bg-white rounded-3xl shadow-2xl border border-[#384536]/15 overflow-hidden flex flex-col max-h-[90dvh] text-[#243023]">
        <div className="p-6 sm:p-8 bg-[#FAF7F2] border-b border-[#384536]/10">
          <div className="mb-3 flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-2 rounded-full bg-[#EDE6D9] px-3 py-1 text-xs font-bold text-[#384536]">
              <span className="h-2 w-2 rounded-full bg-[#2F6E3E]" />
              {ar ? 'نموذج أولي — تحقق من أي رقم قبل الاعتماد عليه' : 'Prototype — verify every number before relying on it'}
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label={ar ? 'إغلاق' : 'Close'}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[#EDE6D9] text-[#576855] transition active:scale-95"
            >
              <XIcon className="w-4 h-4" />
            </button>
          </div>
          <h2 className="text-2xl font-bold tracking-tight text-[#243023] sm:text-3xl">
            {ar ? 'مرحبًا بك في BlinkFarms' : 'Welcome to BlinkFarms'}
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-[#576855] sm:text-base">
            {ar
              ? 'حدّد نقطة حقلك ومساحته المعلنة ومحصوله، وبعدها ارسم حدوده بنفسك على الخريطة. الخريطة صور Esri وتاريخها غير معروف، والعينات الجاهزة للتجربة فقط وليست حدودًا رسمية.'
              : 'Set your field point, declared area, and crop, then draw its boundary yourself on the map. The basemap is Esri imagery of unknown date, and ready-made samples are for trying the interface — not official boundaries.'}
          </p>
          <button
            type="button"
            onClick={() => {
              onLocateMe();
              onClose();
            }}
            className="mt-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl bg-[#384536] px-4 py-3 text-sm font-bold text-white shadow-md transition hover:bg-[#253024] active:scale-[0.98]"
          >
            <span aria-hidden></span>
            {ar ? 'استخدم موقعي الحالي (نقطة فقط، من غير حدود)' : 'Use my current location (point only, no boundary)'}
          </button>
        </div>

        <div className="flex border-b border-[#384536]/10 bg-[#FAF7F2] px-4 pt-1 sm:px-6">
          {(
            [
              ['custom', ar ? 'حقلي' : 'My field'],
              ['presets', ar ? 'عينات توضيحية' : 'Illustrative samples'],
            ] as const
          ).map(([tab, label]) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveTab(tab)}
              aria-pressed={activeTab === tab}
              className={`min-h-11 border-b-2 px-4 text-sm font-bold transition ${
                activeTab === tab ? 'border-[#384536] text-[#253024]' : 'border-transparent text-[#7E907C]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 sm:px-8">
          {activeTab === 'presets' ? (
            <div className="space-y-3">
              <p className="rounded-2xl bg-amber-50 px-3 py-2 text-xs font-bold leading-relaxed text-amber-900">
                {ar
                  ? `${DEMO_FIELD_PROVENANCE.labelAr}، و${DEMO_FIELD_PROVENANCE.memoryLabelAr}.`
                  : `${DEMO_FIELD_PROVENANCE.labelEn}; sample memory is assumed, not measured.`}
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {DEMO_FIELDS.map((preset) => {
                  const isSelected = preset.id === currentFieldId;
                  const feddan = calculatePolygonAreaFeddan(preset.polygonBoundary);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        onSelectPreset(preset);
                        onClose();
                      }}
                      className={`min-h-11 rounded-2xl border p-4 text-start transition active:scale-[0.98] ${
                        isSelected ? 'border-[#384536] bg-[#FAF7F2] shadow-sm' : 'border-[#384536]/15 hover:bg-[#FAF7F2]'
                      }`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[#253024]">{ar ? preset.locationAr : preset.locationEn}</span>
                        {isSelected && <span className="h-2 w-2 shrink-0 rounded-full bg-[#384536]" />}
                      </span>
                      <span className="mt-1 block text-sm font-bold text-[#243023]">{ar ? preset.nameAr : preset.nameEn}</span>
                      <span className="mt-1 block text-xs text-[#7E907C]">{ar ? preset.cropNameAr : preset.cropNameEn}</span>
                      <span className="mt-2 block text-[11px] font-semibold text-[#576855]">
                        {ar
                          ? `مساحة مضلع العينة ${feddan.toFixed(2)} فدان · ${preset.coordinates[0].toFixed(4)}, ${preset.coordinates[1].toFixed(4)}`
                          : `Sample polygon ${feddan.toFixed(2)} feddan · ${preset.coordinates[0].toFixed(4)}, ${preset.coordinates[1].toFixed(4)}`}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <form onSubmit={handleCustomSubmit} className="mx-auto max-w-md space-y-4 py-1" noValidate>
              <div>
                <label htmlFor="start-name" className="mb-1 block text-xs font-bold text-[#384536]">
                  {ar ? 'اسم الحقل' : 'Field name'}
                </label>
                <input
                  id="start-name"
                  type="text"
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  placeholder={ar ? 'مثال: أرض الترعة الشمالية' : 'e.g. North canal field'}
                  className="min-h-11 w-full rounded-xl border border-[#EDE6D9] bg-white px-3.5 py-2.5 text-base text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="start-lat" className="mb-1 block text-xs font-bold text-[#384536]">
                    {ar ? 'خط العرض *' : 'Latitude *'}
                  </label>
                  <input
                    id="start-lat"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="-90"
                    max="90"
                    value={customLat}
                    onChange={(e) => setCustomLat(e.target.value)}
                    placeholder="30.850000"
                    className="min-h-11 w-full rounded-xl border border-[#EDE6D9] bg-white px-3.5 py-2.5 font-mono text-base text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]"
                  />
                </div>
                <div>
                  <label htmlFor="start-lon" className="mb-1 block text-xs font-bold text-[#384536]">
                    {ar ? 'خط الطول *' : 'Longitude *'}
                  </label>
                  <input
                    id="start-lon"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="-180"
                    max="180"
                    value={customLon}
                    onChange={(e) => setCustomLon(e.target.value)}
                    placeholder="31.050000"
                    className="min-h-11 w-full rounded-xl border border-[#EDE6D9] bg-white px-3.5 py-2.5 font-mono text-base text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]"
                  />
                </div>
                <div>
                  <label htmlFor="start-area" className="mb-1 block text-xs font-bold text-[#384536]">
                    {ar ? 'المساحة المعلنة (فدان) *' : 'Declared area (feddan) *'}
                  </label>
                  <input
                    id="start-area"
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min="0.01"
                    value={customArea}
                    onChange={(e) => setCustomArea(e.target.value)}
                    placeholder={ar ? 'مثال: 12.5' : 'e.g. 12.5'}
                    className="min-h-11 w-full rounded-xl border border-[#EDE6D9] bg-white px-3.5 py-2.5 font-mono text-base text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]"
                  />
                </div>
                <div>
                  <label htmlFor="start-crop" className="mb-1 block text-xs font-bold text-[#384536]">
                    {ar ? 'المحصول الحالي أو السابق *' : 'Current or previous crop *'}
                  </label>
                  <select
                    id="start-crop"
                    value={currentCropId}
                    onChange={(e) => setCurrentCropId(e.target.value)}
                    className="min-h-11 w-full rounded-xl border border-[#EDE6D9] bg-white px-3.5 py-2.5 text-base text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]"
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
                className="min-h-11 w-full rounded-2xl bg-[#243023] px-4 py-3 text-sm font-bold text-white shadow-md transition active:scale-[0.98]"
              >
                {ar ? 'حفظ النقطة والمتابعة لرسم الحدود' : 'Save point and continue to draw the boundary'}
              </button>
            </form>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[#384536]/10 bg-[#FAF7F2] px-5 py-3 sm:px-8">
          <span className="text-xs leading-relaxed text-[#7E907C]">
            {ar
              ? 'النقر على الخريطة يحرّك النقطة فقط. الحدود لازم ترسمها بنفسك.'
              : 'Clicking the map moves the point only. You draw the boundary yourself.'}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-xl bg-[#EDE6D9] px-5 text-xs font-bold text-[#243023] transition active:scale-95"
          >
            {ar ? 'إغلاق' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
}
