// ==============================================================================
// BlinkFarms in-field greenness zoning (r14) — pure logic, no I/O.
//
// Method (declared, not hidden): the latest low-cloud Sentinel-2 L2A scene
// is classified per 10 m pixel inside the field polygon into three NDVI
// zones by ABSOLUTE thresholds, with the SCL scene-classification mask
// removing cloud/shadow/water/no-data pixels before counting. Shares and
// areas come from the full-raster categorical pixel counts (TiTiler STAC
// statistics over the polygon), never from a sample dressed as a census
// and never interpolated.
//
// Why absolute thresholds, not in-field terciles: terciles would always
// paint a third of every field "weak", even a uniformly dense one. The
// 0.2 / 0.4 cuts are the same boundaries classifyNdvi already uses in
// lib/gis.ts (<0.2 bare/very weak, 0.2–0.4 light, >=0.4 moderate+dense),
// so the zones and the NDVI legend speak one scale. They describe
// greenness only: a young crop is legitimately low, so the output is
// "inspect", never a disease/nutrient diagnosis.
//
// Failure is a first-class result: too few valid pixels (field too small
// for 10 m zoning), most pixels masked (cloud), or no scene/source all
// return status 'unavailable' with a reason and zero invented numbers.
// ==============================================================================

import { FEDDAN_M2, type LatLon } from './fieldPresets';

export type ZoneId = 'low' | 'mid' | 'high';

export interface ZoneClass {
  id: ZoneId;
  /** Raster class code painted by the classified tile expression. */
  code: 1 | 2 | 3;
  color: string;
  labelAr: string;
  labelEn: string;
  /** NDVI range as shown in the legend, e.g. "< 0.2". */
  rangeLabel: string;
}

/** Absolute NDVI cuts. Low: NDVI < 0.2, mid: 0.2–0.4, high: >= 0.4. */
export const ZONE_LOW_MAX = 0.2;
export const ZONE_MID_MAX = 0.4;

export const ZONE_CLASSES: ZoneClass[] = [
  { id: 'low', code: 1, color: '#D73027', labelAr: 'خضرة منخفضة', labelEn: 'Low greenness', rangeLabel: '< 0.2' },
  { id: 'mid', code: 2, color: '#F2C14E', labelAr: 'خضرة خفيفة', labelEn: 'Light greenness', rangeLabel: '0.2–0.4' },
  { id: 'high', code: 3, color: '#1A9850', labelAr: 'خضرة عالية', labelEn: 'High greenness', rangeLabel: '≥ 0.4' },
];

/** Declared bounds (engineering limits, not agronomic truths). */
export const ZONE_PIXEL_M = 10;
/** Fewer valid pixels than this cannot support three zones (~0.7 feddan). */
export const ZONE_MIN_VALID_PIXELS = 30;
/** Below this share of unmasked pixels the scene is too cloudy to zone. */
export const ZONE_MIN_COVERAGE_PCT = 50;
/** Weak-zone share that earns an "inspect" recommendation. */
export const ZONE_WEAK_SHARE_PCT = 15;
/** Weak share at/above which the whole field, not a zone, is the story. */
export const ZONE_WHOLE_FIELD_PCT = 50;
/** Share of weak pixels in one half that earns a compass location. */
export const ZONE_LOCATION_DOMINANCE_PCT = 60;

/**
 * Classified-raster band expression for TiTiler STAC statistics/tiles.
 * Assets order is fixed: b1=nir (B08), b2=red (B04), b3=scl. Earth Search
 * COGs carry earthsearch:boa_offset_applied=true, so the DN ratio is the
 * reflectance ratio (same basis as the NDVI tile layer in lib/gis.ts).
 * Result: 1/2/3 = low/mid/high, 0 = SCL-masked (cloud, shadow, water,
 * no-data, saturated, cirrus, snow). Verified live 2026-12-15 against
 * titiler.xyz: categorical histogram counts per class inside a polygon.
 */
