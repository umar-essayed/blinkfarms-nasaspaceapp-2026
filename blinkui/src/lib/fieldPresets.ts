// ==============================================================================
// BlinkFarms — illustrative field samples, polygon geometry, and setup validation
//
// Honesty contract for this module:
// - DEMO_FIELDS are hand-drawn illustrative sample parcels placed near named
//   regions. They are NOT official project, cadastral, ministry, or farm
//   boundaries, and their crop/soil/memory values are sample assumptions.
// - A GPS/click coordinate is a point only. Nothing in this module turns a
//   point into a boundary; a boundary exists only when a user supplies at
//   least three polygon points (or explicitly chooses a labelled sample).
// - Declared sample areas are computed from the sample polygons below, never
//   typed separately, so the label cannot drift away from the geometry.
// ==============================================================================

import type { FieldPreset, UserPriorities, FieldMemoryState, SubParcel } from './types';

export type { FieldPreset, UserPriorities, SubParcel };

export type LatLon = [number, number];

export type BoundaryProvenance = 'user_drawn' | 'illustrative_sample' | 'unknown';

/** Egyptian feddan in square metres (the conversion already used by the UI). */
export const FEDDAN_M2 = 4200.83;
export const HECTARE_M2 = 10_000;

/** Sanity bounds for a user-declared field area. These reject typos, not farms. */
export const MIN_FIELD_AREA_FEDDAN = 0.01;
export const MAX_FIELD_AREA_FEDDAN = 1_000_000;

export function isValidCoordinate(lat: unknown, lon: unknown): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

export function validateCoordinates(
  lat: unknown,
  lon: unknown,
): { valid: true; lat: number; lon: number } | { valid: false; error: 'not_a_number' | 'out_of_range' } {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { valid: false, error: 'not_a_number' };
  }
  if (!isValidCoordinate(lat, lon)) return { valid: false, error: 'out_of_range' };
  return { valid: true, lat, lon };
}

export function validateAreaFeddan(
  area: unknown,
): { valid: true; areaFeddan: number } | { valid: false; error: 'not_a_number' | 'out_of_range' } {
  if (typeof area !== 'number' || !Number.isFinite(area)) return { valid: false, error: 'not_a_number' };
  if (area < MIN_FIELD_AREA_FEDDAN || area > MAX_FIELD_AREA_FEDDAN) {
    return { valid: false, error: 'out_of_range' };
  }
  return { valid: true, areaFeddan: area };
}

/**
 * Remove a repeated closing point and consecutive duplicates. The returned
 * ring is open (first point is not repeated at the end); area and drawing
 * code close it implicitly.
 */
export function normalizePolygonBoundary(coords: readonly LatLon[] | undefined | null): LatLon[] {
  if (!coords) return [];
  const out: LatLon[] = [];
  for (const point of coords) {
    if (!Array.isArray(point) || point.length !== 2) continue;
    const next: LatLon = [point[0], point[1]];
    const prev = out[out.length - 1];
    if (!prev || prev[0] !== next[0] || prev[1] !== next[1]) out.push(next);
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (first[0] === last[0] && first[1] === last[1]) out.pop();
  }
  return out;
}

function wrapDeltaLonRadians(delta: number): number {
  // Keep antimeridian-crossing edges short instead of sweeping the globe.
  return Math.atan2(Math.sin(delta), Math.cos(delta));
}

/**
 * Spherical polygon area in square metres.
 *
 * Method: Chamberlain–Duquette spherical excess summation,
 *   A = |R²/2 · Σ Δλ · (2 + sin φ1 + sin φ2)|
 * with R = 6,378,137 m (WGS84 equatorial radius). This is the standard
 * geodesic approximation used by web-map geometry libraries: exact for a
 * sphere, and within ~0.5% of ellipsoidal area at field scale — far below
 * the error from hand-clicking boundary points on imagery of unknown date.
 * It is NOT the planar shoelace formula applied to raw degrees, and the
 * divisor is 2 (a previous version divided by 4 and halved every area).
 */
