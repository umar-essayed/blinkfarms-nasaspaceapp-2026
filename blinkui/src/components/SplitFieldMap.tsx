'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import 'leaflet/dist/leaflet.css';
import type { Language, SubParcel } from '@/lib/types';
import { CheckIcon, CompassIcon, MapIcon, MapPinIcon, TrashIcon, XIcon } from './Icons';
import {
  calculatePolygonAreaFeddan,
  isValidCoordinate,
  normalizePolygonBoundary,
  validatePolygonBoundary,
  type BoundaryProvenance,
  type LatLon,
} from '@/lib/fieldPresets';

export { calculatePolygonAreaFeddan };

interface SplitFieldMapProps {
  lat: number;
  lon: number;
  fieldName: string;
  lang: Language;
  /** A point only. Clicking, dragging, or GPS never creates a boundary. */
  onLocationChange: (lat: number, lon: number, locationName?: string) => void;
  canopyTempAnomaly?: number;
  isShockActive?: boolean;
  isSimulatingTelemetry?: boolean;
  polygonBoundary?: LatLon[];
  /** Who supplied polygonBoundary. Defaults to 'unknown' — never assume official. */
  boundaryProvenance?: BoundaryProvenance;
  subParcels?: SubParcel[];
  onCustomPolygonChange?: (coords: LatLon[], areaFeddan: number) => void;
  /** Optional: lets the user delete a saved boundary instead of only redrawing it. */
  onBoundaryClear?: () => void;
}

