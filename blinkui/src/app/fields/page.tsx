'use client';

// Fields: the user's account fields (server-saved, switchable), the field
// currently loaded on this device, plus clearly-labelled illustrative
// samples. Empty / corrupt states are explicit; samples never masquerade
// as official boundaries or measurements.

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { DEMO_FIELDS, calculatePolygonAreaFeddan, type LatLon } from '@/lib/fieldPresets';
import {
  FIELD_CROPS,
  fieldCropLabel,
  parseFieldCrop,
  parsePlantingDate,
  readCustomField,
  readSelectedPresetId,
  saveCustomFieldCrop,
  selectSampleField,
  type CustomFieldResult,
} from '@/lib/flow';
import { accountApi, type AccountField } from '@/lib/accountClient';
import { areaUnitLabel, formatAreaValue } from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';
import {
  adoptAccountFieldToDevice,
  bootFieldSelection,
  clearDeviceFieldAndWizard,
  currentOwnerKey,
  deleteFieldEverywhere,
  readDeviceFieldState,
} from '@/lib/fieldSync';
import { AppHeader, MobileNav, PageLoading, useAppGate } from '@/components/AppNav';
import { ErrorState, Toast } from '@/components/ui';
import { fmtDisplayDate } from '@/lib/i18n';
import { CheckIcon, LayersIcon, LeafIcon, MapIcon } from '@/components/Icons';

