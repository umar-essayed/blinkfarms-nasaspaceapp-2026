// ==============================================================================
// BlinkFarms GIS core — basemaps, tile-proxy allowlist, geometry, legends,
// and the concept glossary shared by the map, analytics, and chat.
//
// Honesty contract:
// - Every tile the browser loads comes from our own /api/tiles proxy, which
//   only ever builds upstream URLs from the fixed allowlist below. The
//   browser never talks to a tile host directly, and no user input can turn
//   the proxy into an open fetcher (source is an enum, z/x/y are bounded
//   integers, the NDVI scene id matches a strict pattern).
// - Analytical layers are real data or declared unavailable. NDVI is a real
//   Sentinel-2 raster (offset-corrected band math on TiTiler) plus a point
//   value; soil clay is the real ISRIC SoilGrids WMS raster; soil moisture
//   is a modelled point value and is labelled a point, never painted as a
//   field-wide raster.
// - Attribution strings travel with each source and are shown on the map.
// ==============================================================================

import { FEDDAN_M2, calculatePolygonAreaSquareMeters, type LatLon } from './fieldPresets';
import { formatArea as formatAreaUnit, type AreaUnit } from './units';
import { zoneColormapJson, zoneExpression } from './zoning';

export type TileSourceId =
  | 'imagery'
  | 'transportation'
  | 'labels'
  | 'streets'
  | 'topo'
  | 'ndvi'
  | 'ndvi-zones'
  | 'soil-clay';

export interface TileSource {
  id: TileSourceId;
  attribution: string;
  /** Highest zoom the provider actually serves; past it Leaflet upscales. */
  maxNativeZoom: number;
  minZoom: number;
  maxZoom: number;
  /** Browser/HTTP cache lifetime we declare for this source, seconds. */
  cacheMaxAgeSec: number;
}

export const TILE_SOURCES: Record<TileSourceId, TileSource> = {
  imagery: {
    id: 'imagery',
    attribution: 'Esri, Maxar, Earthstar Geographics',
    maxNativeZoom: 18,
    minZoom: 0,
    maxZoom: 19,
    cacheMaxAgeSec: 86_400,
  },
  transportation: {
    id: 'transportation',
    attribution: 'Esri, HERE, Garmin',
    maxNativeZoom: 18,
    minZoom: 0,
    maxZoom: 19,
    cacheMaxAgeSec: 86_400,
  },
  labels: {
    id: 'labels',
    attribution: 'Esri, HERE, Garmin',
    maxNativeZoom: 18,
    minZoom: 0,
    maxZoom: 19,
    cacheMaxAgeSec: 86_400,
  },
  streets: {
    id: 'streets',
    attribution: '© OpenStreetMap contributors',
    maxNativeZoom: 19,
    minZoom: 0,
    maxZoom: 19,
    cacheMaxAgeSec: 86_400,
  },
  topo: {
    id: 'topo',
    attribution: 'Esri, HERE, Garmin',
    maxNativeZoom: 18,
    minZoom: 0,
    maxZoom: 19,
    cacheMaxAgeSec: 86_400,
  },
  ndvi: {
    id: 'ndvi',
    attribution: 'Sentinel-2 (Copernicus) · Earth Search · TiTiler',
    maxNativeZoom: 16,
    minZoom: 0,
    maxZoom: 19,
    // A named scene never changes; cache it hard.
    cacheMaxAgeSec: 604_800,
  },
  'ndvi-zones': {
    id: 'ndvi-zones',
    attribution: 'Sentinel-2 (Copernicus) · Earth Search · TiTiler',
    maxNativeZoom: 16,
    minZoom: 0,
    maxZoom: 19,
    // A named scene never changes; cache it hard.
    cacheMaxAgeSec: 604_800,
  },
  'soil-clay': {
    id: 'soil-clay',
    attribution: 'ISRIC SoilGrids 2.0 (CC-BY 4.0)',
    maxNativeZoom: 14,
    minZoom: 0,
    maxZoom: 19,
    // Static 250 m map (2020 release); cache it hard.
    cacheMaxAgeSec: 604_800,
  },
};

