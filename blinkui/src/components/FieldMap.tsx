'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import 'leaflet/dist/leaflet.css';
import type { Language, SubParcel } from '@/lib/types';
import {
  calculatePolygonAreaFeddan,
  isValidCoordinate,
  normalizePolygonBoundary,
  validatePolygonBoundary,
  type BoundaryProvenance,
  type LatLon,
} from '@/lib/fieldPresets';
import {
  AlertTriangleIcon,
  CheckIcon,
  CompassIcon,
  LayersIcon,
  MapIcon,
  MapPinIcon,
  SatelliteIcon,
  TrashIcon,
  XIcon,
} from './Icons';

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
  subParcels?: SubParcel[];
  onCustomPolygonChange?: (coords: LatLon[], areaFeddan: number) => void;
  onBoundaryClear?: () => void;
}

type MapMode = 'satellite' | 'street' | 'topo';

/**
 * Short, quiet attribution — one small line, never crossing the edge.
 * maxNativeZoom caps tile requests at the zoom the provider actually
 * serves for rural areas; past it Leaflet upscales the last real tile
 * instead of requesting z19 tiles that 404 into blank grey.
 */
function layerFor(mode: MapMode, ar: boolean) {
  switch (mode) {
    case 'street':
      return {
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        maxZoom: 19,
        maxNativeZoom: 19,
        attribution: '© OpenStreetMap contributors',
      };
    case 'topo':
      return {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 19,
        maxNativeZoom: 18,
        attribution: 'Esri, HERE, Garmin',
      };
    default:
      return {
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        maxZoom: 19,
        maxNativeZoom: 18,
        attribution: 'Esri, Maxar, Earthstar Geographics',
      };
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Full-bleed field map: edge to edge, no card, no border, no radius.
 * Icon controls only; the field pill wraps instead of truncating.
 */
export default function FieldMap({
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
  const tileErrorShownRef = useRef(false);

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

  // Tile failure must be visible, and recovery must clear it. Attached to
  // every base layer (initial and after a layer switch — previously the
  // switch dropped the handler, so a dead layer failed silently), and
  // tileload clears only the tile-error notice, not unrelated notices.
  const attachTileFailureNotice = (layer: any) => {
    layer?.on?.('tileerror', () => {
      tileErrorShownRef.current = true;
      setNotice(langRef.current === 'ar' ? 'صور الخريطة مش بتحمّل' : 'Map imagery failed to load');
    });
    layer?.on?.('tileload', () => {
      if (tileErrorShownRef.current) {
        tileErrorShownRef.current = false;
        setNotice(null);
      }
    });
  };

  const boundary = useMemo(
    () => normalizePolygonBoundary(polygonBoundary),
    [polygonBoundary]
  );
  const boundaryArea = useMemo(
    () => calculatePolygonAreaFeddan(boundary),
    [boundary]
  );
  const draftValidation = useMemo(() => validatePolygonBoundary(draft), [draft]);

  const drawBoundary = (L: any, ring: LatLon[], subs: SubParcel[] | undefined) => {
    if (!boundaryLayerRef.current) return;
    boundaryLayerRef.current.clearLayers();
    // Sub-parcels only when supplied; area from their own ring.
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
      }).addTo(boundaryLayerRef.current);
      poly.bindTooltip(
        `<div style="font-family:sans-serif;font-size:11px;font-weight:bold;text-align:center">` +
          `<div>${escapeHtml(ar ? sp.nameAr : sp.nameEn)}</div>` +
          `<div>${area.toFixed(2)} ${ar ? 'فدان' : 'feddan'}</div></div>`,
        { sticky: true }
      );
    });
    // No supplied ring means no polygon — no default box, no invented land.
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
      L.polyline(corners, { color: '#2F6E3E', weight: 3, dashArray: '5, 5' }).addTo(
        draftLayerRef.current
      );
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
      const handle = L.marker(corner, { icon, draggable: true }).addTo(
        draftLayerRef.current
      );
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
      const layer = layerFor('satellite', langRef.current === 'ar');
      baseLayerRef.current = L.tileLayer(layer.url, {
        maxZoom: layer.maxZoom,
        maxNativeZoom: layer.maxNativeZoom,
        attribution: layer.attribution,
        keepBuffer: 2,
      }).addTo(map);
      attachTileFailureNotice(baseLayerRef.current);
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
        onLocationChangeRef.current(
          Number(pos.lat.toFixed(6)),
          Number(pos.lng.toFixed(6))
        );
        setNotice(langRef.current === 'ar' ? 'نقطة فقط — الحدود زي ما هي' : 'Point only — boundary unchanged');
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
          setNotice(langRef.current === 'ar' ? 'نقطة فقط — بدون حدود' : 'Point only — no boundary');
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
      drawBoundary(L, boundary, subParcels);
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
    if (!isDrawing) drawBoundary(L, boundary, subParcels);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lon, boundary, subParcels, isDrawing, coordsValid]);

  const handleLayerChange = (mode: MapMode) => {
    setMapMode(mode);
    const L = leafletRef.current;
    const map = mapInstanceRef.current;
    if (!L || !map) return;
    if (baseLayerRef.current) map.removeLayer(baseLayerRef.current);
    const layer = layerFor(mode, ar);
    baseLayerRef.current = L.tileLayer(layer.url, {
      maxZoom: layer.maxZoom,
      maxNativeZoom: layer.maxNativeZoom,
      attribution: layer.attribution,
      keepBuffer: 2,
    }).addTo(map);
    attachTileFailureNotice(baseLayerRef.current);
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
    setNotice(ar ? 'انقر الزوايا بالترتيب، ثم احفظ' : 'Tap corners in order, then save');
    boundaryLayerRef.current?.clearLayers();
    drawDraft(L, initial);
  };

  const cancelDrawing = () => {
    const L = leafletRef.current;
    setIsDrawing(false);
    draftRef.current = [];
    setDraft([]);
    draftLayerRef.current?.clearLayers();
    if (L) drawBoundary(L, boundary, subParcels);
  };

  const saveDrawing = () => {
    if (!draftValidation.valid) {
      setError(
        draftValidation.error === 'self_intersecting'
          ? ar
            ? 'الحدود متقاطعة — رتّب النقاط حول الأرض'
            : 'Boundary crosses itself — order points around the field'
          : ar
            ? '3 نقاط على الأقل'
            : 'At least 3 points'
      );
      return;
    }
    if (!onCustomPolygonChange) {
      setError(ar ? 'مفيش حفظ هنا — لم يُحفظ شيء' : 'No save handler here — nothing saved');
      return;
    }
    onCustomPolygonChange(
      draftValidation.ring,
      Number(draftValidation.areaFeddan.toFixed(2))
    );
    setNotice(
      ar
        ? `اتحفظت حدودك — ${draftValidation.areaFeddan.toFixed(2)} فدان`
        : `Boundary saved — ${draftValidation.areaFeddan.toFixed(2)} feddan`
    );
    setIsDrawing(false);
    draftRef.current = [];
    setDraft([]);
    draftLayerRef.current?.clearLayers();
    const L = leafletRef.current;
    if (L) drawBoundary(L, draftValidation.ring, undefined);
  };

  const handleLocateMe = () => {
    if (!navigator.geolocation) {
      setError(ar ? 'المتصفح لا يدعم الموقع' : 'Geolocation unsupported');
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
          setError(ar ? 'إحداثيات غير صالحة' : 'Invalid coordinates');
          return;
        }
        const accuracy = Number.isFinite(pos.coords.accuracy)
          ? Math.round(pos.coords.accuracy)
          : null;
        onLocationChange(uLat, uLon, ar ? 'موقعي' : 'My location');
        setNotice(
          ar
            ? `نقطة موقع${accuracy ? ` ±${accuracy} م` : ''} — بدون حدود`
            : `GPS point${accuracy ? ` ±${accuracy} m` : ''} — no boundary`
        );
      },
      () => {
        setIsLocating(false);
        setError(ar ? 'تعذر تحديد الموقع' : 'Location failed');
      },
      { timeout: 10_000, maximumAge: 60_000 }
    );
  };

  if (!coordsValid) {
    return (
      <div
        className="flex h-[54dvh] min-h-[320px] w-full items-center justify-center gap-2.5 bg-[#EDE6D9] px-4 text-sm font-black text-[#A8382B]"
        role="alert"
      >
        <AlertTriangleIcon className="h-6 w-6 shrink-0" />
        {ar ? 'إحداثيات غير صالحة' : 'Invalid coordinates'}
      </div>
    );
  }

  const provenanceShort =
    boundary.length < 3
      ? ar
        ? 'بدون حدود'
        : 'No boundary'
      : boundaryProvenance === 'user_drawn'
        ? ar
          ? 'حدودك'
          : 'Your boundary'
        : boundaryProvenance === 'illustrative_sample'
          ? ar
            ? 'عينة توضيحية'
            : 'Sample'
          : ar
            ? 'مصدر غير مؤكد'
            : 'Unverified';

  const iconBtn =
    'pointer-events-auto flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[#FAF7F2]/95 text-[#243023] shadow-md transition active:scale-95';

  return (
    <div
      dir={ar ? 'rtl' : 'ltr'}
      className="relative h-[54dvh] min-h-[360px] w-full overflow-hidden bg-[#1B241A] sm:h-[58dvh] sm:max-h-[640px] [&_.leaflet-control-attribution]:!max-w-[72vw] [&_.leaflet-control-attribution]:!overflow-hidden [&_.leaflet-control-attribution]:!text-ellipsis [&_.leaflet-control-attribution]:!whitespace-nowrap [&_.leaflet-control-attribution]:!bg-black/45 [&_.leaflet-control-attribution]:!px-2 [&_.leaflet-control-attribution]:!py-0.5 [&_.leaflet-control-attribution]:!text-[10px] [&_.leaflet-control-attribution]:!text-white/90"
    >
      <div ref={mapContainerRef} className="absolute inset-0 z-0" />

      {/* Top: one layer-cycle icon + drawing / GPS icons. Nothing else. */}
      <div className="pointer-events-none absolute inset-x-3 top-3 z-[1000] flex items-start justify-between gap-2">
        {(() => {
          const modes = [
            ['satellite', SatelliteIcon, ar ? 'صور أقمار صناعية' : 'Satellite imagery'],
            ['street', LayersIcon, ar ? 'شوارع' : 'Street'],
            ['topo', CompassIcon, ar ? 'تضاريس' : 'Topo'],
          ] as const;
          const idx = modes.findIndex(([m]) => m === mapMode);
          const [, CurrentIcon, currentLabel] = modes[idx];
          const [nextMode, , nextLabel] = modes[(idx + 1) % modes.length];
          return (
            <button
              type="button"
              onClick={() => handleLayerChange(nextMode)}
              aria-label={`${currentLabel} — ${ar ? 'بدّل لـ' : 'switch to'} ${nextLabel}`}
              title={`${currentLabel} → ${nextLabel}`}
              className={iconBtn}
            >
              <CurrentIcon className="h-5 w-5" />
            </button>
          );
        })()}

        <div className="flex items-center gap-2">
          {!isDrawing ? (
            <button
              type="button"
              onClick={startDrawing}
              aria-label={boundary.length >= 3 ? (ar ? 'تعديل الحدود' : 'Edit boundary') : ar ? 'رسم الحدود' : 'Draw boundary'}
              title={boundary.length >= 3 ? (ar ? 'تعديل الحدود' : 'Edit boundary') : ar ? 'رسم الحدود' : 'Draw boundary'}
              className={iconBtn}
            >
              <MapIcon className="h-5 w-5" />
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={saveDrawing}
                disabled={!draftValidation.valid}
                aria-label={ar ? 'حفظ الحدود' : 'Save boundary'}
                className="pointer-events-auto flex min-h-11 items-center gap-1 rounded-full bg-[#2F6E3E] px-3.5 text-xs font-black text-white shadow-md transition active:scale-95 disabled:opacity-40"
              >
                <CheckIcon className="h-4 w-4" />
                <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                  {draft.length}
                </span>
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
                className="pointer-events-auto min-h-11 rounded-full bg-[#FAF7F2]/95 px-3.5 text-xs font-black text-[#243023] shadow-md transition active:scale-95 disabled:opacity-40"
              >
                {ar ? 'تراجع' : 'Undo'}
              </button>
              {boundary.length >= 3 && onBoundaryClear && (
                <button
                  type="button"
                  onClick={() => {
                    onBoundaryClear();
                    cancelDrawing();
                    setNotice(ar ? 'اتحذفت الحدود — النقطة باقية' : 'Boundary deleted — point remains');
                  }}
                  aria-label={ar ? 'حذف الحدود' : 'Delete boundary'}
                  title={ar ? 'حذف الحدود' : 'Delete boundary'}
                  className={`${iconBtn} text-[#A8382B]`}
                >
                  <TrashIcon className="h-5 w-5" />
                </button>
              )}
              <button
                type="button"
                onClick={cancelDrawing}
                aria-label={ar ? 'إلغاء' : 'Cancel'}
                title={ar ? 'إلغاء' : 'Cancel'}
                className={iconBtn}
              >
                <XIcon className="h-5 w-5" />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleLocateMe}
            disabled={isLocating}
            aria-label={ar ? 'موقعي' : 'My location'}
            title={ar ? 'موقعي' : 'My location'}
            className={`${iconBtn} disabled:opacity-60`}
          >
            <MapPinIcon className={`h-5 w-5 ${isLocating ? 'animate-pulse text-[#B87314]' : ''}`} />
          </button>
        </div>
      </div>

      {/* Bottom: notice, field pill (wraps, never truncates), zoom.
          Attribution is Leaflet's own small control under this row. */}
      <div className="pointer-events-none absolute inset-x-3 bottom-8 z-[1000] flex flex-col gap-2">
        {(notice || error) && (
          <p
            role={error ? 'alert' : 'status'}
            className={`pointer-events-auto flex items-center gap-2 self-start rounded-full px-3.5 py-2 text-xs font-black shadow-md ${
              error ? 'bg-red-50/95 text-red-800' : 'bg-[#FAF7F2]/95 text-[#243023]'
            }`}
          >
            {error && <AlertTriangleIcon className="h-4 w-4 shrink-0" />}
            {error || notice}
          </p>
        )}
        <div className="flex items-end justify-between gap-2">
          <div className="pointer-events-auto min-w-0 max-w-[calc(100%-6.5rem)] rounded-2xl bg-black/55 px-3 py-1.5 text-white sm:max-w-sm">
            <span className="block break-words text-[13px] font-black leading-snug">
              {fieldName}
            </span>
            <span className="block text-[11px] font-bold text-white/85">
              {provenanceShort}
              {boundary.length >= 3 && (
                <>
                  {' · '}
                  <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                    {boundaryArea.toFixed(2)}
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
