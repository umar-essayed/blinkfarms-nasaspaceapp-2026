// r14 boundary import/export: strict parsing bounds, bowtie/XXE/shapefile
// honesty, largest-polygon declaration, exact round-trip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_POINTS,
  boundaryFileName,
  boundaryImportErrorMessage,
  boundaryImportNote,
  boundaryToGeoJson,
  boundaryToKml,
  parseBoundaryFile,
} from '../.test-dist/fieldIO.js';

const RING = [
  [30.85, 31.05],
  [30.85, 31.06],
  [30.86, 31.06],
  [30.86, 31.05],
];
const geojson = (coords, props = {}) =>
  JSON.stringify({
    type: 'Feature',
    properties: props,
    geometry: { type: 'Polygon', coordinates: [coords] },
  });
const closedLonLat = (ring) => [...ring.map(([lat, lon]) => [lon, lat]), [ring[0][1], ring[0][0]]];

test('geojson polygon imports, lon/lat order flipped, name kept', () => {
  const r = parseBoundaryFile('field.geojson', geojson(closedLonLat(RING), { name: 'أرض طنطا' }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.ring, RING);
  assert.equal(r.name, 'أرض طنطا');
  assert.equal(r.candidateCount, 1);
  assert.ok(r.areaFeddan > 0);
});

test('bare geometry + FeatureCollection largest wins, declared', () => {
  const small = closedLonLat([[30.85, 31.05], [30.85, 31.052], [30.852, 31.052], [30.852, 31.05]]);
  const fc = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { name: 'small' }, geometry: { type: 'Polygon', coordinates: [small] } },
      { type: 'Feature', properties: { name: 'big' }, geometry: { type: 'Polygon', coordinates: [closedLonLat(RING)] } },
    ],
  });
  const r = parseBoundaryFile('x.json', fc);
  assert.equal(r.ok, true);
  assert.equal(r.name, 'big');
  assert.equal(r.candidateCount, 2);
  assert.match(boundaryImportNote(r, true), /الأكبر/);
  assert.match(boundaryImportNote(r, false), /largest/);
});

test('MultiPolygon takes largest; holes declared not kept', () => {
  const hole = closedLonLat(RING.map(([la, lo]) => [la + 0.002, lo + 0.002]));
  const mp = JSON.stringify({
    type: 'MultiPolygon',
    coordinates: [[closedLonLat(RING), hole]],
  });
  const r = parseBoundaryFile('x.geojson', mp);
  assert.equal(r.ok, true);
  assert.equal(r.holesIgnored, 1);
  assert.match(boundaryImportNote(r, false), /holes/);
});

test('bowtie rejected in geojson and kml', () => {
  const bowtie = [[30.85, 31.05], [30.86, 31.06], [30.85, 31.06], [30.86, 31.05]];
  const g = parseBoundaryFile('x.geojson', geojson(closedLonLat(bowtie)));
  assert.deepEqual(g, { ok: false, error: 'self_intersecting' });
  const kml = `<kml><Placemark><Polygon><outerBoundaryIs><LinearRing><coordinates>${closedLonLat(bowtie).map(([lo, la]) => `${lo},${la},0`).join(' ')}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></kml>`;
  assert.deepEqual(parseBoundaryFile('x.kml', kml), { ok: false, error: 'self_intersecting' });
});

test('impossible coordinates rejected, never clamped', () => {
  const bad = [[30.85, 31.05], [30.85, 231.06], [30.86, 31.06]];
  assert.equal(parseBoundaryFile('x.geojson', geojson(closedLonLat(bad))).error, 'invalid_coordinate');
  const nan = '{"type":"Polygon","coordinates":[[[31.05,30.85],[31.06,"x"],[31.06,30.86],[31.05,30.85]]]}';
  assert.equal(parseBoundaryFile('x.geojson', nan).error, 'invalid_coordinate');
});

test('corrupt / empty / point-only / unsupported are honest errors', () => {
  assert.equal(parseBoundaryFile('x.geojson', '{oops').error, 'invalid_json');
  assert.equal(parseBoundaryFile('x.geojson', '   ').error, 'empty_file');
  const point = JSON.stringify({ type: 'Feature', geometry: { type: 'Point', coordinates: [31.05, 30.85] }, properties: {} });
  assert.equal(parseBoundaryFile('x.geojson', point).error, 'no_polygon');
  assert.equal(parseBoundaryFile('x.txt', 'hello').error, 'unsupported_format');
  assert.equal(parseBoundaryFile('x.kml', '<html>no</html>').error, 'invalid_kml');
});

test('shapefile declared unsupported with reason, not simulated', () => {
  for (const name of ['field.shp', 'field.zip', 'field.dbf']) {
    const r = parseBoundaryFile(name, 'binary');
    assert.equal(r.error, 'shapefile_unsupported');
  }
  assert.match(boundaryImportErrorMessage('shapefile_unsupported', true), /مش مدعوم/);
  assert.match(boundaryImportErrorMessage('shapefile_unsupported', false), /not supported/);
});

