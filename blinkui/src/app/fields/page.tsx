'use client';

// Fields: the user's account fields (server-saved, switchable), the field
// currently loaded on this device, plus clearly-labelled illustrative
// samples. Empty / corrupt states are explicit; samples never masquerade
// as official boundaries or measurements.

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { DEMO_FIELDS, calculatePolygonAreaFeddan, type LatLon } from '@/lib/fieldPresets';
import {
  FIELD_CROPS,
  clearCustomField,
  parseAccountRotationWizard,
  parseFieldCrop,
  parsePlantingDate,
  readCustomField,
  readSelectedPresetId,
  rotationWizardFieldKey,
  rotationWizardStorageKey,
  saveCustomField,
  saveCustomFieldCrop,
  selectSampleField,
  type CustomFieldResult,
} from '@/lib/flow';
import { accountApi, type AccountField } from '@/lib/accountClient';
import { areaUnitLabel, formatAreaValue, readAreaUnit, type AreaUnit } from '@/lib/units';
import { AppHeader, MobileNav, PageLoading, useAppGate } from '@/components/AppNav';
import { CheckIcon, LayersIcon, LeafIcon } from '@/components/Icons';

// Sample labels in the data repeat «عينة / مفترض» in every field; the
// section header + badge already say that once, so rows show only the
// actual place / crop / soil.
const shortSample = (value: string) =>
  value
    .replace(/^عينة توضيحية\s*/, '')
    .replace(/^محصول عينة مفترض:\s*/, '')
    .replace(/^تربة عينة مفترضة:\s*/, '')
    .replace(/^Illustrative sample\s*/i, '')
    .replace(/^Assumed sample (?:crop|soil):\s*/i, '')
    .replace(/^near\s/, 'Near ');

