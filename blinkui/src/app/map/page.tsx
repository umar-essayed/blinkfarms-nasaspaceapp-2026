'use client';

// Map page: current field at full width, with boundary provenance, area
// source, and save date next to it. Drawing/editing here saves the custom
// field; samples stay labelled samples and are never edited into "yours"
// silently — drawing over a sample creates your own field explicitly.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { DEMO_FIELDS, calculatePolygonAreaFeddan, type LatLon } from '@/lib/fieldPresets';
import { SatelliteIcon } from '@/components/Icons';
import {
  readCustomField,
  readSelectedPresetId,
  type CustomFieldResult,
} from '@/lib/flow';
import { accountApi, type AccountField } from '@/lib/accountClient';
import {
  accountPolygon,
  adoptAccountFieldToDevice,
  bootFieldSelection,
  clearDeviceFieldAndWizard,
  currentOwnerKey,
  fieldSaveErrorMessage,
  newClientFieldId,
  readDeviceFieldState,
  saveBoundaryToAccount,
} from '@/lib/fieldSync';
import { AppHeader, MobileNav, PageLoading, useAppGate } from '@/components/AppNav';
import { areaUnitLabel, formatAreaValue } from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';

const SplitFieldMap = dynamic(() => import('@/components/SplitFieldMap'), {
  ssr: false,
  loading: () => (
    <div className="w-full aspect-[16/9] min-h-[220px] max-h-[520px] rounded-3xl bg-neutral-900 animate-pulse flex flex-col items-center justify-center text-xs font-semibold text-neutral-400 gap-2" role="status" aria-busy="true">
      <SatelliteIcon className="w-8 h-8 animate-spin" />
      <span>تحميل الخريطة…</span>
    </div>
  ),
});