export function calculatePolygonAreaSquareMeters(coords: readonly LatLon[] | undefined | null): number {
  const ring = normalizePolygonBoundary(coords);
  if (ring.length < 3) return 0;
  if (ring.some(([lat, lon]) => !isValidCoordinate(lat, lon))) return 0;

  const earthRadiusM = 6_378_137;
  let total = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [lat1, lon1] = ring[i];
    const [lat2, lon2] = ring[(i + 1) % ring.length];
    const phi1 = (lat1 * Math.PI) / 180;
    const phi2 = (lat2 * Math.PI) / 180;
    const deltaLambda = wrapDeltaLonRadians(((lon2 - lon1) * Math.PI) / 180);
    total += deltaLambda * (2 + Math.sin(phi1) + Math.sin(phi2));
  }
  return Math.abs((total * earthRadiusM * earthRadiusM) / 2);
}

export function calculatePolygonAreaFeddan(coords: readonly LatLon[] | undefined | null): number {
  return calculatePolygonAreaSquareMeters(coords) / FEDDAN_M2;
}

export function calculatePolygonAreaHectares(coords: readonly LatLon[] | undefined | null): number {
  return calculatePolygonAreaSquareMeters(coords) / HECTARE_M2;
}

/**
 * Vertex-average centre of a drawn ring — the point analytics must use for
 * a user field. Returns null for anything that is not a valid ring, so
 * callers can never silently fall back to a default location.
 */
export function polygonCentroid(coords: readonly LatLon[] | undefined | null): LatLon | null {
  const ring = normalizePolygonBoundary(coords);
  if (ring.length < 3) return null;
  if (ring.some(([lat, lon]) => !isValidCoordinate(lat, lon))) return null;
  const lat = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  const lon = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  return [Number(lat.toFixed(6)), Number(lon.toFixed(6))];
}

type Segment = readonly [LatLon, LatLon];

function orientation(a: LatLon, b: LatLon, c: LatLon): number {
  // Planar sign test in lon/lat space. Only used to detect a bow-tie ring at
  // field scale, where the approximation cannot flip the answer.
  const value = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]);
  if (Math.abs(value) < 1e-12) return 0;
  return value > 0 ? 1 : -1;
}

function segmentsIntersect([a, b]: Segment, [c, d]: Segment): boolean {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  return o1 !== o2 && o3 !== o4;
}

export type PolygonValidationError =
  | 'too_few_points'
  | 'invalid_coordinate'
  | 'self_intersecting'
  | 'zero_area'
  | 'area_out_of_range';

export function validatePolygonBoundary(
  coords: readonly LatLon[] | undefined | null,
): { valid: true; ring: LatLon[]; areaFeddan: number } | { valid: false; error: PolygonValidationError } {
  const ring = normalizePolygonBoundary(coords);
  if (ring.length < 3) return { valid: false, error: 'too_few_points' };
  if (ring.some(([lat, lon]) => !isValidCoordinate(lat, lon))) {
    return { valid: false, error: 'invalid_coordinate' };
  }

  for (let i = 0; i < ring.length; i += 1) {
    const a: Segment = [ring[i], ring[(i + 1) % ring.length]];
    for (let j = i + 1; j < ring.length; j += 1) {
      const adjacent = j === i + 1 || (i === 0 && j === ring.length - 1);
      if (adjacent) continue;
      const b: Segment = [ring[j], ring[(j + 1) % ring.length]];
      if (segmentsIntersect(a, b)) return { valid: false, error: 'self_intersecting' };
    }
  }

  const areaFeddan = calculatePolygonAreaFeddan(ring);
  if (!(areaFeddan > 0)) return { valid: false, error: 'zero_area' };
  if (!validateAreaFeddan(areaFeddan).valid) return { valid: false, error: 'area_out_of_range' };
  return { valid: true, ring, areaFeddan };
}

// Default decision weights. These are user-preference defaults for ranking,
// not measured agronomic constants. Profit weight is 0: catalog prices are
// unverified estimates (no source, no date), so profit is unavailable and
// never enters rotation generation or ranking. The non-financial weights
// are the previous defaults renormalised without the profit share.
export const DEFAULT_PRIORITIES: UserPriorities = {
  profitWeight: 0,
  waterWeight: 0.35 / 0.75,
  soilHealthWeight: 0.25 / 0.75,
  climateRiskWeight: 0.15 / 0.75,
};

export const DEMO_FIELD_PROVENANCE = {
  kind: 'illustrative_sample' as const,
  officialBoundary: false,
  measuredMemory: false,
  labelAr: 'عينة توضيحية — ليست حدودًا رسمية',
  labelEn: 'Illustrative sample — not an official boundary',
  memoryLabelAr: 'ذاكرة عينة افتراضية — ليست قياسًا للحقل',
  memoryLabelEn: 'Sample memory assumptions — not field measurements',
};

