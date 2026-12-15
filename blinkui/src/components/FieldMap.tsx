'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import 'leaflet/dist/leaflet.css';
import type { Language } from '@/lib/types';
import {
  calculatePolygonAreaFeddan,
  isValidCoordinate,
  normalizePolygonBoundary,
  validatePolygonBoundary,
  type BoundaryProvenance,
  type LatLon,
} from '@/lib/fieldPresets';
import { SatelliteIcon, LayersIcon, CompassIcon } from './Icons';

interface FieldMapProps {
  lat: number;
  lon: number;
  fieldName: string;
  lang: Language;
  /** Point only: click, drag, and GPS never invent a boundary. */
  onLocationChange: (lat: number, lon: number, locationName?: string) => void;
  canopyTempAnomaly?: number;
  isShockActive?: boolean;
  polygonBoundary?: LatLon[];
  boundaryProvenance?: BoundaryProvenance;
  onCustomPolygonChange?: (coords: LatLon[], areaFeddan: number) => void;
}

type MapMode = 'satellite' | 'street' | 'topo';

const LAYERS: Record<MapMode, { url: string; maxZoom: number; attribution: string }> = {
  satellite: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    maxZoom: 19,
    attribution: 'Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community',
  },
  street: {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    maxZoom: 19,
    attribution: '© OpenStreetMap contributors',
  },
  topo: {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
    maxZoom: 19,
    attribution: 'Esri, HERE, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors',
  },
};