export function zoneExpression(): string {
  const ndvi = '((b1-b2)/(b1+b2))';
  const cls =
    `(${ndvi}<${ZONE_LOW_MAX})*1` +
    `+(${ndvi}>=${ZONE_LOW_MAX})*(${ndvi}<${ZONE_MID_MAX})*2` +
    `+(${ndvi}>=${ZONE_MID_MAX})*3`;
  const sclValid = '(b3!=0)*(b3!=1)*(b3!=3)*(b3!=6)*(b3!=8)*(b3!=9)*(b3!=10)*(b3!=11)';
  return `(${cls})*${sclValid}`;
}

/** Discrete TiTiler colormap for the zone tiles; class 0 stays transparent
 *  via nodata=0 on the tile request. */
export function zoneColormapJson(): string {
  const rgb: Record<string, [number, number, number, number]> = {
    '1': [215, 48, 39, 255],
    '2': [242, 193, 78, 255],
    '3': [26, 152, 80, 255],
  };
  return JSON.stringify(rgb);
}

export interface ZoneStat {
  id: ZoneId;
  pixels: number;
  /** Share of valid (unmasked) pixels, percent, 1 decimal. */
  sharePct: number;
  /** Pixel-count area (pixels x 100 m2) in feddan; approximate at edges. */
  areaFeddan: number;
}

export type ZoningUnavailableReason =
  | 'field_not_saved'
  | 'field_not_found'
  | 'no_boundary'
  | 'polygon_too_large'
  | 'no_scene_45d'
  | 'scene_search_failed'
  | 'statistics_failed'
  | 'too_small'
  | 'cloud_masked'
  | 'request_failed';

export type RecommendationKind = 'inspect_weak' | 'inspect_whole' | 'none';
export type Compass = 'north' | 'south' | 'east' | 'west'
  | 'north_east' | 'north_west' | 'south_east' | 'south_west';

export interface ZoningLayerData {
  status: 'ok' | 'unavailable';
  reason?: ZoningUnavailableReason | string;
  /** Sentinel-2 scene id for the classified zone tiles. */
  item?: string;
  sceneDate?: string;
  ageDays?: number;
  cloudCoverPct?: number | null;
  zones?: ZoneStat[];
  validPixels?: number;
  maskedPixels?: number;
  /** Unmasked share of counted pixels inside the polygon, percent. */
  coveragePct?: number;
  recommendation?: RecommendationKind;
  /** Where the weak pixels concentrate, only when one half dominates. */
  weakLocation?: Compass | null;
  thresholds: { lowMax: number; midMax: number };
  pixelM: number;
  source: string;
}

export const ZONING_SOURCE = 'Sentinel-2 L2A · Earth Search STAC · TiTiler';

/**
 * Parse a TiTiler categorical histogram [[counts...],[values...]] into a
 * class-code -> pixel-count map. Anything malformed returns null; counts
 * are never guessed.
 */
export function countsFromHistogram(histogram: unknown): Map<number, number> | null {
  if (!Array.isArray(histogram) || histogram.length !== 2) return null;
  const [counts, values] = histogram as [unknown, unknown];
  if (!Array.isArray(counts) || !Array.isArray(values)) return null;
  if (counts.length === 0 || counts.length !== values.length) return null;
  const out = new Map<number, number>();
  for (let i = 0; i < counts.length; i += 1) {
    const count = counts[i];
    const value = values[i];
    if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return null;
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    const code = Math.round(value);
    if (Math.abs(value - code) > 1e-6 || code < 0 || code > 3) return null;
    out.set(code, (out.get(code) ?? 0) + count);
  }
  return out;
}

export type ZonesOutcome =
  | {
      ok: true;
      zones: ZoneStat[];
      validPixels: number;
      maskedPixels: number;
      coveragePct: number;
      recommendation: RecommendationKind;
    }
  | { ok: false; reason: 'too_small' | 'cloud_masked'; validPixels: number; maskedPixels: number; coveragePct: number };

/**
 * Turn categorical pixel counts into zones, applying the declared gates:
 * coverage first (a cloudy scene is 'cloud_masked' even if the surviving
 * pixels are many), then the minimum valid-pixel count.
 */
