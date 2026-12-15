// Idempotency + proxy-auth E2E against a RUNNING BlinkFarms UI server.
// Proves, over real HTTP with real sessions:
// - same Idempotency-Key + same payload = one row, replayed (200), also
//   under a concurrent double-submit;
// - different key = second row; same key + different payload = 409;
// - malformed key = 400; no key = legacy behaviour (two rows, declared);
// - another account reusing the same key gets its OWN row (owner-scoped);
// - conversation + plan creation dedupe the same way; chat first-turn
//   retry replays the same conversation instead of forking;
// - data proxies (decision/telemetry/simulate/live-data/weather/gis)
//   refuse anonymous callers (401) and pass the gate with a session
//   (200, or 502/500 when the engine/upstream is down — never 401);
// - tiles stay public (never 401) and guest pages still load.
// Usage: BASE_URL=http://127.0.0.1:3000 node scripts/e2e-idempotency-proxy.mjs
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
let passed = 0;
function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function makeClient() {
  const cookies = new Map();
  async function call(method, path, body, extraHeaders = {}) {
    const headers = { 'Content-Type': 'application/json', Origin: BASE, ...extraHeaders };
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
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* html pages */ }
    return { status: res.status, data, text, headers: res.headers };
  }
  return { call, cookies };
}

const stamp = Date.now();
const a = makeClient();
const b = makeClient();
const guest = makeClient();

let r = await a.call('POST', '/api/auth/register', {
  email: `e2e-idem-a-${stamp}@example.com`, password: 'idem-pass-123', name: 'مزارع أ',
});
check('register A', r.status === 201, `status=${r.status}`);
r = await b.call('POST', '/api/auth/register', {
  email: `e2e-idem-b-${stamp}@example.com`, password: 'idem-pass-123', name: 'مزارع ب',
});
check('register B', r.status === 201, `status=${r.status}`);

// --- field idempotency -------------------------------------------------------
const fieldPayload = { name: `حقل الإثبات ${stamp}`, latitude: 30.85, longitude: 31.05 };
const key1 = `e2e-field-${stamp}-one`;
const first = await a.call('POST', '/api/fields', fieldPayload, { 'Idempotency-Key': key1 });
check('field create with key -> 201', first.status === 201, `status=${first.status}`);
const replay = await a.call('POST', '/api/fields', fieldPayload, { 'Idempotency-Key': key1 });
check('same key + same payload -> 200 replay, same id',
  replay.status === 200 && replay.data.field?.id === first.data.field?.id &&
  replay.data.idempotentReplay === true &&
  replay.headers.get('idempotent-replay') === 'true',
  `status=${replay.status} id=${replay.data.field?.id}`);

const key2 = `e2e-field-${stamp}-two`;
const [c1, c2] = await Promise.all([
  a.call('POST', '/api/fields', { ...fieldPayload, name: `حقل متزامن ${stamp}` },
    { 'Idempotency-Key': key2 }),
  a.call('POST', '/api/fields', { ...fieldPayload, name: `حقل متزامن ${stamp}` },
    { 'Idempotency-Key': key2 }),
]);
check('concurrent double-submit -> one 201 + one 200, same id',
  [c1.status, c2.status].sort().join(',') === '200,201' &&
  c1.data.field?.id === c2.data.field?.id,
  `statuses=${c1.status},${c2.status}`);

const otherKey = await a.call('POST', '/api/fields', fieldPayload,
  { 'Idempotency-Key': `e2e-field-${stamp}-three` });
check('different key, same payload -> second row',
  otherKey.status === 201 && otherKey.data.field?.id !== first.data.field?.id);

const conflict = await a.call('POST', '/api/fields',
  { ...fieldPayload, name: 'اسم مختلف' }, { 'Idempotency-Key': key1 });
check('same key + different payload -> 409 idempotency_conflict',
  conflict.status === 409 && conflict.data.error === 'idempotency_conflict',
  `status=${conflict.status} error=${conflict.data.error}`);

const badKey = await a.call('POST', '/api/fields', fieldPayload,
  { 'Idempotency-Key': '../bad key!' });
check('malformed key -> 400 invalid_idempotency_key',
  badKey.status === 400 && badKey.data.error === 'invalid_idempotency_key');

const legacy1 = await a.call('POST', '/api/fields', { ...fieldPayload, name: `قديم ${stamp}` });
const legacy2 = await a.call('POST', '/api/fields', { ...fieldPayload, name: `قديم ${stamp}` });
check('no key -> legacy behaviour, two rows (declared)',
  legacy1.status === 201 && legacy2.status === 201 &&
  legacy1.data.field?.id !== legacy2.data.field?.id);

r = await a.call('GET', '/api/fields');
const named = (r.data.fields || []).filter((f) => f.name === fieldPayload.name);
check('exactly two rows carry the proof name (key1 + other key, replay added none)',
  named.length === 2, `count=${named.length}`);