const ESRI_ATTRIBUTION =
  'Esri, Maxar, Earthstar Geographics';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default function SplitFieldMap({
  lat,
  lon,
  fieldName,
  lang,
  onLocationChange,
  polygonBoundary,
  boundaryProvenance = 'unknown',
  subParcels,
  onCustomPolygonChange,
  onBoundaryClear,
}: SplitFieldMapProps) {
  const ar = lang === 'ar';
  const coordsValid = isValidCoordinate(lat, lon);

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<any>(null);
  const leafletRef = useRef<any>(null);
  const centerMarkerRef = useRef<any>(null);
  const parcelLayerGroupRef = useRef<any>(null);
  const editLayerGroupRef = useRef<any>(null);
  const gpsLayerGroupRef = useRef<any>(null);
  const lastBoundaryKeyRef = useRef<string>('');
  const lastCenterKeyRef = useRef<string>('');

  const [isEditingBounds, setIsEditingBounds] = useState(false);
  const [draftCorners, setDraftCorners] = useState<LatLon[]>([]);
  const [isLocating, setIsLocating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Keep Leaflet handlers pointed at current props without rebinding listeners.
  const onLocationChangeRef = useRef(onLocationChange);
  onLocationChangeRef.current = onLocationChange;
  const langRef = useRef(lang);
  langRef.current = lang;
  const isEditingRef = useRef(isEditingBounds);
  isEditingRef.current = isEditingBounds;
  const draftRef = useRef(draftCorners);
  draftRef.current = draftCorners;

  const boundary = useMemo(() => normalizePolygonBoundary(polygonBoundary), [polygonBoundary]);
  const boundaryAreaFeddan = useMemo(() => calculatePolygonAreaFeddan(boundary), [boundary]);
  const draftValidation = useMemo(() => validatePolygonBoundary(draftCorners), [draftCorners]);
  const draftAreaFeddan = draftValidation.valid
    ? draftValidation.areaFeddan
    : calculatePolygonAreaFeddan(draftCorners);

  const renderStaticPolygons = (
    L: any,
    map: any,
    ring: LatLon[],
    subs: SubParcel[] | undefined,
    fit: boolean,
  ) => {
    if (!parcelLayerGroupRef.current) return;
    parcelLayerGroupRef.current.clearLayers();

    // Sub-parcels are drawn only when supplied; their area label is computed
    // from their own ring so it cannot disagree with the shape on screen.
    subs?.forEach((sp) => {
      const subRing = normalizePolygonBoundary(sp.boundary);
      if (subRing.length < 3) return;
      const area = calculatePolygonAreaFeddan(subRing);
      const poly = L.polygon(subRing, {
        color: '#2F6E3E',
        weight: 2,
        dashArray: '4, 4',
        fillOpacity: 0.16,
        fillColor: '#2F6E3E',
      }).addTo(parcelLayerGroupRef.current);
      poly.bindTooltip(
        `<div style="font-family:sans-serif;font-size:11px;font-weight:bold;text-align:center">` +
          `<div>${escapeHtml(ar ? sp.nameAr : sp.nameEn)}</div>` +
          `<div>${escapeHtml(ar ? sp.cropAr : sp.cropEn)}</div>` +
          `<div>${area.toFixed(2)} ${ar ? 'فدان (محسوبة من المضلع)' : 'feddan (from polygon)'}</div></div>`,
        { sticky: true },
      );
    });

    // No ring supplied -> no polygon at all. A default box around a point
    // would invent land the user never claimed.
    if (ring.length < 3) return;
    const poly = L.polygon(ring, {
      color: '#2F6E3E',
      weight: 3,
      fillOpacity: 0.18,
      fillColor: '#2F6E3E',
    }).addTo(parcelLayerGroupRef.current);
    if (fit) {
      try {
        map.fitBounds(poly.getBounds(), { padding: [36, 36], maxZoom: 16 });
      } catch {
        /* bounds are validated before they reach here */
      }
    }
  };

  const renderDraft = (L: any, corners: LatLon[]) => {
    if (!editLayerGroupRef.current) return;
    editLayerGroupRef.current.clearLayers();
    if (corners.length === 0) return;

    if (corners.length >= 3) {
      L.polygon(corners, {
        color: '#2F6E3E',
        weight: 3,
        dashArray: '5, 5',
        fillColor: '#2F6E3E',
        fillOpacity: 0.22,
      }).addTo(editLayerGroupRef.current);
    } else if (corners.length === 2) {
      L.polyline(corners, { color: '#2F6E3E', weight: 3, dashArray: '5, 5' }).addTo(
        editLayerGroupRef.current,
      );
    }

    corners.forEach((corner, idx) => {
      const icon = L.divIcon({
        className: 'corner-drag-handle',
        html:
          `<div style="width:28px;height:28px;border-radius:50%;background:#FAF7F2;` +
          `border:3px solid #2F6E3E;box-shadow:0 2px 8px rgba(0,0,0,.5);display:flex;` +
          `align-items:center;justify-content:center;cursor:move;font-size:11px;` +
          `font-weight:700;color:#2F6E3E">${idx + 1}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });
      const handle = L.marker(corner, { icon, draggable: true }).addTo(editLayerGroupRef.current);
      handle.on('drag', (e: any) => {
        const pos = e.target.getLatLng();
        const updated = [...draftRef.current];
        updated[idx] = [Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6))];
        draftRef.current = updated;
        setDraftCorners(updated);
        const shape = editLayerGroupRef.current
          ?.getLayers()
          .find((layer: any) => layer instanceof L.Polygon || layer instanceof L.Polyline);
        shape?.setLatLngs(updated);
      });
      handle.on('dragend', () => renderDraft(L, draftRef.current));
    });
  };

  // Initialise once. The basemap is Esri World Imagery — commercial imagery
  // tiles, not a NASA or Sentinel product — and Esri does not expose a single
  // capture date for this mosaic, so the UI says the date is unknown.
  useEffect(() => {
    if (!coordsValid || !mapContainerRef.current) return;
    let cancelled = false;

    import('leaflet').then((leafletModule) => {
      if (cancelled || !mapContainerRef.current || mapInstanceRef.current) return;
      const L = leafletModule.default || leafletModule;
      leafletRef.current = L;

      const map = L.map(mapContainerRef.current, {
        center: [lat, lon],
        zoom: 15,
        zoomControl: false,
        attributionControl: true,
      });
      map.attributionControl?.setPrefix(false);

      const baseLayer = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        {
          maxZoom: 19,
          // Upscale past the provider's rural native zoom instead of
          // requesting z19 tiles that 404 into blank grey.
          maxNativeZoom: 18,
          keepBuffer: 2,
          attribution: `${ESRI_ATTRIBUTION} · ${
            langRef.current === 'ar' ? 'تاريخ غير معروف' : 'date unknown'
          }`,
        },
      ).addTo(map);
      let tileErrorShown = false;
      baseLayer.on('tileerror', () => {
        tileErrorShown = true;
        setNotice(langRef.current === 'ar' ? 'صور الخريطة مش بتحمّل' : 'Map imagery failed to load');
      });
      baseLayer.on('tileload', () => {
        if (tileErrorShown) {
          tileErrorShown = false;
          setNotice(null);
        }
      });

      parcelLayerGroupRef.current = L.layerGroup().addTo(map);
      editLayerGroupRef.current = L.layerGroup().addTo(map);
      gpsLayerGroupRef.current = L.layerGroup().addTo(map);

      const icon = L.divIcon({
        className: 'field-point-marker',
        html:
          `<div style="width:24px;height:24px;background:#384536;border:3px solid #FAF7F2;` +
          `border-radius:50%;box-shadow:0 4px 14px rgba(0,0,0,.45);display:flex;` +
          `align-items:center;justify-content:center"><div style="width:6px;height:6px;` +
          `background:#FBF0D3;border-radius:50%"></div></div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });
      const marker = L.marker([lat, lon], { icon, draggable: true }).addTo(map);
      centerMarkerRef.current = marker;

      marker.on('dragend', () => {
        if (isEditingRef.current) return;
        const pos = marker.getLatLng();
        if (!isValidCoordinate(pos.lat, pos.lng)) return;
        onLocationChangeRef.current(Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6)));
        setNotice(
          langRef.current === 'ar'
            ? 'تم تحريك نقطة الموقع فقط — الحدود لم تتغير.'
            : 'Point moved only — the boundary did not change.',
        );
      });

      map.on('click', (e: any) => {
        const clickLat = Number(e.latlng.lat.toFixed(6));
        const clickLon = Number(e.latlng.lng.toFixed(6));
        if (!isValidCoordinate(clickLat, clickLon)) return;

        if (isEditingRef.current) {
          if (draftRef.current.length >= 64) {
            setError(
              langRef.current === 'ar'
                ? 'وصلت للحد الأقصى 64 نقطة. احفظ أو تراجع عن نقطة.'
                : '64-point limit reached. Save or undo a point.',
            );
            return;
          }
          const updated = [...draftRef.current, [clickLat, clickLon] as LatLon];
          draftRef.current = updated;
          setDraftCorners(updated);
          setError(null);
          renderDraft(L, updated);
        } else {
          marker.setLatLng(e.latlng);
          onLocationChangeRef.current(clickLat, clickLon);
          setNotice(
            langRef.current === 'ar'
              ? 'تم تحديد نقطة موقع فقط — لم يتم إنشاء أي حدود.'
              : 'Point set only — no boundary was created.',
          );
        }
      });

      mapInstanceRef.current = map;
      // Container may settle after dynamic import/layout; without this the
      // tile grid can stay sized for a stale box and render grey.
      requestAnimationFrame(() => map.invalidateSize());
      if (typeof ResizeObserver !== 'undefined' && mapContainerRef.current) {
        const ro = new ResizeObserver(() => map.invalidateSize());
        ro.observe(mapContainerRef.current);
        map.on('unload', () => ro.disconnect());
      }
      lastBoundaryKeyRef.current = JSON.stringify(boundary);
      lastCenterKeyRef.current = `${lat},${lon}`;
      renderStaticPolygons(L, map, boundary, subParcels, boundary.length >= 3);
    });

    return () => {
      cancelled = true;
      mapInstanceRef.current?.remove();
      mapInstanceRef.current = null;
    };
    // Initial centre/boundary are read once; later changes go through the
    // sync effect below so listeners are never rebound.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coordsValid]);

  // Sync point + supplied boundary when the parent changes them.
  useEffect(() => {
    const L = leafletRef.current;
    const map = mapInstanceRef.current;
    if (!L || !map || !coordsValid) return;

    centerMarkerRef.current?.setLatLng([lat, lon]);
    const boundaryKey = JSON.stringify(boundary);
    const boundaryChanged = boundaryKey !== lastBoundaryKeyRef.current;
    const centerKey = `${lat},${lon}`;
    const centerChanged = centerKey !== lastCenterKeyRef.current;
    lastBoundaryKeyRef.current = boundaryKey;
    lastCenterKeyRef.current = centerKey;

    if (!isEditingBounds) {
      renderStaticPolygons(L, map, boundary, subParcels, boundaryChanged);
      if (boundary.length < 3 && centerChanged) {
        map.setView([lat, lon], Math.max(map.getZoom() || 15, 14), { animate: true });
      }
    }
    // renderStaticPolygons is recreated per render but only reads its args.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lon, boundary, subParcels, isEditingBounds, coordsValid, lang]);

  const startDrawing = () => {
    const L = leafletRef.current;
    if (!L || !mapInstanceRef.current) return;
    // Start from the existing ring if there is one; otherwise start empty.
    // Never seed a square the user did not draw.
    const initial = boundary.length >= 3 ? [...boundary] : [];
    draftRef.current = initial;
    setDraftCorners(initial);
    setIsEditingBounds(true);
    setError(null);
    setNotice(
      initial.length >= 3
        ? ar
          ? 'تعديل الحدود الحالية: انقر لإضافة نقطة، واسحب النقاط لتحريكها.'
          : 'Editing the current boundary: tap to add a point, drag points to move them.'
        : ar
          ? 'انقر على زوايا أرضك بالترتيب (3 نقاط على الأقل)، ثم احفظ.'
          : 'Tap your field corners in order (at least 3 points), then save.',
    );
    parcelLayerGroupRef.current?.clearLayers();
    renderDraft(L, initial);
  };

  const undoDraftPoint = () => {
    const L = leafletRef.current;
    const updated = draftCorners.slice(0, -1);
    draftRef.current = updated;
    setDraftCorners(updated);
    setError(null);
    if (L) renderDraft(L, updated);
  };

  const clearDraft = () => {
    draftRef.current = [];
    setDraftCorners([]);
    setError(null);
    editLayerGroupRef.current?.clearLayers();
  };

  const cancelDrawing = () => {
    const L = leafletRef.current;
    const map = mapInstanceRef.current;
    setIsEditingBounds(false);
    clearDraft();
    if (L && map) renderStaticPolygons(L, map, boundary, subParcels, false);
  };

  const saveDrawing = () => {
    if (!draftValidation.valid) {
      setError(draftErrorMessage(draftValidation.error, ar));
      return;
    }
    if (!onCustomPolygonChange) {
      setError(
        ar
          ? 'لا توجد جهة لحفظ الحدود في هذه الصفحة بعد — لم يتم الحفظ.'
          : 'This page has no boundary save handler yet — nothing was saved.',
      );
      return;
    }
    const L = leafletRef.current;
    const map = mapInstanceRef.current;
    onCustomPolygonChange(draftValidation.ring, Number(draftValidation.areaFeddan.toFixed(2)));
    setIsEditingBounds(false);
    clearDraft();
    setNotice(
      ar
        ? `تم حفظ حدود رسمتها بنفسك (${draftValidation.ring.length} نقاط، ${draftValidation.areaFeddan.toFixed(2)} فدان محسوبة من المضلع).`
        : `Saved the boundary you drew (${draftValidation.ring.length} points, ${draftValidation.areaFeddan.toFixed(2)} feddan from the polygon).`,
    );
    if (L && map) renderStaticPolygons(L, map, draftValidation.ring, undefined, true);
  };

  const handleGps = () => {
    if (!navigator.geolocation) {
      setError(ar ? 'المتصفح لا يدعم تحديد الموقع.' : 'This browser does not support geolocation.');
      return;
    }
    setIsLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsLocating(false);
        const uLat = Number(pos.coords.latitude.toFixed(6));
        const uLon = Number(pos.coords.longitude.toFixed(6));
        if (!isValidCoordinate(uLat, uLon)) {
          setError(ar ? 'رجع الـ GPS بإحداثيات غير صالحة.' : 'GPS returned invalid coordinates.');
          return;
        }
        const accuracy = Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null;
        const L = leafletRef.current;
        if (L && gpsLayerGroupRef.current && accuracy) {
          gpsLayerGroupRef.current.clearLayers();
          // Accuracy circle only — explicitly not a field boundary.
          L.circle([uLat, uLon], {
            radius: accuracy,
            color: '#384536',
            weight: 1,
            dashArray: '3, 5',
            fillOpacity: 0.08,
          }).addTo(gpsLayerGroupRef.current);
        }
        onLocationChange(uLat, uLon, ar ? 'نقطة موقعي (GPS)' : 'My GPS point');
        setNotice(
          ar
            ? `نقطة GPS فقط${accuracy ? ` (دقة تقريبية ±${accuracy} م)` : ''} — لم يتم إنشاء حدود حولها.`
            : `GPS point only${accuracy ? ` (approx. ±${accuracy} m)` : ''} — no boundary was created around it.`,
        );
      },
      (geoError) => {
        setIsLocating(false);
        setError(
          ar
            ? `فشل تحديد الموقع: ${geoError.message || 'تم رفض الإذن أو انتهت المهلة'}. لم يتغير موقع الحقل.`
            : `Location failed: ${geoError.message || 'permission denied or timed out'}. The field point did not change.`,
        );
      },
      { timeout: 10_000, maximumAge: 60_000 },
    );
  };

  if (!coordsValid) {
    return (
      <div className="flex min-h-[280px] w-full items-center justify-center rounded-3xl border border-red-300 bg-red-50 p-5 text-center text-sm font-bold text-red-800">
        {ar
          ? 'إحداثيات غير صالحة — صححها.'
          : 'Invalid coordinates — fix them.'}
      </div>
    );
  }

  const provenanceLabel =
    boundary.length < 3
      ? ar
        ? 'لا حدود بعد'
        : 'No boundary yet'
      : boundaryProvenance === 'user_drawn'
        ? ar
          ? 'حدودك'
          : 'Your boundary'
        : boundaryProvenance === 'illustrative_sample'
          ? ar
            ? 'عينة توضيحية — ليست رسمية'
            : 'Illustrative sample — not official'
          : ar
            ? 'مصدر غير مؤكد — تحقق'
            : 'Unverified origin — check first';

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="relative h-[52dvh] w-full select-none overflow-hidden bg-[#243023] sm:h-[440px] lg:h-[480px] [&_.leaflet-control-attribution]:!max-w-[72vw] [&_.leaflet-control-attribution]:!overflow-hidden [&_.leaflet-control-attribution]:!text-ellipsis [&_.leaflet-control-attribution]:!whitespace-nowrap [&_.leaflet-control-attribution]:!bg-black/45 [&_.leaflet-control-attribution]:!px-2 [&_.leaflet-control-attribution]:!py-0.5 [&_.leaflet-control-attribution]:!text-[10px] [&_.leaflet-control-attribution]:!text-white/90">
      <div ref={mapContainerRef} className="absolute inset-0 z-0 cursor-grab active:cursor-grabbing" />

      {/* Top controls + drawing actions in one column: on mobile the
          controls wrap, and a fixed-offset panel used to cover them. */}
      <div className="pointer-events-none absolute inset-x-3 top-3 z-[1000] flex flex-col gap-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        {!isEditingBounds ? (
          <button
            type="button"
            onClick={startDrawing}
            aria-label={boundary.length >= 3 ? (ar ? 'تعديل حدود الحقل' : 'Edit field boundary') : ar ? 'رسم حدود الحقل' : 'Draw field boundary'}
            className="pointer-events-auto flex min-h-11 items-center gap-1.5 rounded-full bg-[#384536] px-4 text-sm font-black text-[#FAF7F2] shadow-md transition active:scale-95"
          >
            <MapIcon className="h-5 w-5" />
            {boundary.length >= 3 ? (ar ? 'عدّل الحدود' : 'Edit') : ar ? 'ارسم الحدود' : 'Draw'}
          </button>
        ) : (
          <div className="pointer-events-auto flex min-h-11 flex-wrap items-center gap-2 rounded-2xl border border-[#2F6E3E]/40 bg-[#FAF7F2]/95 px-3 py-2 text-xs font-bold text-[#243023] shadow-lg sm:text-sm">
            <span dir="ltr" className="bf-num [unicode-bidi:isolate]">{draftCorners.length}</span>
            <span className="rounded-lg bg-[#2F6E3E]/10 px-2 py-0.5 font-bold text-[#2F6E3E]">
              {draftCorners.length >= 3 ? (
                <>
                  <span dir="ltr" className="bf-num">{draftAreaFeddan.toFixed(2)}</span>{' '}
                  {ar ? 'فدان' : 'feddan'}
                </>
              ) : ar ? (
                <><span dir="ltr" className="bf-num [unicode-bidi:isolate]">3</span> نقاط على الأقل</>
              ) : (
                <>At least <span dir="ltr" className="bf-num [unicode-bidi:isolate]">3</span> points</>
              )}
            </span>
          </div>
        )}

        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => mapInstanceRef.current?.setView([lat, lon], 15, { animate: true })}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[#FAF7F2]/95 text-[#243023] shadow-md transition active:scale-95"
            title={ar ? 'إعادة التمركز على النقطة' : 'Recenter on point'}
            aria-label={ar ? 'إعادة التمركز على النقطة' : 'Recenter on point'}
          >
            <CompassIcon className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={handleGps}
            disabled={isLocating}
            aria-label={ar ? 'موقعي (نقطة فقط)' : 'My location (point only)'}
            title={ar ? 'موقعي (نقطة فقط)' : 'My location (point only)'}
            className="relative flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[#FAF7F2]/95 text-[#243023] shadow-md transition active:scale-95 disabled:opacity-60"
          >
            <MapPinIcon className={`h-5 w-5 ${isLocating ? 'animate-pulse text-[#B87314]' : ''}`} />
            <span className="absolute end-2 top-2 h-2 w-2 rounded-full bg-[#2F6E3E]" />
          </button>
        </div>
      </div>

      {/* Drawing actions */}
      {isEditingBounds && (
        <div className="pointer-events-auto rounded-2xl border border-[#2F6E3E]/30 bg-[#FAF7F2]/95 p-3 shadow-xl">
          <p className="text-xs font-semibold leading-relaxed text-[#576855]">
            {ar ? 'انقر الزوايا بالترتيب، واسحب أي نقطة لتصحيحها.' : 'Tap corners in order; drag any point to fix it.'}
          </p>
          {!draftValidation.valid && draftCorners.length >= 3 && (
            <p className="mt-1 text-xs font-bold text-red-700">{draftErrorMessage(draftValidation.error, ar)}</p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={saveDrawing}
              disabled={!draftValidation.valid}
              className="flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#2F6E3E] px-4 text-sm font-black text-white shadow-sm transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 sm:flex-none"
            >
              <CheckIcon className="h-5 w-5" />
              {ar ? 'احفظ' : 'Save'}
            </button>
            <button
              type="button"
              onClick={undoDraftPoint}
              disabled={draftCorners.length === 0}
              className="min-h-11 rounded-full bg-[#EDE6D9] px-3.5 text-sm font-bold text-[#384536] transition active:scale-95 disabled:opacity-40"
            >
              {ar ? 'تراجع' : 'Undo'}
            </button>
            <button
              type="button"
              onClick={clearDraft}
              disabled={draftCorners.length === 0}
              aria-label={ar ? 'مسح النقاط' : 'Clear points'}
              title={ar ? 'مسح النقاط' : 'Clear points'}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[#EDE6D9] text-[#384536] transition active:scale-95 disabled:opacity-40"
            >
              <XIcon className="h-5 w-5" />
            </button>
            {boundary.length >= 3 && onBoundaryClear && (
              <button
                type="button"
                onClick={() => {
                  onBoundaryClear();
                  cancelDrawing();
                  setNotice(ar ? 'تم حذف الحدود المحفوظة. النقطة باقية كما هي.' : 'Saved boundary deleted. The point remains.');
                }}
                aria-label={ar ? 'حذف الحدود' : 'Delete boundary'}
                title={ar ? 'حذف الحدود' : 'Delete boundary'}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-full border border-red-200 bg-[#FAF7F2] text-red-700 transition active:scale-95"
              >
                <TrashIcon className="h-5 w-5" />
              </button>
            )}
            <button
              type="button"
              onClick={cancelDrawing}
              className="min-h-11 rounded-full border border-[#384536]/15 bg-[#FAF7F2] px-3.5 text-sm font-bold text-[#576855] transition active:scale-95"
            >
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
          </div>
        </div>
      )}
      </div>

      {/* Bottom stack: status, field pill, attribution. Attribution stays
          visible above Leaflet's own control instead of being covered by it. */}
      <div className="pointer-events-none absolute inset-x-3 bottom-7 z-[1000] flex flex-col gap-2">
        {(notice || error) && (
          <p
            role={error ? 'alert' : 'status'}
            className={`pointer-events-auto self-start rounded-full px-3.5 py-2 text-xs font-black shadow-md ${
              error ? 'bg-red-50/95 text-red-800' : 'bg-[#FAF7F2]/95 text-[#384536]'
            }`}
          >
            {error || notice}
          </p>
        )}
        <div className="flex items-end justify-between gap-2">
          <div className="pointer-events-auto min-w-0 max-w-[calc(100%-6.5rem)] rounded-2xl bg-black/55 px-3 py-1.5 text-white">
            <span className="block break-words text-[13px] font-black leading-snug">{fieldName}</span>
            <span className="block text-[11px] font-bold text-white/85">
              {provenanceLabel}
              {boundary.length >= 3 && (
                <>
                  {' · '}
                  <span dir="ltr" className="bf-num [unicode-bidi:isolate] tabular-nums">
                    {boundaryAreaFeddan.toFixed(2)}
                  </span>{' '}
                  {ar ? 'فدان' : 'feddan'}
                </>
              )}
            </span>
          </div>
          <div className="pointer-events-auto flex shrink-0 items-center rounded-full bg-[#FAF7F2]/95 p-0.5 shadow-md">
            <button
              type="button"
              aria-label={ar ? 'تكبير' : 'Zoom in'}
              onClick={() => mapInstanceRef.current?.zoomIn()}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-lg font-black text-[#243023] transition active:scale-95"
            >
              +
            </button>
            <button
              type="button"
              aria-label={ar ? 'تصغير' : 'Zoom out'}
              onClick={() => mapInstanceRef.current?.zoomOut()}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-lg font-black text-[#243023] transition active:scale-95"
            >
              −
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function draftErrorMessage(error: string, ar: boolean): string {
  switch (error) {
    case 'too_few_points':
      return ar ? 'ارسم 3 نقاط على الأقل.' : 'Draw at least 3 points.';
    case 'self_intersecting':
      return ar ? 'الحدود متقاطعة — رتّب النقاط حول المحيط.' : 'Boundary crosses itself — reorder points.';
    case 'invalid_coordinate':
      return ar ? 'فيه نقطة بإحداثيات غير صالحة.' : 'A point has invalid coordinates.';
    case 'area_out_of_range':
      return ar ? 'مساحة غير معقولة — راجع النقاط.' : 'Implausible area — check points.';
    default:
      return ar ? 'المساحة صفر — حرّك النقاط.' : 'Zero area — move points.';
  }
}