export function zonesFromCounts(counts: Map<number, number>): ZonesOutcome {
  const maskedPixels = Math.round(counts.get(0) ?? 0);
  const perClass = ZONE_CLASSES.map((c) => Math.round(counts.get(c.code) ?? 0));
  const validPixels = perClass.reduce((a, b) => a + b, 0);
  const counted = validPixels + maskedPixels;
  const coveragePct = counted > 0 ? Math.round((validPixels / counted) * 1000) / 10 : 0;
  if (counted === 0 || coveragePct < ZONE_MIN_COVERAGE_PCT) {
    return { ok: false, reason: 'cloud_masked', validPixels, maskedPixels, coveragePct };
  }
  if (validPixels < ZONE_MIN_VALID_PIXELS) {
    return { ok: false, reason: 'too_small', validPixels, maskedPixels, coveragePct };
  }
  const zones: ZoneStat[] = ZONE_CLASSES.map((c, i) => ({
    id: c.id,
    pixels: perClass[i],
    sharePct: Math.round((perClass[i] / validPixels) * 1000) / 10,
    areaFeddan: Math.round(((perClass[i] * ZONE_PIXEL_M * ZONE_PIXEL_M) / FEDDAN_M2) * 100) / 100,
  }));
  return {
    ok: true,
    zones,
    validPixels,
    maskedPixels,
    coveragePct,
    recommendation: recommendationFor(zones),
  };
}

/**
 * Deterministic recommendation. Contrast matters: a weak zone inside an
 * otherwise greener field earns "inspect the weak zone"; a field that is
 * mostly low is a whole-field story, not a zone story. No cause is ever
 * named — greenness alone cannot diagnose one.
 */
export function recommendationFor(zones: ZoneStat[]): RecommendationKind {
  const low = zones.find((z) => z.id === 'low');
  if (!low) return 'none';
  if (low.sharePct >= ZONE_WHOLE_FIELD_PCT) return 'inspect_whole';
  if (low.sharePct >= ZONE_WEAK_SHARE_PCT) return 'inspect_weak';
  return 'none';
}

const COMPASS_AR: Record<Compass, string> = {
  north: 'شمال الحقل',
  south: 'جنوب الحقل',
  east: 'شرق الحقل',
  west: 'غرب الحقل',
  north_east: 'الشمال الشرقي للحقل',
  north_west: 'الشمال الغربي للحقل',
  south_east: 'الجنوب الشرقي للحقل',
  south_west: 'الجنوب الغربي للحقل',
};
const COMPASS_EN: Record<Compass, string> = {
  north: 'the north of the field',
  south: 'the south of the field',
  east: 'the east of the field',
  west: 'the west of the field',
  north_east: 'the north-east of the field',
  north_west: 'the north-west of the field',
  south_east: 'the south-east of the field',
  south_west: 'the south-west of the field',
};

export function compassLabel(compass: Compass, ar: boolean): string {
  return ar ? COMPASS_AR[compass] : COMPASS_EN[compass];
}

export function recommendationText(
  kind: RecommendationKind,
  weakLocation: Compass | null | undefined,
  ar: boolean,
): string | null {
  if (kind === 'inspect_whole') {
    return ar
      ? 'أغلب الحقل خضرة منخفضة في المشهد ده — افحص الحقل كله على الطبيعة'
      : 'Most of the field is low-greenness in this scene — inspect the whole field on the ground';
  }
  if (kind === 'inspect_weak') {
    const where = weakLocation ? compassLabel(weakLocation, ar) : null;
    if (ar) return where ? `افحص المنطقة الضعيفة — أغلبها في ${where}` : 'افحص المنطقة الضعيفة في الحقل';
    return where ? `Inspect the weak zone — mostly in ${where}` : 'Inspect the weak zone in the field';
  }
  return null;
}

/**
 * Compass location from weak-pixel counts in the four bbox halves.
 * A direction is named only when one half holds at least
 * ZONE_LOCATION_DOMINANCE_PCT of the weak pixels on that axis; both axes
 * dominant combine (north + west). Otherwise null — no invented location.
 */
