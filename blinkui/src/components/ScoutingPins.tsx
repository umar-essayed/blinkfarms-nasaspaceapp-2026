'use client';

// Scouting pins (r14): the farmer's dated observations in their field.
// One quiet section under the map — heading, one add button, the list.
// Adding is an explicit mode: tap «+ نقطة», tap the spot on the map,
// write the note. Nothing here renders on the map except the pins
// themselves (GisMap), so the map stays clean by default.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { Language } from '@/lib/types';
import { SCOUTING_NOTE_MAX_CHARS } from '@/lib/scoutingPins';
import {
  preparePhotoForUpload,
  scoutingApi,
  type ScoutingPin,
} from '@/lib/scoutingClient';
import { CheckIcon, MapPinIcon, PencilIcon, TrashIcon } from './Icons';

export interface ScoutingState {
  pins: ScoutingPin[];
  loading: boolean;
  errorCode: string | null;
  addMode: boolean;
  setAddMode: (on: boolean) => void;
  pendingTap: { latitude: number; longitude: number } | null;
  handleMapTap: (latitude: number, longitude: number) => void;
  cancelPending: () => void;
  selectedId: string | null;
  select: (id: string | null) => void;
  create: (note: string, date: string, photo: File | null) => Promise<boolean>;
  update: (
    pin: ScoutingPin, note: string, date: string,
    photo: File | null, removePhoto: boolean,
  ) => Promise<boolean>;
  remove: (pin: ScoutingPin) => Promise<boolean>;
  busy: boolean;
  sectionRef: React.RefObject<HTMLElement>;
}