export default function MapPage() {
  const { ready, lang } = useAppGate('/map');
  const ar = lang === 'ar';
  const areaUnit = useAreaUnit();
  const [custom, setCustom] = useState<CustomFieldResult>({ kind: 'none' });
  const [selected, setSelected] = useState<string | null>(null);
  const [notice, setNotice] = useState<React.ReactNode | null>(null);
  // Account record on screen (null = sample / device-only legacy).
  const [accountField, setAccountField] = useState<AccountField | null>(null);
  const clientFieldIdRef = useRef<string | null>(null);

  // Same boot rule as dashboard/chat: owned device field refreshed or
  // ghost-cleaned, else newest account field, else labelled sample.
  // Another user's device field never shows here.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    (async () => {
      const { decision } = await bootFieldSelection({
        allowSampleFallback: true,
      });
      if (cancelled) return;
      if (decision.kind === 'account') {
        setAccountField(decision.field);
        setSelected('custom');
        const device = readDeviceFieldState();
        setCustom(
          device.ownerTag && device.ownerTag !== currentOwnerKey()
            ? { kind: 'none' }
            : readCustomField());
      } else if (decision.kind === 'device') {
        setAccountField(decision.accountField);
        setSelected('custom');
        setCustom(readCustomField());
      } else {
        setAccountField(null);
        setCustom({ kind: 'none' });
        setSelected(decision.kind === 'sample' ? decision.presetId : null);
      }
    })();
    return () => { cancelled = true; };
  }, [ready]);

  const sample = useMemo(
    () => DEMO_FIELDS.find((f) => f.id === selected),
    [selected]
  );
  const accountPoly = accountField ? accountPolygon(accountField) : null;
  const isCustom =
    selected === 'custom' && (custom.kind === 'ok' || accountField !== null);
  const customPolygon = accountPoly ??
    (custom.kind === 'ok' ? custom.field.polygon : null);

  if (!ready) return <PageLoading lang={lang} />;

  const center: LatLon = customPolygon
    ? [
        customPolygon.reduce((a, p) => a + p[0], 0) / customPolygon.length,
        customPolygon.reduce((a, p) => a + p[1], 0) / customPolygon.length,
      ]
    : accountField
      ? [accountField.latitude, accountField.longitude]
      : sample
        ? sample.coordinates
        : [30.85, 31.05];
  const polygon = isCustom ? customPolygon ?? undefined : sample?.polygonBoundary;
  const fieldName = isCustom
    ? accountField?.name ||
      (custom.kind === 'ok' ? custom.field.name : null) ||
      (ar ? 'حقلّي' : 'My field')
    : sample
      ? ar ? sample.nameAr : sample.nameEn
      : ar ? 'لا حقل مختار' : 'No field selected';

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] pb-24 sm:pb-12 w-full max-w-full overflow-x-hidden font-sans select-none">
      <AppHeader active="fields" lang={lang} />
      <main className="w-full min-w-0 pt-6 lg:pt-8 pb-16">
        {/* Text stays in the readable column; the map below is full-bleed
            edge to edge (r15, same rule as dashboard/all-fields maps). */}
        <div className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 w-full min-w-0">
        <div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-[#243023]">{ar ? 'خريطة الحقل' : 'Field map'}</h1>
          <p className="mt-1.5 text-sm font-bold text-[#576855]">
            <bdi>{fieldName}</bdi>
            {polygon && (
              <>
                {' · '}
                <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums font-black text-[#2F6E3E]">
                  {formatAreaValue(calculatePolygonAreaFeddan(polygon), areaUnit)}
                </span>{' '}
                {areaUnitLabel(areaUnit, ar)}
              </>
            )}
          </p>
          {/* One plain provenance line — no capsule row. */}
          <p className="mt-1 text-[13px] font-black">
            {isCustom && (
              <span className="text-[#2F6E3E]">{ar ? 'رسمك' : 'Your drawing'}</span>
            )}
            {sample && !isCustom && (
              <span className="text-[#B87314]">{ar ? 'عينة — مش رسمية' : 'Sample — not official'}</span>
            )}
            {(isCustom || sample) && <span className="text-[#7E907C]">{' · '}</span>}
            <span className="text-[#576855]">
              {ar
                ? 'قمر صناعي افتراضيًا — بدّل الأساس والطبقات من زرار الطبقات'
                : 'Satellite by default — switch basemap and layers from the layers button'}
            </span>
          </p>
        </div>

        {custom.kind === 'corrupt' && (
          <div className="mt-5 border-t border-[#384536]/10 pt-4" role="alert">
            <p className="font-black text-[#A8382B]">{ar ? 'بيانات الحقل تالفة' : 'Field data is corrupt'}</p>
            <p className="mt-1 text-sm text-[#576855]">
              {ar ? 'مش هيتعرض. امسحه وارسم من جديد.' : 'It will not be shown. Clear and redraw.'}
            </p>
            <button
              type="button"
              className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/15 text-[#A8382B] text-xs font-bold active:scale-95 transition-all mt-3"
              onClick={() => {
                clearDeviceFieldAndWizard(readDeviceFieldState());
                setCustom({ kind: 'none' });
                setSelected(readSelectedPresetId());
              }}
            >
              {ar ? 'امسحها' : 'Clear it'}
            </button>
          </div>
        )}

        {!isCustom && !sample && custom.kind !== 'corrupt' && (
          <div className="mt-5 border-t border-[#384536]/10 pt-4">
            <p className="font-black text-[#243023]">{ar ? 'مفيش حقل مختار' : 'No field selected'}</p>
            <p className="mt-1 text-sm text-[#576855]">
              {ar
                ? 'نقطة بداية قرب طنطا بس.'
                : 'Just a starting point near Tanta.'}
            </p>
            <div className="mt-4 flex gap-2 flex-wrap">
              <Link href="/fields/new" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all">{ar ? 'ارسم حدودي' : 'Draw boundary'}</Link>
              <Link href="/fields" className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-white hover:bg-[#EDE6D9] text-[#243023] text-xs font-bold border border-[#384536]/10 shadow-xs active:scale-95 transition-all">{ar ? 'حقولي' : 'My fields'}</Link>
            </div>
          </div>
        )}

        {notice && (
          <p className="mt-4 text-xs font-bold text-[#2F6E3E]" role="status">{notice}</p>
        )}

        </div>

        <div className="mt-5 w-full min-w-0">
          <SplitFieldMap
            lat={center[0]}
            lon={center[1]}
            fieldName={fieldName}
            lang={lang}
            polygonBoundary={polygon}
            boundaryProvenance={isCustom ? 'user_drawn' : sample ? 'illustrative_sample' : 'unknown'}
            subParcels={sample && !isCustom ? sample.internalSubParcels : undefined}
            onLocationChange={() => {
              /* Point moves are orientation only; they never create a boundary. */
            }}
            onCustomPolygonChange={async (coords) => {
              // One step: server first (validation + derived area),
              // then device copy with the account id. Editing the
              // current record PATCHes it; drawing over a sample
              // creates a new field. Failure saves nothing.
              const editingId = isCustom ? accountField?.id ?? null : null;
              if (!editingId && !clientFieldIdRef.current) {
                clientFieldIdRef.current = newClientFieldId();
              }
              try {
                const field = await saveBoundaryToAccount({
                  polygon: coords,
                  name: editingId
                    ? fieldName
                    : ar ? 'حقلّي' : 'My field',
                  accountFieldId: editingId,
                  clientFieldId: clientFieldIdRef.current ?? undefined,
                });
                clientFieldIdRef.current = null;
                setAccountField(field);
                setCustom(
                  readDeviceFieldState().ownerTag &&
                  readDeviceFieldState().ownerTag !== currentOwnerKey()
                    ? { kind: 'none' }
                    : readCustomField());
                setSelected('custom');
                const savedPolygon = accountPolygon(field) ?? coords;
                setNotice(
                  ar ? (
                    <>
                      اتحفظت في حسابك (<span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{savedPolygon.length}</span> نقاط،{' '}
                      <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{formatAreaValue(field.areaFeddan ?? 0, areaUnit)}</span> {areaUnitLabel(areaUnit, true)}).
                    </>
                  ) : (
                    <>
                      Saved to your account (
                      <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{savedPolygon.length}</span> points,{' '}
                      <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">{formatAreaValue(field.areaFeddan ?? 0, areaUnit)}</span> {areaUnitLabel(areaUnit, false)}).
                    </>
                  )
                );
              } catch (err) {
                setNotice(fieldSaveErrorMessage(err, ar));
              }
            }}
            onBoundaryClear={
              isCustom
                ? async () => {
                    // Unlink boundary from the record (server first);
                    // the field itself stays. Device-only legacy copy
                    // clears locally and explicitly.
                    if (accountField) {
                      const { status, data } = await accountApi
                        .updateField(accountField.id, { polygon: null })
                        .catch(() => ({ status: 0, data: {} as { field?: AccountField } }));
                      if (status !== 200 || !data.field) {
                        setNotice(
                          ar
                            ? 'ما اتمسحتش الحدود — جرّب تاني.'
                            : 'Boundary was not cleared — retry.');
                        return;
                      }
                      adoptAccountFieldToDevice(data.field);
                      setAccountField(data.field);
                      setCustom(
                        readDeviceFieldState().ownerTag &&
                        readDeviceFieldState().ownerTag !== currentOwnerKey()
                          ? { kind: 'none' }
                          : readCustomField());
                      setNotice(
                        ar ? 'اتمسحت الحدود — الحقل باقي.' : 'Boundary cleared — the field remains.');
                    } else {
                      clearDeviceFieldAndWizard(readDeviceFieldState());
                      setCustom({ kind: 'none' });
                      setSelected(null);
                      setNotice(ar ? 'اتمسحت الحدود.' : 'Boundary cleared.');
                    }
                  }
                : undefined
            }
          />
        </div>

        <div className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 w-full min-w-0">
        <dl className="mt-5 border-t border-[#384536]/10 grid grid-cols-2 sm:grid-cols-4 text-sm">
          {(
            [
              [
                ar ? 'الحدود' : 'Boundary',
                isCustom ? (ar ? 'رسمك' : 'Yours') : sample ? (ar ? 'عينة يدوية' : 'Hand-drawn sample') : '—',
              ],
              [
                ar ? 'اتحفظت' : 'Saved',
                isCustom && custom.kind === 'ok' && custom.field.savedAt ? (
                  <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                    {new Date(custom.field.savedAt).toLocaleDateString('en-GB', {
                      year: 'numeric',
                      month: '2-digit',
                      day: '2-digit',
                    })}
                  </span>
                ) : ar ? (
                  'غير مسجل'
                ) : (
                  'Not recorded'
                ),
              ],
              [
                ar ? 'الأساس' : 'Basemap',
                ar ? 'قمر / هجين / شوارع / تضاريس' : 'Satellite / hybrid / streets / topo',
              ],
              [
                ar ? 'الطبقات' : 'Layers',
                ar ? 'خضرة · رطوبة · طين · طرق' : 'Greenness · moisture · clay · roads',
              ],
            ] as [string, React.ReactNode][]
          ).map(([k, v]) => (
            <div key={k} className="py-3 pe-4 min-w-0">
              <dt className="text-[11px] font-bold text-[#7E907C]">{k}</dt>
              <dd className="font-black text-[#243023] mt-1">{v}</dd>
            </div>
          ))}
        </dl>
        </div>
      </main>
      <MobileNav active="fields" lang={lang} />
    </div>
  );
}