export type BasemapId = 'satellite' | 'hybrid' | 'streets' | 'topo';

export interface Basemap {
  id: BasemapId;
  labelAr: string;
  labelEn: string;
  /** Tile sources stacked bottom-first. */
  sources: TileSourceId[];
  attribution: string;
  /** What this basemap is, one short line for the layer panel. */
  noteAr: string;
  noteEn: string;
}

export const BASEMAPS: Basemap[] = [
  {
    id: 'satellite',
    labelAr: 'قمر صناعي',
    labelEn: 'Satellite',
    sources: ['imagery'],
    attribution: TILE_SOURCES.imagery.attribution,
    noteAr: 'صور Esri — تاريخ التصوير غير معروف',
    noteEn: 'Esri imagery — capture date unknown',
  },
  {
    id: 'hybrid',
    labelAr: 'هجين',
    labelEn: 'Hybrid',
    sources: ['imagery', 'transportation', 'labels'],
    attribution: 'Esri, Maxar, Earthstar Geographics, HERE, Garmin',
    noteAr: 'صور + طرق وأسماء',
    noteEn: 'Imagery + roads & names',
  },
  {
    id: 'streets',
    labelAr: 'شوارع',
    labelEn: 'Streets',
    sources: ['streets'],
    attribution: TILE_SOURCES.streets.attribution,
    noteAr: 'خريطة طرق وأسماء عربية',
    noteEn: 'Road map with Arabic names',
  },
  {
    id: 'topo',
    labelAr: 'تضاريس',
    labelEn: 'Topo',
    sources: ['topo'],
    attribution: TILE_SOURCES.topo.attribution,
    noteAr: 'تضاريس وطرق وأسماء',
    noteEn: 'Terrain, roads & names',
  },
];

export function basemapById(id: BasemapId): Basemap {
  return BASEMAPS.find((b) => b.id === id) ?? BASEMAPS[0];
}

/** Same-origin tile URL the browser requests; the proxy does the rest. */
export function tileProxyUrl(source: TileSourceId, item?: string): string {
  const base = `/api/tiles/${source}/{z}/{x}/{y}`;
  return item ? `${base}?item=${encodeURIComponent(item)}` : base;
}

// --- Tile request validation (the SSRF boundary) ------------------------------

export interface TileRequest {
  source: TileSourceId;
  z: number;
  x: number;
  y: number;
  /** Validated Sentinel-2 scene id; only for source 'ndvi'. */
  item?: string;
}

/** Strict Sentinel-2 L2A scene id, e.g. S2C_36RUV_20261213_0_L2A. */
export const SENTINEL_ITEM_RE = /^S2[ABC]_\d{2}[A-Z]{3}_\d{8}_\d_L2A$/;

const INT_RE = /^(0|[1-9]\d*)$/;

/**
 * Validate raw route params. Anything that is not an allowlisted source and
 * bounded integer z/x/y (x,y < 2^z) is rejected — path traversal, floats,
 * signs, and oversized numbers never reach URL construction.
 */
export function parseTileRequest(
  source: unknown,
  z: unknown,
  x: unknown,
  y: unknown,
  item?: unknown,
): { ok: true; tile: TileRequest } | { ok: false; error: string } {
  if (typeof source !== 'string' || !(source in TILE_SOURCES)) {
    return { ok: false, error: 'unknown_source' };
  }
  const src = TILE_SOURCES[source as TileSourceId];
  for (const [name, value] of [['z', z], ['x', x], ['y', y]] as const) {
    if (typeof value !== 'string' || !INT_RE.test(value) || value.length > 7) {
      return { ok: false, error: `invalid_${name}` };
    }
  }
  const zi = Number(z);
  const xi = Number(x);
  const yi = Number(y);
  if (zi < src.minZoom || zi > src.maxZoom) return { ok: false, error: 'zoom_out_of_range' };
  const limit = 2 ** zi;
  if (xi >= limit || yi >= limit) return { ok: false, error: 'tile_out_of_range' };

  if (src.id === 'ndvi' || src.id === 'ndvi-zones') {
    if (typeof item !== 'string' || !SENTINEL_ITEM_RE.test(item)) {
      return { ok: false, error: 'invalid_item' };
    }
    return { ok: true, tile: { source: src.id, z: zi, x: xi, y: yi, item } };
  }
  if (item !== undefined && item !== null && item !== '') {
    return { ok: false, error: 'unexpected_item' };
  }
  return { ok: true, tile: { source: src.id, z: zi, x: xi, y: yi } };
}

