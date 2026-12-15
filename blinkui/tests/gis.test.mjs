// GIS core contract tests. Run: npm run test:gis (compiles lib/gis.ts first).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BASEMAPS,
  CONCEPTS,
  CONCEPT_ORDER,
  GIS_LAYERS,
  NDVI_LEGEND_STOPS,
  NDVI_RESCALE,
  TILE_SOURCES,
  classifyNdvi,
  conceptTooltip,
  formatArea,
  formatDistanceM,
  haversineM,
  parseTileRequest,
  polygonPerimeterM,
  polylineLengthM,
  tileBbox3857,
  tileProxyUrl,
  tileUpstreamUrl,
} from '../.test-dist/gis.js';

test('basemaps: satellite default, hybrid stacks imagery+roads+labels, attribution everywhere', () => {
  assert.equal(BASEMAPS[0].id, 'satellite');
  assert.deepEqual(BASEMAPS.map((b) => b.id), ['satellite', 'hybrid', 'streets', 'topo']);
  const hybrid = BASEMAPS.find((b) => b.id === 'hybrid');
  assert.deepEqual(hybrid.sources, ['imagery', 'transportation', 'labels']);
  for (const b of BASEMAPS) {
    assert.ok(b.attribution.length > 3, b.id);
    assert.ok(b.labelAr && b.labelEn && b.noteAr && b.noteEn, b.id);
    for (const s of b.sources) assert.ok(TILE_SOURCES[s], s);
  }
  assert.match(BASEMAPS.find((b) => b.id === 'streets').attribution, /OpenStreetMap/);
});

test('tile proxy validation accepts only allowlisted bounded tiles', () => {
  assert.equal(parseTileRequest('imagery', '15', '19210', '13429').ok, true);
  assert.equal(parseTileRequest('streets', '19', '0', '0').ok, true);
  assert.equal(parseTileRequest('ndvi', '14', '9610', '6714', 'S2C_36RUV_20261213_0_L2A').ok, true);
  assert.equal(parseTileRequest('ndvi-zones', '14', '9610', '6714', 'S2C_36RUV_20261213_0_L2A').ok, true);
  // Zone tiles without a strict scene id never reach URL construction.
  assert.equal(parseTileRequest('ndvi-zones', '14', '9610', '6714').ok, false);
  assert.equal(parseTileRequest('ndvi-zones', '14', '9610', '6714', 'evil').ok, false);
  assert.equal(parseTileRequest('soil-clay', '12', '2401', '1678').ok, true);
});

test('tile proxy validation rejects SSRF / traversal / malformed input', () => {
  const bad = [
    ['../imagery', '15', '1', '1'],
    ['imagery/../../etc', '15', '1', '1'],
    ['evil', '15', '1', '1'],
    ['https://evil.example', '15', '1', '1'],
    ['imagery', '99', '1', '1'], // zoom out of range
    ['imagery', '-1', '0', '0'],
    ['imagery', '15.5', '1', '1'],
    ['imagery', '15', '32768', '1'], // x >= 2^15
    ['imagery', '15', '1', '32768'], // y >= 2^15
    ['imagery', '15', '-1', '1'],
    ['imagery', '15', '01', '1'], // leading zero
    ['imagery', '15', '1e3', '1'],
    ['imagery', '15', ' 1', '1'],
    ['imagery', '15', '99999999', '1'],
    ['imagery', '', '1', '1'],
    [null, '15', '1', '1'],
    ['imagery', 15, '1', '1'], // non-string params
  ];
  for (const [s, z, x, y] of bad) {
    assert.equal(parseTileRequest(s, z, x, y).ok, false, JSON.stringify([s, z, x, y]));
  }
  // NDVI requires a strict scene id; other sources reject an item outright.
  assert.equal(parseTileRequest('ndvi', '14', '1', '1').ok, false);
  assert.equal(parseTileRequest('ndvi', '14', '1', '1', '../../secret').ok, false);
  assert.equal(parseTileRequest('ndvi', '14', '1', '1', 'S2C_36RUV_20261213_0_L2A?url=evil').ok, false);
  assert.equal(parseTileRequest('imagery', '15', '1', '1', 'S2C_36RUV_20261213_0_L2A').ok, false);
});

