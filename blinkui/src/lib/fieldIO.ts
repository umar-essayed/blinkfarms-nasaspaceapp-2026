// ==============================================================================
// BlinkFarms boundary import/export (r14) — GeoJSON + KML, client-side only.
//
// Honesty / safety contract:
// - Parsing happens on the device; the file never leaves it and nothing in
//   it is executed. KML is read with a strict text scanner, NOT an XML
//   parser: DOCTYPE/ENTITY declarations are rejected outright (no XXE, no
//   entity-expansion), external references (NetworkLink, href) are never
//   fetched, and only <Polygon> coordinate text is read.
// - Hard bounds before any geometry work: file size, candidate count,
//   points per ring, total positions scanned. Coordinates must be finite
//   numbers inside lat/lon ranges; anything else is rejected with a plain
//   Arabic/English reason, never guessed or clamped.
// - A file with several polygons (MultiPolygon, FeatureCollection, several
//   KML Placemarks): the LARGEST valid outer ring becomes the field and the
//   UI declares that choice with the count. Holes (inner rings) are not
//   kept — the field model is one outer ring — and that is declared too.
// - The chosen ring must pass the same validatePolygonBoundary gate as a
//   hand-drawn boundary (bowtie/self-intersecting rejected, area bounds),
//   then it is previewed on the map; saving still goes through the normal
//   server-validated save. Import creates nothing by itself.
// - Shapefile is NOT supported and says so: a real shapefile is a zip of
//   .shp/.shx/.dbf/.prj and its coordinates may be in a projected CRS;
//   reading .shp alone and assuming WGS84 could silently place the field
//   in the wrong location. Export GeoJSON/KML from the source GIS instead.
// - Export writes the stored coordinates exactly as saved (closed ring,
//   [lon, lat] per spec); area properties are computed from that ring.
// ==============================================================================

import {
  calculatePolygonAreaFeddan,
  calculatePolygonAreaSquareMeters,
  normalizePolygonBoundary,
  validatePolygonBoundary,
  type LatLon,
} from './fieldPresets';

/** 1 MB: a field boundary is kilobytes; anything bigger is not one field. */
export const MAX_IMPORT_BYTES = 1_000_000;
/** Points in the chosen ring (hand/GIS field boundaries are far below). */
export const MAX_IMPORT_POINTS = 2_000;
/** Polygons considered when a file carries several. */
export const MAX_IMPORT_CANDIDATES = 50;
/** Total positions scanned across the file before giving up. */
export const MAX_IMPORT_POSITIONS = 20_000;

export type BoundaryFormat = 'geojson' | 'kml';

export type BoundaryImportError =
  | 'too_large'
  | 'empty_file'
  | 'shapefile_unsupported'
  | 'unsupported_format'
  | 'invalid_json'
  | 'invalid_kml'
  | 'xml_entities_forbidden'
  | 'no_polygon'
  | 'too_many_points'
  | 'invalid_coordinate'
  | 'too_few_points'
  | 'self_intersecting'
  | 'area_out_of_range';

export interface BoundaryImportOk {
  ok: true;
  /** Open ring [lat, lon] pairs, validated, ready to preview/save. */
  ring: LatLon[];
  /** Name carried by the file, sanitized, or null. */
  name: string | null;
  format: BoundaryFormat;
  /** Polygons found in the file (1 = unambiguous). */
  candidateCount: number;
  /** Inner rings (holes) present on the chosen polygon and not kept. */
  holesIgnored: number;
  areaFeddan: number;
}

export type BoundaryImportResult =
  | BoundaryImportOk
  | { ok: false; error: BoundaryImportError };

const fail = (error: BoundaryImportError): BoundaryImportResult => ({ ok: false, error });