/** Web-Mercator bbox (EPSG:3857 metres) for one XYZ tile, for WMS sources. */
export function tileBbox3857(z: number, x: number, y: number): [number, number, number, number] {
  const R = 6_378_137;
  const n = 2 ** z;
  const lonLat = (tx: number, ty: number): [number, number] => [
    (tx / n) * 360 - 180,
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI,
  ];
  const merc = (lon: number, lat: number): [number, number] => [
    R * ((lon * Math.PI) / 180),
    R * Math.log(Math.tan(Math.PI / 4 + ((lat * Math.PI) / 180) / 2)),
  ];
  const [lon1, lat1] = lonLat(x, y);
  const [lon2, lat2] = lonLat(x + 1, y + 1);
  const [x1, y2] = merc(lon1, lat1);
  const [x2, y1] = merc(lon2, lat2);
  return [x1, y1, x2, y2];
}

/**
 * Build the upstream URL for a validated tile. Hosts and paths are fixed
 * here; the only interpolated values are bounded integers and a regex-
 * validated scene id, so no caller input can redirect the fetch.
 */
export function tileUpstreamUrl(tile: TileRequest): string {
  const { z, x, y } = tile;
  switch (tile.source) {
    case 'imagery':
      return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
    case 'transportation':
      return `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/${z}/${y}/${x}`;
    case 'labels':
      return `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}`;
    case 'topo':
      return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/${z}/${y}/${x}`;
    case 'streets':
      return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
    case 'ndvi': {
      // Real Sentinel-2 L2A raster: NDVI band math on the scene's NIR (B08)
      // and red (B04) COGs. Earth Search COGs carry
      // earthsearch:boa_offset_applied=true (verified on live scenes:
      // vegetation red DN ~250-600), so DN = reflectance * 10000 and the
      // plain DN ratio IS the reflectance ratio; subtracting the nominal
      // -0.1 BOA offset again would drive red reflectance negative.
      // nodata=0 masks empty pixels instead of painting them NDVI 0. No
      // cloud mask is applied — the UI shows scene date/cloud in the legend.
      const itemUrl = `https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/${tile.item}`;
      const params = new URLSearchParams({
        url: itemUrl,
        expression: '(b1-b2)/(b1+b2)',
        rescale: `${NDVI_RESCALE[0]},${NDVI_RESCALE[1]}`,
        colormap_name: 'rdylgn',
        nodata: '0',
      });
      params.append('assets', 'nir');
      params.append('assets', 'red');
      return `https://titiler.xyz/stac/tiles/WebMercatorQuad/${z}/${x}/${y}.png?${params.toString()}`;
    }
    case 'ndvi-zones': {
      // Classified in-field zones (lib/zoning.ts): per-pixel NDVI cut at
      // the declared absolute thresholds, SCL-masked pixels are class 0
      // and nodata=0 keeps them transparent instead of painting a zone
      // over cloud. The map clips these tiles to the field boundary.
      const itemUrl = `https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/${tile.item}`;
      const params = new URLSearchParams({
        url: itemUrl,
        expression: zoneExpression(),
        colormap: zoneColormapJson(),
        nodata: '0',
      });
      params.append('assets', 'nir');
      params.append('assets', 'red');
      params.append('assets', 'scl');
      return `https://titiler.xyz/stac/tiles/WebMercatorQuad/${z}/${x}/${y}.png?${params.toString()}`;
    }
    case 'soil-clay': {
      // ISRIC SoilGrids 2.0 WMS: clay content 0-5 cm mean (g/kg), 250 m.
      const bbox = tileBbox3857(z, x, y).join(',');
      const params = new URLSearchParams({
        map: '/map/clay.map',
        SERVICE: 'WMS',
        VERSION: '1.3.0',
        REQUEST: 'GetMap',
        LAYERS: 'clay_0-5cm_mean',
        STYLES: 'default',
        CRS: 'EPSG:3857',
        BBOX: bbox,
        WIDTH: '256',
        HEIGHT: '256',
        FORMAT: 'image/png',
        TRANSPARENT: 'true',
      });
      return `https://maps.isric.org/mapserv?${params.toString()}`;
    }
  }
}