// r14 multi-field map: Leaflet loads only when the farmer asks for the
// map view, never on the plain list.
const MultiFieldOverview = dynamic(
  () => import('@/components/MultiFieldOverview'),
  { ssr: false }
);
import { ExportBoundaryButtons } from '@/components/BoundaryIO';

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
  // Search/sort for many fields (r12): name+crop search, recent/name/area.
  // r14: list (default, unchanged) vs one-map overview of every account
  // field. A page toggle, not a nav item.
  const [view, setView] = useState<'list' | 'map'>('list');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'recent' | 'name' | 'area'>('recent');
  // Actionable notice (r12): success feedback + undo for delete. Undo
  // recreates the field record from its snapshot; conversations/plans
  // that were unlinked stay unlinked and the notice says so.
  const [notice, setNotice] = useState<{ msg: string; undo?: AccountField } | null>(null);
  const noticeTimer = useRef<number | null>(null);
  const showNotice = (msg: string, undo?: AccountField) => {
    setNotice({ msg, undo });
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), undo ? 15000 : 5000);
  };
  // Area display unit: account setting, device copy as fallback.
  const areaUnit = useAreaUnit();

  // Boot rule (fieldSync): owned device field refreshed/ghost-cleaned,
  // else newest account field adopted, else sample. Another user's
  // device field is never listed here and never touched.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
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

  // Arabic month name in the Arabic UI («3 نوفمبر 2026»), rendered in a
  // <bdi> so RTL order stays correct (r13; the old en-GB numeric date
  // read as a foreign format next to Arabic labels).
  const fmtDate = (iso: string | null) => fmtDisplayDate(iso, lang);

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
    showNotice(ar ? 'اتحفظ المحصول وتاريخ الزراعة.' : 'Crop and planting date saved.');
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
      showNotice(
        ar ? `اتحذف «${field.name}».` : `"${field.name}" deleted.`,
        field);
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

  const undoDelete = async (field: AccountField) => {
    setNotice(null);
    const { status, data } = await accountApi.createField({
      name: field.name,
      latitude: field.latitude,
      longitude: field.longitude,
      polygon: field.polygon,
      wizard: field.wizard ?? undefined,
    });
    if ((status === 200 || status === 201) && data.field) {
      setAccountFields((prev) => [data.field!, ...(prev ?? [])]);
      showNotice(
        ar
          ? `رجع «${field.name}». المحادثات والخطط فضلت من غير ربط بالحقل.`
          : `"${field.name}" restored. Conversations and plans stay unlinked.`);
    } else {
      showNotice(
        ar ? `ما رجعش «${field.name}» — جرّب تاني من حقل جديد.` : `Could not restore "${field.name}".`);
    }
  };

  const fieldCrop = (f: AccountField): string | null => {
    const w = f.wizard && typeof f.wizard === 'object'
      ? (f.wizard as { currentCropId?: unknown; plantingDate?: unknown })
      : null;
    return w && typeof w.currentCropId === 'string'
      ? fieldCropLabel(w.currentCropId, ar)
      : null;
  };
  const fieldPlanting = (f: AccountField): string | null => {
    const w = f.wizard && typeof f.wizard === 'object'
      ? (f.wizard as { plantingDate?: unknown })
      : null;
    return w && typeof w.plantingDate === 'string' ? fmtDate(w.plantingDate) : null;
  };
  const fieldArea = (f: AccountField): number | null => {
    const polygon = Array.isArray(f.polygon) ? (f.polygon as LatLon[]) : null;
    return polygon && polygon.length >= 3
      ? calculatePolygonAreaFeddan(polygon)
      : f.areaFeddan;
  };
  // The current field appears once: the drawn-field card above is its
  // full copy (crop/date/edit/delete), so the account list below omits
  // the mirrored record instead of repeating it (r13).
  const currentAccountId =
    custom.kind === 'ok' ? custom.field.accountFieldId : null;
  const listFields = (accountFields ?? []).filter(
    (f) => f.id !== currentAccountId
  );
  const currentAccountField = currentAccountId
    ? accountFields?.find((f) => f.id === currentAccountId) ?? null
    : null;
  // Plain derivation, not a hook: this sits after the ready-gate return.
  const visibleFields = (() => {
    const list = [...listFields];
    const q = query.trim().toLowerCase();
    const filtered = q
      ? list.filter((f) =>
          f.name.toLowerCase().includes(q) ||
          (fieldCrop(f) ?? '').toLowerCase().includes(q))
      : list;
    if (sort === 'name') filtered.sort((a, b) => a.name.localeCompare(b.name, ar ? 'ar' : 'en'));
    if (sort === 'area') filtered.sort((a, b) => (fieldArea(b) ?? 0) - (fieldArea(a) ?? 0));
    return filtered;
  })();

  const deleteConfirmText = (name: string) =>
    ar
      ? `حذف «${name}» نهائيًا؟ المحادثات والخطط هتفضل من غير حقل.`
      : `Delete "${name}" permanently? Conversations and plans stay, unlinked.`;

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] pb-24 sm:pb-12 w-full max-w-full overflow-x-hidden font-sans select-none">
      <AppHeader active="fields" lang={lang} />
      <main className={`max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 lg:pt-8 w-full min-w-0 ${view === 'map' ? 'pb-0' : 'pb-16'}`}>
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

        {notice && (
          <Toast
            onDismiss={() => setNotice(null)}
            dismissLabel={ar ? 'اقفل الإشعار' : 'Dismiss notice'}
          >
            <span className="flex flex-wrap items-center gap-3">
              <bdi>{notice.msg}</bdi>
            {notice.undo && (
              <button
                type="button"
                className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#FAF7F2] text-[#243023] text-xs font-black active:scale-95 transition-all shrink-0"
                onClick={() => { void undoDelete(notice.undo!); }}
              >
                {ar ? 'تراجع' : 'Undo'}
              </button>
            )}
            </span>
          </Toast>
        )}

        {accountFields && accountFields.length >= 2 && (
          <div
            className="mt-5 flex gap-1"
            role="group"
            aria-label={ar ? 'طريقة عرض الحقول' : 'Fields view'}
          >
            {(
              [
                ['list', ar ? 'قائمة' : 'List'],
                ['map', ar ? 'خريطة ومقارنة' : 'Map & compare'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={view === mode}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-2xl text-xs font-bold active:scale-95 transition-all ${
                  view === mode
                    ? 'bg-[#384536] text-[#FAF7F2] shadow-sm'
                    : 'bg-[#EDE6D9] text-[#243023]'
                }`}
                onClick={() => setView(mode)}
              >
                {mode === 'map' ? (
                  <MapIcon className="w-4 h-4" size={16} />
                ) : (
                  <LayersIcon className="w-4 h-4" size={16} />
                )}
                {label}
              </button>
            ))}
          </div>
        )}

        {view === 'map' && accountFields && accountFields.length >= 2 ? null : (
        <>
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
            <ErrorState
              className="mt-2"
              title={ar ? 'بيانات الحقل تالفة' : 'Field data is corrupt'}
              detail={ar ? 'مش هيتعرض ولا يتبني عليه أرقام.' : 'It will not be shown or used.'}
              action={<>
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
              </>}
            />
          )}

          {custom.kind === 'ok' && (
            <article className="mt-2 border-t border-[#384536]/10 pt-4">
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-black text-xl min-w-0 flex flex-wrap items-center gap-2">
                  <bdi>{custom.field.name || (ar ? 'حقلّي' : 'My field')}</bdi>
                  {selected === 'custom' && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-[#2F6E3E] px-2.5 py-1 text-[11px] font-black text-[#FAF7F2]">
                      <CheckIcon className="w-3.5 h-3.5" size={14} />
                      {ar ? 'الحالي' : 'Current'}
                    </span>
                  )}
                </h3>
                <p className="inline-flex items-baseline gap-1.5 shrink-0">
                  <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums text-3xl font-black text-[#2F6E3E]">
                    {formatAreaValue(calculatePolygonAreaFeddan(custom.field.polygon), areaUnit)}
                  </span>
                  <span className="text-sm font-bold text-[#576855]">{areaUnitLabel(areaUnit, ar)}</span>
                </p>
              </div>
              <p className="text-[11px] text-[#576855] font-medium mt-2 leading-relaxed">
                {selected === 'custom' ? (ar ? 'الحالي على الجهاز · ' : 'Current on this device · ') : ''}
                {ar ? 'حدود مرسومة' : 'Drawn boundary'}
                {' · '}
                <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{custom.field.polygon.length}</span>{' '}
                {ar ? 'نقطة' : 'points'}
                {fmtDate(custom.field.savedAt) ? (
                  <>
                    {' · '}
                    <bdi className="tabular-nums">{fmtDate(custom.field.savedAt)}</bdi>
                  </>
                ) : (
                  ar ? ' · تاريخ الحفظ غير مسجل' : ' · save date not recorded'
                )}
              </p>
              {/* One quiet row: crop + planting date drive irrigation/ETc. */}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <select
                  aria-label={ar ? 'المحصول الحالي' : 'Current crop'}
                  className="min-h-[44px] min-w-0 flex-1 rounded-2xl border border-[#384536]/10 bg-white px-3 text-sm font-bold text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#2F6E3E] sm:max-w-[260px] basis-[180px]"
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
                  lang={ar ? 'ar-EG' : 'en-GB'}
                  aria-label={ar ? 'تاريخ الزراعة' : 'Planting date'}
                  title={ar ? 'تاريخ الزراعة' : 'Planting date'}
                  className="min-h-[44px] w-[150px] rounded-2xl border border-[#384536]/10 bg-white px-3 text-sm font-bold text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#2F6E3E]"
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
              {dateDraft && fmtDate(dateDraft) && (
                <p className="mt-1.5 text-[11px] font-bold text-[#576855]">
                  {ar ? 'تاريخ الزراعة: ' : 'Planting date: '}
                  <bdi>{fmtDate(dateDraft)}</bdi>
                </p>
              )}
              <div className="mt-4 flex gap-2 flex-wrap">
                <button type="button" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all" onClick={openCustom}>
                  {ar ? 'افتح' : 'Open'}
                </button>
                <Link href="/map" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-white hover:bg-[#EDE6D9] text-[#243023] text-xs font-bold border border-[#384536]/10 shadow-xs active:scale-95 transition-all">{ar ? 'عدّل' : 'Edit'}</Link>
                <ExportBoundaryButtons compact ar={ar} ring={custom.field.polygon} fieldName={custom.field.name || (ar ? 'حقلّي' : 'My field')} />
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

        {accountFields && listFields.length > 0 && (
          <section aria-labelledby="account-fields" className="mt-8">
            <h2 id="account-fields" className="text-sm font-black">
              {ar ? 'حقول حسابك' : 'Your account fields'}
              <span className="text-xs font-bold text-[#576855]">
                {' · '}
                <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{listFields.length}</span>
                {currentAccountField
                  ? ar
                    ? ' · الحالي ظاهر فوق'
                    : ' · current shown above'
                  : ''}
              </span>
            </h2>
            {listFields.length > 3 && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={ar ? 'ابحث بالاسم أو المحصول…' : 'Search by name or crop…'}
                  aria-label={ar ? 'ابحث في حقولك' : 'Search your fields'}
                  className="min-h-[44px] min-w-0 flex-1 basis-[200px] rounded-2xl border border-[#384536]/10 bg-white px-4 text-sm font-bold text-[#243023] placeholder:text-[#576855] focus:outline-none focus:ring-2 focus:ring-[#2F6E3E]"
                />
                <select
                  value={sort}
                  onChange={(e) => setSort(e.target.value as typeof sort)}
                  aria-label={ar ? 'رتّب الحقول' : 'Sort fields'}
                  className="min-h-[44px] rounded-2xl border border-[#384536]/10 bg-white px-3 text-sm font-bold text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#2F6E3E]"
                >
                  <option value="recent">{ar ? 'الأحدث' : 'Newest'}</option>
                  <option value="name">{ar ? 'الاسم' : 'Name'}</option>
                  <option value="area">{ar ? 'المساحة' : 'Area'}</option>
                </select>
              </div>
            )}
            <p className="sr-only" role="status" aria-live="polite">
              {ar
                ? `ظاهر ${visibleFields.length} من ${listFields.length} حقل`
                : `Showing ${visibleFields.length} of ${listFields.length} fields`}
            </p>
            {visibleFields.length === 0 ? (
              <div className="mt-3 border-t border-[#384536]/10 pt-4">
                <p className="font-black">
                  {currentAccountField &&
                  (currentAccountField.name.toLowerCase().includes(query.trim().toLowerCase()) ||
                    (fieldCrop(currentAccountField) ?? '').toLowerCase().includes(query.trim().toLowerCase()))
                    ? ar
                      ? 'ده الحقل الحالي — ظاهر فوق في «حقلّي المرسوم»'
                      : 'That is the current field — shown above under “My drawn field”'
                    : ar
                      ? 'لا حقل مطابق لبحثك'
                      : 'No field matches your search'}
                </p>
                <button
                  type="button"
                  className="mt-3 inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#EDE6D9] hover:bg-[#E4DBCB] text-[#243023] text-xs font-bold active:scale-95 transition-all"
                  onClick={() => setQuery('')}
                >
                  {ar ? 'امسح البحث' : 'Clear search'}
                </button>
              </div>
            ) : (
            <ul className="mt-2 divide-y divide-[#384536]/10">
              {visibleFields.map((f) => {
                const area = fieldArea(f);
                const current = isCurrentAccountField(f);
                const crop = fieldCrop(f);
                const planting = fieldPlanting(f);
                return (
                  <li
                    key={f.id}
                    aria-current={current ? 'true' : undefined}
                    className={`py-4 flex items-center gap-4 min-w-0 rounded-2xl px-3 -mx-3 ${current ? 'bg-[#EDE6D9]/70 ring-1 ring-[#2F6E3E]/40' : ''}`}
                  >
                    <div className="min-w-0 flex-1">
                      <h3 className="font-black leading-snug flex flex-wrap items-center gap-2">
                        <bdi>{f.name}</bdi>
                        {current && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-[#2F6E3E] px-2.5 py-1 text-[11px] font-black text-[#FAF7F2]">
                            <CheckIcon className="w-3.5 h-3.5" size={14} />
                            {ar ? 'الحالي' : 'Current'}
                          </span>
                        )}
                      </h3>
                      {(crop || planting) && (
                        <p className="mt-1 text-xs font-bold text-[#576855]">
                          {crop && <bdi>{crop}</bdi>}
                          {crop && planting ? ' · ' : ''}
                          {planting && (
                            <>
                              {ar ? 'زراعة ' : 'Planted '}
                              <bdi className="tabular-nums">{planting}</bdi>
                            </>
                          )}
                        </p>
                      )}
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
                      <span className="shrink-0 flex flex-wrap justify-end gap-2">
                        {Array.isArray(f.polygon) && (f.polygon as LatLon[]).length >= 3 && (
                          <ExportBoundaryButtons compact ar={ar} ring={f.polygon as LatLon[]} fieldName={f.name} />
                        )}
                        <button
                          type="button"
                          className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all"
                          aria-label={ar ? `افتح ${f.name}` : `Open ${f.name}`}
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
            )}
            {confirmDelete && confirmDelete !== 'device' && (
              <p className="mt-2 text-xs font-bold text-[#A8382B]" role="alert">
                {deleteConfirmText(
                  accountFields.find((f) => f.id === confirmDelete)?.name ?? '')}
              </p>
            )}
          </section>
        )}

        {deleteError && <ErrorState className="mt-4" title={deleteError} />}

        <details
          className="mt-8 group"
          open={!accountFields || accountFields.length === 0}
        >
          <summary className="flex min-h-[44px] cursor-pointer list-none items-center gap-2 text-sm font-black [&::-webkit-details-marker]:hidden">
            <span id="samples">{ar ? 'عينات للتجربة' : 'Samples to try'}</span>
            <span className="text-xs font-bold text-[#576855] group-open:hidden">
              {ar ? 'اظهرها' : 'Show'}
            </span>
            <span className="text-xs font-bold text-[#576855] hidden group-open:inline">
              {ar ? 'اخفيها' : 'Hide'}
            </span>
          </summary>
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
                    <span className="text-xs font-black text-[#8A5A10]">{ar ? 'عينة' : 'Sample'}</span>
                  </h3>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#576855] font-bold mt-1.5">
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
        </details>
        </>
        )}
      </main>
      {/* Full-bleed (r15): the all-fields map lives OUTSIDE the padded,
          max-width main so it spans the viewport edge to edge like the
          dashboard map; its text sections re-apply the readable column. */}
      {view === 'map' && accountFields && accountFields.length >= 2 && (
        <div className="mt-4 pb-16 w-full min-w-0">
          <MultiFieldOverview
            fields={accountFields}
            lang={lang}
            onOpenField={openAccountField}
          />
        </div>
      )}
      <MobileNav active="fields" lang={lang} />
    </div>
  );
}