/** Plain-language reason for every rejection, Arabic first. */
export function boundaryImportErrorMessage(error: BoundaryImportError, ar: boolean): string {
  const messages: Record<BoundaryImportError, [string, string]> = {
    too_large: [
      'الملف أكبر من ١ ميجا — حدود حقل واحد أصغر من كده بكتير. صدّر الحقل لوحده وحاول تاني.',
      'File is over 1 MB — one field boundary is far smaller. Export just this field and retry.',
    ],
    empty_file: ['الملف فاضي.', 'The file is empty.'],
    shapefile_unsupported: [
      'Shapefile مش مدعوم حاليًا — إحداثياته ممكن تكون بنظام إسقاط مختلف وتتحط في مكان غلط. صدّر نفس الحدود GeoJSON أو KML من برنامج الخرائط وحاول تاني.',
      'Shapefile is not supported yet — its coordinates may use a projected CRS and land in the wrong place. Export the same boundary as GeoJSON or KML from your GIS and retry.',
    ],
    unsupported_format: [
      'الصيغة دي مش مدعومة — استورد ملف GeoJSON (.geojson) أو KML (.kml).',
      'Unsupported format — import a GeoJSON (.geojson) or KML (.kml) file.',
    ],
    invalid_json: [
      'الملف مش GeoJSON سليم — راجع إنه اتصدّر صح وحاول تاني.',
      'Not valid GeoJSON — check the export and retry.',
    ],
    invalid_kml: [
      'الملف مش KML سليم — راجع إنه اتصدّر صح وحاول تاني.',
      'Not valid KML — check the export and retry.',
    ],
    xml_entities_forbidden: [
      'الملف فيه تعريفات XML ممنوعة (DOCTYPE/ENTITY) — اترفض لأسباب أمان. صدّره من جديد من غيرها.',
      'The file contains forbidden XML declarations (DOCTYPE/ENTITY) — rejected for safety. Re-export without them.',
    ],
    no_polygon: [
      'مفيش مضلع حدود في الملف — النقط والخطوط لوحدها مش حدود حقل.',
      'No boundary polygon in the file — points and lines alone are not a field boundary.',
    ],
    too_many_points: [
      `الحدود فيها نقط أكتر من ${MAX_IMPORT_POINTS} — بسّط المضلع في برنامج الخرائط وحاول تاني.`,
      `Boundary has more than ${MAX_IMPORT_POINTS} points — simplify the polygon in your GIS and retry.`,
    ],
    invalid_coordinate: [
      'فيه إحداثيات مستحيلة في الملف (بره نطاق خطوط الطول والعرض) — راجع نظام الإحداثيات، لازم WGS84.',
      'The file contains impossible coordinates (outside lat/lon ranges) — check the CRS, it must be WGS84.',
    ],
    too_few_points: [
      'المضلع أقل من ٣ نقط — مش حدود مقفولة.',
      'The polygon has fewer than 3 points — not a closed boundary.',
    ],
    self_intersecting: [
      'الحدود متقاطعة مع نفسها (شكل فراشة) — صلّحها في برنامج الخرائط وحاول تاني. ما اتحفظش حاجة.',
      'The boundary crosses itself (bowtie) — fix it in your GIS and retry. Nothing was saved.',
    ],
    area_out_of_range: [
      'مساحة المضلع مش معقولة لحقل — راجع الإحداثيات ونظامها (WGS84).',
      'Polygon area is implausible for a field — check the coordinates and CRS (WGS84).',
    ],
  };
  const [arText, enText] = messages[error];
  return ar ? arText : enText;
}

/** Declared choice when the file held more than one polygon / holes. */
export function boundaryImportNote(result: BoundaryImportOk, ar: boolean): string | null {
  const parts: string[] = [];
  if (result.candidateCount > 1) {
    parts.push(
      ar
        ? `الملف فيه ${result.candidateCount} مضلعات — خدنا الأكبر.`
        : `File held ${result.candidateCount} polygons — the largest was taken.`
    );
  }
  if (result.holesIgnored > 0) {
    parts.push(
      ar
        ? 'الثقوب الداخلية في المضلع ما اتحفظتش — الحدود الخارجية بس.'
        : 'Inner holes were not kept — outer boundary only.'
    );
  }
  return parts.length ? parts.join(' ') : null;
}

