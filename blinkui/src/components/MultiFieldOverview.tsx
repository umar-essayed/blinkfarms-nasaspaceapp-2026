'use client';

// Multi-field overview (r14): every account field on ONE map, coloured by
// its real irrigation decision, plus a clean priority comparison list.
// Lives inside /fields behind a list/map toggle — no new nav item.
//
// Performance contract (declared in the UI): decisions are assessed in
// pages of OVERVIEW_PAGE_SIZE with OVERVIEW_CONCURRENCY requests in
// flight, each field settling on its own (one failure never drops the
// rest), and every copy rides the declared-TTL decision cache whose age
// is shown. Boundaries for all fields draw immediately; fields beyond
// the assessed page stay neutral «لسه ما اتقيّمش» until asked for.

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import 'leaflet/dist/leaflet.css';
import type { AccountField } from '@/lib/accountClient';
import {
  calculatePolygonAreaFeddan,
  isValidCoordinate,
  polygonCentroid,
  type LatLon,
} from '@/lib/fieldPresets';
import { accountPolygon } from '@/lib/fieldSync';
import { fieldCropLabel, parseFieldCrop } from '@/lib/flow';
import { latestMeasurement } from '@/lib/fieldMeasurement';
import {
  fetchLiveDecisionFromPython,
  peekLiveDecision,
  type LiveDecisionParams,
} from '@/lib/pythonBridgeClient';
import {
  OVERVIEW_CONCURRENCY,
  OVERVIEW_MAX_DRAWN,
  OVERVIEW_PAGE_SIZE,
  PENDING_SUMMARY,
  STATUS_META,
  boundsOf,
  compareByPriority,
  nextPageRange,
  reasonLabel,
  runBounded,
  summarizeDecision,
  unavailableSummary,
  type FieldSummary,
} from '@/lib/multiField';
import { TILE_SOURCES, tileProxyUrl } from '@/lib/gis';
import { fmtDisplayDate } from '@/lib/i18n';
import { areaUnitLabel, formatAreaValue } from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';
import { CheckIcon, DropletsIcon, LeafIcon, MapIcon, RefreshIcon, XIcon } from './Icons';

interface PreparedField {
  field: AccountField;
  polygon: LatLon[] | null;
  center: LatLon | null;
  areaFeddan: number | null;
  cropLabel: string | null;
  params: LiveDecisionParams | null;
}