export default function FieldMap({
  lat,
  lon,
  fieldName,
  lang,
  onLocationChange,
  polygonBoundary,
  boundaryProvenance = 'unknown',
  onCustomPolygonChange,
}: FieldMapProps) {
  const ar = lang === 'ar';
  const coordsValid = isValidCoordinate(lat, lon);

  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<any>(null);
  const leafletRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const boundaryLayerRef = useRef<any>(null);
  const draftLayerRef = useRef<any>(null);
  const baseLayerRef = useRef<any>(null);

  const [mapMode, setMapMode] = useState<MapMode>('satellite');
  const [isLocating, setIsLocating] = useState(false);
  const [isDrawing, setIsDrawing] = useState(false);
  const [draft, setDraft] = useState<LatLon[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onLocationChangeRef = useRef(onLocationChange);
  onLocationChangeRef.current = onLocationChange;
  const langRef = useRef(lang);
  langRef.current = lang;
  const isDrawingRef = useRef(isDrawing);
  isDrawingRef.current = isDrawing;
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const boundary = useMemo(() => normalizePolygonBoundary(polygonBoundary), [polygonBoundary]);
  const boundaryArea = useMemo(() => calculatePolygonAreaFeddan(boundary), [boundary]);
  const draftValidation = useMemo(() => validatePolygonBoundary(draft), [draft]);

  const drawBoundary = (L: any, ring: LatLon[]) => {
    if (!boundaryLayerRef.current) return;
    boundaryLayerRef.current.clearLayers();
    // No supplied ring means no polygon. There is deliberately no default
    // box and no inward "core" buffer: both would invent land geometry.
    if (ring.length < 3) return;
    L.polygon(ring, {
      color: '#2F6E3E',
      weight: 3,
      fillOpacity: 0.16,
      fillColor: '#2F6E3E',
    }).addTo(boundaryLayerRef.current);
  };

  const drawDraft = (L: any, corners: LatLon[]) => {
    if (!draftLayerRef.current) return;
    draftLayerRef.current.clearLayers();
    if (corners.length >= 3) {
      L.polygon(corners, {
        color: '#2F6E3E',
        weight: 3,
        dashArray: '5, 5',
        fillOpacity: 0.2,
        fillColor: '#2F6E3E',
      }).addTo(draftLayerRef.current);
    } else if (corners.length === 2) {
      L.polyline(corners, { color: '#2F6E3E', weight: 3, dashArray: '5, 5' }).addTo(draftLayerRef.current);
    }
    corners.forEach((corner, idx) => {
      const icon = L.divIcon({
        className: 'corner-drag-handle',
        html:
          `<div style="width:28px;height:28px;border-radius:50%;background:#fff;border:3px solid #2F6E3E;` +
          `display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;color:#2F6E3E">${idx + 1}</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14],
      });
      const handle = L.marker(corner, { icon, draggable: true }).addTo(draftLayerRef.current);
      handle.on('dragend', () => {
        const pos = handle.getLatLng();
        const updated = [...draftRef.current];
        updated[idx] = [Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6))];
        draftRef.current = updated;
        setDraft(updated);
        drawDraft(L, updated);
      });
    });
  };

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
      baseLayerRef.current = L.tileLayer(LAYERS.satellite.url, {
        maxZoom: LAYERS.satellite.maxZoom,
        attribution: LAYERS.satellite.attribution,
      }).addTo(map);
      boundaryLayerRef.current = L.layerGroup().addTo(map);
      draftLayerRef.current = L.layerGroup().addTo(map);

      const icon = L.divIcon({
        className: 'field-point-marker',
        html:
          `<div style="width:22px;height:22px;background:#384536;border:3px solid #fff;border-radius:50%;` +
          `box-shadow:0 2px 8px rgba(0,0,0,.4)"></div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      const marker = L.marker([lat, lon], { icon, draggable: true }).addTo(map);
      markerRef.current = marker;
      marker.on('dragend', () => {
        if (isDrawingRef.current) return;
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
        if (isDrawingRef.current) {
          if (draftRef.current.length >= 64) return;
          const updated = [...draftRef.current, [clickLat, clickLon] as LatLon];
          draftRef.current = updated;
          setDraft(updated);
          setError(null);
          drawDraft(L, updated);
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
      drawBoundary(L, boundary);
      if (boundary.length >= 3) {
        try {
          map.fitBounds(L.latLngBounds(boundary), { padding: [32, 32], maxZoom: 16 });
        } catch {
          /* validated ring */
        }
      }
    });

    return () => {
      cancelled = true;
      mapInstanceRef.current?.remove();
      mapInstanceRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coordsValid]);

  useEffect(() => {
    const L = leafletRef.current;
    const map = mapInstanceRef.current;
    if (!L || !map || !coordsValid) return;
    markerRef.current?.setLatLng([lat, lon]);
    if (!isDrawing) drawBoundary(L, boundary);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lon, boundary, isDrawing, coordsValid]);

  const handleLayerChange = (mode: MapMode) => {
    setMapMode(mode);
    const L = leafletRef.current;
    const map = mapInstanceRef.current;
    if (!L || !map) return;
    if (baseLayerRef.current) map.removeLayer(baseLayerRef.current);
    baseLayerRef.current = L.tileLayer(LAYERS[mode].url, {
      maxZoom: LAYERS[mode].maxZoom,
      attribution: LAYERS[mode].attribution,
    }).addTo(map);
    baseLayerRef.current.bringToBack();
  };

  const startDrawing = () => {
    const L = leafletRef.current;
    if (!L) return;
    const initial = boundary.length >= 3 ? [...boundary] : [];
    draftRef.current = initial;
    setDraft(initial);
    setIsDrawing(true);
    setError(null);
    setNotice(
      ar
        ? 'انقر زوايا الأرض بالترتيب (3 نقاط على الأقل)، ثم احفظ.'
        : 'Tap the field corners in order (at least 3 points), then save.',
    );
    boundaryLayerRef.current?.clearLayers();
    drawDraft(L, initial);
  };

  const cancelDrawing = () => {
    const L = leafletRef.current;
    setIsDrawing(false);
    draftRef.current = [];
    setDraft([]);
    draftLayerRef.current?.clearLayers();
    if (L) drawBoundary(L, boundary);
  };

  const saveDrawing = () => {
    if (!draftValidation.valid) {
      setError(
        draftValidation.error === 'self_intersecting'
          ? ar
            ? 'الحدود متقاطعة مع نفسها. رتّب النقاط حول محيط الأرض.'
            : 'The boundary crosses itself. Order points around the perimeter.'
          : ar
            ? 'ارسم 3 نقاط صالحة على الأقل قبل الحفظ.'
            : 'Draw at least 3 valid points before saving.',
      );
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
    onCustomPolygonChange(draftValidation.ring, Number(draftValidation.areaFeddan.toFixed(2)));
    setNotice(
      ar
        ? `تم حفظ حدود رسمتها بنفسك (${draftValidation.areaFeddan.toFixed(2)} فدان من المضلع).`
        : `Saved the boundary you drew (${draftValidation.areaFeddan.toFixed(2)} feddan from the polygon).`,
    );
    setIsDrawing(false);
    draftRef.current = [];
    setDraft([]);
    draftLayerRef.current?.clearLayers();
    const L = leafletRef.current;
    if (L) drawBoundary(L, draftValidation.ring);
  };

  const handleLocateMe = () => {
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
      <div className="flex min-h-[260px] w-full items-center justify-center rounded-2xl border border-red-300 bg-red-50 p-5 text-center text-sm font-bold text-red-800">
        {ar
          ? 'إحداثيات الحقل غير صالحة. صحح خط العرض (-90..90) وخط الطول (-180..180) قبل عرض الخريطة.'
          : 'Invalid field coordinates. Fix latitude (-90..90) and longitude (-180..180) before showing the map.'}
      </div>
    );
  }

  const provenanceLabel =
    boundary.length < 3
      ? ar
        ? 'لا توجد حدود مرسومة بعد'
        : 'No boundary drawn yet'
      : boundaryProvenance === 'user_drawn'
        ? ar
          ? `حدود رسمها المستخدم · ${boundaryArea.toFixed(2)} فدان`
          : `User-drawn boundary · ${boundaryArea.toFixed(2)} feddan`
        : boundaryProvenance === 'illustrative_sample'
          ? ar
            ? `مضلع عينة توضيحية — ليس رسميًا · ${boundaryArea.toFixed(2)} فدان`
            : `Illustrative sample polygon — not official · ${boundaryArea.toFixed(2)} feddan`
          : ar
            ? `مضلع بمصدر غير مؤكد · ${boundaryArea.toFixed(2)} فدان`
            : `Polygon of unverified origin · ${boundaryArea.toFixed(2)} feddan`;

  const attributionNote =
    mapMode === 'satellite'
      ? ar
        ? 'صور Esri World Imagery (Esri وMaxar وEarthstar Geographics) — تاريخ الصورة غير معروف، وليست NASA أو Sentinel.'
        : 'Esri World Imagery (Esri, Maxar, Earthstar Geographics) — capture date unknown; not NASA or Sentinel.'
      : mapMode === 'street'
        ? ar
          ? 'خريطة © مساهمي OpenStreetMap.'
          : 'Map © OpenStreetMap contributors.'
        : ar
          ? 'خريطة Esri World Topo (Esri وHERE وGarmin وFAO وNOAA وUSGS و© OpenStreetMap).'
          : 'Esri World Topo Map (Esri, HERE, Garmin, FAO, NOAA, USGS, © OpenStreetMap contributors).';

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="relative h-[360px] w-full overflow-hidden rounded-2xl border border-[#384536]/15 bg-[#1B241A] shadow-sm sm:h-[440px]">
      <div ref={mapContainerRef} className="absolute inset-0 z-0" />

      <div className="pointer-events-none absolute inset-x-3 top-3 z-[1000] flex flex-wrap items-start justify-between gap-2">
        <div className="pointer-events-auto flex items-center rounded-xl border border-[#384536]/10 bg-[#FAF7F2]/95 p-1 text-xs shadow-md">
          {(
            [
              ['satellite', SatelliteIcon, ar ? 'صور جوية' : 'Imagery'],
              ['street', LayersIcon, ar ? 'شوارع' : 'Street'],
              ['topo', CompassIcon, ar ? 'تضاريس' : 'Topo'],
            ] as const
          ).map(([mode, Icon, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => handleLayerChange(mode)}
              aria-pressed={mapMode === mode}
              className={`flex min-h-11 items-center gap-1.5 rounded-lg px-2.5 font-semibold transition active:scale-95 ${
                mapMode === mode ? 'bg-[#384536] text-white' : 'text-[#576855]'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
          {!isDrawing ? (
            <button
              type="button"
              onClick={startDrawing}
              className="min-h-11 rounded-xl bg-[#FAF7F2]/95 px-3 text-xs font-bold text-[#243023] shadow-md transition active:scale-95"
            >
               {boundary.length >= 3 ? (ar ? 'تعديل الحدود' : 'Edit boundary') : ar ? 'رسم الحدود' : 'Draw boundary'}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={saveDrawing}
                disabled={!draftValidation.valid}
                className="min-h-11 rounded-xl bg-[#2F6E3E] px-3 text-xs font-bold text-white shadow-md transition active:scale-95 disabled:opacity-40"
              >
                ✓ {ar ? `حفظ (${draft.length})` : `Save (${draft.length})`}
              </button>
              <button
                type="button"
                onClick={() => {
                  const updated = draft.slice(0, -1);
                  draftRef.current = updated;
                  setDraft(updated);
                  const L = leafletRef.current;
                  if (L) drawDraft(L, updated);
                }}
                disabled={draft.length === 0}
                className="min-h-11 rounded-xl bg-[#FAF7F2]/95 px-3 text-xs font-bold text-[#243023] shadow-md transition active:scale-95 disabled:opacity-40"
              >
                {ar ? 'تراجع' : 'Undo'}
              </button>
              <button
                type="button"
                onClick={cancelDrawing}
                className="min-h-11 rounded-xl bg-[#FAF7F2]/95 px-3 text-xs font-bold text-[#243023] shadow-md transition active:scale-95"
              >
                {ar ? 'إلغاء' : 'Cancel'}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleLocateMe}
            disabled={isLocating}
            className="flex min-h-11 items-center gap-1.5 rounded-xl bg-[#FAF7F2]/95 px-3 text-xs font-bold text-[#243023] shadow-md transition active:scale-95 disabled:opacity-60"
          >
            <span className={`h-2 w-2 rounded-full ${isLocating ? 'animate-ping bg-amber-500' : 'bg-emerald-500'}`} />
            {isLocating ? (ar ? 'جارٍ التحديد…' : 'Locating…') : ar ? 'موقعي (نقطة)' : 'GPS point'}
          </button>
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-3 bottom-7 z-[1000] flex flex-col gap-2">
        {(notice || error) && (
          <p
            role={error ? 'alert' : 'status'}
            className={`pointer-events-auto rounded-xl px-3 py-2 text-xs font-bold leading-relaxed shadow-md ${
              error ? 'bg-red-50/95 text-red-800' : 'bg-[#FAF7F2]/95 text-[#243023]'
            }`}
          >
            {error || notice}
          </p>
        )}
        <div className="flex items-end justify-between gap-2">
          <div className="pointer-events-auto min-w-0 max-w-[78%] rounded-xl bg-black/65 px-3 py-2 text-[11px] font-semibold text-white">
            <span className="block truncate text-xs font-bold">{fieldName}</span>
            <span className="mt-0.5 block text-white/85">
              {provenanceLabel} · <span className="font-mono">{lat.toFixed(4)}, {lon.toFixed(4)}</span>
            </span>
          </div>
          <div className="pointer-events-auto flex gap-1">
            <button
              type="button"
              aria-label={ar ? 'تكبير' : 'Zoom in'}
              onClick={() => mapInstanceRef.current?.zoomIn()}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-xl bg-[#FAF7F2]/95 text-base font-bold shadow-md transition active:scale-90"
            >
              +
            </button>
            <button
              type="button"
              aria-label={ar ? 'تصغير' : 'Zoom out'}
              onClick={() => mapInstanceRef.current?.zoomOut()}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-xl bg-[#FAF7F2]/95 text-base font-bold shadow-md transition active:scale-90"
            >
              −
            </button>
          </div>
        </div>
        <p className="pointer-events-auto rounded-lg bg-black/55 px-2.5 py-1.5 text-[10px] font-semibold leading-relaxed text-white/95">
          {attributionNote}
        </p>
      </div>
    </div>
  );
}