test('upstream URLs are built only on fixed allowlisted hosts', () => {
  const cases = [
    [{ source: 'imagery', z: 15, x: 19210, y: 13429 }, 'server.arcgisonline.com', '/World_Imagery/MapServer/tile/15/13429/19210'],
    [{ source: 'transportation', z: 15, x: 19210, y: 13429 }, 'server.arcgisonline.com', '/Reference/World_Transportation/'],
    [{ source: 'labels', z: 15, x: 19210, y: 13429 }, 'server.arcgisonline.com', '/Reference/World_Boundaries_and_Places/'],
    [{ source: 'topo', z: 15, x: 19210, y: 13429 }, 'server.arcgisonline.com', '/World_Topo_Map/'],
    [{ source: 'streets', z: 15, x: 19210, y: 13429 }, 'tile.openstreetmap.org', '/15/19210/13429.png'],
    [{ source: 'soil-clay', z: 12, x: 2401, y: 1678 }, 'maps.isric.org', 'LAYERS=clay_0-5cm_mean'],
  ];
  for (const [tile, host, fragment] of cases) {
    const url = new URL(tileUpstreamUrl(tile));
    assert.equal(url.protocol, 'https:');
    assert.equal(url.host, host);
    assert.ok(url.pathname.includes(fragment) || url.search.includes(fragment), url.href);
  }
  const ndvi = new URL(
    tileUpstreamUrl({ source: 'ndvi', z: 14, x: 9610, y: 6714, item: 'S2C_36RUV_20261213_0_L2A' }),
  );
  assert.equal(ndvi.host, 'titiler.xyz');
  // Earth Search COGs have the BOA offset already applied, so the DN ratio
  // is the reflectance ratio (subtracting -0.1 again breaks real scenes).
  assert.equal(ndvi.searchParams.get('expression'), '(b1-b2)/(b1+b2)');
  assert.deepEqual(ndvi.searchParams.getAll('assets'), ['nir', 'red']);
  assert.match(ndvi.searchParams.get('url'), /^https:\/\/earth-search\.aws\.element84\.com\/v1\/collections\/sentinel-2-l2a\/items\/S2C_36RUV_20261213_0_L2A$/);
  // Zone tiles: classified expression + SCL asset + discrete colormap,
  // masked pixels transparent via nodata=0.
  const zones = new URL(
    tileUpstreamUrl({ source: 'ndvi-zones', z: 14, x: 9610, y: 6714, item: 'S2C_36RUV_20261213_0_L2A' }),
  );
  assert.equal(zones.host, 'titiler.xyz');
  assert.deepEqual(zones.searchParams.getAll('assets'), ['nir', 'red', 'scl']);
  assert.equal(zones.searchParams.get('nodata'), '0');
  assert.match(zones.searchParams.get('expression'), /b3!=8/);
  assert.deepEqual(Object.keys(JSON.parse(zones.searchParams.get('colormap'))).sort(), ['1', '2', '3']);
});

test('browser tile URLs are same-origin proxy paths', () => {
  assert.equal(tileProxyUrl('imagery'), '/api/tiles/imagery/{z}/{x}/{y}');
  assert.equal(
    tileProxyUrl('ndvi', 'S2C_36RUV_20261213_0_L2A'),
    '/api/tiles/ndvi/{z}/{x}/{y}?item=S2C_36RUV_20261213_0_L2A',
  );
});