// --- Shared candidate selection ------------------------------------------------

interface Candidate {
  ring: LatLon[];
  holes: number;
  name: string | null;
}

function sanitizeName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, 60) : null;
}

/**
 * Pick the largest candidate that passes the drawing gate. If none pass,
 * report the failure of the largest candidate (the one the user most
 * likely meant) instead of a generic error.
 */
function chooseCandidate(
  candidates: Candidate[],
  format: BoundaryFormat
): BoundaryImportResult {
  if (candidates.length === 0) return fail('no_polygon');
  const scored = candidates.map((c) => ({
    ...c,
    ring: normalizePolygonBoundary(c.ring),
    area: calculatePolygonAreaFeddan(c.ring),
  }));
  scored.sort((a, b) => b.area - a.area);
  for (const c of scored) {
    if (c.ring.length > MAX_IMPORT_POINTS) continue;
    const v = validatePolygonBoundary(c.ring);
    if (v.valid) {
      return {
        ok: true,
        ring: v.ring,
        name: c.name,
        format,
        candidateCount: candidates.length,
        holesIgnored: c.holes,
        areaFeddan: v.areaFeddan,
      };
    }
  }
  const largest = scored[0];
  if (largest.ring.length > MAX_IMPORT_POINTS) return fail('too_many_points');
  const lv = validatePolygonBoundary(largest.ring);
  if (!lv.valid) {
    if (lv.error === 'invalid_coordinate') return fail('invalid_coordinate');
    if (lv.error === 'self_intersecting') return fail('self_intersecting');
    if (lv.error === 'too_few_points') return fail('too_few_points');
    return fail('area_out_of_range'); // zero_area / area_out_of_range
  }
  return fail('no_polygon'); // unreachable: largest valid would have returned
}

// --- GeoJSON -------------------------------------------------------------------

type ScanState = { positions: number; candidates: Candidate[] };

function ringFromPositions(positions: unknown, state: ScanState): LatLon[] | 'invalid' {
  if (!Array.isArray(positions)) return 'invalid';
  state.positions += positions.length;
  if (state.positions > MAX_IMPORT_POSITIONS) return 'invalid';
  const ring: LatLon[] = [];
  for (const pos of positions) {
    if (!Array.isArray(pos) || pos.length < 2) return 'invalid';
    const [lon, lat] = pos;
    if (typeof lon !== 'number' || typeof lat !== 'number' ||
        !Number.isFinite(lon) || !Number.isFinite(lat)) {
      return 'invalid';
    }
    // GeoJSON order is [lon, lat]; store [lat, lon] like the rest of the app.
    ring.push([lat, lon]);
  }
  return ring;
}

function collectGeometry(geom: unknown, name: string | null, state: ScanState): boolean {
  if (!geom || typeof geom !== 'object') return true;
  const g = geom as { type?: unknown; coordinates?: unknown; geometries?: unknown };
  if (state.candidates.length >= MAX_IMPORT_CANDIDATES) return true;
  if (g.type === 'Polygon' && Array.isArray(g.coordinates)) {
    const outer = ringFromPositions(g.coordinates[0], state);
    if (outer === 'invalid') return false;
    state.candidates.push({ ring: outer, holes: Math.max(0, g.coordinates.length - 1), name });
  } else if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates)) {
    for (const poly of g.coordinates) {
      if (state.candidates.length >= MAX_IMPORT_CANDIDATES) break;
      if (!Array.isArray(poly)) return false;
      const outer = ringFromPositions(poly[0], state);
      if (outer === 'invalid') return false;
      state.candidates.push({ ring: outer, holes: Math.max(0, poly.length - 1), name });
    }
  } else if (g.type === 'GeometryCollection' && Array.isArray(g.geometries)) {
    for (const child of g.geometries) {
      if (!collectGeometry(child, name, state)) return false;
    }
  }
  // Point/LineString/etc. are not boundaries: ignored, and if nothing else
  // is in the file the result is an honest no_polygon.
  return true;
}

