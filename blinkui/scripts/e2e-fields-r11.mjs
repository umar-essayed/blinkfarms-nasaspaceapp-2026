// Round-11 fields E2E against a RUNNING BlinkFarms UI server with a real
// local database (SQLite file or Postgres). Proves, server-side:
// - /settings is a permanent (308) redirect to /profile, not a page
// - bowtie (self-intersecting) boundaries are rejected on create AND patch
// - boundary save is one idempotent step: retrying with the same client
//   id returns the same record, never a duplicate; area is server-derived
// - rotation wizard answers saved by field id reflect in the field
//   record and in /api/profile (profile field memory)
// - delete is owner-scoped (other account → 404), unlinks conversations
//   and plans while retaining them, and leaves no ghost in list/profile
// Client boot/delete behaviour (device slot, ghost cleanup, two accounts
// on one device) is covered by tests/field-sync.test.mjs (pure resolver
// every page consumes).
// Usage: BASE_URL=http://127.0.0.1:3000 node scripts/e2e-fields-r11.mjs
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
let passed = 0;
function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function makeClient() {
  const cookies = new Map();
  async function call(method, path, body, opts = {}) {
    const headers = { 'Content-Type': 'application/json', Origin: BASE };
    headers.Cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    if (method !== 'GET') headers['x-csrf-token'] = cookies.get('blinkfarms_csrf') || '';
    const res = await fetch(`${BASE}${path}`, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: opts.redirect || 'follow',
    });
    for (const line of res.headers.getSetCookie?.() || []) {
      const [pair] = line.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* HTML pages */ }
    return { status: res.status, data, text, headers: res.headers };
  }
  return { call };
}

const POLY = [[30.85, 31.05], [30.85, 31.06], [30.86, 31.06], [30.86, 31.05]];
const BOWTIE = [[30.85, 31.05], [30.86, 31.06], [30.85, 31.06], [30.86, 31.05]];
const stamp = Date.now();
const a = makeClient();
const b = makeClient();

// --- /settings redirect ------------------------------------------------------
let r = await a.call('GET', '/settings', undefined, { redirect: 'manual' });
check('/settings redirects permanently (308)', r.status === 308, `status=${r.status}`);
check('/settings redirect target is /profile',
  (r.headers.get('location') || '').endsWith('/profile'),
  `location=${r.headers.get('location')}`);

// --- accounts ----------------------------------------------------------------
r = await a.call('POST', '/api/auth/register', {
  email: `e2e-r11-a-${stamp}@example.com`, password: 'r11-pass-a1', name: 'مزارع أ',
});
check('register A', r.status === 201, `status=${r.status}`);
r = await b.call('POST', '/api/auth/register', {
  email: `e2e-r11-b-${stamp}@example.com`, password: 'r11-pass-b1', name: 'مزارع ب',
});
check('register B', r.status === 201, `status=${r.status}`);

// --- bowtie rejected server-side ---------------------------------------------
r = await a.call('POST', '/api/fields', {
  name: 'حقل متقاطع', latitude: 30.855, longitude: 31.055, polygon: BOWTIE,
});
check('bowtie create rejected 400', r.status === 400, `status=${r.status}`);
check('bowtie error names the crossing',
  r.data.error === 'self_intersecting_polygon', `error=${r.data.error}`);
r = await a.call('GET', '/api/fields');
check('bowtie left no field behind', r.data.fields.length === 0);

// --- one-step idempotent save --------------------------------------------------
const clientId = `r11-field-${stamp}`;
const payload = {
  id: clientId,
  name: 'حقل طنطا',
  latitude: 0, longitude: 0, // lying centre: server derives from polygon
  areaFeddan: 9999, // lying area: server derives from polygon
  polygon: POLY,
  wizard: { currentCropId: 'wheat', plantingDate: '2026-11-20' },
};
r = await a.call('POST', '/api/fields', payload);
check('create field', r.status === 201, `status=${r.status}`);
const field = r.data.field;
check('server kept the client id', field.id === clientId);
check('area derived from polygon, not the lying client value',
  // 0.01°×0.01° at lat 30.85 ≈ 253 feddan independently.
  Math.abs(field.areaFeddan - 253.24) < 3, `area=${field.areaFeddan}`);
