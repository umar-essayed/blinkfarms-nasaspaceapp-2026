// Multi-field overview E2E (r14) against a RUNNING BlinkFarms UI server
// (+ engine for decisions). Proves the data contract the one-map overview
// stands on: an account with 3 fields (one without a crop), strict
// ownership isolation (a second account sees none of them), per-field
// decisions settling independently (a bad request for one field does not
// drop the others), and honest unavailable for the no-crop field.
// The map/list rendering itself is screenshot-verified separately.
// Usage: BASE_URL=http://127.0.0.1:3000 node scripts/e2e-multi-field.mjs
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
let passed = 0;
function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function client() {
  const cookies = new Map();
  return async function call(method, path, body) {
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
  };
}

const centroid = (ring) => [
  ring.reduce((s, p) => s + p[0], 0) / ring.length,
  ring.reduce((s, p) => s + p[1], 0) / ring.length,
];

const FIELDS = [
  {
    name: 'حقل طنطا — قمح',
    polygon: [[30.85, 31.05], [30.85, 31.052], [30.8512, 31.052], [30.8512, 31.05]],
    wizard: { currentCropId: 'wheat', plantingDate: '2026-11-20' },
  },
  {
    name: 'حقل السادات — بطاطس',
    polygon: [[30.38, 30.52], [30.38, 30.525], [30.3836, 30.525], [30.3836, 30.52]],
    wizard: { currentCropId: 'potato', plantingDate: '2026-10-15' },
  },
  {
    // No crop entered: the overview must colour this one unavailable
    // with the no-crop reason, without affecting the other two.
    name: 'حقل من غير محصول',
    polygon: [[31.05, 31.38], [31.05, 31.382], [31.051, 31.382], [31.051, 31.38]],
    wizard: {},
  },
];

const stamp = Date.now();
const a = client();
let r = await a('POST', '/api/auth/register', {
  email: `e2e-multifield-a-${stamp}@example.com`,
  password: 'e2e-multifield-pass-1',
  name: 'متعدد الحقول',
});
check('register account A', r.status === 201, `status=${r.status}`);
r = await a('POST', '/api/auth/onboarding', {});
check('onboarding A', r.status === 200);

for (const f of FIELDS) {
  const [lat, lon] = centroid(f.polygon);
  f.lat = lat; f.lon = lon;
  r = await a('POST', '/api/fields', {
    name: f.name, latitude: lat, longitude: lon,
    polygon: f.polygon, wizard: f.wizard,
  });
  check(`create ${f.name}`, r.status === 201, `status=${r.status}`);
  f.id = r.data.field.id;
}

r = await a('GET', '/api/fields');
check('all 3 fields listed for owner',
  r.status === 200 && r.data.fields.length === 3 &&
  FIELDS.every((f) => r.data.fields.some((x) => x.id === f.id && Array.isArray(x.polygon))));

// Ownership isolation: account B sees none of A's fields, by list or id.
const b = client();
r = await b('POST', '/api/auth/register', {
  email: `e2e-multifield-b-${stamp}@example.com`,
  password: 'e2e-multifield-pass-2',
  name: 'حساب تاني',
});
check('register account B', r.status === 201, `status=${r.status}`);
r = await b('GET', '/api/fields');
check('account B field list is empty (isolation)',
  r.status === 200 && r.data.fields.length === 0,
  JSON.stringify(r.data).slice(0, 200));
for (const f of FIELDS) {
  r = await b('GET', `/api/fields/${f.id}`);
  check(`account B cannot read A's field ${f.name}`, r.status === 404,
    `status=${r.status}`);
}

// Per-field decisions settle independently: fire all three plus one
// deliberately broken request in parallel; the broken one fails alone.
const decisions = await Promise.all([
  ...FIELDS.map((f) =>
    a('POST', '/api/decision', {
      lat: f.lat, lon: f.lon,
      crop_id: f.wizard.currentCropId,
      planting_date: f.wizard.plantingDate,
      polygon_boundary: f.polygon,
    })
  ),
  a('POST', '/api/decision', { lat: 999, lon: 31 }),
]);
check('broken decision request rejected alone (400)',
  decisions[3].status === 400, `status=${decisions[3].status}`);
for (let i = 0; i < 2; i += 1) {
  const d = decisions[i];
  check(`decision answers for ${FIELDS[i].name} despite sibling failure`,
    d.status === 200 && Boolean(d.data.recommendations),
    `status=${d.status} ${JSON.stringify(d.data).slice(0, 200)}`);
  const irr = d.data.recommendations.irrigation;
  check(`irrigation honest for ${FIELDS[i].name}: value+urgency or explicit unavailable`,
    (typeof irr.value === 'number' &&
      ['irrigate_soon', 'plan_irrigation', 'on_schedule'].includes(irr.urgency)) ||
      (irr.value === null && irr.status === 'unavailable'),
    JSON.stringify(irr).slice(0, 200));
  console.log(
    `   ${FIELDS[i].name}: depth=${irr.value} urgency=${irr.urgency} ` +
    `ndvi=${d.data.recommendations.esi.ndvi_used} ` +
    `scene=${d.data.recommendations.esi.ndvi_scene_datetime} ` +
    `cache=${JSON.stringify(d.data.cache)}`
  );
}
{
  const d = decisions[2];
  const irr = d.data.recommendations?.irrigation;
  check('no-crop field: depth unavailable with z_r_m reason (map greys only this one)',
    d.status === 200 && irr?.value === null && irr?.status === 'unavailable' &&
    String(irr?.missing_reason || '').includes('z_r_m'),
    `status=${d.status} ${JSON.stringify(irr).slice(0, 200)}`);
}

// The fields page itself serves (map toggle is client-rendered).
{
  const res = await fetch(`${BASE}/fields`);
  check('GET /fields serves 200', res.status === 200, `status=${res.status}`);
}

console.log(`\nE2E MULTI-FIELD PASS: ${passed} checks against ${BASE}`);