function parseGeoJson(text: string): BoundaryImportResult {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return fail('invalid_json');
  }
  if (!root || typeof root !== 'object') return fail('invalid_json');
  const state: ScanState = { positions: 0, candidates: [] };
  const node = root as {
    type?: unknown;
    features?: unknown;
    geometry?: unknown;
    properties?: Record<string, unknown> | null;
  };
  const featureName = (props: unknown): string | null => {
    if (!props || typeof props !== 'object') return null;
    const p = props as Record<string, unknown>;
    return sanitizeName(p.name ?? p.Name ?? p.title ?? p.NAME);
  };
  let ok = true;
  if (node.type === 'FeatureCollection' && Array.isArray(node.features)) {
    for (const feature of node.features.slice(0, MAX_IMPORT_CANDIDATES * 2)) {
      if (!feature || typeof feature !== 'object') continue;
      const f = feature as { geometry?: unknown; properties?: unknown };
      ok = collectGeometry(f.geometry, featureName(f.properties), state) && ok;
      if (state.positions > MAX_IMPORT_POSITIONS) break;
    }
  } else if (node.type === 'Feature') {
    ok = collectGeometry(node.geometry, featureName(node.properties), state);
  } else {
    ok = collectGeometry(root, null, state);
  }
  if (!ok) {
    return fail(state.positions > MAX_IMPORT_POSITIONS ? 'too_many_points' : 'invalid_coordinate');
  }
  return chooseCandidate(state.candidates, 'geojson');
}

// --- KML (strict text scan; no XML parser, no entities, no fetches) -----------

const NUMERIC_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

function decodeXmlText(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d{1,7});/g, (_, code: string) => {
      const n = Number(code);
      return n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    })
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (_, code: string) => {
      const n = parseInt(code, 16);
      return n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    })
    .replace(/&amp;/g, '&');
}

function parseKmlCoordinates(text: string, state: ScanState): LatLon[] | 'invalid' {
  const tuples = text.trim().split(/\s+/).filter(Boolean);
  state.positions += tuples.length;
  if (state.positions > MAX_IMPORT_POSITIONS) return 'invalid';
  const ring: LatLon[] = [];
  for (const tuple of tuples) {
    const parts = tuple.split(',');
    if (parts.length < 2 || parts.length > 3) return 'invalid';
    if (!NUMERIC_RE.test(parts[0]) || !NUMERIC_RE.test(parts[1])) return 'invalid';
    if (parts[2] !== undefined && parts[2] !== '' && !NUMERIC_RE.test(parts[2])) return 'invalid';
    // KML order is lon,lat[,alt].
    ring.push([Number(parts[1]), Number(parts[0])]);
  }
  return ring;
}