test('size and point caps enforced', () => {
  const big = ' '.repeat(MAX_IMPORT_BYTES + 1);
  assert.equal(parseBoundaryFile('x.geojson', big).error, 'too_large');
  const many = [];
  for (let i = 0; i <= MAX_IMPORT_POINTS + 5; i += 1) {
    const t = (i / MAX_IMPORT_POINTS) * Math.PI * 2;
    many.push([31.05 + Math.cos(t) * 0.01, 30.85 + Math.sin(t) * 0.01]);
  }
  const r = parseBoundaryFile('x.geojson', JSON.stringify({ type: 'Polygon', coordinates: [many] }));
  assert.equal(r.ok, false);
  assert.equal(r.error, 'too_many_points');
});

test('kml imports with name, namespace prefixes, CDATA', () => {
  const coords = closedLonLat(RING).map(([lo, la]) => `${lo},${la},0`).join('\n');
  const kml = `<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name><![CDATA[حقل & الشمال]]></name><Polygon><outerBoundaryIs><LinearRing><coordinates>${coords}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`;
  const r = parseBoundaryFile('field.kml', kml);
  assert.equal(r.ok, true);
  assert.deepEqual(r.ring, RING);
  assert.equal(r.name, 'حقل & الشمال');
});

test('kml XXE / entity declarations hard-rejected', () => {
  const xxe = `<?xml version="1.0"?><!DOCTYPE kml [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><kml><Placemark><name>&xxe;</name></Placemark></kml>`;
  assert.equal(parseBoundaryFile('x.kml', xxe).error, 'xml_entities_forbidden');
  const laughs = `<!DOCTYPE lolz [<!ENTITY lol "lol">]><kml></kml>`;
  assert.equal(parseBoundaryFile('x.kml', laughs).error, 'xml_entities_forbidden');
});

test('kml NetworkLink / point-only has no polygon, nothing fetched', () => {
  const link = '<kml><NetworkLink><Link><href>https://example.com/x.kml</href></Link></NetworkLink></kml>';
  assert.equal(parseBoundaryFile('x.kml', link).error, 'no_polygon');
  const badCoord = '<kml><Placemark><Polygon><outerBoundaryIs><LinearRing><coordinates>31.05,30.85 999,30.86 31.06,30.86</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></kml>';
  assert.equal(parseBoundaryFile('x.kml', badCoord).error, 'invalid_coordinate');
});

test('round-trip: export geojson/kml re-imports to the exact ring', () => {
  const precise = [
    [30.851234567, 31.051234567],
    [30.851234567, 31.061234567],
    [30.861234567, 31.061234567],
    [30.861234567, 31.051234567],
  ];
  const g = parseBoundaryFile('f.geojson', boundaryToGeoJson(precise, 'حقلّي'));
  assert.equal(g.ok, true);
  assert.deepEqual(g.ring, precise);
  const k = parseBoundaryFile('f.kml', boundaryToKml(precise, 'حقلّي <شمال> &'));
  assert.equal(k.ok, true);
  assert.deepEqual(k.ring, precise);
  assert.equal(k.name, 'حقلّي <شمال> &');
});

test('export closes ring and carries computed area only', () => {
  const parsed = JSON.parse(boundaryToGeoJson(RING, 'x'));
  const coords = parsed.geometry.coordinates[0];
  assert.deepEqual(coords[0], coords[coords.length - 1]);
  assert.deepEqual(coords[0], [31.05, 30.85]);
  assert.ok(parsed.properties.area_feddan > 0);
  assert.ok(parsed.properties.area_m2 > 0);
});

test('clean file names keep Arabic, drop path junk', () => {
  assert.equal(boundaryFileName('حقل الشمال/١', 'geojson'), 'حقل-الشمال-١.geojson');
  assert.equal(boundaryFileName('../../etc/passwd', 'kml'), 'etc-passwd.kml');
  assert.equal(boundaryFileName('   ', 'kml'), 'field-boundary.kml');
});

test('every error has Arabic and English text, no agency wording', () => {
  const errors = ['too_large', 'empty_file', 'shapefile_unsupported', 'unsupported_format',
    'invalid_json', 'invalid_kml', 'xml_entities_forbidden', 'no_polygon',
    'too_many_points', 'invalid_coordinate', 'too_few_points', 'self_intersecting',
    'area_out_of_range'];
  for (const e of errors) {
    for (const ar of [true, false]) {
      const msg = boundaryImportErrorMessage(e, ar);
      assert.ok(msg.length > 5, `${e}/${ar}`);
      assert.doesNotMatch(msg, /NASA|Space Apps/i);
    }
  }
});
