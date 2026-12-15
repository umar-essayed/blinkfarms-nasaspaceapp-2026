'use client';

// ==============================================================================
// BlinkFarms GIS map — one map for dashboard, map page, and field drawing.
//
// Cleanliness is the acceptance rule: by default the map shows only the
// satellite basemap, the field boundary, a small name/area pill, one layers
// button, zoom, a tiny north arrow, a tiny scale bar, and attribution.
// Everything else (basemap switch, analytical layers, opacity, measure,
// GPS, fullscreen, concepts, coordinates) lives behind the layers button
// and appears only when asked for. Legends appear only while their layer
// is on.
//
// Data honesty: tiles come through our same-origin proxy (lib/gis.ts
// allowlist) with per-source attribution; NDVI is a real Sentinel-2 raster
// with scene date/cloud shown; soil clay is the static SoilGrids raster;
// soil moisture is a modelled point value labelled as a point. Unavailable
// layers say so with a reason instead of painting invented colours.
// ==============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  BASEMAPS,
  CONCEPTS,
  CONCEPT_ORDER,
  GIS_LAYERS,
  SOIL_CLAY_LEGEND,
  TILE_SOURCES,
  basemapById,
  classifyNdvi,
  conceptTooltip,
  formatArea,
  formatCoords,
  formatDistanceM,
  ndviGradientCss,
  polygonPerimeterM,
  polylineLengthM,
  tileProxyUrl,
  type BasemapId,
  type ConceptId,
  type GisLayerId,
  type MoistureLayerData,
  type NdviLayerData,
  type TileSourceId,
} from '@/lib/gis';
import { formatArea as formatAreaUnit } from '@/lib/units';
import {
  ZONE_CLASSES,
  ZONE_LOW_MAX,
  ZONE_MID_MAX,
  ZONE_PIXEL_M,
  ZONING_SOURCE,
  recommendationText,
  zoningUnavailableText,
  type ZoningLayerData,
} from '@/lib/zoning';
import { useAreaUnit } from '@/lib/useAreaUnit';
import type { ScoutingPin } from '@/lib/scoutingPins';
import {
  AlertTriangleIcon,
  CheckIcon,
  CompassIcon,
  CrosshairIcon,
  DropletsIcon,
  InfoIcon,
  LayersIcon,
  LeafIcon,
  MapIcon,
  MapPinIcon,
  MaximizeIcon,
  MountainIcon,
  RouteIcon,
  RulerIcon,
  SatelliteIcon,
  TrashIcon,
  XIcon,
} from './Icons';

export interface GisMapProps {
  lat: number;
  lon: number;
  fieldName: string;
  lang: Language;
  /** Point only: click, drag, and GPS never invent a boundary. */
  onLocationChange: (lat: number, lon: number, locationName?: string) => void;
  canopyTempAnomaly?: number;
  isShockActive?: boolean;
  isSimulatingTelemetry?: boolean;
  polygonBoundary?: LatLon[];
  boundaryProvenance?: BoundaryProvenance;
  /**
   * Account field id for server-owned layers (greenness zones). Null =
   * sample/device-only field: zones declare themselves unavailable
   * instead of zoning a boundary the server does not own.
   */
  fieldId?: string | null;
  subParcels?: SubParcel[];
  onCustomPolygonChange?: (coords: LatLon[], areaFeddan: number) => void;
  onBoundaryClear?: () => void;
  variant?: 'dashboard' | 'page';
  /**
   * Start in draw mode (field-creation page). Without this the page says
   * "tap corners" while the map is in view mode and taps only move the
   * point — drawing hid behind the layers panel.
   */
  initialMode?: 'view' | 'draw';
  /** Corners restored from a saved draft (draw mode); drawn as-is. */
  initialDraft?: LatLon[];
  /** Every draft change (tap, undo, drag end, cancel, confirm) so the
   *  page can persist a resumable draft. Points only — no boundary is
   *  claimed until the user confirms. */
  onDraftChange?: (points: LatLon[]) => void;
  /**
   * Externally edited draft corners (keyboard coordinate entry on the
   * draw page). When this changes to something other than the map's
   * own draft, the map adopts it and redraws; changes that merely echo
   * onDraftChange back are ignored, so tapping never loops.
   */
  draftPoints?: LatLon[];
  /** Move the view to a searched/GPS point (nonce retriggers). */
  focusPoint?: { lat: number; lon: number; zoom?: number; nonce: number } | null;
  /** First-run drawing: hide the raw coordinates pill (technical noise). */
  hideCoordsReadout?: boolean;
  /** Scouting pins (r14): small amber dots; the only map furniture they
   *  add. Absent = no pins, exactly as before. */
  scoutingPins?: ScoutingPin[];
  /** Explicit add mode: the next map tap places a pin instead of moving
   *  the field point. Owned by the parent (its button toggles it). */
  scoutingAddMode?: boolean;
  onScoutingTap?: (lat: number, lon: number) => void;
  onScoutingPinSelect?: (pinId: string) => void;
  selectedScoutingPinId?: string | null;
}

type Mode = 'view' | 'draw' | 'measure';

const BASEMAP_ICONS: Record<BasemapId, typeof SatelliteIcon> = {
  satellite: SatelliteIcon,
  hybrid: LayersIcon,
  streets: RouteIcon,
  topo: MountainIcon,
};

