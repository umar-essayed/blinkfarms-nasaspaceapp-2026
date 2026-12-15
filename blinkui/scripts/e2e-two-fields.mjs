// Two-field E2E against a RUNNING BlinkFarms UI server (+ engine for decision).
// Proves: register -> onboarding -> two polygon fields in different regions
// (Delta clay vs reclaimed sandy) -> server-derived area matches an
// independent computation -> lying areaFeddan is corrected -> both fields
// listed/switchable -> live decision answers honestly per field (numbers
// with provenance, or explicit unavailable — never invented).
// Usage: BASE_URL=http://127.0.0.1:3000 node scripts/e2e-two-fields.mjs
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
let passed = 0;
function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}
const cookies = new Map();
async function call(method, path, body) {
  const headers = { 'Content-Type': 'application/json', Origin: BASE };
  headers.Cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  if (method !== 'GET') headers['x-csrf-token'] = cookies.get('blinkfarms_csrf') || '';
  const res = await fetch(`${BASE}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  for (const line of res.headers.getSetCookie?.() || []) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
// Independent area (equirectangular shoelace in metres) — not the app formula.
function independentAreaFeddan(ring) {
  const R = 6371008.8, rad = Math.PI / 180;
  const lat0 = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  const pts = ring.map(([lat, lon]) => [R * lon * rad * Math.cos(lat0 * rad), R * lat * rad]);
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a / 2) / 4200.83;
}
const centroid = (ring) => [
  ring.reduce((s, p) => s + p[0], 0) / ring.length,
  ring.reduce((s, p) => s + p[1], 0) / ring.length,
];

const FIELDS = [
  {
    name: 'حقل طنطا — قمح',
    polygon: [
      [30.85, 31.05], [30.8501, 31.0512], [30.85055, 31.05209],
      [30.85135, 31.0518], [30.85125, 31.0503],
    ],
    wizard: { previousCrop: 'clover', irrigationType: 'flood', subsoilIssue: 'none', currentCropId: 'wheat', plantingDate: '2026-11-20' },
  },
  {
    name: 'حقل السادات — بطاطس',
    polygon: [
      [30.38, 30.52], [30.38, 30.52522], [30.3836, 30.52522], [30.3836, 30.52],
    ],
    wizard: { previousCrop: 'tomato', irrigationType: 'drip', subsoilIssue: 'salinity', currentCropId: 'potato', plantingDate: '2026-10-15' },
  },
];

const stamp = Date.now();
let r = await call('POST', '/api/auth/register', {
  email: `e2e-two-fields-${stamp}@example.com`,
  password: 'correct-horse-42', name: 'مزارع التجربة',
});
check('register', r.status === 201, `status=${r.status}`);
r = await call('POST', '/api/auth/onboarding', {});
check('onboarding completes on server', r.status === 200 && r.data.user.onboardingCompleted === true);

for (const f of FIELDS) {
  const [lat, lon] = centroid(f.polygon);
  f.lat = lat; f.lon = lon;
  f.expectedArea = independentAreaFeddan(f.polygon);
  r = await call('POST', '/api/fields', {
    name: f.name, latitude: lat, longitude: lon,
    areaFeddan: 9999, // lying client area: server must derive from polygon
    polygon: f.polygon, wizard: f.wizard,
  });
  check(`create ${f.name}`, r.status === 201, `status=${r.status}`);
  f.id = r.data.field.id;
  const stored = r.data.field.areaFeddan;
  check(
    `${f.name} area derived from polygon (${stored} vs independent ${f.expectedArea.toFixed(2)})`,
    Math.abs(stored - f.expectedArea) / f.expectedArea < 0.01,
    `stored=${stored}`,
  );
}

r = await call('GET', '/api/fields');
check('both fields listed for owner',
  r.status === 200 && FIELDS.every((f) => r.data.fields.some((x) => x.id === f.id)));
for (const f of FIELDS) {
  r = await call('GET', `/api/fields/${f.id}`);
  check(`switch target readable: ${f.name}`,
    r.status === 200 && r.data.field.name === f.name &&
    JSON.stringify(r.data.field.polygon) === JSON.stringify(f.polygon));
}

for (const f of FIELDS) {
  const t0 = Date.now();
  r = await call('POST', '/api/decision', {
    lat: f.lat, lon: f.lon, areaFeddan: f.expectedArea, lang: 'ar',
    crop_id: f.wizard.currentCropId, planting_date: f.wizard.plantingDate,
  });
  const ms = Date.now() - t0;
  check(`decision answers for ${f.name} (${ms}ms, not a proxy timeout)`,
    r.status === 200 && Boolean(r.data.source_status),
    `status=${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
  const irr = r.data.recommendations?.irrigation;
  check(`irrigation honest for ${f.name}: value or explicit unavailable`,
    irr && (typeof irr.value === 'number' ||
      (irr.value === null && irr.status === 'unavailable')),
    JSON.stringify(irr).slice(0, 200));
  const etc = r.data.recommendations?.etc;
  check(`ETc honest for ${f.name}: value with Kc, or explicit unavailable`,
    etc && (typeof etc.value === 'number'
      ? typeof etc.kc === 'number' && etc.value > 0 && etc.value < 15
      : etc.value === null && etc.status === 'unavailable'),
    JSON.stringify(etc).slice(0, 200));
  console.log(
    `   ${f.name}: etc=${etc?.value}mm/day kc=${etc?.kc} stage=${etc?.growth_stage} ` +
    `t=${r.data.inputs?.t_air_c?.value}C ` +
    `theta_root=${r.data.inputs?.theta_root_0_81_m3m3?.value?.toFixed?.(3)} ` +
    `et0=${r.data.recommendations?.et0?.value}mm/day ` +
    `irrigation=${irr?.value}mm (${irr?.status}) sources=${JSON.stringify(
      Object.fromEntries(Object.entries(r.data.source_status).map(([k, v]) => [k, v.status])))}`,
  );
}

// No crop entered: irrigation depth must be unavailable (no invented root
// depth) while honest weather metrics still answer.
{
  const f = FIELDS[0];
  r = await call('POST', '/api/decision', { lat: f.lat, lon: f.lon, areaFeddan: f.expectedArea });
  const irr = r.data.recommendations?.irrigation;
  check('no-crop decision: depth unavailable, never invented',
    r.status === 200 && irr?.value === null && irr?.status === 'unavailable' &&
    String(irr?.missing_reason || '').includes('z_r_m'),
    JSON.stringify(irr).slice(0, 200));
  check('no-crop decision: ETc unavailable without planting date',
    r.data.recommendations?.etc?.value === null);
  r = await call('POST', '/api/decision', {
    lat: f.lat, lon: f.lon, crop_id: 'wheat', planting_date: '2999-01-01',
  });
  check('future planting date rejected 400', r.status === 400, `status=${r.status}`);
}

console.log(`\nE2E TWO-FIELDS PASS: ${passed} checks against ${BASE}`);