const foreign = await b.call('POST', '/api/fields', fieldPayload, { 'Idempotency-Key': key1 });
check('same key under another account -> own row, no collision/leak',
  foreign.status === 201 && foreign.data.field?.id !== first.data.field?.id);
r = await b.call('GET', '/api/fields');
check('B sees only its own field', (r.data.fields || []).length === 1);

// --- conversation + plan idempotency -----------------------------------------
const convKey = `e2e-conv-${stamp}`;
const conv1 = await a.call('POST', '/api/conversations', { title: 'محادثة إثبات' },
  { 'Idempotency-Key': convKey });
const conv2 = await a.call('POST', '/api/conversations', { title: 'محادثة إثبات' },
  { 'Idempotency-Key': convKey });
check('conversation same key -> same id, replay flagged',
  conv1.status === 201 && conv2.status === 200 &&
  conv1.data.conversation?.id === conv2.data.conversation?.id);

const planPayload = {
  fieldId: first.data.field.id, title: 'خطة إثبات', strategy: 'balanced',
  plan: { seasons: [{ crop: 'wheat' }] },
};
const planKey = `e2e-plan-${stamp}`;
const plan1 = await a.call('POST', '/api/plans', planPayload, { 'Idempotency-Key': planKey });
const plan2 = await a.call('POST', '/api/plans', planPayload, { 'Idempotency-Key': planKey });
check('plan same key -> same id, replay flagged',
  plan1.status === 201 && plan2.status === 200 &&
  plan1.data.plan?.id === plan2.data.plan?.id);
r = await a.call('GET', '/api/plans');
check('exactly one proof plan stored',
  (r.data.plans || []).filter((p) => p.title === 'خطة إثبات').length === 1);
const foreignPlan = await b.call('POST', '/api/plans', planPayload,
  { 'Idempotency-Key': `e2e-plan-foreign-${stamp}` });
check('plan against another account field -> 404, no claim leak',
  foreignPlan.status === 404, `status=${foreignPlan.status}`);

// --- chat first-turn idempotency ---------------------------------------------
const before = await a.call('GET', '/api/conversations');
const beforeCount = (before.data.conversations || []).length;
const chatKey = `e2e-chat-${stamp}`;
const chatBody = { message: 'السلام عليكم', lang: 'ar', history: [], context: {} };
const chat1 = await a.call('POST', '/api/chat', chatBody, { 'Idempotency-Key': chatKey });
const chat2 = await a.call('POST', '/api/chat', chatBody, { 'Idempotency-Key': chatKey });
check('chat first-turn retry -> same conversationId',
  Boolean(chat1.data.conversationId) &&
  chat1.data.conversationId === chat2.data.conversationId,
  `ids=${chat1.data.conversationId},${chat2.data.conversationId} statuses=${chat1.status},${chat2.status}`);
const after = await a.call('GET', '/api/conversations');
check('chat retry created exactly one conversation',
  (after.data.conversations || []).length === beforeCount + 1,
  `before=${beforeCount} after=${(after.data.conversations || []).length}`);

// --- proxy auth ----------------------------------------------------------------
const proxies = [
  ['POST', '/api/decision', { lat: 30.85, lon: 31.05 }],
  ['GET', '/api/telemetry?lat=30.85&lon=31.05', undefined],
  ['POST', '/api/telemetry', { lat: 30.85, lon: 31.05 }],
  ['POST', '/api/simulate', { lat: 30.85, lon: 31.05 }],
  ['GET', '/api/live-data?lat=30.85&lon=31.05', undefined],
  ['GET', '/api/weather?lat=30.85&lon=31.05', undefined],
  ['GET', '/api/gis/layers?layer=moisture&lat=30.85&lon=31.05', undefined],
];
for (const [method, path, body] of proxies) {
  const anon = await guest.call(method, path, body);
  check(`anonymous ${method} ${path.split('?')[0]} -> 401 authentication_required`,
    anon.status === 401 && anon.data.error === 'authentication_required',
    `status=${anon.status} error=${anon.data.error}`);
  const authed = await a.call(method, path, body);
  check(`session ${method} ${path.split('?')[0]} passes gate (not 401/403)`,
    authed.status !== 401 && authed.status !== 403, `status=${authed.status}`);
}

const tile = await guest.call('GET', '/api/tiles/streets/10/600/400');
check('tiles stay public for guests (200 or upstream 502, never 401)',
  tile.status === 200 || tile.status === 502, `status=${tile.status}`);

for (const path of ['/', '/login', '/dashboard', '/map']) {
  const page = await guest.call('GET', path);
  check(`guest page ${path} still loads`, page.status === 200, `status=${page.status}`);
}

console.log(`\n${passed} checks passed`);