function parseKml(text: string): BoundaryImportResult {
  // XXE / entity-expansion guard: any DOCTYPE or ENTITY declaration is a
  // hard rejection before scanning. Legit GIS KML exports never need them.
  if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text)) {
    return fail('xml_entities_forbidden');
  }
  if (!/<kml[\s>]/i.test(text) && !/<Placemark[\s>]/i.test(text) && !/<Polygon[\s>]/i.test(text)) {
    return fail('invalid_kml');
  }
  const state: ScanState = { positions: 0, candidates: [] };
  // Placemark name (first one) labels the field when the file carries it.
  const nameMatch = /<name>([\s\S]*?)<\/name>/i.exec(text);
  // Strip real tags BEFORE decoding entities, so an escaped &lt; in the
  // name survives as text instead of being eaten as markup.
  const cdata = nameMatch ? /<!\[CDATA\[([\s\S]*?)\]\]>/.exec(nameMatch[1]) : null;
  const docName = nameMatch
    ? sanitizeName(cdata ? cdata[1] : decodeXmlText(nameMatch[1].replace(/<[^>]*>/g, '')))
    : null;

  const polygonRe = /<(?:\w+:)?Polygon(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?Polygon>/gi;
  let match: RegExpExecArray | null;
  while ((match = polygonRe.exec(text)) !== null) {
    if (state.candidates.length >= MAX_IMPORT_CANDIDATES) break;
    const body = match[1];
    const outer = /<(?:\w+:)?outerBoundaryIs(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?outerBoundaryIs>/i.exec(body);
    const holes = (body.match(/<(?:\w+:)?innerBoundaryIs[\s>]/gi) ?? []).length;
    const scope = outer ? outer[1] : body;
    const coords = /<(?:\w+:)?coordinates(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?coordinates>/i.exec(scope);
    if (!coords) continue;
    const ring = parseKmlCoordinates(decodeXmlText(coords[1]), state);
    if (ring === 'invalid') {
      return fail(state.positions > MAX_IMPORT_POSITIONS ? 'too_many_points' : 'invalid_coordinate');
    }
    state.candidates.push({ ring, holes, name: docName });
  }
  return chooseCandidate(state.candidates, 'kml');
}

// --- Entry point ---------------------------------------------------------------

const SHAPEFILE_EXTS = new Set(['shp', 'shx', 'dbf', 'prj', 'cpg', 'zip']);

/**
 * Parse an imported boundary file's text. Format is decided by extension
 * first, then by content sniffing; content is never executed or fetched.
 */
export function parseBoundaryFile(fileName: string, text: string): BoundaryImportResult {
  if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) return fail('too_large');
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return fail('empty_file');
  const ext = (fileName.split('.').pop() ?? '').toLowerCase();
  if (SHAPEFILE_EXTS.has(ext)) return fail('shapefile_unsupported');
  if (ext === 'kml') return parseKml(trimmed);
  if (ext === 'geojson' || ext === 'json') return parseGeoJson(trimmed);
  if (trimmed.startsWith('<')) return parseKml(trimmed);
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return parseGeoJson(trimmed);
  return fail('unsupported_format');
}

// --- Export --------------------------------------------------------------------

/** Clean download name: keeps Arabic/Latin letters, drops path junk. */
export function boundaryFileName(fieldName: string, ext: 'geojson' | 'kml'): string {
  const slug = fieldName
    .normalize('NFC')
    .replace(/[^\u0600-\u06FFa-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
  return `${slug || 'field-boundary'}.${ext}`;
}

function closedLonLat(ring: readonly LatLon[]): [number, number][] {
  const open = normalizePolygonBoundary(ring);
  const coords = open.map(([lat, lon]) => [lon, lat] as [number, number]);
  if (coords.length > 0) coords.push([...coords[0]] as [number, number]);
  return coords;
}

/** GeoJSON Feature with the stored coordinates exactly as saved. */
export function boundaryToGeoJson(ring: readonly LatLon[], fieldName: string): string {
  const feature = {
    type: 'Feature',
    properties: {
      name: fieldName,
      area_feddan: Number(calculatePolygonAreaFeddan(ring).toFixed(4)),
      area_m2: Math.round(calculatePolygonAreaSquareMeters(ring)),
    },
    geometry: { type: 'Polygon', coordinates: [closedLonLat(ring)] },
  };
  return `${JSON.stringify(feature, null, 2)}\n`;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** KML Placemark/Polygon with the stored coordinates exactly as saved. */
export function boundaryToKml(ring: readonly LatLon[], fieldName: string): string {
  const coords = closedLonLat(ring)
    .map(([lon, lat]) => `${lon},${lat},0`)
    .join(' ');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2">',
    '  <Document>',
    `    <name>${escapeXml(fieldName)}</name>`,
    '    <Placemark>',
    `      <name>${escapeXml(fieldName)}</name>`,
    '      <Polygon>',
    '        <outerBoundaryIs>',
    '          <LinearRing>',
    `            <coordinates>${coords}</coordinates>`,
    '          </LinearRing>',
    '        </outerBoundaryIs>',
    '      </Polygon>',
    '    </Placemark>',
    '  </Document>',
    '</kml>',
    '',
  ].join('\n');
}