function sampleSubParcel(parcel: Omit<SubParcel, 'areaFeddan'>): SubParcel {
  return {
    ...parcel,
    // Derived from the drawn sample ring so the label always matches it.
    areaFeddan: Number(calculatePolygonAreaFeddan(parcel.boundary).toFixed(2)),
  };
}

function sampleField(field: Omit<FieldPreset, 'areaHa'>): FieldPreset {
  return {
    ...field,
    areaHa: Number(calculatePolygonAreaHectares(field.polygonBoundary).toFixed(2)),
  };
}

/**
 * Six illustrative sample parcels near well-known Egyptian farming regions.
 * The polygons are small hand-drawn examples (tens of feddans), deliberately
 * NOT the boundaries of the named national projects, and the crop, soil, and
 * memory values are assumptions for trying the interface.
 */
export const DEMO_FIELDS: FieldPreset[] = [
  sampleField({
    id: 'nile_delta',
    nameAr: 'عينة توضيحية قرب طنطا (الغربية)',
    nameEn: 'Illustrative sample near Tanta (Gharbia)',
    locationAr: 'قرب دلتا النيل، مصر — موقع عينة',
    locationEn: 'Near the Nile Delta, Egypt — sample location',
    coordinates: [30.85, 31.05],
    cropNameAr: 'محصول عينة مفترض: ذرة وبرسيم',
    cropNameEn: 'Assumed sample crop: maize & clover',
    assumedCropId: 'maize',
    soilTypeAr: 'تربة عينة مفترضة: طميية',
    soilTypeEn: 'Assumed sample soil: loam',
    isShockByDefault: false,
    fieldMemory: {
      carryoverWaterFraction: 0.65,
      stressFrequency36m: 0.15,
      accumulatedHeatLoad: 1100,
      soilErrorIndex: 0.88,
      previousCropId: 'berseem',
      hardpanDetected: false,
      salinityRiskLevel: 'normal',
    },
    polygonBoundary: [
      [30.848653, 31.048117],
      [30.848545, 31.050301],
      [30.848976, 31.051883],
      [30.851347, 31.051657],
      [30.85124, 31.048493],
    ],
    internalSubParcels: [
      sampleSubParcel({
        id: 'delta_p1',
        nameAr: 'قطاع عينة غربي',
        nameEn: 'Sample west sector',
        cropAr: 'ذرة (افتراض عينة)',
        cropEn: 'Maize (sample assumption)',
        type: 'basin',
        boundary: [
          [30.848653, 31.048117],
          [30.848599, 31.05],
          [30.851294, 31.050075],
          [30.85124, 31.048493],
        ],
      }),
      sampleSubParcel({
        id: 'delta_p2',
        nameAr: 'قطاع عينة شرقي',
        nameEn: 'Sample east sector',
        cropAr: 'برسيم (افتراض عينة)',
        cropEn: 'Clover (sample assumption)',
        type: 'basin',
        boundary: [
          [30.848599, 31.05],
          [30.848545, 31.050301],
          [30.848976, 31.051883],
          [30.851347, 31.051657],
          [30.851294, 31.050075],
        ],
      }),
    ],
  }),
  sampleField({
    id: 'toshka_reclaimed',
    nameAr: 'عينة توضيحية قرب توشكى',
    nameEn: 'Illustrative sample near Toshka',
    locationAr: 'قرب توشكى، مصر — موقع عينة',
    locationEn: 'Near Toshka, Egypt — sample location',
    coordinates: [22.684, 31.543],
    cropNameAr: 'محصول عينة مفترض: قمح',
    cropNameEn: 'Assumed sample crop: wheat',
    assumedCropId: 'wheat',
    soilTypeAr: 'تربة عينة مفترضة: رملية مستصلحة',
    soilTypeEn: 'Assumed sample soil: reclaimed sand',
    isShockByDefault: false,
    fieldMemory: {
      carryoverWaterFraction: 0.38,
      stressFrequency36m: 0.4,
      accumulatedHeatLoad: 2100,
      soilErrorIndex: 0.65,
      previousCropId: 'wheat',
      hardpanDetected: true,
      salinityRiskLevel: 'moderate',
    },
    polygonBoundary: [
      [22.682114, 31.539836],
      [22.681963, 31.543506],
      [22.682566, 31.546164],
      [22.685886, 31.545785],
      [22.685736, 31.540469],
    ],
    internalSubParcels: [
      sampleSubParcel({
        id: 'toshka_pivot_1',
        nameAr: 'قطاع عينة غربي',
        nameEn: 'Sample west sector',
        cropAr: 'قمح (افتراض عينة)',
        cropEn: 'Wheat (sample assumption)',
        type: 'pivot',
        boundary: [
          [22.682114, 31.539836],
          [22.682038, 31.543],
          [22.685811, 31.543127],
          [22.685736, 31.540469],
        ],
      }),
      sampleSubParcel({
        id: 'toshka_pivot_2',
        nameAr: 'قطاع عينة شرقي',
        nameEn: 'Sample east sector',
        cropAr: 'شعير (افتراض عينة)',
        cropEn: 'Barley (sample assumption)',
        type: 'pivot',
        boundary: [
          [22.682038, 31.543],
          [22.681963, 31.543506],
          [22.682566, 31.546164],
          [22.685886, 31.545785],
          [22.685811, 31.543127],
        ],
      }),
    ],
  }),
  sampleField({
    id: 'new_delta_future',
    nameAr: 'عينة توضيحية قرب محور الضبعة',
    nameEn: 'Illustrative sample near the Dabaa corridor',
    locationAr: 'الصحراء الغربية، مصر — موقع عينة',
    locationEn: 'Western Desert, Egypt — sample location',
    coordinates: [30.22, 30.12],
    cropNameAr: 'محصول عينة مفترض: بنجر سكر وقمح',
    cropNameEn: 'Assumed sample crop: sugar beet & wheat',
    assumedCropId: 'sugar_beet',
    soilTypeAr: 'تربة عينة مفترضة: رملية طميية',
    soilTypeEn: 'Assumed sample soil: sandy loam',
    isShockByDefault: false,
    fieldMemory: {
      carryoverWaterFraction: 0.5,
      stressFrequency36m: 0.22,
      accumulatedHeatLoad: 1450,
      soilErrorIndex: 0.78,
      previousCropId: 'barley',
      hardpanDetected: false,
      salinityRiskLevel: 'normal',
    },
    polygonBoundary: [
      [30.217844, 30.116361],
      [30.217672, 30.120582],
      [30.218361, 30.123639],
      [30.222156, 30.123202],
      [30.221983, 30.117089],
    ],
    internalSubParcels: [
      sampleSubParcel({
        id: 'new_delta_p1',
        nameAr: 'قطاع عينة غربي',
        nameEn: 'Sample west sector',
        cropAr: 'بنجر سكر (افتراض عينة)',
        cropEn: 'Sugar beet (sample assumption)',
        type: 'pivot',
        boundary: [
          [30.217844, 30.116361],
          [30.217758, 30.12],
          [30.22207, 30.120146],
          [30.221983, 30.117089],
        ],
      }),
      sampleSubParcel({
        id: 'new_delta_p2',
        nameAr: 'قطاع عينة شرقي',
        nameEn: 'Sample east sector',
        cropAr: 'قمح (افتراض عينة)',
        cropEn: 'Wheat (sample assumption)',
        type: 'pivot',
        boundary: [
          [30.217758, 30.12],
          [30.217672, 30.120582],
          [30.218361, 30.123639],
          [30.222156, 30.123202],
          [30.22207, 30.120146],
        ],
      }),
    ],
  }),
  sampleField({
    id: 'east_oweinat',
    nameAr: 'عينة توضيحية قرب شرق العوينات',
    nameEn: 'Illustrative sample near East Oweinat',
    locationAr: 'شرق العوينات، مصر — موقع عينة',
    locationEn: 'East Oweinat, Egypt — sample location',
    coordinates: [22.49, 28.65],
    cropNameAr: 'محصول عينة مفترض: قمح وبطاطس',
    cropNameEn: 'Assumed sample crop: wheat & potatoes',
    assumedCropId: 'wheat',
    soilTypeAr: 'تربة عينة مفترضة: رملية',
    soilTypeEn: 'Assumed sample soil: sand',
    isShockByDefault: false,
    fieldMemory: {
      carryoverWaterFraction: 0.42,
      stressFrequency36m: 0.35,
      accumulatedHeatLoad: 2200,
      soilErrorIndex: 0.7,
      previousCropId: 'wheat',
      hardpanDetected: false,
      salinityRiskLevel: 'normal',
    },
    polygonBoundary: [
      [22.487934, 28.646694],
      [22.487769, 28.650529],
      [22.48843, 28.653306],
      [22.492066, 28.652909],
      [22.491901, 28.647355],
    ],
    internalSubParcels: [
      sampleSubParcel({
        id: 'oweinat_pivot_north',
        nameAr: 'قطاع عينة غربي',
        nameEn: 'Sample west sector',
        cropAr: 'بطاطس (افتراض عينة)',
        cropEn: 'Potatoes (sample assumption)',
        type: 'pivot',
        boundary: [
          [22.487934, 28.646694],
          [22.487851, 28.65],
          [22.491983, 28.650132],
          [22.491901, 28.647355],
        ],
      }),
      sampleSubParcel({
        id: 'oweinat_pivot_south',
        nameAr: 'قطاع عينة شرقي',
        nameEn: 'Sample east sector',
        cropAr: 'قمح (افتراض عينة)',
        cropEn: 'Wheat (sample assumption)',
        type: 'pivot',
        boundary: [
          [22.487851, 28.65],
          [22.487769, 28.650529],
          [22.48843, 28.653306],
          [22.492066, 28.652909],
          [22.491983, 28.650132],
        ],
      }),
    ],
  }),
  sampleField({
    id: 'minya_valley',
    nameAr: 'عينة توضيحية قرب غرب المنيا',
    nameEn: 'Illustrative sample near West Minya',
    locationAr: 'غرب المنيا، مصر — موقع عينة',
    locationEn: 'West Minya, Egypt — sample location',
    coordinates: [28.312, 30.714],
    cropNameAr: 'محصول عينة مفترض: بنجر وفول صويا',
    cropNameEn: 'Assumed sample crop: sugar beet & soybean',
    assumedCropId: 'sugar_beet',
    soilTypeAr: 'تربة عينة مفترضة: رملية طميية',
    soilTypeEn: 'Assumed sample soil: sandy loam',
    isShockByDefault: false,
    fieldMemory: {
      carryoverWaterFraction: 0.55,
      stressFrequency36m: 0.2,
      accumulatedHeatLoad: 1350,
      soilErrorIndex: 0.82,
      previousCropId: 'soybean',
      hardpanDetected: false,
      salinityRiskLevel: 'moderate',
    },
    polygonBoundary: [
      [28.310293, 30.711347],
      [28.310157, 30.714424],
      [28.310703, 30.716653],
      [28.313707, 30.716335],
      [28.31357, 30.711878],
    ],
    internalSubParcels: [
      sampleSubParcel({
        id: 'minya_block_1',
        nameAr: 'قطاع عينة غربي',
        nameEn: 'Sample west sector',
        cropAr: 'بنجر سكر (افتراض عينة)',
        cropEn: 'Sugar beet (sample assumption)',
        type: 'basin',
        boundary: [
          [28.310293, 30.711347],
          [28.310225, 30.714],
          [28.313639, 30.714106],
          [28.31357, 30.711878],
        ],
      }),
      sampleSubParcel({
        id: 'minya_block_2',
        nameAr: 'قطاع عينة شرقي',
        nameEn: 'Sample east sector',
        cropAr: 'فول صويا (افتراض عينة)',
        cropEn: 'Soybean (sample assumption)',
        type: 'basin',
        boundary: [
          [28.310225, 30.714],
          [28.310157, 30.714424],
          [28.310703, 30.716653],
          [28.313707, 30.716335],
          [28.313639, 30.714106],
        ],
      }),
    ],
  }),
  sampleField({
    id: 'sanabel_sono',
    nameAr: 'عينة توضيحية قرب وادي النقرة (أسوان)',
    nameEn: 'Illustrative sample near Wadi Al-Nokra (Aswan)',
    locationAr: 'وادي النقرة، أسوان، مصر — موقع عينة',
    locationEn: 'Wadi Al-Nokra, Aswan, Egypt — sample location',
    coordinates: [24.12, 32.88],
    cropNameAr: 'محصول عينة مفترض: قمح وذرة رفيعة',
    cropNameEn: 'Assumed sample crop: wheat & sorghum',
    assumedCropId: 'wheat',
    soilTypeAr: 'تربة عينة مفترضة: طميية رملية',
    soilTypeEn: 'Assumed sample soil: sandy loam',
    isShockByDefault: false,
    fieldMemory: {
      carryoverWaterFraction: 0.45,
      stressFrequency36m: 0.3,
      accumulatedHeatLoad: 1950,
      soilErrorIndex: 0.72,
      previousCropId: 'wheat',
      hardpanDetected: false,
      salinityRiskLevel: 'moderate',
    },
    polygonBoundary: [
      [24.118203, 32.877343],
      [24.11806, 32.880425],
      [24.118635, 32.882657],
      [24.121797, 32.882339],
      [24.121653, 32.877874],
    ],
    internalSubParcels: [
      sampleSubParcel({
        id: 'sono_block_a',
        nameAr: 'قطاع عينة غربي',
        nameEn: 'Sample west sector',
        cropAr: 'قمح (افتراض عينة)',
        cropEn: 'Wheat (sample assumption)',
        type: 'basin',
        boundary: [
          [24.118203, 32.877343],
          [24.118132, 32.88],
          [24.121725, 32.880106],
          [24.121653, 32.877874],
        ],
      }),
      sampleSubParcel({
        id: 'sono_block_b',
        nameAr: 'قطاع عينة شرقي',
        nameEn: 'Sample east sector',
        cropAr: 'ذرة رفيعة (افتراض عينة)',
        cropEn: 'Sorghum (sample assumption)',
        type: 'basin',
        boundary: [
          [24.118132, 32.88],
          [24.11806, 32.880425],
          [24.118635, 32.882657],
          [24.121797, 32.882339],
          [24.121725, 32.880106],
        ],
      }),
    ],
  }),
];