function prepare(field: AccountField, ar: boolean): PreparedField {
  const rawPolygon = accountPolygon(field);
  const polygon =
    rawPolygon &&
    rawPolygon.every(
      (p) => Array.isArray(p) && isValidCoordinate(p[0], p[1])
    )
      ? rawPolygon
      : null;
  const centroid = polygon ? polygonCentroid(polygon) : null;
  const center: LatLon | null =
    centroid ??
    (isValidCoordinate(field.latitude, field.longitude)
      ? [field.latitude, field.longitude]
      : null);
  const areaFeddan = polygon
    ? calculatePolygonAreaFeddan(polygon)
    : field.areaFeddan;
  const { cropId, plantingDate } = parseFieldCrop(field.wizard);
  const wizard =
    field.wizard && typeof field.wizard === 'object'
      ? (field.wizard as { fieldMeasurements?: unknown })
      : null;
  const params: LiveDecisionParams | null = center
    ? {
        lat: center[0],
        lon: center[1],
        cropId: cropId ?? undefined,
        plantingDate: plantingDate ?? undefined,
        areaFeddan: areaFeddan ?? undefined,
        polygonBoundary: polygon ?? undefined,
        // Same dated measurement the dashboard applies, so the overview
        // never contradicts the field's own decision.
        fieldMeasurement: latestMeasurement(wizard?.fieldMeasurements),
      }
    : null;
  return {
    field,
    polygon,
    center,
    areaFeddan,
    cropLabel: fieldCropLabel(cropId, ar),
    params,
  };
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export default function MultiFieldOverview({
  fields,
  lang,
  onOpenField,
}: {
  fields: AccountField[];
  lang: 'ar' | 'en';
  onOpenField: (field: AccountField) => void;
}) {
  const ar = lang === 'ar';
  const areaUnit = useAreaUnit();
  const [summaries, setSummaries] = useState<Record<string, FieldSummary>>({});
  const [assessed, setAssessed] = useState(0);
  const [busy, setBusy] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<'priority' | 'name'>('priority');

  const prepared = useMemo(
    () => fields.map((f) => prepare(f, ar)),
    [fields, ar]
  );
  const signature = useMemo(
    () => fields.map((f) => `${f.id}:${f.updatedAt}`).join('|'),
    [fields]
  );
  const runRef = useRef(0);

  const assessRange = useCallback(
    async (start: number, end: number, force = false) => {
      const run = runRef.current;
      const slice = prepared.slice(start, end);
      if (!slice.length) return;
      setBusy(true);
      await runBounded(
        slice,
        OVERVIEW_CONCURRENCY,
        async (item) => {
          if (!item.params || !item.center) {
            return unavailableSummary('no_location');
          }
          // Instant declared-age copy first paint, fresh fetch replaces.
          if (!force) {
            const peeked = peekLiveDecision(item.params);
            if (peeked && runRef.current === run) {
              const s = summarizeDecision(peeked, {
                lat: item.center[0],
                lon: item.center[1],
                areaFeddan: item.areaFeddan ?? 0,
                fieldName: item.field.name,
              });
              setSummaries((prev) => ({ ...prev, [item.field.id]: s }));
            }
          }
          const res = await fetchLiveDecisionFromPython({
            ...item.params,
            forceRefresh: force || undefined,
          });
          return summarizeDecision(res, {
            lat: item.center[0],
            lon: item.center[1],
            areaFeddan: item.areaFeddan ?? 0,
            fieldName: item.field.name,
          });
        },
        (index, result) => {
          if (runRef.current !== run) return;
          const id = slice[index].field.id;
          setSummaries((prev) => ({
            ...prev,
            [id]: result.ok ? result.value : unavailableSummary('engine'),
          }));
        }
      );
      if (runRef.current === run) {
        setAssessed((prev) => Math.max(prev, end));
        setBusy(false);
      }
    },
    [prepared]
  );

  // First page on mount / when the field set changes; the rest is a
  // declared button, never 20 silent requests.
  useEffect(() => {
    runRef.current += 1;
    setSummaries({});
    setAssessed(0);
    setSelectedId(null);
    const { start, end } = nextPageRange(prepared.length, 0);
    void assessRange(start, end);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const summaryOf = useCallback(
    (id: string): FieldSummary => summaries[id] ?? PENDING_SUMMARY,
    [summaries]
  );

  // --- Leaflet map -----------------------------------------------------------
  const mapElRef = useRef<HTMLDivElement | null>(null);
  const leafletRef = useRef<any>(null);
  const mapRef = useRef<any>(null);
  const layerGroupRef = useRef<any>(null);
  const fittedForRef = useRef<string>('');
  const [mapReady, setMapReady] = useState(0);

  useEffect(() => {
    let cancelled = false;
    import('leaflet').then((mod) => {
      if (cancelled || !mapElRef.current || mapRef.current) return;
      const L = (mod as any).default || mod;
      leafletRef.current = L;
      const map = L.map(mapElRef.current, {
        zoomControl: false,
        attributionControl: true,
        scrollWheelZoom: true,
      });
      map.attributionControl?.setPrefix(false);
      mapRef.current = map;
      L.tileLayer(tileProxyUrl('imagery'), {
        maxZoom: 19,
        maxNativeZoom: TILE_SOURCES.imagery.maxNativeZoom,
        attribution: TILE_SOURCES.imagery.attribution,
        keepBuffer: 2,
      }).addTo(map);
      layerGroupRef.current = L.layerGroup().addTo(map);
      setMapReady((n) => n + 1);
    });
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  const drawn = useMemo(
    () => prepared.slice(0, OVERVIEW_MAX_DRAWN),
    [prepared]
  );
  const bounds = useMemo(
    () =>
      boundsOf(
        drawn.flatMap((p) => [
          ...(p.polygon ?? []),
          ...(p.center ? [p.center] : []),
        ])
      ),
    [drawn]
  );

  const fitAll = useCallback(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!L || !map || !bounds) return;
    if (bounds.south === bounds.north && bounds.west === bounds.east) {
      map.setView([bounds.south, bounds.west], 15);
      return;
    }
    map.fitBounds(
      L.latLngBounds([bounds.south, bounds.west], [bounds.north, bounds.east]),
      { padding: [36, 36], maxZoom: 16 }
    );
  }, [bounds]);

  // Draw boundaries + status dots; refit only when the field set changes,
  // never on a status update (the farmer may be looking somewhere).
  useEffect(() => {
    const L = leafletRef.current;
    const group = layerGroupRef.current;
    if (!L || !group) return;
    group.clearLayers();
    for (const item of drawn) {
      const summary = summaryOf(item.field.id);
      const meta = STATUS_META[summary.status];
      const selected = item.field.id === selectedId;
      if (item.polygon) {
        const shape = L.polygon(item.polygon, {
          color: meta.color,
          weight: selected ? 4 : 2.5,
          fillColor: meta.color,
          fillOpacity: summary.status === 'pending' ? 0.08 : 0.32,
          dashArray:
            summary.status === 'pending' || summary.status === 'unavailable'
              ? '6 5'
              : undefined,
        }).addTo(group);
        shape.bindTooltip(escapeHtml(item.field.name), { direction: 'top' });
        shape.on('click', () => setSelectedId(item.field.id));
      }
      if (item.center) {
        // Always-visible status dot: when fields are far apart the fitted
        // boundary is a speck, the dot (44px touch target) still reads.
        const icon = L.divIcon({
          className: 'bf-multifield-dot',
          html:
            `<div style="width:44px;height:44px;display:flex;align-items:center;justify-content:center">` +
            `<div style="width:${selected ? 22 : 18}px;height:${selected ? 22 : 18}px;` +
            `background:${meta.color};border:3px solid #FAF7F2;border-radius:50%;` +
            `box-shadow:0 2px 8px rgba(0,0,0,.45)"></div></div>`,
          iconSize: [44, 44],
          iconAnchor: [22, 22],
        });
        const marker = L.marker(item.center, {
          icon,
          keyboard: false,
          title: item.field.name,
        }).addTo(group);
        marker.on('click', () => setSelectedId(item.field.id));
      }
    }
    if (fittedForRef.current !== signature) {
      fittedForRef.current = signature;
      fitAll();
    }
  }, [drawn, summaryOf, selectedId, signature, fitAll, mapReady]);

  const selectAndFly = (item: PreparedField) => {
    setSelectedId(item.field.id);
    const map = mapRef.current;
    if (map && item.center) {
      map.flyTo(item.center, Math.max(map.getZoom() ?? 15, 15), {
        duration: 0.8,
      });
    }
    mapElRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const selected = prepared.find((p) => p.field.id === selectedId) ?? null;
  const remaining = Math.max(0, prepared.length - assessed);
  const assessedCount = prepared.filter(
    (p) => summaryOf(p.field.id).status !== 'pending'
  ).length;

  const rows = useMemo(() => {
    const list = prepared.map((item) => ({
      item,
      name: item.field.name,
      summary: summaryOf(item.field.id),
    }));
    if (sortMode === 'name') {
      list.sort((a, b) => a.name.localeCompare(b.name, ar ? 'ar' : 'en'));
    } else {
      list.sort(compareByPriority);
    }
    return list;
  }, [prepared, summaryOf, sortMode, ar]);

  const ageText = (summary: FieldSummary): string | null => {
    if (summary.status === 'pending') return null;
    const date = fmtDisplayDate(summary.generatedAtUtc, lang);
    const mins = Math.round(summary.cacheAgeSec / 60);
    const age =
      summary.cacheAgeSec < 60
        ? ar
          ? 'من أقل من دقيقة'
          : 'under a minute ago'
        : ar
          ? `من ${mins} دقيقة`
          : `${mins} min ago`;
    const stale = summary.cacheStale
      ? ar
        ? ' · نسخة قديمة وبتتحدث'
        : ' · older copy, refreshing'
      : '';
    return date
      ? `${ar ? 'آخر تحديث' : 'Updated'} ${date} · ${age}${stale}`
      : `${ar ? 'آخر تحديث' : 'Updated'} ${age}${stale}`;
  };

  const ndviText = (summary: FieldSummary): string | null => {
    if (!summary.ndvi) return null;
    const scene = fmtDisplayDate(summary.ndvi.sceneAt, lang);
    const age =
      summary.ndvi.ageDays !== null
        ? ar
          ? `من ${Math.round(summary.ndvi.ageDays)} يوم`
          : `${Math.round(summary.ndvi.ageDays)}d old`
        : null;
    const basis =
      summary.ndvi.basis === 'polygon_mean'
        ? ar
          ? 'متوسط الحقل'
          : 'field mean'
        : ar
          ? 'نقطة'
          : 'point';
    return [scene, age, basis].filter(Boolean).join(' · ');
  };

  // Full-bleed map (عمور, r15): the map spans the viewport edge to edge,
  // no box/border/radius — same rule as the dashboard map. Everything
  // that is text (status, legend, card, comparison) stays in the page's
  // readable column.
  const wrap = 'mx-auto w-full max-w-7xl xl:max-w-[1400px] px-4 sm:px-6 lg:px-8';

  return (
    <section aria-label={ar ? 'كل الحقول على خريطة واحدة' : 'All fields on one map'}>
      {/* One quiet status line: how much is assessed, and the rest is a
          declared tap — not a silent burst of requests. */}
      <div className={`${wrap} flex flex-wrap items-center gap-2`}>
        <p className="text-xs font-bold text-[#576855]" role="status" aria-live="polite">
          {ar
            ? `اتقيّم ${assessedCount} من ${prepared.length} حقل`
            : `Assessed ${assessedCount} of ${prepared.length} fields`}
          {busy ? (ar ? ' · بيقيّم…' : ' · assessing…') : ''}
        </p>
        {remaining > 0 && !busy && (
          <button
            type="button"
            className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#EDE6D9] hover:bg-[#E4DBCB] text-[#243023] text-xs font-bold active:scale-95 transition-all"
            onClick={() => {
              const { start, end } = nextPageRange(prepared.length, assessed);
              void assessRange(start, end);
            }}
          >
            {ar
              ? `قيّم اللي بعده (${Math.min(OVERVIEW_PAGE_SIZE, remaining)} من ${remaining} باقي)`
              : `Assess next ${Math.min(OVERVIEW_PAGE_SIZE, remaining)} (${remaining} left)`}
          </button>
        )}
      </div>

      {/* isolate: Leaflet panes/controls stay under the sticky header. */}
      <div className="relative z-0 isolate mt-3">
        <div
          ref={mapElRef}
          role="img"
          aria-label={
            ar
              ? 'خريطة حدود كل حقولك، لون كل حقل حسب قرار الري'
              : 'Map of all your field boundaries, coloured by irrigation decision'
          }
          className="h-[52dvh] min-h-[320px] w-full overflow-hidden bg-[#EDE6D9] z-0"
        />
        <div className="absolute top-3 end-3 z-[500] flex flex-col gap-2">
          <button
            type="button"
            aria-label={ar ? 'قرّب' : 'Zoom in'}
            className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#FAF7F2]/95 text-lg font-black text-[#243023] shadow active:scale-95 transition-all"
            onClick={() => mapRef.current?.zoomIn()}
          >
            +
          </button>
          <button
            type="button"
            aria-label={ar ? 'بعّد' : 'Zoom out'}
            className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#FAF7F2]/95 text-lg font-black text-[#243023] shadow active:scale-95 transition-all"
            onClick={() => mapRef.current?.zoomOut()}
          >
            −
          </button>
          <button
            type="button"
            aria-label={ar ? 'اظهر كل الحقول' : 'Show all fields'}
            title={ar ? 'اظهر كل الحقول' : 'Show all fields'}
            className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#FAF7F2]/95 text-[#243023] shadow active:scale-95 transition-all"
            onClick={fitAll}
          >
            <MapIcon className="w-5 h-5" size={20} />
          </button>
        </div>
      </div>

      {/* Legend: one dot + one word per state, nothing more. */}
      <div className={wrap}>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1" aria-label={ar ? 'معنى الألوان' : 'Colour legend'}>
        {(['irrigate_soon', 'plan_irrigation', 'on_schedule', 'estimate', 'unavailable', 'pending'] as const)
          .filter((status) =>
            prepared.some((item) => summaryOf(item.field.id).status === status)
          )
          .map(
          (status) => (
            <li key={status} className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#576855]">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 rounded-full border border-white shadow"
                style={{ background: STATUS_META[status].color }}
              />
              {ar ? STATUS_META[status].labelAr : STATUS_META[status].labelEn}
            </li>
          )
        )}
      </ul>
      {bounds?.wide && (
        <p className="mt-1 text-[11px] font-bold text-[#576855]">
          {ar
            ? 'الحقول بعيدة عن بعض — دوس على حقل في القائمة تحت عشان تقرّب له.'
            : 'Fields are far apart — tap a field below to zoom to it.'}
        </p>
      )}
      {prepared.length > OVERVIEW_MAX_DRAWN && (
        <p className="mt-1 text-[11px] font-bold text-[#8A5A10]">
          {ar
            ? `الخريطة راسمة أول ${OVERVIEW_MAX_DRAWN} حقل من ${prepared.length} — الباقي في القائمة تحت.`
            : `Map draws the first ${OVERVIEW_MAX_DRAWN} of ${prepared.length} fields — the rest are in the list below.`}
        </p>
      )}
      </div>

      {/* Selected field: one small card, tap elsewhere to change it. */}
      {selected && (
        <div className={wrap}>
        <article className="mt-3 rounded-3xl border border-[#384536]/10 bg-white p-4">
          <div className="flex items-start justify-between gap-3">
            <h3 className="min-w-0 font-black text-lg leading-snug">
              <bdi>{selected.field.name}</bdi>
            </h3>
            <button
              type="button"
              aria-label={ar ? 'اقفل بطاقة الحقل' : 'Close field card'}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#EDE6D9] text-[#243023] active:scale-95 transition-all"
              onClick={() => setSelectedId(null)}
            >
              <XIcon className="w-5 h-5" size={20} />
            </button>
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-bold text-[#576855]">
            {selected.cropLabel ? (
              <span className="inline-flex items-center gap-1">
                <LeafIcon className="w-3.5 h-3.5" size={14} />
                <bdi>{selected.cropLabel}</bdi>
              </span>
            ) : (
              <span>{ar ? 'المحصول مش مُدخل' : 'No crop entered'}</span>
            )}
            {selected.areaFeddan !== null && (
              <span>
                <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                  {formatAreaValue(selected.areaFeddan, areaUnit)}
                </span>{' '}
                {areaUnitLabel(areaUnit, ar)}
              </span>
            )}
            {!selected.polygon && (
              <span>{ar ? 'من غير حدود مرسومة — نقطة بس' : 'No drawn boundary — point only'}</span>
            )}
          </p>
          {(() => {
            const summary = summaryOf(selected.field.id);
            const meta = STATUS_META[summary.status];
            return (
              <>
                <p className="mt-3 flex flex-wrap items-center gap-2 font-black">
                  <span
                    aria-hidden="true"
                    className="h-3 w-3 rounded-full border border-white shadow"
                    style={{ background: meta.color }}
                  />
                  {summary.status === 'pending'
                    ? ar
                      ? 'لسه ما اتقيّمش — دوس «قيّم اللي بعده» فوق'
                      : 'Not assessed yet — use “assess next” above'
                    : ar
                      ? meta.labelAr
                      : meta.labelEn}
                  {summary.depthMm !== null && (
                    <span className="inline-flex items-center gap-1 text-[#2F6E3E]">
                      <DropletsIcon className="w-4 h-4" size={16} />
                      <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                        {Math.round(summary.depthMm * 10) / 10}
                      </span>{' '}
                      {ar ? 'مم' : 'mm'}
                    </span>
                  )}
                  {summary.status === 'unavailable' && summary.reason && (
                    <span className="text-xs font-bold text-[#8A5A10]">
                      {reasonLabel(summary.reason, ar)}
                    </span>
                  )}
                </p>
                <p className="mt-1 text-xs font-bold text-[#576855]">
                  {summary.ndvi ? (
                    <>
                      NDVI{' '}
                      <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                        {summary.ndvi.value.toFixed(2)}
                      </span>
                      {ndviText(summary) ? (
                        <>
                          {' · '}
                          <bdi>{ndviText(summary)}</bdi>
                        </>
                      ) : null}
                    </>
                  ) : (
                    ar ? 'NDVI غير متاح للحقل ده دلوقتي' : 'NDVI unavailable for this field now'
                  )}
                </p>
                {ageText(summary) && (
                  <p className="mt-1 text-[11px] font-bold text-[#576855]">
                    <bdi>{ageText(summary)}</bdi>
                    {' · '}
                    {ar
                      ? 'نفس قرار داشبورد الحقل، وبيتخزن مؤقتًا بعمر معلن'
                      : 'Same decision as the field dashboard, cached with declared age'}
                  </p>
                )}
              </>
            );
          })()}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all"
              onClick={() => onOpenField(selected.field)}
            >
              {ar ? 'افتح الداشبورد' : 'Open dashboard'}
            </button>
            {summaryOf(selected.field.id).status === 'unavailable' &&
              summaryOf(selected.field.id).reason !== 'no_location' &&
              summaryOf(selected.field.id).reason !== 'no_crop' && (
                <button
                  type="button"
                  disabled={busy}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-2xl bg-[#EDE6D9] hover:bg-[#E4DBCB] text-[#243023] text-xs font-bold active:scale-95 transition-all disabled:opacity-40"
                  onClick={() => {
                    const index = prepared.findIndex(
                      (p) => p.field.id === selected.field.id
                    );
                    if (index >= 0) void assessRange(index, index + 1, true);
                  }}
                >
                  <RefreshIcon className="w-4 h-4" size={16} />
                  {ar ? 'حاول تاني' : 'Retry'}
                </button>
              )}
          </div>
        </article>
        </div>
      )}

      {/* Quick comparison: priority first, one line per field. */}
      <div className={wrap}>
      <div className="mt-6 flex items-center justify-between gap-3">
        <h2 className="text-sm font-black">
          {ar ? 'مقارنة سريعة' : 'Quick comparison'}
        </h2>
        <div className="flex gap-1" role="group" aria-label={ar ? 'ترتيب المقارنة' : 'Comparison order'}>
          {(
            [
              ['priority', ar ? 'الأقرب للري' : 'Irrigation first'],
              ['name', ar ? 'الاسم' : 'Name'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={sortMode === mode}
              className={`inline-flex items-center justify-center min-h-[44px] px-3 rounded-2xl text-xs font-bold active:scale-95 transition-all ${
                sortMode === mode
                  ? 'bg-[#384536] text-[#FAF7F2]'
                  : 'bg-[#EDE6D9] text-[#243023]'
              }`}
              onClick={() => setSortMode(mode)}
            >
              {sortMode === mode && <CheckIcon className="w-3.5 h-3.5 me-1" size={14} />}
              {label}
            </button>
          ))}
        </div>
      </div>
      <ul className="mt-1 divide-y divide-[#384536]/10">
        {rows.map(({ item, summary }) => {
          const meta = STATUS_META[summary.status];
          const isSelected = item.field.id === selectedId;
          return (
            <li key={item.field.id}>
              <button
                type="button"
                aria-pressed={isSelected}
                className={`flex w-full min-w-0 items-center gap-3 rounded-2xl px-3 py-3 text-start active:scale-[0.99] transition-all ${
                  isSelected ? 'bg-[#EDE6D9]/70 ring-1 ring-[#2F6E3E]/40' : ''
                }`}
                onClick={() => selectAndFly(item)}
              >
                <span
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0 rounded-full border-2 border-white shadow"
                  style={{ background: meta.color }}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-black leading-snug">
                    <bdi>{item.field.name}</bdi>
                  </span>
                  <span className="mt-0.5 block text-[11px] font-bold text-[#576855]">
                    {item.cropLabel ? (
                      <bdi>{item.cropLabel}</bdi>
                    ) : summary.reason === 'no_crop' ? null : ar ? (
                      'محصول مش مُدخل'
                    ) : (
                      'No crop'
                    )}
                    {summary.status === 'unavailable' && summary.reason
                      ? `${item.cropLabel || summary.reason !== 'no_crop' ? ' · ' : ''}${reasonLabel(summary.reason, ar)}`
                      : ''}
                    {ageText(summary) ? (
                      <>
                        {' · '}
                        <bdi>{ageText(summary)}</bdi>
                      </>
                    ) : null}
                  </span>
                </span>
                <span className="shrink-0 text-end">
                  <span className="block text-xs font-black" style={{ color: meta.color }}>
                    {ar ? meta.labelAr : meta.labelEn}
                    {summary.depthMm !== null && (
                      <>
                        {' · '}
                        <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                          {Math.round(summary.depthMm)}
                        </span>{' '}
                        {ar ? 'مم' : 'mm'}
                      </>
                    )}
                  </span>
                  <span className="mt-0.5 block text-[11px] font-bold text-[#576855]">
                    {summary.ndvi ? (
                      <>
                        NDVI{' '}
                        <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                          {summary.ndvi.value.toFixed(2)}
                        </span>
                      </>
                    ) : summary.status === 'pending' ? (
                      'NDVI —'
                    ) : (
                      ar ? 'NDVI غير متاح' : 'NDVI unavailable'
                    )}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      </div>
    </section>
  );
}