test('tile bbox is the Web-Mercator extent of the tile', () => {
  const [x1, y1, x2, y2] = tileBbox3857(0, 0, 0);
  assert.ok(Math.abs(x1 + 20037508.34) < 1);
  assert.ok(Math.abs(x2 - 20037508.34) < 1);
  assert.ok(y2 > y1);
  const [a1, b1, a2, b2] = tileBbox3857(12, 2401, 1678);
  assert.ok(a2 > a1 && b2 > b1);
  assert.ok(Math.abs(a2 - a1 - (2 * 20037508.34) / 4096) < 1);
});

test('geometry: distance, perimeter, area with feddan + m2', () => {
  // 0.01 degree of latitude is about 1112 m anywhere.
  const d = haversineM([30.85, 31.05], [30.86, 31.05]);
  assert.ok(Math.abs(d - 1112) < 3, String(d));
  assert.equal(polylineLengthM([[30.85, 31.05]]), 0);
  // ~100 m square near Tanta: perimeter ~400 m, area ~10,000 m2 = 2.38 feddan.
  const latStep = 100 / 111_195;
  const lonStep = 100 / (111_195 * Math.cos((30.85 * Math.PI) / 180));
  const square = [
    [30.85, 31.05],
    [30.85, 31.05 + lonStep],
    [30.85 + latStep, 31.05 + lonStep],
    [30.85 + latStep, 31.05],
  ];
  const perimeter = polygonPerimeterM(square);
  assert.ok(Math.abs(perimeter - 400) < 2, String(perimeter));
  // Chosen display unit only (r11): same ring, three units, one truth.
  assert.match(formatArea(square, false), /^2\.3[89] feddan$/);
  assert.match(formatArea(square, true), /فدان/);
  assert.match(formatArea(square, true, 'hectare'), /^1\.00 هكتار$/);
  assert.match(formatArea(square, false, 'sqm'), /^10,0\d\d m²$/);
  assert.equal(formatDistanceM(850, false), '850 m');
  assert.equal(formatDistanceM(1500, false), '1.50 km');
});

test('NDVI legend matches the raster rescale and classes are honest', () => {
  assert.equal(NDVI_LEGEND_STOPS[0].value, NDVI_RESCALE[0]);
  assert.equal(NDVI_LEGEND_STOPS[NDVI_LEGEND_STOPS.length - 1].value, NDVI_RESCALE[1]);
  for (let i = 1; i < NDVI_LEGEND_STOPS.length; i += 1) {
    assert.ok(NDVI_LEGEND_STOPS[i].value > NDVI_LEGEND_STOPS[i - 1].value);
  }
  assert.match(classifyNdvi(-0.1, true), /ماء/);
  assert.match(classifyNdvi(0.1, true), /عارية/);
  assert.match(classifyNdvi(0.75, true), /كثيفة/);
  assert.equal(classifyNdvi(Number.NaN, false), 'Unavailable');
});

test('every layer declares source, resolution, and a concept', () => {
  assert.deepEqual(GIS_LAYERS.map((l) => l.id), ['boundary', 'ndvi', 'zones', 'moisture', 'soil', 'labels']);
  for (const layer of GIS_LAYERS) {
    assert.ok(layer.sourceAr && layer.sourceEn, layer.id);
    assert.ok(layer.resolutionAr && layer.resolutionEn, layer.id);
    assert.ok(CONCEPTS[layer.concept], layer.id);
  }
});

test('concept glossary is complete: Arabic name, abbreviation, unit, one line', () => {
  for (const id of CONCEPT_ORDER) {
    const c = CONCEPTS[id];
    assert.ok(c.nameAr && c.nameEn && c.abbr && c.unitAr && c.unitEn, id);
    assert.ok(c.explainAr.length > 20 && c.explainEn.length > 20, id);
    assert.match(conceptTooltip(id, true), new RegExp(c.abbr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  // Direction of ESI is stated, not implied: lower means thirstier.
  assert.match(CONCEPTS.esi.explainAr, /أقل من 0\.5/);
  assert.match(CONCEPTS.irrigationDepth.explainAr, /4\.2/);
  assert.match(CONCEPTS.feddan.unitAr, /4200\.83/);
});