export function dominantCompass(
  lowNorth: number,
  lowSouth: number,
  lowEast: number,
  lowWest: number,
): Compass | null {
  const axis = (a: number, b: number): 'a' | 'b' | null => {
    const total = a + b;
    if (total <= 0) return null;
    if ((a / total) * 100 >= ZONE_LOCATION_DOMINANCE_PCT) return 'a';
    if ((b / total) * 100 >= ZONE_LOCATION_DOMINANCE_PCT) return 'b';
    return null;
  };
  const ns = axis(lowNorth, lowSouth);
  const ew = axis(lowEast, lowWest);
  const northSouth = ns === 'a' ? 'north' : ns === 'b' ? 'south' : null;
  const eastWest = ew === 'a' ? 'east' : ew === 'b' ? 'west' : null;
  if (northSouth && eastWest) return `${northSouth}_${eastWest}` as Compass;
  return northSouth ?? eastWest;
}

/**
 * Sutherland–Hodgman clip of a [lat, lon] ring against a half-plane
 * (lat >= value, lat <= value, lon >= value, lon <= value). Used to split
 * the field at its bbox midlines for the weak-zone location counts.
 * Returns [] when nothing (or a degenerate sliver) remains.
 */
export function clipPolygonHalf(
  ring: readonly LatLon[],
  axis: 'lat' | 'lon',
  keep: 'above' | 'below',
  value: number,
): LatLon[] {
  if (ring.length < 3) return [];
  const coord = (p: LatLon) => (axis === 'lat' ? p[0] : p[1]);
  const inside = (p: LatLon) => (keep === 'above' ? coord(p) >= value : coord(p) <= value);
  const intersect = (a: LatLon, b: LatLon): LatLon => {
    const ca = coord(a);
    const cb = coord(b);
    const t = cb === ca ? 0 : (value - ca) / (cb - ca);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  };
  const out: LatLon[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const cur = ring[i];
    const prev = ring[(i + ring.length - 1) % ring.length];
    const curIn = inside(cur);
    const prevIn = inside(prev);
    if (curIn && !prevIn) out.push(intersect(prev, cur));
    if (curIn) out.push([cur[0], cur[1]]);
    if (!curIn && prevIn) out.push(intersect(prev, cur));
  }
  // Drop consecutive duplicates the clip can create on the cut line.
  const deduped = out.filter(
    (p, i) => i === 0 || Math.abs(p[0] - out[i - 1][0]) > 1e-12 || Math.abs(p[1] - out[i - 1][1]) > 1e-12,
  );
  return deduped.length >= 3 ? deduped : [];
}

/** Bbox midlines of a ring: the declared split lines for location halves. */
export function ringMidlines(ring: readonly LatLon[]): { midLat: number; midLon: number } | null {
  if (ring.length < 3) return null;
  const lats = ring.map((p) => p[0]);
  const lons = ring.map((p) => p[1]);
  return {
    midLat: (Math.min(...lats) + Math.max(...lats)) / 2,
    midLon: (Math.min(...lons) + Math.max(...lons)) / 2,
  };
}

/** Plain-language reason for an unavailable zoning result. */
export function zoningUnavailableText(reason: string | undefined, ar: boolean): string {
  switch (reason) {
    case 'field_not_saved':
      return ar
        ? 'غير متاح — احفظ الحقل في حسابك الأول عشان يتحسب على حدوده'
        : 'Unavailable — save the field to your account first so it is computed on its boundary';
    case 'no_boundary':
      return ar ? 'غير متاح — ارسم حدود الحقل الأول' : 'Unavailable — draw the field boundary first';
    case 'too_small':
      return ar
        ? 'غير متاح — الحقل أصغر من إن بكسل 10م يقسّمه لمناطق'
        : 'Unavailable — the field is too small for 10 m pixels to split into zones';
    case 'cloud_masked':
      return ar
        ? 'غير متاح — السحاب مغطي أغلب الحقل في أحدث مشهد'
        : 'Unavailable — cloud covers most of the field in the latest scene';
    case 'no_scene_45d':
      return ar ? 'غير متاح — مفيش مشهد حديث فوق الحقل' : 'Unavailable — no recent scene over the field';
    case 'polygon_too_large':
      return ar ? 'غير متاح — الحدود أكبر من حقل واحد' : 'Unavailable — the boundary is larger than one field';
    default:
      return ar
        ? 'غير متاح حاليًا — مصدر المشاهد مش بيرد'
        : 'Unavailable now — the scene source is not responding';
  }
}