export function useScoutingPins(fieldId: string | null): ScoutingState {
  const [pins, setPins] = useState<ScoutingPin[]>([]);
  const [loading, setLoading] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [addMode, setAddModeState] = useState(false);
  const [pendingTap, setPendingTap] = useState<ScoutingState['pendingTap']>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sectionRef = useRef<HTMLElement>(null);
  const fieldRef = useRef(fieldId);
  fieldRef.current = fieldId;

  useEffect(() => {
    setPins([]);
    setSelectedId(null);
    setPendingTap(null);
    setAddModeState(false);
    setErrorCode(null);
    if (!fieldId) return;
    let cancelled = false;
    setLoading(true);
    scoutingApi.list(fieldId)
      .then(({ status, data }) => {
        if (cancelled) return;
        if (status === 200 && data.pins) setPins(data.pins);
        else setErrorCode(data.error || 'load_failed');
      })
      .catch(() => { if (!cancelled) setErrorCode('network'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [fieldId]);

  const setAddMode = useCallback((on: boolean) => {
    setAddModeState(on);
    if (on) setPendingTap(null);
    setErrorCode(null);
  }, []);

  const handleMapTap = useCallback((latitude: number, longitude: number) => {
    setAddModeState(false);
    setPendingTap({ latitude, longitude });
    setErrorCode(null);
    // The form lives in the section under the map; bring it to the
    // farmer instead of leaving them staring at the map wondering.
    requestAnimationFrame(() => {
      sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, []);

  const upsert = useCallback((pin: ScoutingPin) => {
    setPins((prev) => {
      const rest = prev.filter((p) => p.id !== pin.id);
      return [pin, ...rest].sort((a, b) =>
        b.observedAt.localeCompare(a.observedAt) || b.createdAt.localeCompare(a.createdAt));
    });
  }, []);

  const uploadPhoto = useCallback(
    async (fid: string, pin: ScoutingPin, photo: File): Promise<boolean> => {
      const prepared = await preparePhotoForUpload(photo);
      if (!prepared) {
        setErrorCode('photo_unsupported');
        return false;
      }
      const { status, data } = await scoutingApi.uploadPhoto(fid, pin.id, prepared);
      if (status >= 200 && status < 300 && data.pin) {
        upsert(data.pin);
        return true;
      }
      setErrorCode(data.error || 'photo_failed');
      return false;
    },
    [upsert],
  );

  const create = useCallback<ScoutingState['create']>(
    async (note, date, photo) => {
      const fid = fieldRef.current;
      if (!fid || !pendingTap || busy) return false;
      setBusy(true);
      setErrorCode(null);
      try {
        const { status, data } = await scoutingApi.create(fid, {
          latitude: pendingTap.latitude,
          longitude: pendingTap.longitude,
          note: note.trim(),
          observedAt: date || null,
        });
        if ((status === 200 || status === 201) && data.pin) {
          upsert(data.pin);
          setSelectedId(data.pin.id);
          setPendingTap(null);
          if (photo) await uploadPhoto(fid, data.pin, photo);
          return true;
        }
        setErrorCode(data.error || 'create_failed');
        return false;
      } catch {
        setErrorCode('network');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [pendingTap, busy, upsert, uploadPhoto],
  );

  const update = useCallback<ScoutingState['update']>(
    async (pin, note, date, photo, removePhoto) => {
      const fid = fieldRef.current;
      if (!fid || busy) return false;
      setBusy(true);
      setErrorCode(null);
      try {
        const { status, data } = await scoutingApi.update(fid, pin.id, {
          note: note.trim(),
          observedAt: date,
        });
        if (status !== 200 || !data.pin) {
          setErrorCode(data.error || 'update_failed');
          return false;
        }
        upsert(data.pin);
        if (photo) {
          await uploadPhoto(fid, data.pin, photo);
        } else if (removePhoto && data.pin.hasPhoto) {
          const res = await scoutingApi.removePhoto(fid, pin.id);
          if (res.status === 200) {
            upsert({ ...data.pin, hasPhoto: false, photoUpdatedAt: null });
          } else {
            setErrorCode(res.data.error || 'photo_failed');
          }
        }
        return true;
      } catch {
        setErrorCode('network');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [busy, upsert, uploadPhoto],
  );

  const remove = useCallback<ScoutingState['remove']>(
    async (pin) => {
      const fid = fieldRef.current;
      if (!fid || busy) return false;
      setBusy(true);
      setErrorCode(null);
      try {
        const { status, data } = await scoutingApi.remove(fid, pin.id);
        if (status === 200) {
          setPins((prev) => prev.filter((p) => p.id !== pin.id));
          setSelectedId((prev) => (prev === pin.id ? null : prev));
          return true;
        }
        setErrorCode(data.error || 'delete_failed');
        return false;
      } catch {
        setErrorCode('network');
        return false;
      } finally {
        setBusy(false);
      }
    },
    [busy],
  );

  return {
    pins,
    loading,
    errorCode,
    addMode,
    setAddMode,
    pendingTap,
    handleMapTap,
    cancelPending: () => setPendingTap(null),
    selectedId,
    select: setSelectedId,
    create,
    update,
    remove,
    busy,
    sectionRef,
  };
}

// --- panel ---------------------------------------------------------------------

const todayIso = () => new Date().toISOString().slice(0, 10);

function errorText(code: string | null, ar: boolean): string | null {
  if (!code) return null;
  const table: Record<string, [string, string]> = {
    pin_too_far_from_field: [
      'النقطة دي بعيدة عن الحقل — اختار مكان جوه الحقل أو قريب منه.',
      'That spot is too far from the field — pick a place in or near it.',
    ],
    pin_limit_reached: [
      'وصلت لحد النقاط في الحقل ده. امسح نقاط قديمة عشان تضيف.',
      'This field reached its pin limit. Delete old pins to add more.',
    ],
    note_too_long: [
      `الملاحظة أطول من ${SCOUTING_NOTE_MAX_CHARS} حرف.`,
      `Note is longer than ${SCOUTING_NOTE_MAX_CHARS} characters.`,
    ],
    invalid_observed_at: ['التاريخ مش صالح.', 'That date is not valid.'],
    photo_too_large: ['الصورة كبيرة زيادة.', 'That photo is too large.'],
    unsupported_photo_type: [
      'نوع الصورة مش مدعوم — جرّب صورة JPG أو PNG.',
      'Unsupported photo type — try a JPG or PNG.',
    ],
    photo_unsupported: [
      'المتصفح مش قادر يقرأ الصورة دي — جرّب صورة تانية.',
      'This browser cannot read that photo — try another one.',
    ],
    photo_failed: [
      'النقطة اتحفظت بس الصورة ما اترفعتش — جرّب ترفعها من التعديل.',
      'Pin saved but the photo did not upload — retry from edit.',
    ],
    rate_limited: ['محاولات كتير بسرعة — استنى دقيقة.', 'Too many tries — wait a minute.'],
    field_not_found: ['الحقل مش موجود على حسابك.', 'Field not found on your account.'],
    pin_not_found: ['النقطة مش موجودة.', 'Pin not found.'],
    network: ['مفيش اتصال — جرّب تاني.', 'No connection — try again.'],
  };
  const pair = table[code] || ['حصل خطأ — جرّب تاني.', 'Something went wrong — try again.'];
  return ar ? pair[0] : pair[1];
}

function formatDate(iso: string, ar: boolean): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-GB', {
    day: 'numeric', month: 'short', year: 'numeric',
  }).format(d);
}

const inputCls =
  'w-full rounded-xl border border-[#384536]/20 bg-white/80 px-3 py-2.5 text-sm font-semibold text-[#243023] outline-none focus:border-[#2F6E3E]';
const primaryBtn =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full bg-[#384536] px-4 text-sm font-black text-[#FAF7F2] transition active:scale-95 disabled:opacity-50';
const quietBtn =
  'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full px-3 text-sm font-black text-[#576855] transition active:scale-95 disabled:opacity-50';
const iconBtn =
  'flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full text-[#576855] transition active:scale-95 disabled:opacity-50';

interface PinFormProps {
  ar: boolean;
  initialNote: string;
  initialDate: string;
  hasPhoto: boolean;
  busy: boolean;
  submitLabel: string;
  onSubmit: (note: string, date: string, photo: File | null, removePhoto: boolean) => void;
  onCancel: () => void;
}

function PinForm({
  ar, initialNote, initialDate, hasPhoto, busy, submitLabel, onSubmit, onCancel,
}: PinFormProps) {
  const [note, setNote] = useState(initialNote);
  const [date, setDate] = useState(initialDate);
  const [photo, setPhoto] = useState<File | null>(null);
  const [removePhoto, setRemovePhoto] = useState(false);
  return (
    <div className="space-y-2.5 rounded-2xl border border-[#384536]/15 bg-white/60 p-3">
      <label className="block">
        <span className="sr-only">{ar ? 'الملاحظة' : 'Note'}</span>
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value.slice(0, SCOUTING_NOTE_MAX_CHARS))}
          rows={2}
          maxLength={SCOUTING_NOTE_MAX_CHARS}
          placeholder={ar ? 'شفت إيه هنا؟ اصفرار، دودة، عطش…' : 'What did you see here? Yellowing, pests, dry patch…'}
          className={`${inputCls} resize-none`}
          dir="auto"
        />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-xs font-bold text-[#576855]">
          {ar ? 'التاريخ' : 'Date'}
          <input
            type="date"
            value={date}
            max={todayIso()}
            onChange={(e) => setDate(e.target.value)}
            className="min-h-11 rounded-xl border border-[#384536]/20 bg-white/80 px-2 text-sm font-semibold text-[#243023] outline-none focus:border-[#2F6E3E]"
          />
        </label>
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border border-[#384536]/20 bg-white/80 px-3 text-xs font-black text-[#384536]">
          {photo
            ? (ar ? 'صورة مختارة ✓' : 'Photo chosen ✓')
            : hasPhoto
              ? (ar ? 'غيّر الصورة' : 'Replace photo')
              : (ar ? 'أضف صورة' : 'Add photo')}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            className="sr-only"
            onChange={(e) => {
              setPhoto(e.target.files?.[0] || null);
              setRemovePhoto(false);
            }}
          />
        </label>
        {hasPhoto && !photo && (
          <button
            type="button"
            onClick={() => setRemovePhoto((v) => !v)}
            aria-pressed={removePhoto}
            className={`inline-flex min-h-11 items-center rounded-full px-3 text-xs font-black transition active:scale-95 ${
              removePhoto ? 'bg-[#A8382B] text-[#FAF7F2]' : 'text-[#A8382B]'
            }`}
          >
            {ar ? 'احذف الصورة' : 'Remove photo'}
          </button>
        )}
      </div>
      <div className="flex items-center gap-1">
        <button
          type="button"
          disabled={busy}
          onClick={() => onSubmit(note, date, photo, removePhoto)}
          className={primaryBtn}
        >
          <CheckIcon className="h-4 w-4" />
          {busy ? (ar ? 'بيحفظ…' : 'Saving…') : submitLabel}
        </button>
        <button type="button" disabled={busy} onClick={onCancel} className={quietBtn}>
          {ar ? 'إلغاء' : 'Cancel'}
        </button>
        <span className="ms-auto text-[11px] font-bold text-[#576855]" dir="ltr">
          {note.length}/{SCOUTING_NOTE_MAX_CHARS}
        </span>
      </div>
    </div>
  );
}

export function ScoutingPinsPanel({
  lang, fieldId, scout,
}: {
  lang: Language;
  fieldId: string;
  scout: ScoutingState;
}) {
  const ar = lang === 'ar';
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLLIElement>());

  // A pin tapped on the map highlights its row; bring the row into view.
  useEffect(() => {
    if (!scout.selectedId) return;
    rowRefs.current.get(scout.selectedId)?.scrollIntoView({
      behavior: 'smooth', block: 'nearest',
    });
  }, [scout.selectedId]);

  const error = errorText(scout.errorCode, ar);

  return (
    <section
      ref={scout.sectionRef}
      aria-label={ar ? 'نقاط المعاينة' : 'Scouting pins'}
      className="scroll-mt-20"
    >
      <div className="flex items-center gap-2">
        <MapPinIcon className="h-5 w-5 shrink-0 text-[#B87314]" />
        <h2 className="text-base font-black text-[#243023]">
          {ar ? 'نقاط المعاينة' : 'Scouting pins'}
        </h2>
        {scout.pins.length > 0 && (
          <span className="text-xs font-bold text-[#576855]">({scout.pins.length})</span>
        )}
        <button
          type="button"
          onClick={() => scout.setAddMode(!scout.addMode)}
          aria-pressed={scout.addMode}
          className={`ms-auto ${scout.addMode ? quietBtn : primaryBtn}`}
        >
          {scout.addMode
            ? (ar ? 'إلغاء' : 'Cancel')
            : (ar ? '+ نقطة' : '+ Pin')}
        </button>
      </div>

      {scout.addMode && (
        <p className="mt-1 text-xs font-bold text-[#B87314]" aria-live="polite">
          {ar
            ? 'المس مكان الملاحظة على الخريطة فوق.'
            : 'Tap the spot you noticed on the map above.'}
        </p>
      )}
      {error && (
        <p className="mt-2 text-xs font-bold text-[#A8382B]" role="alert">{error}</p>
      )}

      {scout.pendingTap && (
        <div className="mt-3">
          <PinForm
            ar={ar}
            initialNote=""
            initialDate={todayIso()}
            hasPhoto={false}
            busy={scout.busy}
            submitLabel={ar ? 'احفظ النقطة' : 'Save pin'}
            onSubmit={(note, date, photo) => { void scout.create(note, date, photo); }}
            onCancel={scout.cancelPending}
          />
        </div>
      )}

      {scout.loading ? (
        <p className="mt-2 text-xs font-bold text-[#576855]" aria-live="polite">
          {ar ? 'بيجيب النقاط…' : 'Loading pins…'}
        </p>
      ) : scout.pins.length === 0 && !scout.pendingTap ? (
        <p className="mt-1 text-xs font-semibold text-[#576855]">
          {ar
            ? 'لسه مفيش نقاط — سجّل اللي بتشوفه في الحقل بمكانه وتاريخه.'
            : 'No pins yet — record what you see in the field, with its place and date.'}
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-[#384536]/10">
          {scout.pins.map((pin) => {
            const selected = scout.selectedId === pin.id;
            return (
              <li
                key={pin.id}
                ref={(el) => {
                  if (el) rowRefs.current.set(pin.id, el);
                  else rowRefs.current.delete(pin.id);
                }}
                className={`py-2 ${selected ? 'rounded-xl bg-[#FBF0D3]/70 px-2' : ''}`}
              >
                {editingId === pin.id ? (
                  <PinForm
                    ar={ar}
                    initialNote={pin.note}
                    initialDate={pin.observedAt.slice(0, 10)}
                    hasPhoto={pin.hasPhoto}
                    busy={scout.busy}
                    submitLabel={ar ? 'احفظ التعديل' : 'Save changes'}
                    onSubmit={(note, date, photo, removePhoto) => {
                      void scout.update(pin, note, date, photo, removePhoto)
                        .then((ok) => { if (ok) setEditingId(null); });
                    }}
                    onCancel={() => setEditingId(null)}
                  />
                ) : confirmingId === pin.id ? (
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-sm font-black text-[#A8382B]">
                      {ar ? 'تحذف النقطة دي؟' : 'Delete this pin?'}
                    </span>
                    <button
                      type="button"
                      disabled={scout.busy}
                      onClick={() => {
                        void scout.remove(pin).then((ok) => {
                          if (ok) setConfirmingId(null);
                        });
                      }}
                      className="inline-flex min-h-11 items-center rounded-full bg-[#A8382B] px-4 text-sm font-black text-[#FAF7F2] transition active:scale-95 disabled:opacity-50"
                    >
                      {ar ? 'احذف' : 'Delete'}
                    </button>
                    <button
                      type="button"
                      disabled={scout.busy}
                      onClick={() => setConfirmingId(null)}
                      className={quietBtn}
                    >
                      {ar ? 'تراجع' : 'Keep'}
                    </button>
                  </div>
                ) : (
                  <div className="flex items-start gap-2">
                    {pin.hasPhoto && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={scoutingApi.photoUrl(fieldId, pin)}
                        alt={ar ? 'صورة النقطة' : 'Pin photo'}
                        loading="lazy"
                        className="mt-0.5 h-12 w-12 shrink-0 rounded-xl object-cover"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => scout.select(selected ? null : pin.id)}
                      aria-pressed={selected}
                      className="min-w-0 flex-1 text-start"
                    >
                      <span className="block break-words text-sm font-bold text-[#243023]" dir="auto">
                        {pin.note || (ar ? 'بدون ملاحظة' : 'No note')}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] font-bold text-[#576855]">
                        <span>{formatDate(pin.observedAt, ar)}</span>
                        {pin.insideField === false && (
                          <span className="text-[#B87314]">
                            {ar
                              ? `بره حدود الحقل (${pin.distanceToFieldM} م)`
                              : `Outside field boundary (${pin.distanceToFieldM} m)`}
                          </span>
                        )}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={ar ? 'عدّل النقطة' : 'Edit pin'}
                      onClick={() => { setEditingId(pin.id); setConfirmingId(null); }}
                      className={iconBtn}
                    >
                      <PencilIcon className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      aria-label={ar ? 'احذف النقطة' : 'Delete pin'}
                      onClick={() => { setConfirmingId(pin.id); setEditingId(null); }}
                      className={iconBtn}
                    >
                      <TrashIcon className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