export default function FieldsPage() {
  const router = useRouter();
  const { ready, lang, toggleLang } = useAppGate('/fields');
  const ar = lang === 'ar';
  const [custom, setCustom] = useState<CustomFieldResult>({ kind: 'none' });
  const [selected, setSelected] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [accountFields, setAccountFields] = useState<AccountField[] | null>(null);
  const [cropDraft, setCropDraft] = useState('');
  const [dateDraft, setDateDraft] = useState('');
  const [cropSaved, setCropSaved] = useState(false);
  // Area display unit chosen in /profile (device preference, feddan default).
  const [areaUnit, setAreaUnit] = useState<AreaUnit>('feddan');

  useEffect(() => {
    if (!ready) return;
    setAreaUnit(readAreaUnit());
    const stored = readCustomField();
    setCustom(stored);
    if (stored.kind === 'ok') {
      setCropDraft(stored.field.cropId ?? '');
      setDateDraft(stored.field.plantingDate ?? '');
    }
    setSelected(readSelectedPresetId());
    accountApi
      .listFields()
      .then(({ status, data }) => {
        if (status === 200 && Array.isArray(data.fields)) setAccountFields(data.fields);
      })
      .catch(() => undefined);
  }, [ready]);

  if (!ready) return <PageLoading lang={lang} />;

  // Numeric date only, rendered inside a dir=ltr span — a locale month
  // name inside RTL text is what scrambled dates in r3.
  const fmtDate = (iso: string | null) => {
    if (!iso) return null;
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? null
      : d.toLocaleDateString('en-GB', {
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        });
  };

  const openSample = (id: string) => {
    selectSampleField(id);
    router.push('/dashboard');
  };
  const openCustom = () => {
    selectSampleField('custom');
    router.push('/dashboard');
  };
  // Load an account field onto this device (dashboard/chat read the device
  // copy) and open it. Switching fields never deletes the others.
  const openAccountField = (field: AccountField) => {
    const polygon = Array.isArray(field.polygon) ? (field.polygon as LatLon[]) : null;
    // Rotation wizard answers saved on the account record come back with
    // the field, keyed to this field's identity on the device.
    const rotationWizard = parseAccountRotationWizard(field.wizard);
    if (rotationWizard) {
      const fieldKey = rotationWizardFieldKey({
        // Opening loads it as the drawn (custom) field on this device.
        presetId: polygon ? null : field.presetId,
        name: field.name, polygon: field.polygon,
      });
      localStorage.setItem(rotationWizardStorageKey(fieldKey), JSON.stringify({
        answers: rotationWizard,
        priorities: field.priorities ?? null,
        overrides: null,
      }));
    }
    if (polygon && polygon.length >= 3) {
      const { cropId, plantingDate } = parseFieldCrop(field.wizard);
      saveCustomField({
        name: field.name,
        polygon,
        areaFeddan: field.areaFeddan ?? calculatePolygonAreaFeddan(polygon),
        cropId,
        plantingDate,
      });
    } else {
      selectSampleField('custom');
    }
    router.push('/dashboard');
  };
  const isCurrentAccountField = (field: AccountField) =>
    selected === 'custom' &&
    custom.kind === 'ok' &&
    custom.field.name === field.name &&
    Array.isArray(field.polygon) &&
    JSON.stringify(custom.field.polygon) === JSON.stringify(field.polygon);

  // Crop + planting date for the drawn field: device copy always, account
  // copy when this field is one of the account fields (wizard blob merge).
  const saveCrop = async () => {
    const cropId = cropDraft || null;
    const plantingDate = parsePlantingDate(dateDraft);
    saveCustomFieldCrop(cropId, plantingDate);
    setCustom(readCustomField());
    const match = accountFields?.find((f) => isCurrentAccountField(f) ||
      (custom.kind === 'ok' && f.name === custom.field.name &&
        Array.isArray(f.polygon) &&
        JSON.stringify(f.polygon) === JSON.stringify(custom.field.polygon)));
    if (match) {
      const wizard = {
        ...(match.wizard && typeof match.wizard === 'object' ? match.wizard : {}),
        currentCropId: cropId,
        plantingDate,
      };
      const { status, data } = await accountApi.updateField(match.id, { wizard });
      if (status === 200 && data.field) {
        setAccountFields((prev) =>
          prev?.map((f) => (f.id === match.id ? data.field! : f)) ?? prev);
      }
    }
    setCropSaved(true);
  };

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] pb-24 sm:pb-12 w-full max-w-full overflow-x-hidden font-sans select-none">
      <AppHeader active="fields" lang={lang} onToggleLang={toggleLang} />
      <main className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 lg:pt-8 pb-16 w-full min-w-0">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-black tracking-tight">{ar ? 'حقولي' : 'My fields'}</h1>
            <p className="mt-1 text-xs font-bold text-[#576855]">
              {accountFields && accountFields.length > 0
                ? ar
                  ? 'محفوظة في حسابك.'
                  : 'Saved to your account.'
                : ar
                  ? 'على الجهاز ده بس.'
                  : 'On this device only.'}
            </p>
          </div>
          <Link href="/fields/new" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all shrink-0">
            {ar ? 'حقل جديد' : 'New field'}
          </Link>
        </div>

        <section aria-labelledby="mine" className="mt-6">
          <h2 id="mine" className="text-sm font-black">{ar ? 'حقلّي المرسوم' : 'My drawn field'}</h2>

          {custom.kind === 'none' && (
            <div className="mt-2 border-t border-[#384536]/10 pt-4">
              <p className="font-black text-lg">{ar ? 'لسه ما رسمتش' : 'Nothing drawn yet'}</p>
              <p className="mt-1 text-xs font-bold text-[#576855]">
                {ar ? 'الأرقام دلوقتي عن عينات، مش أرضك.' : 'Numbers are about samples, not your land.'}
              </p>
              <Link href="/fields/new" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all mt-4">
                {ar ? 'ابدأ الرسم' : 'Start drawing'}
              </Link>
            </div>
          )}

          {custom.kind === 'corrupt' && (
            <div className="mt-2 border-t border-[#384536]/10 pt-4" role="alert">
              <p className="font-black text-lg text-[#A8382B]">{ar ? 'بيانات الحقل تالفة' : 'Field data is corrupt'}</p>
              <p className="mt-1 text-xs font-bold text-[#576855]">
                {ar ? 'مش هيتعرض ولا يتبني عليه أرقام.' : 'It will not be shown or used.'}
              </p>
              <div className="mt-4 flex gap-2 flex-wrap">
                <button
                  type="button"
                  className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/15 text-[#A8382B] text-xs font-bold active:scale-95 transition-all"
                  onClick={() => {
                    clearCustomField();
                    setCustom({ kind: 'none' });
                    setSelected(readSelectedPresetId());
                  }}
                >
                  {ar ? 'امسحها' : 'Clear it'}
                </button>
                <Link href="/fields/new" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-white hover:bg-[#EDE6D9] text-[#243023] text-xs font-bold border border-[#384536]/10 shadow-xs active:scale-95 transition-all">{ar ? 'ارسم من جديد' : 'Draw again'}</Link>
              </div>
            </div>
          )}

          {custom.kind === 'ok' && (
            <article className="mt-2 border-t border-[#384536]/10 pt-4">
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-black text-xl min-w-0">
                  <bdi>{custom.field.name || (ar ? 'حقلّي' : 'My field')}</bdi>
                </h3>
                <p className="inline-flex items-baseline gap-1.5 shrink-0">
                  <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums text-3xl font-black text-[#2F6E3E]">
                    {formatAreaValue(calculatePolygonAreaFeddan(custom.field.polygon), areaUnit)}
                  </span>
                  <span className="text-sm font-bold text-[#576855]">{areaUnitLabel(areaUnit, ar)}</span>
                </p>
              </div>
              <p className="text-[11px] text-[#7E907C] font-medium mt-2 leading-relaxed">
                {selected === 'custom' ? (ar ? 'الحالي · ' : 'Current · ') : ''}
                <span dir="ltr" className="[unicode-bidi:isolate]">Esri</span>
                {' · '}
                <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{custom.field.polygon.length}</span>{' '}
                {ar ? 'نقطة' : 'points'}
                {fmtDate(custom.field.savedAt) ? (
                  <>
                    {' · '}
                    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{fmtDate(custom.field.savedAt)}</span>
                  </>
                ) : (
                  ar ? ' · تاريخ الحفظ غير مسجل' : ' · save date not recorded'
                )}
              </p>
              {/* One quiet row: crop + planting date drive irrigation/ETc. */}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <select
                  aria-label={ar ? 'المحصول الحالي' : 'Current crop'}
                  className="min-h-[44px] min-w-0 flex-1 rounded-2xl border border-[#384536]/10 bg-white px-3 text-sm font-bold text-[#243023] focus:outline-none sm:max-w-[260px]"
                  value={cropDraft}
                  onChange={(e) => { setCropDraft(e.target.value); setCropSaved(false); }}
                >
                  <option value="">{ar ? 'المحصول الحالي — مش مُدخل' : 'Current crop — not entered'}</option>
                  {FIELD_CROPS.map((c) => (
                    <option key={c.id} value={c.id}>{ar ? c.ar : c.en}</option>
                  ))}
                </select>
                <input
                  type="date"
                  aria-label={ar ? 'تاريخ الزراعة' : 'Planting date'}
                  title={ar ? 'تاريخ الزراعة' : 'Planting date'}
                  className="min-h-[44px] w-[150px] rounded-2xl border border-[#384536]/10 bg-white px-3 text-sm font-bold text-[#243023] focus:outline-none"
                  value={dateDraft}
                  max={new Date().toISOString().slice(0, 10)}
                  onChange={(e) => { setDateDraft(e.target.value); setCropSaved(false); }}
                />
                <button
                  type="button"
                  className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#EDE6D9] hover:bg-[#E4DBCB] text-[#243023] text-xs font-bold active:scale-95 transition-all"
                  onClick={saveCrop}
                >
                  {cropSaved ? (ar ? 'اتحفظ' : 'Saved') : ar ? 'احفظ المحصول' : 'Save crop'}
                </button>
              </div>
              <div className="mt-4 flex gap-2 flex-wrap">
                <button type="button" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all" onClick={openCustom}>
                  {ar ? 'افتح' : 'Open'}
                </button>
                <Link href="/map" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-white hover:bg-[#EDE6D9] text-[#243023] text-xs font-bold border border-[#384536]/10 shadow-xs active:scale-95 transition-all">{ar ? 'عدّل' : 'Edit'}</Link>
                {confirmDelete ? (
                  <>
                    <button
                      type="button"
                      className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/15 text-[#A8382B] text-xs font-bold active:scale-95 transition-all"
                      onClick={() => {
                        clearCustomField();
                        setCustom({ kind: 'none' });
                        setConfirmDelete(false);
                        setSelected(readSelectedPresetId());
                      }}
                    >
                      {ar ? 'أيوه، امسح' : 'Yes, delete'}
                    </button>
                    <button type="button" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-white hover:bg-[#EDE6D9] text-[#243023] text-xs font-bold border border-[#384536]/10 shadow-xs active:scale-95 transition-all" onClick={() => setConfirmDelete(false)}>
                      {ar ? 'إلغاء' : 'Cancel'}
                    </button>
                  </>
                ) : (
                  <button type="button" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/15 text-[#A8382B] text-xs font-bold active:scale-95 transition-all" onClick={() => setConfirmDelete(true)}>
                    {ar ? 'حذف' : 'Delete'}
                  </button>
                )}
              </div>
              {confirmDelete && (
                <p className="mt-2 text-xs font-bold text-[#A8382B]" role="alert">
                  {ar ? 'الحذف نهائي.' : 'Deletion is final.'}
                </p>
              )}
            </article>
          )}
        </section>

        {accountFields && accountFields.length > 0 && (
          <section aria-labelledby="account-fields" className="mt-8">
            <h2 id="account-fields" className="text-sm font-black">
              {ar ? 'حقول حسابك' : 'Your account fields'}
            </h2>
            <ul className="mt-2 divide-y divide-[#384536]/10">
              {accountFields.map((f) => {
                const polygon = Array.isArray(f.polygon) ? (f.polygon as LatLon[]) : null;
                const area =
                  polygon && polygon.length >= 3
                    ? calculatePolygonAreaFeddan(polygon)
                    : f.areaFeddan;
                const current = isCurrentAccountField(f);
                return (
                  <li key={f.id} className="py-4 flex items-center gap-4 min-w-0">
                    <div className="min-w-0 flex-1">
                      <h3 className="font-black leading-snug">
                        <bdi>{f.name}</bdi>
                        {current && (
                          <span className="text-xs font-black text-[#2F6E3E]">
                            {' '}
                            {ar ? 'الحالي' : 'Current'}
                          </span>
                        )}
                      </h3>
                      {area !== null && area !== undefined && (
                        <p className="mt-1 inline-flex items-baseline gap-1.5">
                          <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums text-2xl font-black text-[#2F6E3E]">
                            {formatAreaValue(area, areaUnit)}
                          </span>
                          <span className="text-sm font-bold text-[#576855]">
                            {areaUnitLabel(areaUnit, ar)}
                          </span>
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      className="shrink-0 inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all"
                      onClick={() => openAccountField(f)}
                    >
                      {ar ? 'افتح' : 'Open'}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section aria-labelledby="samples" className="mt-8">
          <h2 id="samples" className="text-sm font-black">{ar ? 'عينات' : 'Samples'}</h2>
          <p className="mt-1 text-xs font-bold text-[#576855]">
            {ar ? 'يدوية للتجربة — المحصول والتربة افتراض عينة، مش رسمي.' : 'Hand-drawn for trying — crop and soil are sample assumptions, not official.'}
          </p>
          <ul className="mt-2 divide-y divide-[#384536]/10">
            {DEMO_FIELDS.map((f) => (
              <li
                key={f.id}
                className="py-4 flex items-center gap-4 min-w-0"
              >
                <div className="min-w-0 flex-1">
                  <h3 className="font-black leading-snug">
                    <bdi>{shortSample(ar ? f.nameAr : f.nameEn)}</bdi>{' '}
                    <span className="text-xs font-black text-[#B87314]">{ar ? 'عينة' : 'Sample'}</span>
                  </h3>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#7E907C] font-bold mt-1.5">
                    <span className="inline-flex items-center gap-1">
                      <LeafIcon className="w-3.5 h-3.5 shrink-0" size={14} />
                      <bdi>{shortSample(ar ? f.cropNameAr : f.cropNameEn)}</bdi>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <LayersIcon className="w-3.5 h-3.5 shrink-0" size={14} />
                      <bdi>{shortSample(ar ? f.soilTypeAr : f.soilTypeEn)}</bdi>
                    </span>
                  </p>
                  <p className="mt-1 inline-flex items-baseline gap-1.5">
                    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums text-2xl font-black text-[#2F6E3E]">
                      {formatAreaValue(calculatePolygonAreaFeddan(f.polygonBoundary), areaUnit)}
                    </span>
                    <span className="text-sm font-bold text-[#576855]">{areaUnitLabel(areaUnit, ar)}</span>
                  </p>
                </div>
                <button
                  type="button"
                  className={`shrink-0 ${selected === f.id ? 'inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#EDE6D9] hover:bg-[#E4DBCB] text-[#243023] text-xs font-bold border border-[#384536]/10 shadow-sm active:scale-95 transition-all' : 'inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all'}`}
                  onClick={() => openSample(f.id)}
                  aria-label={
                    selected === f.id
                      ? ar
                        ? `افتح العينة الحالية: ${shortSample(f.nameAr)}`
                        : `Open current sample: ${shortSample(f.nameEn)}`
                      : undefined
                  }
                >
                  {selected === f.id ? (
                    <>
                      <CheckIcon className="w-4 h-4 me-1.5" size={16} />
                      {ar ? 'الحالي' : 'Current'}
                    </>
                  ) : ar ? 'جرّبها' : 'Try it'}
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