// --- NDVI legend ---------------------------------------------------------------

/** Rescale window painted by the NDVI raster; the legend must match it. */
export const NDVI_RESCALE: [number, number] = [-0.2, 0.9];

/** RdYlGn stops across NDVI_RESCALE (the colormap TiTiler applies). */
export const NDVI_LEGEND_STOPS: { value: number; color: string }[] = [
  { value: -0.2, color: '#a50026' },
  { value: -0.09, color: '#d73027' },
  { value: 0.02, color: '#f46d43' },
  { value: 0.13, color: '#fdae61' },
  { value: 0.24, color: '#fee08b' },
  { value: 0.35, color: '#ffffbf' },
  { value: 0.46, color: '#d9ef8b' },
  { value: 0.57, color: '#a6d96a' },
  { value: 0.68, color: '#66bd63' },
  { value: 0.79, color: '#1a9850' },
  { value: 0.9, color: '#006837' },
];

export function ndviGradientCss(): string {
  const [lo, hi] = NDVI_RESCALE;
  const stops = NDVI_LEGEND_STOPS.map(
    (s) => `${s.color} ${(((s.value - lo) / (hi - lo)) * 100).toFixed(1)}%`,
  );
  return `linear-gradient(to right, ${stops.join(', ')})`;
}

/** Plain-language NDVI class. Greenness only — never a health diagnosis. */
export function classifyNdvi(value: number, ar: boolean): string {
  if (!Number.isFinite(value)) return ar ? 'غير متاح' : 'Unavailable';
  if (value < 0) return ar ? 'ماء أو سحاب أو لا نبات' : 'Water, cloud, or no vegetation';
  if (value < 0.2) return ar ? 'تربة عارية أو نبات ضعيف جدًا' : 'Bare soil or very weak vegetation';
  if (value < 0.4) return ar ? 'خضرة خفيفة' : 'Light greenness';
  if (value < 0.6) return ar ? 'خضرة متوسطة' : 'Moderate greenness';
  return ar ? 'خضرة كثيفة' : 'Dense greenness';
}

/** Soil-clay legend: SoilGrids paints 0..799 g/kg light-to-dark brown. */
export const SOIL_CLAY_LEGEND = {
  unitAr: 'طين %',
  unitEn: 'Clay %',
  ticksPct: [0, 20, 40, 60, 80],
  gradientCss:
    'linear-gradient(to right, #f7f2ea, #e8d3b8, #d9b285, #c08a4e, #96622c, #6b4218)',
  noteAr: 'أسود = لا بيانات (مباني/ماء)',
  noteEn: 'Black = no data (built-up/water)',
};

// --- Geometry ------------------------------------------------------------------

const EARTH_RADIUS_M = 6_371_008.8;

