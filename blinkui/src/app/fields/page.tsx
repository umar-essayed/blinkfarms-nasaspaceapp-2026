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
  parseFieldCrop,
  parsePlantingDate,
  readCustomField,
  readSelectedPresetId,
  saveCustomFieldCrop,
  selectSampleField,
  type CustomFieldResult,
} from '@/lib/flow';
import { accountApi, type AccountField } from '@/lib/accountClient';
import {
  adoptAccountFieldToDevice,
  bootFieldSelection,
  clearDeviceFieldAndWizard,
  currentOwnerKey,
  deleteFieldEverywhere,
  readDeviceFieldState,
} from '@/lib/fieldSync';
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
  const { ready, lang } = useAppGate('/fields');
  const ar = lang === 'ar';
  const [custom, setCustom] = useState<CustomFieldResult>({ kind: 'none' });
  const [selected, setSelected] = useState<string | null>(null);
  // Delete confirmation is keyed by field identity and always names
  // the field: 'device' for the device-only copy, else the account id.
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [accountFields, setAccountFields] = useState<AccountField[] | null>(null);
  const [cropDraft, setCropDraft] = useState('');
  const [dateDraft, setDateDraft] = useState('');
  const [cropSaved, setCropSaved] = useState(false);
  // Area display unit chosen in /profile (device preference, feddan default).
  const [areaUnit, setAreaUnit] = useState<AreaUnit>('feddan');

  // Boot rule (fieldSync): owned device field refreshed/ghost-cleaned,
  // else newest account field adopted, else sample. Another user's
  // device field is never listed here and never touched.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setAreaUnit(readAreaUnit());
    (async () => {
      const { accountFields: fields } =
        await bootFieldSelection({ allowSampleFallback: true });
      if (cancelled) return;
      if (fields) setAccountFields(fields);
      // Another user's device copy is never listed as mine.
      const device = readDeviceFieldState();
      const stored =
        device.ownerTag && device.ownerTag !== currentOwnerKey()
          ? { kind: 'none' as const }
          : readCustomField();
      setCustom(stored);
      if (stored.kind === 'ok') {
        setCropDraft(stored.field.cropId ?? '');
        setDateDraft(stored.field.plantingDate ?? '');
      }
      setSelected(readSelectedPresetId());
    })();
    return () => { cancelled = true; };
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
  // Load an account field onto this device (dashboard/chat read the
  // device copy) and open it. Switching fields never deletes the others.
  const openAccountField = (field: AccountField) => {
    adoptAccountFieldToDevice(field);
    router.push('/dashboard');
  };
  const isCurrentAccountField = (field: AccountField) =>
    custom.kind === 'ok' && custom.field.accountFieldId === field.id;

  // Crop + planting date for the drawn field: account record by id when
  // the device copy mirrors one (server first), device copy after.
  const saveCrop = async () => {
    const cropId = cropDraft || null;
    const plantingDate = parsePlantingDate(dateDraft);
    const accountId =
      custom.kind === 'ok' ? custom.field.accountFieldId : null;
    const match = accountId
      ? accountFields?.find((f) => f.id === accountId)
      : undefined;
    if (match) {
      const wizard = {
        ...(match.wizard && typeof match.wizard === 'object' ? match.wizard : {}),
        currentCropId: cropId,
        plantingDate,
      };
      const { status, data } = await accountApi.updateField(match.id, { wizard });
      if (status !== 200 || !data.field) {
        setDeleteError(
          ar ? 'ما اتحفظش المحصول — جرّب تاني.' : 'Crop not saved — retry.');
        return;
      }
      setAccountFields((prev) =>
        prev?.map((f) => (f.id === match.id ? data.field! : f)) ?? prev);
    }
    saveCustomFieldCrop(cropId, plantingDate);
    setCustom(readCustomField());
    setCropSaved(true);
  };

  // Full delete: server first (conversations/plans unlinked, retained),
  // then device copy + wizard answers. A device-only field deletes
  // locally only when the account list is confirmed and holds no match.
  const deleteAccountField = async (field: AccountField) => {
    if (deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteFieldEverywhere({
        id: field.id, name: field.name, polygon: field.polygon,
      });
      setAccountFields((prev) => prev?.filter((f) => f.id !== field.id) ?? prev);
      const deviceAfter = readDeviceFieldState();
      setCustom(
        deviceAfter.ownerTag && deviceAfter.ownerTag !== currentOwnerKey()
          ? { kind: 'none' }
          : readCustomField());
      setSelected(readSelectedPresetId());
      setConfirmDelete(null);
    } catch {
      setDeleteError(
        ar
          ? `ما اتحذفش «${field.name}» — جرّب تاني.`
          : `"${field.name}" was not deleted — retry.`);
    } finally {
      setDeleting(false);
    }
  };

  const deleteDeviceField = async () => {
    if (deleting || custom.kind !== 'ok') return;
    const name = custom.field.name || (ar ? 'حقلّي' : 'My field');
    // Mirrors an account record → the full server-first delete.
    if (custom.field.accountFieldId) {
      const field = accountFields?.find(
        (f) => f.id === custom.field.accountFieldId);
      await deleteAccountField(field ?? {
        id: custom.field.accountFieldId,
        name,
        latitude: custom.field.polygon[0][0],
        longitude: custom.field.polygon[0][1],
        areaFeddan: custom.field.storedAreaFeddan,
        presetId: null,
        polygon: custom.field.polygon,
        wizard: null,
        priorities: null,
        createdAt: '',
        updatedAt: '',
      });
      return;
    }
    if (accountFields === null) {
      // Cannot confirm it is device-only; deleting locally could leave
      // a ghost account record. Refuse honestly.
      setDeleteError(
        ar
          ? 'مش قادر أتأكد من حسابك دلوقتي — الحذف وقف عشان ما يفضلش شبح.'
          : 'Cannot verify your account right now — delete paused so no ghost remains.');
      return;
    }
    setDeleting(true);
    clearDeviceFieldAndWizard(readDeviceFieldState());
    setCustom({ kind: 'none' });
    setSelected(readSelectedPresetId());
    setConfirmDelete(null);
    setDeleting(false);
  };

  const deleteConfirmText = (name: string) =>
    ar
      ? `حذف «${name}» نهائيًا؟ المحادثات والخطط هتفضل من غير حقل.`
      : `Delete "${name}" permanently? Conversations and plans stay, unlinked.`;

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] pb-24 sm:pb-12 w-full max-w-full overflow-x-hidden font-sans select-none">
      <AppHeader active="fields" lang={lang} />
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
                    clearDeviceFieldAndWizard(readDeviceFieldState());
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
                {confirmDelete === 'device' ? (
                  <>
                    <button
                      type="button"
                      disabled={deleting}
                      className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B] hover:bg-[#8F2E23] text-[#FAF7F2] text-xs font-bold active:scale-95 transition-all disabled:opacity-40"
                      onClick={() => { void deleteDeviceField(); }}
                    >
                      {ar ? 'أيوه، احذف' : 'Yes, delete'}
                    </button>
                    <button type="button" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-white hover:bg-[#EDE6D9] text-[#243023] text-xs font-bold border border-[#384536]/10 shadow-xs active:scale-95 transition-all" onClick={() => setConfirmDelete(null)}>
                      {ar ? 'إلغاء' : 'Cancel'}
                    </button>
                  </>
                ) : (
                  <button type="button" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/15 text-[#A8382B] text-xs font-bold active:scale-95 transition-all" onClick={() => setConfirmDelete('device')}>
                    {ar ? 'حذف' : 'Delete'}
                  </button>
                )}
              </div>
              {confirmDelete === 'device' && (
                <p className="mt-2 text-xs font-bold text-[#A8382B]" role="alert">
                  {deleteConfirmText(custom.field.name || (ar ? 'حقلّي' : 'My field'))}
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
                    {confirmDelete === f.id ? (
                      <span className="shrink-0 flex gap-2">
                        <button
                          type="button"
                          disabled={deleting}
                          className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B] hover:bg-[#8F2E23] text-[#FAF7F2] text-xs font-bold active:scale-95 transition-all disabled:opacity-40"
                          onClick={() => { void deleteAccountField(f); }}
                        >
                          {ar ? 'أيوه، احذف' : 'Yes, delete'}
                        </button>
                        <button
                          type="button"
                          className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-white hover:bg-[#EDE6D9] text-[#243023] text-xs font-bold border border-[#384536]/10 active:scale-95 transition-all"
                          onClick={() => setConfirmDelete(null)}
                        >
                          {ar ? 'إلغاء' : 'Cancel'}
                        </button>
                      </span>
                    ) : (
                      <span className="shrink-0 flex gap-2">
                        <button
                          type="button"
                          className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all"
                          onClick={() => openAccountField(f)}
                        >
                          {ar ? 'افتح' : 'Open'}
                        </button>
                        <button
                          type="button"
                          aria-label={ar ? `حذف ${f.name}` : `Delete ${f.name}`}
                          className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/15 text-[#A8382B] text-xs font-bold active:scale-95 transition-all"
                          onClick={() => setConfirmDelete(f.id)}
                        >
                          {ar ? 'حذف' : 'Delete'}
                        </button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            {confirmDelete && confirmDelete !== 'device' && (
              <p className="mt-2 text-xs font-bold text-[#A8382B]" role="alert">
                {deleteConfirmText(
                  accountFields.find((f) => f.id === confirmDelete)?.name ?? '')}
              </p>
            )}
          </section>
        )}

        {deleteError && (
          <p className="mt-4 text-xs font-bold text-[#A8382B]" role="alert">
            {deleteError}
          </p>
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