export interface FieldMemoryAssumption {
  memory: FieldMemoryState;
  source: 'illustrative_sample' | 'regional_assumption';
  isMeasured: false;
  labelAr: string;
  labelEn: string;
}

/**
 * Sample/regional memory assumptions for trying the planner. These values are
 * NOT measurements of the user's field, whatever the coordinates are: no soil
 * probe, satellite retrieval, or farm record stands behind them. Callers must
 * keep the label attached wherever the numbers influence a recommendation.
 */
export function deriveFieldMemoryAssumptionFromCoords(lat: number, lon: number): FieldMemoryAssumption {
  const match = DEMO_FIELDS.find(
    (f) => Math.abs(f.coordinates[0] - lat) < 0.15 && Math.abs(f.coordinates[1] - lon) < 0.15,
  );
  if (match) {
    return {
      memory: { ...match.fieldMemory },
      source: 'illustrative_sample',
      isMeasured: false,
      labelAr: DEMO_FIELD_PROVENANCE.memoryLabelAr,
      labelEn: DEMO_FIELD_PROVENANCE.memoryLabelEn,
    };
  }

  const regional = (memory: FieldMemoryState): FieldMemoryAssumption => ({
    memory,
    source: 'regional_assumption',
    isMeasured: false,
    labelAr: 'افتراضات إقليمية عامة — ليست قياسًا للحقل',
    labelEn: 'Generic regional assumptions — not field measurements',
  });

  if (Math.abs(lat) < 25.0) {
    return regional({
      carryoverWaterFraction: 0.38,
      stressFrequency36m: 0.4,
      accumulatedHeatLoad: 2150,
      soilErrorIndex: 0.65,
      previousCropId: 'wheat',
      hardpanDetected: true,
      salinityRiskLevel: 'moderate',
    });
  }

  if (lat >= 30.0 && lat <= 31.8 && lon >= 29.5 && lon <= 32.5) {
    return regional({
      carryoverWaterFraction: 0.65,
      stressFrequency36m: 0.15,
      accumulatedHeatLoad: 1100,
      soilErrorIndex: 0.88,
      previousCropId: 'berseem',
      hardpanDetected: false,
      salinityRiskLevel: 'normal',
    });
  }

  return regional({
    carryoverWaterFraction: 0.5,
    stressFrequency36m: 0.2,
    accumulatedHeatLoad: 1350,
    soilErrorIndex: 0.8,
    previousCropId: 'wheat',
    hardpanDetected: false,
    salinityRiskLevel: 'normal',
  });
}

/**
 * @deprecated Prefer deriveFieldMemoryAssumptionFromCoords so the
 * sample/assumption label travels with the values. Kept only because
 * existing callers outside this slice still consume the bare state.
 */
export function deriveFieldMemoryFromCoords(lat: number, lon: number): FieldMemoryState {
  return deriveFieldMemoryAssumptionFromCoords(lat, lon).memory;
}