export function haversineM(a: LatLon, b: LatLon): number {
  const phi1 = (a[0] * Math.PI) / 180;
  const phi2 = (b[0] * Math.PI) / 180;
  const dPhi = ((b[0] - a[0]) * Math.PI) / 180;
  const dLambda = ((b[1] - a[1]) * Math.PI) / 180;
  const h =
    Math.sin(dPhi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Open polyline length in metres. */
export function polylineLengthM(points: readonly LatLon[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += haversineM(points[i - 1], points[i]);
  return total;
}

/** Closed ring perimeter in metres (last point connects back to first). */
export function polygonPerimeterM(ring: readonly LatLon[]): number {
  if (ring.length < 2) return 0;
  return polylineLengthM(ring) + haversineM(ring[ring.length - 1], ring[0]);
}

export function formatDistanceM(m: number, ar: boolean): string {
  if (!Number.isFinite(m)) return '—';
  if (m < 1000) return `${Math.round(m)} ${ar ? 'م' : 'm'}`;
  return `${(m / 1000).toFixed(2)} ${ar ? 'كم' : 'km'}`;
}

/** Ring area in the chosen display unit (lib/units is the one formatter). */
export function formatArea(ring: readonly LatLon[], ar: boolean, unit: AreaUnit = 'feddan'): string {
  const m2 = calculatePolygonAreaSquareMeters(ring);
  if (!(m2 > 0)) return '—';
  return formatAreaUnit(m2 / FEDDAN_M2, unit, ar) ?? '—';
}

export function formatCoords(lat: number, lon: number): string {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

// --- Analytical layer payloads (GET /api/gis/layers) ------------------------------
// Every payload carries its source, observation date/age, and resolution, or
// an explicit unavailable reason. The map renders exactly what is declared
// here and invents nothing.

export interface NdviLayerData {
  status: 'ok' | 'unavailable';
  reason?: string;
  /** Sentinel-2 scene id for the NDVI raster tiles. */
  item?: string;
  sceneDate?: string;
  ageDays?: number;
  cloudCoverPct?: number | null;
  platform?: string | null;
  /** Point NDVI at the field centre (10 m pixel), offset-corrected. */
  pointNdvi?: number | null;
  pointNote?: string;
  resolutionM: 10;
  source: string;
}

export interface MoistureLayerData {
  status: 'ok' | 'unavailable';
  reason?: string;
  /** Modelled volumetric soil moisture by depth band, m3/m3. */
  layers?: { depth: string; value: number }[];
  observedAt?: string;
  gridLat?: number;
  gridLon?: number;
  source: string;
}

// --- Analytical layer metadata ---------------------------------------------------

export type GisLayerId = 'boundary' | 'ndvi' | 'zones' | 'moisture' | 'soil' | 'labels';

export interface GisLayerMeta {
  id: GisLayerId;
  labelAr: string;
  labelEn: string;
  sourceAr: string;
  sourceEn: string;
  resolutionAr: string;
  resolutionEn: string;
  /** Concept key explaining this layer in one line. */
  concept: ConceptId;
}

export const GIS_LAYERS: GisLayerMeta[] = [
  {
    id: 'boundary',
    labelAr: 'حدود الحقل',
    labelEn: 'Field boundary',
    sourceAr: 'رسمك أو عينة موضحة',
    sourceEn: 'Your drawing or a labelled sample',
    resolutionAr: 'مضلع',
    resolutionEn: 'Polygon',
    concept: 'feddan',
  },
  {
    id: 'ndvi',
    labelAr: 'خضرة النبات',
    labelEn: 'Crop greenness',
    sourceAr: 'قمر بصري عالي الدقة (10م) — أحدث مشهد قليل السحاب',
    sourceEn: 'High-res optical satellite (10 m) — latest low-cloud scene',
    resolutionAr: '10 م لكل بكسل',
    resolutionEn: '10 m per pixel',
    concept: 'ndvi',
  },
  {
    id: 'zones',
    labelAr: 'تباين الخضرة',
    labelEn: 'Greenness zones',
    sourceAr: 'نفس مشهد القمر البصري — تقسيم داخل حدود حقلك المحفوظ',
    sourceEn: 'Same optical scene — split inside your saved field boundary',
    resolutionAr: '10 م لكل بكسل',
    resolutionEn: '10 m per pixel',
    concept: 'ndvi',
  },
  {
    id: 'moisture',
    labelAr: 'رطوبة التربة',
    labelEn: 'Soil moisture',
    sourceAr: 'نموذج طقس — قيمة نقطة، مش قياس في الأرض',
    sourceEn: 'Weather model — a point value, not a field probe',
    resolutionAr: 'نقطة · شبكة كيلومترات',
    resolutionEn: 'Point · km-scale grid',
    concept: 'soilMoisture',
  },
  {
    id: 'soil',
    labelAr: 'طين التربة',
    labelEn: 'Soil clay',
    sourceAr: 'خريطة تربة نموذجية ثابتة (250م) — مش تحليل معمل',
    sourceEn: 'Static modelled soil map (250 m) — not a lab test',
    resolutionAr: '250 م لكل بكسل',
    resolutionEn: '250 m per pixel',
    concept: 'clay',
  },
  {
    id: 'labels',
    labelAr: 'طرق وأسماء',
    labelEn: 'Roads & names',
    sourceAr: 'Esri — طبقة مرجعية',
    sourceEn: 'Esri reference overlay',
    resolutionAr: 'خطوط وأسماء',
    resolutionEn: 'Lines & labels',
    concept: 'labels',
  },
];

// --- Concept glossary -------------------------------------------------------------
// One correct Arabic name + abbreviation + unit + one plain line per concept.
// Used on tap/hover in the map, analytics, and chat — never as fixed clutter.

export type ConceptId =
  | 'ndvi'
  | 'esi'
  | 'et0'
  | 'etc'
  | 'kc'
  | 'availableWater'
  | 'depletion'
  | 'irrigationDepth'
  | 'irrigationVolume'
  | 'sprayWindow'
  | 'plantHealth'
  | 'soilMoisture'
  | 'clay'
  | 'feddan'
  | 'labels';

export interface Concept {
  id: ConceptId;
  abbr: string;
  nameAr: string;
  nameEn: string;
  unitAr: string;
  unitEn: string;
  explainAr: string;
  explainEn: string;
  /** One short visible line for first appearance in details (r13);
      the full explain stays in the tooltip/glossary. */
  shortAr?: string;
  shortEn?: string;
}

export const CONCEPTS: Record<ConceptId, Concept> = {
  ndvi: {
    id: 'ndvi',
    abbr: 'NDVI',
    nameAr: 'مؤشر خضرة النبات',
    nameEn: 'Vegetation greenness index',
    unitAr: 'بلا وحدة · من -1 إلى 1',
    unitEn: 'unitless · -1 to 1',
    explainAr: 'كل ما الرقم قرب من 1 النبات أخضر وكثيف أكثر، وقرب الصفر تربة عارية. خضرة بس، مش تشخيص صحة.',
    explainEn: 'Closer to 1 means denser green vegetation; near 0 is bare soil. Greenness only, not a health diagnosis.',
    shortAr: 'قرب 1 = نبات أخضر وكثيف، قرب 0 = تربة عارية',
    shortEn: 'Near 1 = dense green crop, near 0 = bare soil',
  },
  esi: {
    id: 'esi',
    abbr: 'ESI',
    nameAr: 'مؤشر إجهاد العطش',
    nameEn: 'Evaporative stress index',
    unitAr: 'بلا وحدة · من 0 إلى 1',
    unitEn: 'unitless · 0 to 1',
    explainAr: 'نسبة ما يتبخر فعليًا لما يمكن أن يتبخر. أقل من 0.5 يعني النبات عطشان وبيقفل مسامه.',
    explainEn: 'Actual vs possible evaporation. Below 0.5 the crop is thirsty and closing its stomata.',
    shortAr: 'أقل من 0.5 = النبات عطشان، وكل ما قرب من 1 ارتاح',
    shortEn: 'Below 0.5 = thirsty; closer to 1 = comfortable',
  },
  et0: {
    id: 'et0',
    abbr: 'ET0',
    nameAr: 'البخر-نتح المرجعي',
    nameEn: 'Reference evapotranspiration',
    unitAr: 'مم/يوم',
    unitEn: 'mm/day',
    explainAr: 'كمية الماء التي يفقدها سطح نباتي مرجعي في اليوم بسبب الجو. أساس حساب احتياج أي محصول.',
    explainEn: 'Water a reference grass surface loses per day to the weather. The base for any crop water need.',
    shortAr: 'ماء يفقده سطح مرجعي في اليوم بسبب الجو',
    shortEn: 'Water a reference surface loses per day to weather',
  },
  etc: {
    id: 'etc',
    abbr: 'ETc',
    nameAr: 'بخر-نتح المحصول',
    nameEn: 'Crop evapotranspiration',
    unitAr: 'مم/يوم',
    unitEn: 'mm/day',
    explainAr: 'احتياج محصولك الفعلي من الماء في اليوم = ET0 × معامل المحصول Kc حسب عمره.',
    explainEn: 'Your crop’s actual daily water use = ET0 × crop coefficient Kc for its growth stage.',
    shortAr: 'احتياج محصولك اليومي = ET0 × معامل المحصول Kc',
    shortEn: 'Your crop’s daily need = ET0 × crop coefficient Kc',
  },
  kc: {
    id: 'kc',
    abbr: 'Kc',
    nameAr: 'معامل المحصول',
    nameEn: 'Crop coefficient',
    unitAr: 'بلا وحدة',
    unitEn: 'unitless',
    explainAr: 'رقم يربط احتياج محصولك بالبخر المرجعي حسب نوعه وعمره: صغير في أول العمر ويكبر مع النمو. ETc = ET0 × Kc.',
    explainEn: 'Links your crop’s need to reference evaporation by crop type and growth stage: small early, larger as it grows. ETc = ET0 × Kc.',
    shortAr: 'معامل المحصول حسب عمره — ETc = ET0 × Kc',
    shortEn: 'Crop coefficient by growth stage — ETc = ET0 × Kc',
  },
  availableWater: {
    id: 'availableWater',
    abbr: 'RAW',
    nameAr: 'الماء المتاح للنبات',
    nameEn: 'Readily available water',
    unitAr: 'مم في منطقة الجذور',
    unitEn: 'mm in the root zone',
    explainAr: 'الماء المخزن في التربة الذي يقدر النبات يسحبه بدون عطش. الري قبل ما يخلص.',
    explainEn: 'Stored soil water the crop can draw without stress. Irrigate before it runs out.',
  },
  depletion: {
    id: 'depletion',
    abbr: 'Dr',
    nameAr: 'استنزاف رطوبة التربة',
    nameEn: 'Soil-water depletion',
    unitAr: 'مم أو %',
    unitEn: 'mm or %',
    explainAr: 'كمية الماء الناقصة من التربة مقارنة بالسعة الحقلية. كل ما زادت، الأرض أنشف.',
    explainEn: 'How much water the soil is short of field capacity. Higher means drier.',
  },
  irrigationDepth: {
    id: 'irrigationDepth',
    abbr: 'مم',
    nameAr: 'عمق الري',
    nameEn: 'Irrigation depth',
    unitAr: 'مم',
    unitEn: 'mm',
    explainAr: 'سمك طبقة الماء المطلوبة على الأرض. 1 مم على فدان واحد = 4.2 م³ تقريبًا.',
    explainEn: 'Thickness of water to apply. 1 mm over one feddan ≈ 4.2 m³.',
  },
  irrigationVolume: {
    id: 'irrigationVolume',
    abbr: 'م³',
    nameAr: 'حجم ماء الري',
    nameEn: 'Irrigation volume',
    unitAr: 'م³',
    unitEn: 'm³',
    explainAr: 'كمية الماء الكلية للحقل = عمق الري × المساحة. ده الرقم اللي تحسب بيه وقت التشغيل.',
    explainEn: 'Total water for the field = depth × area. The number you plan pump time with.',
  },
  sprayWindow: {
    id: 'sprayWindow',
    abbr: 'رش',
    nameAr: 'نافذة الرش',
    nameEn: 'Spray window',
    unitAr: 'وقت مناسب',
    unitEn: 'suitable time',
    explainAr: 'وقت الرياح فيه هادية ومفيش مطر قريب، عشان الرش يوصل للنبات وما يطيرش أو يتغسل.',
    explainEn: 'A calm, rain-free period so spray lands on the crop instead of drifting or washing off.',
  },
  plantHealth: {
    id: 'plantHealth',
    abbr: 'صحة',
    nameAr: 'صحة النبات',
    nameEn: 'Plant health',
    unitAr: 'تقييم مركب',
    unitEn: 'composite score',
    explainAr: 'تقييم مركب من الخضرة والعطش والحرارة، مش قياس مباشر. راجع الأرض بعينك قبل أي قرار.',
    explainEn: 'A composite of greenness, thirst, and heat — not a direct measurement. Check the field before deciding.',
  },
  soilMoisture: {
    id: 'soilMoisture',
    abbr: 'θ',
    nameAr: 'رطوبة التربة',
    nameEn: 'Soil moisture',
    unitAr: 'م³/م³ أو %',
    unitEn: 'm³/m³ or %',
    explainAr: 'نسبة الماء في حجم التربة. هنا قيمة نموذج طقس لنقطة، مش حساس مدفون في أرضك.',
    explainEn: 'Water fraction of soil volume. Here a weather-model point value, not a buried probe.',
  },
  clay: {
    id: 'clay',
    abbr: 'طين',
    nameAr: 'نسبة الطين في التربة',
    nameEn: 'Soil clay content',
    unitAr: '% من وزن التربة',
    unitEn: '% of soil mass',
    explainAr: 'كل ما الطين زاد التربة مسكت ماء أكثر وصرفت أبطأ. من خريطة ثابتة، مش تحليل معمل لأرضك.',
    explainEn: 'More clay holds more water and drains slower. From a static map, not a lab test of your field.',
  },
  feddan: {
    id: 'feddan',
    abbr: 'فدان',
    nameAr: 'الفدان',
    nameEn: 'Feddan',
    unitAr: '4200.83 م²',
    unitEn: '4200.83 m²',
    explainAr: 'مساحة الأرض محسوبة من مضلع الحدود اللي رسمته، بوحدة المساحة اللي اخترتها في البروفايل (فدان/هكتار/م²). 1 فدان = 4,200.83 م².',
    explainEn: 'Field area computed from the boundary polygon you drew, in your profile area unit (feddan/hectare/m²). 1 feddan = 4,200.83 m².',
  },
  labels: {
    id: 'labels',
    abbr: 'أسماء',
    nameAr: 'الطرق والأسماء',
    nameEn: 'Roads & names',
    unitAr: 'طبقة مرجعية',
    unitEn: 'reference overlay',
    explainAr: 'طرق وأسماء أماكن فوق الصورة عشان تعرف مكانك. ممكن تكون ناقصة في المناطق الريفية.',
    explainEn: 'Roads and place names over the imagery for orientation. May be sparse in rural areas.',
  },
};

export const CONCEPT_ORDER: ConceptId[] = [
  'ndvi',
  'esi',
  'et0',
  'etc',
  'availableWater',
  'depletion',
  'irrigationDepth',
  'irrigationVolume',
  'sprayWindow',
  'plantHealth',
  'soilMoisture',
];

/** "مؤشر خضرة النبات NDVI — ..." one-line tooltip text. */
export function conceptTooltip(id: ConceptId, ar: boolean): string {
  const c = CONCEPTS[id];
  return ar
    ? `${c.nameAr} ${c.abbr} (${c.unitAr}): ${c.explainAr}`
    : `${c.nameEn} ${c.abbr} (${c.unitEn}): ${c.explainEn}`;
}

/** Short visible explanation for a term's first appearance (r13). */
export function conceptShort(id: ConceptId, ar: boolean): string {
  const c = CONCEPTS[id];
  return (ar ? c.shortAr : c.shortEn) ?? (ar ? c.explainAr : c.explainEn);
}

export type CoordinateParse =
  | { ok: true; point: LatLon }
  | { ok: false; error: 'empty' | 'not_a_number' | 'out_of_range' };

/**
 * Parse one typed corner for the keyboard drawing alternative (r13).
 * Accepts Arabic-Indic digits and the Arabic decimal separator, since
 * an Arabic keyboard produces them; rejects anything non-numeric or
 * outside lat/lon ranges instead of guessing a point.
 */
export function parseCoordinatePair(latRaw: string, lonRaw: string): CoordinateParse {
  const norm = (raw: string) =>
    raw
      .trim()
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/٫/g, '.')
      .replace(/,/g, '.');
  const latText = norm(latRaw);
  const lonText = norm(lonRaw);
  if (!latText || !lonText) return { ok: false, error: 'empty' };
  const numeric = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
  if (!numeric.test(latText) || !numeric.test(lonText)) {
    return { ok: false, error: 'not_a_number' };
  }
  const lat = Number(latText);
  const lon = Number(lonText);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return { ok: false, error: 'out_of_range' };
  }
  return { ok: true, point: [Number(lat.toFixed(6)), Number(lon.toFixed(6))] };
}