check('centre derived from polygon, not the lying client value',
  Math.abs(field.latitude - 30.855) < 0.01 && Math.abs(field.longitude - 31.055) < 0.01,
  `lat=${field.latitude} lon=${field.longitude}`);

r = await a.call('POST', '/api/fields', payload); // retry after "lost response"
check('retry with same client id returns same record',
  (r.status === 201 || r.status === 200) && r.data.field.id === clientId);
r = await a.call('GET', '/api/fields');
check('retry did not duplicate the field', r.data.fields.length === 1);

r = await b.call('POST', '/api/fields', { ...payload, name: 'سرقة' });
check("same client id under another account conflicts (409), no leak",
  r.status === 409, `status=${r.status}`);
r = await b.call('GET', '/api/fields');
check('account B still has no fields', r.data.fields.length === 0);

// --- bowtie patch rejected, record unchanged -----------------------------------
r = await a.call('PATCH', `/api/fields/${clientId}`, { polygon: BOWTIE });
check('bowtie patch rejected 400', r.status === 400, `status=${r.status}`);
r = await a.call('GET', `/api/fields/${clientId}`);
check('record polygon unchanged after bowtie patch',
  JSON.stringify(r.data.field.polygon) === JSON.stringify(POLY));

// --- wizard sync by id → field record + profile --------------------------------
const answers = {
  previousCrop: 'clover', soilType: 'clay', irrigationType: 'flood',
  subsoilIssue: 'none', areaFeddan: field.areaFeddan,
};
r = await a.call('PATCH', `/api/fields/${clientId}`, {
  wizard: {
    currentCropId: 'wheat', plantingDate: '2026-11-20',
    rotationWizard: answers,
  },
  priorities: { profitWeight: 0.25, waterWeight: 0.35, soilHealthWeight: 0.25, climateRiskWeight: 0.15 },
});
check('wizard save by field id', r.status === 200, `status=${r.status}`);
r = await a.call('GET', '/api/fields');
check('wizard answers reflected in field record',
  r.data.fields[0].wizard.rotationWizard.previousCrop === 'clover' &&
  r.data.fields[0].wizard.currentCropId === 'wheat');
r = await a.call('GET', '/api/profile');
check('wizard answers reflected in profile field memory',
  r.data.fields.length === 1 &&
  r.data.fields[0].wizard.rotationWizard.irrigationType === 'flood');

// --- conversations + plans linked to the field ---------------------------------
r = await a.call('POST', '/api/conversations', {
  title: 'ري القمح', fieldId: clientId,
});
check('conversation linked to field', r.status === 201 && r.data.conversation.fieldId === clientId);
const conversationId = r.data.conversation.id;
r = await a.call('POST', '/api/plans', {
  fieldId: clientId, title: 'دورة ٢٠٢٧', strategy: 'balanced',
  plan: { seasons: [] },
});
check('plan linked to field', r.status === 201 && r.data.plan.fieldId === clientId);
const planId = r.data.plan.id;

// --- delete: other account 404, own delete unlinks + retains -------------------
r = await b.call('DELETE', `/api/fields/${clientId}`);
check("deleting another account's field is 404", r.status === 404, `status=${r.status}`);
r = await a.call('GET', '/api/fields');
check('field survives foreign delete attempt', r.data.fields.length === 1);

r = await a.call('DELETE', `/api/fields/${clientId}`);
check('own delete succeeds', r.status === 200, `status=${r.status}`);
check('delete reports unlinked conversation + plan',
  r.data.unlinkedConversations === 1 && r.data.unlinkedPlans === 1,
  JSON.stringify(r.data));

r = await a.call('GET', '/api/fields');
check('no ghost in field list after delete', r.data.fields.length === 0);
r = await a.call('GET', '/api/profile');
check('no ghost in profile after delete',
  r.data.fields.length === 0 && r.data.usage.fields === 0);
r = await a.call('GET', '/api/conversations');
const conv = (r.data.conversations || []).find((c) => c.id === conversationId);
check('conversation retained, unlinked', Boolean(conv) && conv.fieldId === null);
r = await a.call('GET', '/api/plans');
const plan = (r.data.plans || []).find((p) => p.id === planId);
check('plan retained, unlinked', Boolean(plan) && plan.fieldId === null);

r = await a.call('DELETE', `/api/fields/${clientId}`);
check('second delete is 404 (already gone, no ghost)', r.status === 404);

console.log(`\n${passed} checks passed`);