const LAYER_ICONS: Record<GisLayerId, typeof LeafIcon> = {
  boundary: MapIcon,
  ndvi: LeafIcon,
  zones: LayersIcon,
  moisture: DropletsIcon,
  soil: LayersIcon,
  labels: RouteIcon,
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function niceScale(lat: number, zoom: number): { distanceM: number; widthPx: number } {
  const metersPerPixel = (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
  const target = metersPerPixel * 84;
  const steps = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
  const distanceM = steps.reduce((best, s) =>
    Math.abs(s - target) < Math.abs(best - target) ? s : best,
  );
  return { distanceM, widthPx: Math.round(distanceM / metersPerPixel) };
}

export default function GisMap({
  lat,
  lon,
  fieldName,
  lang,
  onLocationChange,
  polygonBoundary,
  boundaryProvenance = 'unknown',
  fieldId = null,
  subParcels,
  onCustomPolygonChange,
  onBoundaryClear,
  variant = 'dashboard',
  initialMode = 'view',
  initialDraft,
  onDraftChange,
  draftPoints,
  focusPoint,
  hideCoordsReadout = false,
  scoutingPins,
  scoutingAddMode = false,
  onScoutingTap,
  onScoutingPinSelect,
  selectedScoutingPinId = null,
}: GisMapProps) {
  const ar = lang === 'ar';
  const coordsValid = isValidCoordinate(lat, lon);

  const containerRef = useRef<HTMLDivElement>(null);
  const mapElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const leafletRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const baseGroupRef = useRef<any>(null);
  const labelsGroupRef = useRef<any>(null);
  const rasterGroupRef = useRef<any>(null);
  const boundaryGroupRef = useRef<any>(null);
  const draftGroupRef = useRef<any>(null);
  const measureGroupRef = useRef<any>(null);
  const gpsGroupRef = useRef<any>(null);
  const scoutingGroupRef = useRef<any>(null);
  const ndviLayerRef = useRef<any>(null);
  const zonesLayerRef = useRef<any>(null);
  const soilLayerRef = useRef<any>(null);
  const tileStatsRef = useRef({ loads: 0, errors: 0 });
  const fallbackDoneRef = useRef(false);

  const [basemap, setBasemap] = useState<BasemapId>('satellite');
  const [panelOpen, setPanelOpen] = useState(false);
  const [showConcepts, setShowConcepts] = useState(false);
  const [infoLayer, setInfoLayer] = useState<GisLayerId | null>(null);
  const [layersOn, setLayersOn] = useState<Record<GisLayerId, boolean>>({
    boundary: true,
    ndvi: false,
    zones: false,
    moisture: false,
    soil: false,
    labels: false,
  });
  const [opacity, setOpacity] = useState(0.75);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [draft, setDraft] = useState<LatLon[]>(() =>
    initialMode === 'draw' && initialDraft && initialDraft.length > 0
      ? [...initialDraft]
      : initialMode === 'draw' && polygonBoundary && polygonBoundary.length >= 3
        ? [...polygonBoundary]
        : []
  );
  const [measurePts, setMeasurePts] = useState<LatLon[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const [readout, setReadout] = useState<LatLon>([lat, lon]);
  const [scale, setScale] = useState(() => niceScale(lat, 15));
  const [ndviData, setNdviData] = useState<NdviLayerData | null>(null);
  const [ndviLoading, setNdviLoading] = useState(false);
  const [moistureData, setMoistureData] = useState<MoistureLayerData | null>(null);
  const [moistureLoading, setMoistureLoading] = useState(false);
  // Zones are keyed by field+boundary: data computed for another field or
  // an older ring is never painted on the current one.
  const [zonesState, setZonesState] = useState<{ key: string; data: ZoningLayerData } | null>(null);
  const [zonesLoading, setZonesLoading] = useState(false);

  const onLocationChangeRef = useRef(onLocationChange);
  onLocationChangeRef.current = onLocationChange;
  const langRef = useRef(lang);
  langRef.current = lang;
  const areaUnit = useAreaUnit();
  const areaUnitRef = useRef(areaUnit);
  areaUnitRef.current = areaUnit;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const notifyDraft = useCallback((points: LatLon[]) => {
    onDraftChangeRef.current?.(points.map((p) => [p[0], p[1]] as LatLon));
  }, []);
  const measureRef = useRef(measurePts);
  measureRef.current = measurePts;
  const basemapRef = useRef(basemap);
  basemapRef.current = basemap;
  const layersOnRef = useRef(layersOn);
  layersOnRef.current = layersOn;
  const scoutingAddModeRef = useRef(scoutingAddMode);
  scoutingAddModeRef.current = scoutingAddMode;
  const onScoutingTapRef = useRef(onScoutingTap);
  onScoutingTapRef.current = onScoutingTap;
  const onScoutingPinSelectRef = useRef(onScoutingPinSelect);
  onScoutingPinSelectRef.current = onScoutingPinSelect;
  const scoutingPinsRef = useRef(scoutingPins);
  scoutingPinsRef.current = scoutingPins;
  const selectedScoutingPinIdRef = useRef(selectedScoutingPinId);
  selectedScoutingPinIdRef.current = selectedScoutingPinId;
  const opacityRef = useRef(opacity);
  opacityRef.current = opacity;

  const boundary = useMemo(() => normalizePolygonBoundary(polygonBoundary), [polygonBoundary]);
  const zonesKey = `${fieldId ?? 'none'}:${JSON.stringify(boundary)}`;
  const zonesData = zonesState && zonesState.key === zonesKey ? zonesState.data : null;
  const boundaryArea = useMemo(() => calculatePolygonAreaFeddan(boundary), [boundary]);
  const draftValidation = useMemo(() => validatePolygonBoundary(draft), [draft]);

  // --- Tile layer construction ------------------------------------------------

  const makeTileLayer = useCallback((L: any, source: TileSourceId, item?: string, pane?: string) => {
    const meta = TILE_SOURCES[source];
    return L.tileLayer(tileProxyUrl(source, item), {
      maxZoom: 19,
      maxNativeZoom: meta.maxNativeZoom,
      attribution: meta.attribution,
      keepBuffer: 2,
      ...(pane ? { pane } : {}),
    });
  }, []);

  const applyBasemap = useCallback(
    (id: BasemapId) => {
      const L = leafletRef.current;
      const map = mapRef.current;
      if (!L || !map || !baseGroupRef.current) return;
      baseGroupRef.current.clearLayers();
      tileStatsRef.current = { loads: 0, errors: 0 };
      for (const source of basemapById(id).sources) {
        const layer = makeTileLayer(L, source);
        layer.on('tileload', () => {
          tileStatsRef.current.loads += 1;
        });
        layer.on('tileerror', () => {
          tileStatsRef.current.errors += 1;
          const { loads, errors } = tileStatsRef.current;
          // Declared fallback: a basemap that loads nothing at all switches
          // once to streets, and says so. Partial errors just get a notice.
          if (errors >= 8 && loads === 0 && !fallbackDoneRef.current && basemapRef.current !== 'streets') {
            fallbackDoneRef.current = true;
            setBasemap('streets');
            applyBasemap('streets');
            setNotice(
              langRef.current === 'ar'
                ? 'صور الأساس وقعت — بدّلنا لخريطة شوارع'
                : 'Basemap imagery failed — switched to streets',
            );
          } else if (errors === 8 && loads > 0) {
            setNotice(
              langRef.current === 'ar' ? 'بعض بلاطات الخريطة مش بتحمّل' : 'Some map tiles failed to load',
            );
          }
        });
        layer.addTo(baseGroupRef.current);
      }
    },
    [makeTileLayer],
  );

  const applyLabelsOverlay = useCallback(
    (on: boolean, base: BasemapId) => {
      const L = leafletRef.current;
      if (!L || !labelsGroupRef.current) return;
      labelsGroupRef.current.clearLayers();
      // Hybrid already carries roads+labels in its stack.
      if (!on || base === 'hybrid') return;
      makeTileLayer(L, 'transportation', undefined, 'gisLabels').addTo(labelsGroupRef.current);
      makeTileLayer(L, 'labels', undefined, 'gisLabels').addTo(labelsGroupRef.current);
    },
    [makeTileLayer],
  );

  // --- Boundary / draft / measure rendering ------------------------------------

  const drawBoundary = useCallback(
    (L: any, ring: LatLon[], subs: SubParcel[] | undefined, visible: boolean) => {
      if (!boundaryGroupRef.current) return;
      boundaryGroupRef.current.clearLayers();
      if (!visible) return;
      subs?.forEach((sp) => {
        const subRing = normalizePolygonBoundary(sp.boundary);
        if (subRing.length < 3) return;
        const area = calculatePolygonAreaFeddan(subRing);
        const poly = L.polygon(subRing, {
          color: '#2F6E3E',
          weight: 2,
          dashArray: '4, 4',
          fillOpacity: 0.1,
          fillColor: '#2F6E3E',
        }).addTo(boundaryGroupRef.current);
        poly.bindTooltip(
          `<div style="font-family:sans-serif;font-size:11px;font-weight:bold;text-align:center">` +
            `<div>${escapeHtml(langRef.current === 'ar' ? sp.nameAr : sp.nameEn)}</div>` +
            `<div>${formatAreaUnit(area, areaUnitRef.current, langRef.current === 'ar')}</div></div>`,
          { sticky: true },
        );
      });
      if (ring.length < 3) return;
      // White casing under a green line: readable on imagery and on NDVI.
      L.polygon(ring, { color: '#FFFFFF', weight: 5, opacity: 0.9, fill: false }).addTo(
        boundaryGroupRef.current,
      );
      L.polygon(ring, {
        color: '#2F6E3E',
        weight: 3,
        fillOpacity: 0.08,
        fillColor: '#2F6E3E',
      }).addTo(boundaryGroupRef.current);
    },
    [],
  );

  const drawDraft = useCallback((L: any, corners: LatLon[]) => {
    if (!draftGroupRef.current) return;
    draftGroupRef.current.clearLayers();
    if (corners.length >= 3) {
      L.polygon(corners, {
        color: '#2F6E3E',
        weight: 3,
        dashArray: '5, 5',
        fillOpacity: 0.14,
        fillColor: '#2F6E3E',
      }).addTo(draftGroupRef.current);
    } else if (corners.length === 2) {
      L.polyline(corners, { color: '#2F6E3E', weight: 3, dashArray: '5, 5' }).addTo(
        draftGroupRef.current,
      );
    }
    const setVertex = (idx: number, pos: any) => {
      const updated = [...draftRef.current];
      updated[idx] = [Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6))];
      draftRef.current = updated;
      setDraft(updated);
      const shape = draftGroupRef.current
        ?.getLayers()
        .find((layer: any) => layer instanceof L.Polygon || layer instanceof L.Polyline);
      shape?.setLatLngs(updated);
    };
    corners.forEach((corner, idx) => {
      const icon = L.divIcon({
        className: 'corner-drag-handle',
        html:
          `<div style="width:44px;height:44px;display:flex;align-items:center;justify-content:center">` +
          `<div style="width:26px;height:26px;border-radius:50%;background:#FAF7F2;border:3px solid #2F6E3E;` +
          `box-shadow:0 2px 8px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;` +
          `font-size:11px;font-weight:700;color:#2F6E3E">${idx + 1}</div></div>`,
        iconSize: [44, 44],
        iconAnchor: [22, 22],
      });
      const handle = L.marker(corner, { icon, draggable: true }).addTo(draftGroupRef.current);
      handle.on('drag', (e: any) => setVertex(idx, e.target.getLatLng()));
      handle.on('dragend', () => { drawDraft(L, draftRef.current); onDraftChangeRef.current?.(draftRef.current); });
    });
    // Midpoint handles: drag one to insert a vertex there (GIS editing).
    if (corners.length >= 2 && corners.length < 64) {
      const edges = corners.length >= 3 ? corners.length : corners.length - 1;
      for (let i = 0; i < edges; i += 1) {
        const a = corners[i];
        const b = corners[(i + 1) % corners.length];
        const mid: LatLon = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const icon = L.divIcon({
          className: 'midpoint-handle',
          html:
            `<div style="width:44px;height:44px;display:flex;align-items:center;justify-content:center">` +
            `<div style="width:14px;height:14px;border-radius:50%;background:rgba(250,247,242,.85);` +
            `border:2px solid #2F6E3E;box-shadow:0 1px 4px rgba(0,0,0,.4)"></div></div>`,
          iconSize: [44, 44],
          iconAnchor: [22, 22],
        });
        const handle = L.marker(mid, { icon, draggable: true }).addTo(draftGroupRef.current);
        let insertedAt = -1;
        handle.on('drag', (e: any) => {
          const pos = e.target.getLatLng();
          if (insertedAt === -1) {
            insertedAt = i + 1;
            const updated = [...draftRef.current];
            updated.splice(insertedAt, 0, [Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6))]);
            draftRef.current = updated;
            setDraft(updated);
          } else {
            setVertex(insertedAt, pos);
          }
        });
        handle.on('dragend', () => { drawDraft(L, draftRef.current); onDraftChangeRef.current?.(draftRef.current); });
      }
    }
  }, []);

  const drawMeasure = useCallback((L: any, pts: LatLon[]) => {
    if (!measureGroupRef.current) return;
    measureGroupRef.current.clearLayers();
    if (pts.length >= 3) {
      L.polygon(pts, {
        color: '#B87314',
        weight: 2.5,
        dashArray: '2, 4',
        fillOpacity: 0.12,
        fillColor: '#B87314',
      }).addTo(measureGroupRef.current);
    } else if (pts.length === 2) {
      L.polyline(pts, { color: '#B87314', weight: 2.5, dashArray: '2, 4' }).addTo(
        measureGroupRef.current,
      );
    }
    pts.forEach((pt) => {
      L.circleMarker(pt, {
        radius: 5,
        color: '#FFFFFF',
        weight: 2,
        fillColor: '#B87314',
        fillOpacity: 1,
      }).addTo(measureGroupRef.current);
    });
  }, []);

  // Scouting pins: one small amber dot each (40px hit area, 18px visual;
  // the selected pin grows a ring). No labels, no popups with user text —
  // tapping a pin selects it and the list under the map shows the note.
  const drawScoutingPins = useCallback((L: any) => {
    if (!scoutingGroupRef.current) return;
    scoutingGroupRef.current.clearLayers();
    for (const pin of scoutingPinsRef.current || []) {
      if (!isValidCoordinate(pin.latitude, pin.longitude)) continue;
      const selected = pin.id === selectedScoutingPinIdRef.current;
      const size = selected ? 24 : 18;
      const icon = L.divIcon({
        className: 'scouting-pin-marker',
        html:
          `<div style="width:40px;height:40px;display:flex;align-items:center;justify-content:center">` +
          `<div style="width:${size}px;height:${size}px;border-radius:50%;background:#B87314;` +
          `border:3px solid #FAF7F2;box-shadow:0 2px 8px rgba(0,0,0,.45)` +
          `${selected ? ',0 0 0 4px rgba(184,115,20,.45)' : ''};` +
          `display:flex;align-items:center;justify-content:center">` +
          `<div style="width:5px;height:5px;background:#FAF7F2;border-radius:50%"></div></div></div>`,
        iconSize: [40, 40],
        iconAnchor: [20, 20],
      });
      const marker = L.marker([pin.latitude, pin.longitude], {
        icon,
        keyboard: false,
        title: langRef.current === 'ar' ? 'نقطة معاينة' : 'Scouting pin',
      }).addTo(scoutingGroupRef.current);
      marker.on('click', () => onScoutingPinSelectRef.current?.(pin.id));
    }
  }, []);

  // Redraw when pins/selection change after the map exists; the init
  // effect draws whatever was already loaded when Leaflet arrives.
  useEffect(() => {
    const L = leafletRef.current;
    if (L) drawScoutingPins(L);
  }, [scoutingPins, selectedScoutingPinId, drawScoutingPins]);

  // --- Map init -----------------------------------------------------------------

  useEffect(() => {
    if (!coordsValid || !mapElRef.current) return;
    let cancelled = false;
    import('leaflet').then((leafletModule) => {
      if (cancelled || !mapElRef.current || mapRef.current) return;
      const L = leafletModule.default || leafletModule;
      leafletRef.current = L;
      const map = L.map(mapElRef.current, {
        center: [lat, lon],
        zoom: 15,
        zoomControl: false,
        attributionControl: true,
      });
      map.attributionControl?.setPrefix(false);
      // Assign before applyBasemap: it guards on mapRef and would no-op,
      // leaving a grey map with a boundary and no tiles.
      mapRef.current = map;
      map.createPane('gisRaster');
      map.getPane('gisRaster')!.style.zIndex = '350';
      map.createPane('gisLabels');
      map.getPane('gisLabels')!.style.zIndex = '450';
      baseGroupRef.current = L.layerGroup().addTo(map);
      rasterGroupRef.current = L.layerGroup().addTo(map);
      labelsGroupRef.current = L.layerGroup().addTo(map);
      boundaryGroupRef.current = L.layerGroup().addTo(map);
      draftGroupRef.current = L.layerGroup().addTo(map);
      measureGroupRef.current = L.layerGroup().addTo(map);
      gpsGroupRef.current = L.layerGroup().addTo(map);
      scoutingGroupRef.current = L.layerGroup().addTo(map);
      applyBasemap(basemapRef.current);

      const icon = L.divIcon({
        className: 'field-point-marker',
        // 44px hit area around the same 22px visual dot (r13 touch floor).
        html:
          `<div style="width:44px;height:44px;display:flex;align-items:center;justify-content:center">` +
          `<div style="width:22px;height:22px;background:#384536;border:3px solid #FAF7F2;border-radius:50%;` +
          `box-shadow:0 2px 8px rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center">` +
          `<div style="width:6px;height:6px;background:#FBF0D3;border-radius:50%"></div></div></div>`,
        iconSize: [44, 44],
        iconAnchor: [22, 22],
      });
      const marker = L.marker([lat, lon], { icon, draggable: true }).addTo(map);
      markerRef.current = marker;
      marker.on('dragend', () => {
        if (modeRef.current !== 'view') return;
        const pos = marker.getLatLng();
        if (!isValidCoordinate(pos.lat, pos.lng)) return;
        onLocationChangeRef.current(Number(pos.lat.toFixed(6)), Number(pos.lng.toFixed(6)));
        setNotice(langRef.current === 'ar' ? 'نقطة فقط — الحدود زي ما هي' : 'Point only — boundary unchanged');
      });

      map.on('click', (e: any) => {
        const clickLat = Number(e.latlng.lat.toFixed(6));
        const clickLon = Number(e.latlng.lng.toFixed(6));
        if (!isValidCoordinate(clickLat, clickLon)) return;
        if (scoutingAddModeRef.current) {
          // Add-pin mode wins over every other tap meaning: the field
          // point and any draft stay exactly where they were.
          onScoutingTapRef.current?.(clickLat, clickLon);
        } else if (modeRef.current === 'draw') {
          if (draftRef.current.length >= 64) {
            setError(langRef.current === 'ar' ? 'وصلت لحد 64 نقطة' : '64-point limit reached');
            return;
          }
          const updated = [...draftRef.current, [clickLat, clickLon] as LatLon];
          draftRef.current = updated;
          setDraft(updated);
          notifyDraft(updated);
          setError(null);
          drawDraft(L, updated);
        } else if (modeRef.current === 'measure') {
          const updated = [...measureRef.current, [clickLat, clickLon] as LatLon];
          measureRef.current = updated;
          setMeasurePts(updated);
          drawMeasure(L, updated);
        } else {
          marker.setLatLng(e.latlng);
          onLocationChangeRef.current(clickLat, clickLon);
          setNotice(langRef.current === 'ar' ? 'نقطة فقط — بدون حدود' : 'Point only — no boundary');
        }
      });
      map.on('mousemove', (e: any) => setReadout([e.latlng.lat, e.latlng.lng]));
      const syncView = () => {
        const c = map.getCenter();
        setReadout([c.lat, c.lng]);
        setScale(niceScale(c.lat, map.getZoom()));
      };
      map.on('moveend zoomend', syncView);

      requestAnimationFrame(() => {
        map.invalidateSize();
        syncView();
      });
      if (typeof ResizeObserver !== 'undefined' && mapElRef.current) {
        const ro = new ResizeObserver(() => map.invalidateSize());
        ro.observe(mapElRef.current);
        map.on('unload', () => ro.disconnect());
      }
      drawBoundary(L, boundary, subParcels, layersOnRef.current.boundary);
      drawScoutingPins(L);
      if (modeRef.current === 'draw' && draftRef.current.length > 0) {
        drawDraft(L, draftRef.current);
        if (draftRef.current.length >= 2) {
          try {
            map.fitBounds(L.latLngBounds(draftRef.current), { padding: [48, 48], maxZoom: 16 });
          } catch { /* validated points */ }
        }
      }
      if (boundary.length >= 3) {
        try {
          map.fitBounds(L.latLngBounds(boundary), { padding: [36, 36], maxZoom: 16 });
        } catch {
          /* validated ring */
        }
      }
    });
    return () => {
      cancelled = true;
      mapRef.current?.remove();
      mapRef.current = null;
    };
    // Initial centre/boundary read once; later changes go through sync effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coordsValid]);

  // Sync point + boundary when the parent changes them.
  const lastBoundaryKeyRef = useRef('');
  useEffect(() => {
    const L = leafletRef.current;
    const map = mapRef.current;
    if (!L || !map || !coordsValid) return;
    markerRef.current?.setLatLng([lat, lon]);
    if (mode !== 'draw') drawBoundary(L, boundary, subParcels, layersOn.boundary);
    const key = JSON.stringify(boundary);
    if (key !== lastBoundaryKeyRef.current) {
      lastBoundaryKeyRef.current = key;
      if (boundary.length >= 3 && mode === 'view') {
        try {
          map.fitBounds(L.latLngBounds(boundary), { padding: [36, 36], maxZoom: 16 });
        } catch {
          /* validated ring */
        }
      }
    }
  }, [lat, lon, boundary, subParcels, mode, layersOn.boundary, coordsValid, drawBoundary]);

  // Searched / GPS point from the page: move the view there (the marker
  // sync above only moves the pin). Drawing state is untouched.
  const lastFocusNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!focusPoint || focusPoint.nonce === lastFocusNonceRef.current) return;
    lastFocusNonceRef.current = focusPoint.nonce;
    if (!isValidCoordinate(focusPoint.lat, focusPoint.lon)) return;
    mapRef.current?.setView(
      [focusPoint.lat, focusPoint.lon],
      focusPoint.zoom ?? Math.max(mapRef.current.getZoom() || 15, 15)
    );
    markerRef.current?.setLatLng([focusPoint.lat, focusPoint.lon]);
  }, [focusPoint]);

  // Adopt externally edited corners (keyboard entry). The ref tracks
  // the last prop value seen, so the initial/restored draft is never
  // wiped by the page's first render, and echoes of our own
  // onDraftChange (same points) are no-ops.
  const lastDraftPropRef = useRef<string | null>(null);
  useEffect(() => {
    if (draftPoints === undefined) return;
    const key = JSON.stringify(draftPoints);
    if (lastDraftPropRef.current === null) {
      lastDraftPropRef.current = key;
      return;
    }
    if (key === lastDraftPropRef.current) return;
    lastDraftPropRef.current = key;
    if (key === JSON.stringify(draftRef.current)) return;
    const L = leafletRef.current;
    draftRef.current = draftPoints;
    setDraft(draftPoints);
    if (draftPoints.length > 0) {
      setMode('draw');
      boundaryGroupRef.current?.clearLayers();
      if (L) drawDraft(L, draftPoints);
    } else {
      draftGroupRef.current?.clearLayers();
      // Keyboard confirm cleared the draft into a boundary: leave draw
      // mode so the confirmed boundary actually renders.
      if (boundary.length >= 3) {
        setMode('view');
        if (L) drawBoundary(L, boundary, subParcels, layersOnRef.current.boundary);
      }
    }
  }, [draftPoints, boundary, subParcels, drawDraft, drawBoundary]);

  // --- Analytical layers ---------------------------------------------------------

  const fetchLayer = useCallback(
    async (layer: 'ndvi' | 'moisture') => {
      const setLoading = layer === 'ndvi' ? setNdviLoading : setMoistureLoading;
      setLoading(true);
      try {
        const res = await fetch(`/api/gis/layers?layer=${layer}&lat=${lat}&lon=${lon}`);
        const data = await res.json().catch(() => null);
        if (layer === 'ndvi') setNdviData(data as NdviLayerData | null);
        else setMoistureData(data as MoistureLayerData | null);
      } catch {
        if (layer === 'ndvi') {
          setNdviData({ status: 'unavailable', reason: 'request_failed', resolutionM: 10, source: 'optical_satellite_10m' });
        } else {
          setMoistureData({ status: 'unavailable', reason: 'request_failed', source: 'forecast_weather' });
        }
      } finally {
        setLoading(false);
      }
    },
    [lat, lon],
  );

  const fetchZones = useCallback(async () => {
    const key = zonesKey;
    if (!fieldId) {
      setZonesState({
        key,
        data: {
          status: 'unavailable',
          reason: 'field_not_saved',
          thresholds: { lowMax: ZONE_LOW_MAX, midMax: ZONE_MID_MAX },
          pixelM: ZONE_PIXEL_M,
          source: ZONING_SOURCE,
        },
      });
      return;
    }
    if (boundary.length < 3) {
      setZonesState({
        key,
        data: {
          status: 'unavailable',
          reason: 'no_boundary',
          thresholds: { lowMax: ZONE_LOW_MAX, midMax: ZONE_MID_MAX },
          pixelM: ZONE_PIXEL_M,
          source: ZONING_SOURCE,
        },
      });
      return;
    }
    setZonesLoading(true);
    try {
      const res = await fetch(`/api/gis/layers?layer=zones&fieldId=${encodeURIComponent(fieldId)}`);
      const data = (await res.json().catch(() => null)) as ZoningLayerData | null;
      setZonesState({
        key,
        data: data ?? {
          status: 'unavailable',
          reason: 'request_failed',
          thresholds: { lowMax: ZONE_LOW_MAX, midMax: ZONE_MID_MAX },
          pixelM: ZONE_PIXEL_M,
          source: ZONING_SOURCE,
        },
      });
    } catch {
      setZonesState({
        key,
        data: {
          status: 'unavailable',
          reason: 'request_failed',
          thresholds: { lowMax: ZONE_LOW_MAX, midMax: ZONE_MID_MAX },
          pixelM: ZONE_PIXEL_M,
          source: ZONING_SOURCE,
        },
      });
    } finally {
      setZonesLoading(false);
    }
  }, [fieldId, boundary.length, zonesKey]);

  // Field or boundary changed under an open zones layer: re-zone the new
  // ring instead of leaving the previous field's shares on screen.
  const zonesOnRef = useRef(false);
  useEffect(() => {
    zonesOnRef.current = layersOn.zones;
  }, [layersOn.zones]);
  const lastZonesKeyRef = useRef(zonesKey);
  useEffect(() => {
    if (lastZonesKeyRef.current === zonesKey) return;
    lastZonesKeyRef.current = zonesKey;
    if (zonesOnRef.current) void fetchZones();
  }, [zonesKey, fetchZones]);

  // NDVI raster follows the fetched scene.
  useEffect(() => {
    const L = leafletRef.current;
    if (!L || !rasterGroupRef.current) return;
    if (ndviLayerRef.current) {
      rasterGroupRef.current.removeLayer(ndviLayerRef.current);
      ndviLayerRef.current = null;
    }
    if (layersOn.ndvi && ndviData?.status === 'ok' && ndviData.item) {
      const layer = makeTileLayer(L, 'ndvi', ndviData.item, 'gisRaster');
      layer.setOpacity(opacityRef.current);
      let errorNoted = false;
      layer.on('tileerror', () => {
        if (!errorNoted) {
          errorNoted = true;
          setNotice(langRef.current === 'ar' ? 'بلاطات الخضرة مش بتحمّل' : 'Greenness tiles failed to load');
        }
      });
      layer.addTo(rasterGroupRef.current);
      ndviLayerRef.current = layer;
    }
  }, [layersOn.ndvi, ndviData, makeTileLayer]);

  // Zone tiles are classified raster clipped to the field boundary: each
  // tile is drawn on a canvas and masked with the polygon path, so zones
  // never paint the neighbours' land.
  useEffect(() => {
    const L = leafletRef.current;
    if (!L || !rasterGroupRef.current) return;
    if (zonesLayerRef.current) {
      rasterGroupRef.current.removeLayer(zonesLayerRef.current);
      zonesLayerRef.current = null;
    }
    if (!(layersOn.zones && zonesData?.status === 'ok' && zonesData.item && boundary.length >= 3)) {
      return;
    }
    const item = zonesData.item;
    const ring = boundary;
    let errorNoted = false;
    const ClippedZones = L.GridLayer.extend({
      createTile(coords: any, done: (err: any, tile: HTMLElement) => void) {
        const tile = document.createElement('canvas');
        tile.width = 256;
        tile.height = 256;
        const img = new Image();
        img.onload = () => {
          const ctx = tile.getContext('2d');
          const map = mapRef.current;
          if (ctx && map) {
            ctx.drawImage(img, 0, 0);
            ctx.globalCompositeOperation = 'destination-in';
            ctx.beginPath();
            ring.forEach(([la, lo], i) => {
              const p = map.project([la, lo], coords.z);
              const px = p.x - coords.x * 256;
              const py = p.y - coords.y * 256;
              if (i === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            });
            ctx.closePath();
            ctx.fill();
          }
          done(null, tile);
        };
        img.onerror = () => {
          if (!errorNoted) {
            errorNoted = true;
            setNotice(langRef.current === 'ar' ? 'بلاطات المناطق مش بتحمّل' : 'Zone tiles failed to load');
          }
          done(null, tile);
        };
        img.src = tileProxyUrl('ndvi-zones', item)
          .replace('{z}', String(coords.z))
          .replace('{x}', String(coords.x))
          .replace('{y}', String(coords.y));
        return tile;
      },
    });
    const layer = new ClippedZones({
      opacity: opacityRef.current,
      pane: 'gisRaster',
      attribution: TILE_SOURCES['ndvi-zones'].attribution,
      maxZoom: 19,
      maxNativeZoom: TILE_SOURCES['ndvi-zones'].maxNativeZoom,
    });
    layer.addTo(rasterGroupRef.current);
    zonesLayerRef.current = layer;
  }, [layersOn.zones, zonesData, boundary]);

  // Soil-clay raster is a static WMS layer; no fetch needed to switch it on.
  useEffect(() => {
    const L = leafletRef.current;
    if (!L || !rasterGroupRef.current) return;
    if (soilLayerRef.current) {
      rasterGroupRef.current.removeLayer(soilLayerRef.current);
      soilLayerRef.current = null;
    }
    if (layersOn.soil) {
      const layer = makeTileLayer(L, 'soil-clay', undefined, 'gisRaster');
      layer.setOpacity(opacityRef.current);
      let errorNoted = false;
      layer.on('tileerror', () => {
        if (!errorNoted) {
          errorNoted = true;
          setNotice(langRef.current === 'ar' ? 'بلاطات التربة مش بتحمّل' : 'Soil tiles failed to load');
        }
      });
      layer.addTo(rasterGroupRef.current);
      soilLayerRef.current = layer;
    }
  }, [layersOn.soil, makeTileLayer]);

  useEffect(() => {
    ndviLayerRef.current?.setOpacity(opacity);
    zonesLayerRef.current?.setOpacity(opacity);
    soilLayerRef.current?.setOpacity(opacity);
  }, [opacity]);

  const toggleLayer = (id: GisLayerId) => {
    const next = !layersOn[id];
    if (id === 'labels') {
      if (next) {
        setLayersOn((s) => ({ ...s, labels: true }));
        applyLabelsOverlay(true, basemap);
      } else {
        setLayersOn((s) => ({ ...s, labels: false }));
        if (basemap === 'hybrid') {
          setBasemap('satellite');
          applyBasemap('satellite');
        } else {
          applyLabelsOverlay(false, basemap);
        }
      }
      return;
    }
    setLayersOn((s) => ({ ...s, [id]: next }));
    if (next && id === 'ndvi' && !ndviData) void fetchLayer('ndvi');
    if (next && id === 'zones' && !zonesData) void fetchZones();
    if (next && id === 'moisture' && !moistureData) void fetchLayer('moisture');
  };

  const switchBasemap = (id: BasemapId) => {
    fallbackDoneRef.current = false;
    setBasemap(id);
    applyBasemap(id);
    if (id === 'hybrid') setLayersOn((s) => ({ ...s, labels: true }));
    applyLabelsOverlay(layersOn.labels, id);
  };

  // --- Tools ---------------------------------------------------------------------

  const startDrawing = () => {
    const L = leafletRef.current;
    if (!L) return;
    const initial = boundary.length >= 3 ? [...boundary] : [];
    draftRef.current = initial;
    setDraft(initial);
    setMode('draw');
    setPanelOpen(false);
    setError(null);
    setNotice(ar ? 'انقر الزوايا بالترتيب، واسحب النقاط أو منتصف الضلع للتعديل' : 'Tap corners in order; drag points or edge midpoints to edit');
    boundaryGroupRef.current?.clearLayers();
    drawDraft(L, initial);
  };

  const cancelDrawing = () => {
    const L = leafletRef.current;
    setMode('view');
    draftRef.current = [];
    setDraft([]);
    notifyDraft([]);
    draftGroupRef.current?.clearLayers();
    if (L) drawBoundary(L, boundary, subParcels, layersOn.boundary);
  };

  const saveDrawing = () => {
    if (!draftValidation.valid) {
      setError(
        draftValidation.error === 'self_intersecting'
          ? ar
            ? 'الحدود متقاطعة — رتّب النقاط حول الأرض'
            : 'Boundary crosses itself — order points around the field'
          : ar
            ? '3 نقاط على الأقل ومساحة معقولة'
            : 'At least 3 points and a plausible area',
      );
      return;
    }
    if (!onCustomPolygonChange) {
      setError(ar ? 'مفيش حفظ هنا — لم يُحفظ شيء' : 'No save handler here — nothing saved');
      return;
    }
    onCustomPolygonChange(draftValidation.ring, Number(draftValidation.areaFeddan.toFixed(2)));
    setNotice(
      ar
        ? `اتحفظت حدودك — ${formatArea(draftValidation.ring, true, areaUnit)}`
        : `Boundary saved — ${formatArea(draftValidation.ring, false, areaUnit)}`,
    );
    setMode('view');
    draftRef.current = [];
    setDraft([]);
    notifyDraft([]);
    draftGroupRef.current?.clearLayers();
    const L = leafletRef.current;
    if (L) drawBoundary(L, draftValidation.ring, undefined, layersOn.boundary);
  };

  const startMeasure = () => {
    setMode('measure');
    setPanelOpen(false);
    measureRef.current = [];
    setMeasurePts([]);
    measureGroupRef.current?.clearLayers();
    setNotice(ar ? 'انقر نقاط القياس' : 'Tap measure points');
  };

  const stopMeasure = () => {
    setMode('view');
    measureRef.current = [];
    setMeasurePts([]);
    measureGroupRef.current?.clearLayers();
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
        const accuracy = Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null;
        const L = leafletRef.current;
        if (L && gpsGroupRef.current && accuracy) {
          gpsGroupRef.current.clearLayers();
          L.circle([uLat, uLon], {
            radius: accuracy,
            color: '#384536',
            weight: 1,
            dashArray: '3, 5',
            fillOpacity: 0.08,
          }).addTo(gpsGroupRef.current);
        }
        mapRef.current?.setView([uLat, uLon], Math.max(mapRef.current.getZoom() || 15, 15));
        onLocationChange(uLat, uLon, ar ? 'موقعي' : 'My location');
        setNotice(
          ar
            ? `نقطة موقع${accuracy ? ` ±${accuracy} م` : ''} — بدون حدود`
            : `GPS point${accuracy ? ` ±${accuracy} m` : ''} — no boundary`,
        );
      },
      () => {
        setIsLocating(false);
        setError(ar ? 'تعذر تحديد الموقع' : 'Location failed');
      },
      { timeout: 10_000, maximumAge: 60_000 },
    );
  };

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void el.requestFullscreen?.().catch(() => {});
    setTimeout(() => mapRef.current?.invalidateSize(), 350);
  };

  const recenter = () => {
    const map = mapRef.current;
    const L = leafletRef.current;
    if (!map) return;
    if (boundary.length >= 3 && L) {
      try {
        map.fitBounds(L.latLngBounds(boundary), { padding: [36, 36], maxZoom: 16 });
        return;
      } catch {
        /* fall through */
      }
    }
    map.setView([lat, lon], 15);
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
  const showReadout = mode !== 'view';
  const measureDistance = polylineLengthM(measurePts);
  const measureArea = measurePts.length >= 3 ? formatArea(measurePts, ar, areaUnit) : null;
  const draftStats =
    draft.length >= 3
      ? `${formatArea(draft, ar, areaUnit)} · ${ar ? 'محيط' : 'perimeter'} ${formatDistanceM(polygonPerimeterM(draft), ar)}`
      : draft.length === 2
        ? formatDistanceM(polylineLengthM(draft), ar)
        : null;

  const layerStatus = (id: GisLayerId): string | null => {
    if (id === 'ndvi') {
      if (ndviLoading) return ar ? 'بيحمّل المشهد…' : 'Loading scene…';
      if (ndviData?.status === 'unavailable') return ar ? 'غير متاح حاليًا' : 'Unavailable now';
      if (ndviData?.sceneDate) {
        const date = ndviData.sceneDate.slice(0, 10);
        return ar
          ? `مشهد ${date} · من ${ndviData.ageDays ?? '?'} يوم`
          : `Scene ${date} · ${ndviData.ageDays ?? '?'}d ago`;
      }
    }
    if (id === 'zones') {
      if (zonesLoading) return ar ? 'بيقسّم الحقل…' : 'Zoning the field…';
      if (zonesData?.status === 'unavailable') return ar ? 'غير متاح حاليًا' : 'Unavailable now';
      if (zonesData?.sceneDate) {
        const date = zonesData.sceneDate.slice(0, 10);
        return ar
          ? `مشهد ${date} · من ${zonesData.ageDays ?? '?'} يوم`
          : `Scene ${date} · ${zonesData.ageDays ?? '?'}d ago`;
      }
    }
    if (id === 'moisture') {
      if (moistureLoading) return ar ? 'بيحمّل…' : 'Loading…';
      if (moistureData?.status === 'unavailable') return ar ? 'غير متاح حاليًا' : 'Unavailable now';
      if (moistureData?.observedAt) return ar ? 'نموذج — قيمة نقطة' : 'Model — point value';
    }
    if (id === 'soil') return ar ? 'خريطة ثابتة 2020' : 'Static map 2020';
    return null;
  };

  return (
    <div
      ref={containerRef}
      dir={ar ? 'rtl' : 'ltr'}
      className={`relative w-full overflow-hidden bg-[#1B241A] fullscreen:h-dvh ${
        variant === 'dashboard'
          ? 'h-[44dvh] min-h-[300px] sm:h-[58dvh] sm:max-h-[640px]'
          : 'h-[52dvh] min-h-[340px] sm:h-[440px] lg:h-[480px]'
      } [&_.leaflet-control-attribution]:!max-w-[70vw] [&_.leaflet-control-attribution]:!overflow-hidden [&_.leaflet-control-attribution]:!text-ellipsis [&_.leaflet-control-attribution]:!whitespace-nowrap [&_.leaflet-control-attribution]:!bg-black/45 [&_.leaflet-control-attribution]:!px-2 [&_.leaflet-control-attribution]:!py-0.5 [&_.leaflet-control-attribution]:!text-[11px] [&_.leaflet-control-attribution]:!text-white/90`}
    >
      <div
        ref={mapElRef}
        className={`absolute inset-0 z-0 ${scoutingAddMode ? '[&_.leaflet-container]:cursor-crosshair cursor-crosshair' : ''}`}
        role="group"
        aria-label={
          ar
            ? 'خريطة الحقل — الأزرار حولها للطبقات والتكبير، ورسم الحدود بالنقر أو بإدخال الإحداثيات أسفل الخريطة'
            : 'Field map — buttons around it control layers and zoom; draw by tapping or by entering coordinates below the map'
        }
      />

      {/* North arrow — tiny, quiet, click recentres on the field. */}
      <button
        type="button"
        onClick={recenter}
        aria-label={ar ? 'الشمال — إعادة التمركز على الحقل' : 'North — recentre on field'}
        title={ar ? 'الشمال' : 'North'}
        className="pointer-events-auto absolute start-3 top-3 z-[1000] flex min-h-11 min-w-11 flex-col items-center justify-center rounded-full bg-[#FAF7F2]/90 text-[#243023] shadow-md transition active:scale-95"
      >
        <span aria-hidden="true" className="text-[11px] font-black leading-none">N</span>
        <span aria-hidden="true" className="text-sm font-black leading-none text-[#A8382B]">↑</span>
      </button>

      {/* Add-pin mode: one clear instruction pill, only while active. */}
      {scoutingAddMode && (
        <div
          className="pointer-events-none absolute left-1/2 top-3 z-[1000] flex max-w-[calc(100vw-140px)] -translate-x-1/2 items-center gap-1.5 rounded-full bg-[#B87314] px-3.5 py-2 text-xs font-black text-[#FAF7F2] shadow-lg"
          role="status"
          aria-live="polite"
        >
          <MapPinIcon className="h-4 w-4 shrink-0" />
          <span className="truncate">
            {ar ? 'المس مكان الملاحظة' : 'Tap the spot you noticed'}
          </span>
        </div>
      )}

      {/* The one door: layers button + its panel. */}
      <div className="pointer-events-none absolute bottom-3 end-3 top-3 z-[1000] flex flex-col items-end gap-2">
        <button
          type="button"
          onClick={() => setPanelOpen((o) => !o)}
          aria-expanded={panelOpen}
          aria-label={ar ? 'الطبقات والأدوات' : 'Layers and tools'}
          title={ar ? 'الطبقات' : 'Layers'}
          className={`${iconBtn} ${panelOpen ? '!bg-[#384536] !text-[#FAF7F2]' : ''}`}
        >
          <LayersIcon className="h-5 w-5" />
        </button>

        {panelOpen && (
          <div
            className="pointer-events-auto min-h-0 w-[264px] max-w-[calc(100vw-24px)] flex-1 overflow-y-auto rounded-3xl bg-[#FAF7F2]/95 p-3 shadow-xl"
            role="group"
            aria-label={ar ? 'الطبقات والأدوات' : 'Layers and tools'}
          >
            {/* Basemaps: four quiet icon chips. */}
            <div className="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label={ar ? 'خريطة الأساس' : 'Basemap'}>
              {BASEMAPS.map((b) => {
                const Icon = BASEMAP_ICONS[b.id];
                const active = basemap === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    title={ar ? b.noteAr : b.noteEn}
                    onClick={() => switchBasemap(b.id)}
                    className={`flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-2xl px-1 py-1.5 text-[11px] font-black transition active:scale-95 ${
                      active ? 'bg-[#384536] text-[#FAF7F2]' : 'bg-[#EDE6D9]/70 text-[#384536]'
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                    {ar ? b.labelAr : b.labelEn}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 px-1 text-[11px] font-bold text-[#7E907C]">
              {ar ? basemapById(basemap).noteAr : basemapById(basemap).noteEn}
            </p>

            {/* Analytical layers. */}
            <div className="mt-2 border-t border-[#384536]/10 pt-1">
              {GIS_LAYERS.map((meta) => {
                const Icon = LAYER_ICONS[meta.id];
                const on = layersOn[meta.id];
                const status = layerStatus(meta.id);
                return (
                  <div key={meta.id}>
                    <div className="flex min-h-11 items-center gap-2 px-1">
                      <Icon className={`h-5 w-5 shrink-0 ${on ? 'text-[#2F6E3E]' : 'text-[#7E907C]'}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-black text-[#243023]">
                          {ar ? meta.labelAr : meta.labelEn}
                          {meta.id === 'ndvi' && (
                            <span dir="ltr" className="ms-1 text-[11px] font-bold text-[#7E907C] [unicode-bidi:isolate]">NDVI</span>
                          )}
                        </span>
                        {on && status && (
                          <span className="block truncate text-[11px] font-bold text-[#7E907C]">
                            <bdi>{status}</bdi>
                          </span>
                        )}
                      </span>
                      <button
                        type="button"
                        aria-label={`${ar ? 'شرح' : 'About'} ${ar ? meta.labelAr : meta.labelEn}`}
                        title={conceptTooltip(meta.concept, ar)}
                        onClick={() => setInfoLayer((cur) => (cur === meta.id ? null : meta.id))}
                        className="flex min-h-11 min-w-11 items-center justify-center text-[#7E907C] transition active:scale-95"
                      >
                        <InfoIcon className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={on}
                        aria-label={ar ? meta.labelAr : meta.labelEn}
                        onClick={() => toggleLayer(meta.id)}
                        className="flex min-h-11 min-w-11 shrink-0 items-center justify-center"
                      >
                        <span
                          className={`relative block h-7 w-12 rounded-full transition ${on ? 'bg-[#2F6E3E]' : 'bg-[#D8CFBB]'}`}
                        >
                          <span
                            className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${
                              on ? 'start-[22px]' : 'start-0.5'
                            }`}
                          />
                        </span>
                      </button>
                    </div>
                    {infoLayer === meta.id && (
                      <p className="mx-1 mb-2 rounded-2xl bg-[#EDE6D9]/70 px-3 py-2 text-[12px] font-bold leading-relaxed text-[#384536]">
                        {ar ? CONCEPTS[meta.concept].explainAr : CONCEPTS[meta.concept].explainEn}
                        <span className="mt-1 block text-[11px] text-[#7E907C]">
                          {ar ? meta.sourceAr : meta.sourceEn} · {ar ? meta.resolutionAr : meta.resolutionEn}
                        </span>
                      </p>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Opacity only while a raster layer is on. */}
            {(layersOn.ndvi || layersOn.zones || layersOn.soil) && (
              <label className="mt-1 flex min-h-11 items-center gap-2 border-t border-[#384536]/10 px-1 pt-2 text-[12px] font-black text-[#384536]">
                {ar ? 'شفافية' : 'Opacity'}
                <input
                  type="range"
                  min={20}
                  max={100}
                  value={Math.round(opacity * 100)}
                  onChange={(e) => setOpacity(Number(e.target.value) / 100)}
                  aria-label={ar ? 'شفافية الطبقة' : 'Layer opacity'}
                  className="min-h-11 min-w-0 flex-1 accent-[#2F6E3E]"
                />
                <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                  {Math.round(opacity * 100)}%
                </span>
              </label>
            )}

            {/* Tools: icons only. */}
            <div className="mt-2 flex items-center justify-between border-t border-[#384536]/10 px-1 pt-2">
              {(
                [
                  [MapIcon, boundary.length >= 3 ? (ar ? 'تعديل الحدود' : 'Edit boundary') : ar ? 'رسم الحدود' : 'Draw boundary', startDrawing],
                  [RulerIcon, ar ? 'قياس' : 'Measure', startMeasure],
                  [CrosshairIcon, ar ? 'موقعي' : 'My location', handleLocateMe],
                  [MaximizeIcon, ar ? 'ملء الشاشة' : 'Fullscreen', toggleFullscreen],
                  [InfoIcon, ar ? 'المفاهيم' : 'Concepts', () => setShowConcepts((s) => !s)],
                ] as const
              ).map(([Icon, label, action]) => (
                <button
                  key={label}
                  type="button"
                  onClick={action}
                  aria-label={label}
                  title={label}
                  className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-[#384536] transition hover:bg-[#EDE6D9] active:scale-95"
                >
                  <Icon className={`h-5 w-5 ${isLocating && label === (ar ? 'موقعي' : 'My location') ? 'animate-pulse text-[#B87314]' : ''}`} />
                </button>
              ))}
            </div>

            <p
              dir="ltr"
              className="mt-2 border-t border-[#384536]/10 px-1 pt-2 text-center text-[11px] font-bold text-[#7E907C] tabular-nums [unicode-bidi:isolate]"
            >
              {formatCoords(readout[0], readout[1])}
            </p>

            {showConcepts && (
              <dl className="mt-1 border-t border-[#384536]/10 px-1 pt-2">
                {CONCEPT_ORDER.map((id: ConceptId) => {
                  const c = CONCEPTS[id];
                  return (
                    <div key={id} className="py-1.5">
                      <dt className="text-[12px] font-black text-[#243023]">
                        {ar ? c.nameAr : c.nameEn}{' '}
                        <span dir="ltr" className="text-[11px] font-bold text-[#7E907C] [unicode-bidi:isolate]">
                          {c.abbr} · {ar ? c.unitAr : c.unitEn}
                        </span>
                      </dt>
                      <dd className="text-[12px] font-bold leading-relaxed text-[#576855]">
                        {ar ? c.explainAr : c.explainEn}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            )}
          </div>
        )}
      </div>

      {/* Draw / measure bar — only while that mode is active. */}
      {mode !== 'view' && (
        <div className="pointer-events-none absolute inset-x-3 top-3 z-[1000] flex justify-center">
          <div className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-full bg-[#FAF7F2]/95 py-1.5 pe-1.5 ps-3.5 shadow-lg">
            <span className="text-[12px] font-black text-[#243023]" role="status" aria-live="polite">
              <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                {mode === 'draw' ? draft.length : measurePts.length}
              </span>{' '}
              {ar ? 'نقاط' : 'pts'}
              {(mode === 'draw' ? draftStats : measurePts.length >= 2 ? `${formatDistanceM(measureDistance, ar)}${measureArea ? ` · ${measureArea}` : ''}` : null) && (
                <span className="hidden min-[420px]:inline">
                  {' · '}
                  <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                    {mode === 'draw'
                      ? draftStats
                      : `${formatDistanceM(measureDistance, ar)}${measureArea ? ` · ${measureArea}` : ''}`}
                  </span>
                </span>
              )}
            </span>
            {mode === 'draw' && draft.length >= 3 && !draftValidation.valid && (
              <span className="flex items-center gap-1 text-[12px] font-black text-[#A8382B]" role="alert">
                <AlertTriangleIcon className="h-4 w-4" />
                {draftValidation.error === 'self_intersecting'
                  ? ar
                    ? 'متقاطعة'
                    : 'Crossing'
                  : ar
                    ? 'غير صالحة'
                    : 'Invalid'}
              </span>
            )}
            {mode === 'draw' ? (
              <>
                <button
                  type="button"
                  onClick={saveDrawing}
                  disabled={!draftValidation.valid}
                  aria-label={ar ? 'تثبيت الحدود' : 'Confirm boundary'}
                  className="flex min-h-11 items-center gap-1 rounded-full bg-[#2F6E3E] px-3.5 text-xs font-black text-white transition active:scale-95 disabled:opacity-40"
                >
                  <CheckIcon className="h-4 w-4" />
                  {ar ? 'تثبيت' : 'Confirm'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const updated = draft.slice(0, -1);
                    draftRef.current = updated;
                    setDraft(updated);
                    notifyDraft(updated);
                    const L = leafletRef.current;
                    if (L) drawDraft(L, updated);
                  }}
                  disabled={draft.length === 0}
                  className="min-h-11 rounded-full px-3 text-xs font-black text-[#384536] transition active:scale-95 disabled:opacity-40"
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
                    className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-[#A8382B] transition active:scale-95"
                  >
                    <TrashIcon className="h-5 w-5" />
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  const updated = measurePts.slice(0, -1);
                  measureRef.current = updated;
                  setMeasurePts(updated);
                  const L = leafletRef.current;
                  if (L) drawMeasure(L, updated);
                }}
                disabled={measurePts.length === 0}
                className="min-h-11 rounded-full px-3 text-xs font-black text-[#384536] transition active:scale-95 disabled:opacity-40"
              >
                {ar ? 'تراجع' : 'Undo'}
              </button>
            )}
            <button
              type="button"
              onClick={mode === 'draw' ? cancelDrawing : stopMeasure}
              aria-label={ar ? 'إلغاء' : 'Cancel'}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-[#384536] transition active:scale-95"
            >
              <XIcon className="h-5 w-5" />
            </button>
          </div>
        </div>
      )}

      {/* Notice / error — one quiet line, top centre under the bar. */}
      {(notice || error) && mode === 'view' && (
        <div className="pointer-events-none absolute inset-x-3 top-16 z-[999] flex justify-center">
          <p
            role={error ? 'alert' : 'status'}
            className={`pointer-events-auto flex max-w-full items-center gap-2 rounded-full px-3.5 py-2 text-xs font-black shadow-md ${
              error ? 'bg-red-50/95 text-red-800' : 'bg-[#FAF7F2]/95 text-[#243023]'
            }`}
          >
            {error && <AlertTriangleIcon className="h-4 w-4 shrink-0" />}
            <span className="min-w-0">{error || notice}</span>
            <button
              type="button"
              aria-label={ar ? 'إغلاق' : 'Dismiss'}
              onClick={() => {
                setNotice(null);
                setError(null);
              }}
              className="shrink-0 text-[#7E907C]"
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </p>
        </div>
      )}

      {/* Bottom stack: legends (only for active layers), field pill, zoom+scale. */}
      <div className={`pointer-events-none absolute inset-x-3 bottom-7 z-[1000] flex items-end justify-between gap-2 ${panelOpen ? 'max-sm:hidden' : ''}`}>
        <div className="flex min-w-0 max-w-[calc(100%-6rem)] flex-col items-start gap-1.5">
          {layersOn.ndvi && (
            <div className="pointer-events-auto w-48 max-w-full rounded-2xl bg-[#FAF7F2]/95 px-3 py-2 shadow-md">
              <p className="flex items-baseline justify-between gap-2 text-[12px] font-black text-[#243023]" title={conceptTooltip('ndvi', ar)}>
                <span>
                  {ar ? 'خضرة النبات' : 'Greenness'}{' '}
                  <span dir="ltr" className="text-[11px] font-bold text-[#7E907C] [unicode-bidi:isolate]">NDVI</span>
                </span>
                {ndviData?.status === 'ok' && ndviData.pointNdvi !== null && ndviData.pointNdvi !== undefined && (
                  <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                    {ndviData.pointNdvi.toFixed(2)}
                  </span>
                )}
              </p>
              {ndviLoading ? (
                <p className="mt-1 text-[11px] font-bold text-[#7E907C]">{ar ? 'بيحمّل أحدث مشهد…' : 'Loading latest scene…'}</p>
              ) : ndviData?.status === 'ok' ? (
                <>
                  <div dir="ltr" className="relative mt-1.5 h-2.5 rounded-full" style={{ background: ndviGradientCss() }} />
                  <div dir="ltr" className="relative mt-0.5 h-3 text-[11px] font-bold text-[#576855] tabular-nums">
                    {[-0.2, 0, 0.2, 0.4, 0.6, 0.9].map((v) => (
                      <span
                        key={v}
                        className="absolute -translate-x-1/2"
                        style={{ left: `${((v + 0.2) / 1.1) * 100}%` }}
                      >
                        {v.toFixed(1)}
                      </span>
                    ))}
                  </div>
                  <p className="mt-0.5 flex flex-wrap gap-x-1.5 text-[11px] font-bold leading-snug text-[#7E907C]">
                    {ndviData.pointNdvi !== null && ndviData.pointNdvi !== undefined && (
                      <span>{classifyNdvi(ndviData.pointNdvi, ar)}</span>
                    )}
                    <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                      {ndviData.sceneDate?.slice(0, 10)}
                    </span>
                    {ndviData.ageDays !== undefined && (
                      <span>
                        {ar ? 'منذ' : 'age'}{' '}
                        <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{ndviData.ageDays}</span>{' '}
                        {ar ? 'يوم' : 'days'}
                      </span>
                    )}
                    {ndviData.cloudCoverPct !== null && ndviData.cloudCoverPct !== undefined && (
                      <span>
                        {ar ? 'سحاب' : 'cloud'}{' '}
                        <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                          {ndviData.cloudCoverPct.toFixed(0)}%
                        </span>
                      </span>
                    )}
                    <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">10 m</span>
                  </p>
                </>
              ) : (
                <p className="mt-1 text-[11px] font-bold text-[#A8382B]">
                  {ar ? 'غير متاح — مفيش مشهد صالح أو المصدر وقع' : 'Unavailable — no valid scene or source down'}
                </p>
              )}
            </div>
          )}

          {layersOn.zones && (
            <div className="pointer-events-auto w-56 max-w-full rounded-2xl bg-[#FAF7F2]/95 px-3 py-2 shadow-md">
              <p className="text-[12px] font-black text-[#243023]" title={conceptTooltip('ndvi', ar)}>
                {ar ? 'تباين الخضرة داخل الحقل' : 'Greenness zones in the field'}
              </p>
              {zonesLoading ? (
                <p className="mt-1 text-[11px] font-bold text-[#7E907C]">
                  {ar ? 'بيقسّم الحقل من أحدث مشهد…' : 'Zoning from the latest scene…'}
                </p>
              ) : zonesData?.status === 'ok' && zonesData.zones ? (
                <>
                  <ul className="mt-1 space-y-0.5">
                    {ZONE_CLASSES.map((cls) => {
                      const zone = zonesData.zones?.find((z) => z.id === cls.id);
                      if (!zone) return null;
                      return (
                        <li key={cls.id} className="flex items-center gap-1.5 text-[11px] font-bold text-[#384536]">
                          <span
                            aria-hidden="true"
                            className="h-3 w-3 shrink-0 rounded-[4px] border border-black/15"
                            style={{ background: cls.color }}
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {ar ? cls.labelAr : cls.labelEn}
                          </span>
                          <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                            {zone.sharePct.toFixed(1)}%
                          </span>
                          <span dir="ltr" className="text-[#7E907C] tabular-nums [unicode-bidi:isolate]">
                            {formatAreaUnit(zone.areaFeddan, areaUnit, ar) ?? ''}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                  {zonesData.recommendation && recommendationText(zonesData.recommendation, zonesData.weakLocation, ar) && (
                    <p className="mt-1.5 rounded-xl bg-[#EDE6D9]/80 px-2 py-1 text-[11px] font-black leading-snug text-[#7A3B12]">
                      {recommendationText(zonesData.recommendation, zonesData.weakLocation, ar)}
                    </p>
                  )}
                  <p className="mt-1 flex flex-wrap gap-x-1.5 text-[11px] font-bold leading-snug text-[#7E907C]">
                    <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                      {zonesData.sceneDate?.slice(0, 10)}
                    </span>
                    {zonesData.ageDays !== undefined && (
                      <span>
                        {ar ? 'منذ' : 'age'}{' '}
                        <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{zonesData.ageDays}</span>{' '}
                        {ar ? 'يوم' : 'days'}
                      </span>
                    )}
                    {zonesData.cloudCoverPct !== null && zonesData.cloudCoverPct !== undefined && (
                      <span>
                        {ar ? 'سحاب المشهد' : 'scene cloud'}{' '}
                        <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                          {zonesData.cloudCoverPct.toFixed(0)}%
                        </span>
                      </span>
                    )}
                    {zonesData.coveragePct !== undefined && (
                      <span>
                        {ar ? 'تغطية صالحة' : 'valid cover'}{' '}
                        <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                          {zonesData.coveragePct.toFixed(0)}%
                        </span>
                      </span>
                    )}
                    <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">10 m</span>
                  </p>
                  <p className="mt-0.5 text-[11px] font-bold leading-snug text-[#7E907C]">
                    {ar ? (
                      <>
                        عتبات ثابتة: أحمر أقل من{' '}
                        <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">0.2</span>
                        {' '}وأخضر{' '}
                        <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">0.4</span>
                        {' '}فأكثر — الخضرة المنخفضة مش تشخيص سبب
                      </>
                    ) : (
                      'Fixed thresholds: red below 0.2, green 0.4 and up — low greenness is not a cause diagnosis'
                    )}
                  </p>
                </>
              ) : (
                <p className="mt-1 text-[11px] font-bold leading-snug text-[#A8382B]">
                  {zoningUnavailableText(zonesData?.reason, ar)}
                  {zonesData?.sceneDate && (
                    <>
                      {' · '}
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                        {zonesData.sceneDate.slice(0, 10)}
                      </span>
                    </>
                  )}
                </p>
              )}
            </div>
          )}

          {layersOn.soil && (
            <div className="pointer-events-auto w-48 max-w-full rounded-2xl bg-[#FAF7F2]/95 px-3 py-2 shadow-md">
              <p className="text-[12px] font-black text-[#243023]" title={conceptTooltip('clay', ar)}>
                {ar ? 'طين التربة' : 'Soil clay'}{' '}
                <span className="text-[11px] font-bold text-[#7E907C]">{ar ? SOIL_CLAY_LEGEND.unitAr : SOIL_CLAY_LEGEND.unitEn}</span>
              </p>
              <div dir="ltr" className="mt-1.5 h-2.5 rounded-full" style={{ background: SOIL_CLAY_LEGEND.gradientCss }} />
              <div dir="ltr" className="mt-0.5 flex justify-between text-[11px] font-bold text-[#576855] tabular-nums">
                {SOIL_CLAY_LEGEND.ticksPct.map((v) => (
                  <span key={v}>{v}</span>
                ))}
              </div>
              <p className="mt-0.5 text-[11px] font-bold leading-snug text-[#7E907C]">
                {ar ? 'خريطة تربة ثابتة · 250 م · ' : 'Static soil map · 250 m · '}
                {ar ? SOIL_CLAY_LEGEND.noteAr : SOIL_CLAY_LEGEND.noteEn}
              </p>
            </div>
          )}

          {layersOn.moisture && (
            <div className="pointer-events-auto w-48 max-w-full rounded-2xl bg-[#FAF7F2]/95 px-3 py-2 shadow-md">
              <p className="flex items-baseline justify-between gap-2 text-[12px] font-black text-[#243023]" title={conceptTooltip('soilMoisture', ar)}>
                <span>{ar ? 'رطوبة التربة' : 'Soil moisture'}</span>
                {moistureData?.status === 'ok' && moistureData.layers && (
                  <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                    {Math.round((moistureData.layers.find((l) => l.depth === '9-27')?.value ?? moistureData.layers[0].value) * 100)}%
                  </span>
                )}
              </p>
              {moistureLoading ? (
                <p className="mt-1 text-[11px] font-bold text-[#7E907C]">{ar ? 'بيحمّل…' : 'Loading…'}</p>
              ) : moistureData?.status === 'ok' && moistureData.layers ? (
                <>
                  <p dir="ltr" className="mt-1 flex flex-wrap gap-x-2 text-[11px] font-bold text-[#576855] tabular-nums">
                    {moistureData.layers.map((l) => (
                      <span key={l.depth}>
                        {l.depth}cm {Math.round(l.value * 100)}%
                      </span>
                    ))}
                  </p>
                  <p className="mt-0.5 text-[11px] font-bold leading-snug text-[#7E907C]">
                    {ar ? 'نموذج طقس — قيمة نقطة، مش حساس' : 'Weather model — point value, not a probe'}
                  </p>
                </>
              ) : (
                <p className="mt-1 text-[11px] font-bold text-[#A8382B]">
                  {ar ? 'غير متاح حاليًا' : 'Unavailable now'}
                </p>
              )}
            </div>
          )}

          <div className="pointer-events-auto min-w-0 max-w-full rounded-2xl bg-black/55 px-3 py-1.5 text-white">
            <span className="block break-words text-[13px] font-black leading-snug">
              <bdi>{fieldName}</bdi>
            </span>
            <span className="block text-[11px] font-bold text-white/85">
              {provenanceShort}
              {boundary.length >= 3 && (
                <>
                  {' · '}
                  <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                    {formatArea(boundary, ar, areaUnit)}
                  </span>
                </>
              )}
            </span>
          </div>
        </div>

        <div className={`flex shrink-0 flex-col items-end gap-1.5 ${panelOpen ? 'hidden' : ''}`}>
          {showReadout && !hideCoordsReadout && (
            <span
              dir="ltr"
              className="pointer-events-auto rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-bold text-white tabular-nums [unicode-bidi:isolate]"
            >
              {formatCoords(readout[0], readout[1])}
            </span>
          )}
          <div className="pointer-events-auto flex items-center rounded-full bg-[#FAF7F2]/95 p-0.5 shadow-md">
            <button
              type="button"
              aria-label={ar ? 'تكبير' : 'Zoom in'}
              onClick={() => mapRef.current?.zoomIn()}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-lg font-black text-[#243023] transition active:scale-95"
            >
              +
            </button>
            <button
              type="button"
              aria-label={ar ? 'تصغير' : 'Zoom out'}
              onClick={() => mapRef.current?.zoomOut()}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-full text-lg font-black text-[#243023] transition active:scale-95"
            >
              −
            </button>
          </div>
          <span className="pointer-events-auto flex flex-col items-end" aria-label={ar ? 'مقياس الرسم' : 'Map scale'}>
            <span
              dir="ltr"
              className="block h-[5px] border-b-2 border-s-2 border-e-2 border-white/95 drop-shadow-[0_1px_2px_rgba(0,0,0,.7)]"
              style={{ width: `${scale.widthPx}px` }}
            />
            <span dir="ltr" className="mt-0.5 text-[11px] font-black text-white tabular-nums drop-shadow-[0_1px_2px_rgba(0,0,0,.8)] [unicode-bidi:isolate]">
              {formatDistanceM(scale.distanceM, false)}
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}
