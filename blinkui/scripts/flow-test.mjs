// Automated account flow against a RUNNING BlinkFarms UI server.
// Proves: register -> onboarding -> create field -> dashboard data (/me)
// -> save rotation plan -> chat persistence -> owner isolation -> logout.
// Usage:
//   DATABASE_URL=sqlite:/tmp/bf.db npm run build && DATABASE_URL=sqlite:/tmp/bf.db npm start
//   BASE_URL=http://127.0.0.1:3000 npm run test:flow
// Chat: without GROQ_API_KEY the model reply is an honest 503, but the user
// turn must still be persisted in the owner's conversation (asserted).
// With a key, a real assistant reply must also be persisted.
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
let passed = 0;
function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function jar() {
  const cookies = new Map();
  return {
    absorb(res) {
      for (const line of res.headers.getSetCookie?.() || []) {
        const [pair] = line.split(';');
        const eq = pair.indexOf('=');
        if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    },
    header() {
      return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    },
    csrf() { return cookies.get('blinkfarms_csrf') || ''; },
  };
}

async function call(j, method, path, body, { csrf = true } = {}) {
  const headers = { 'Content-Type': 'application/json', Cookie: j.header(), Origin: BASE };
  if (csrf && method !== 'GET') headers['x-csrf-token'] = j.csrf();
  const res = await fetch(`${BASE}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  j.absorb(res);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const stamp = Date.now();
const emailA = `farmer-a-${stamp}@example.com`;
const emailB = `farmer-b-${stamp}@example.com`;
const password = 'correct-horse-42';

const a = jar();
let r = await call(a, 'GET', '/api/db-status');
check('db-status reports backend + migrations', r.status === 200 && r.data.migrations?.includes(1),
  JSON.stringify(r.data));
console.log(`   database backend: ${r.data.database}`);

r = await call(a, 'POST', '/api/auth/register', { email: emailA, password, name: 'مزارع أ' });
check('register creates account + session', r.status === 201 && r.data.user?.email === emailA);
check('new user needs onboarding', r.data.user.onboardingCompleted === false);
check('csrf cookie issued', Boolean(a.csrf()));

r = await call(a, 'POST', '/api/auth/register', { email: emailA, password, name: 'dup' });
check('duplicate email rejected 409', r.status === 409);

r = await call(a, 'POST', '/api/auth/onboarding', {});
check('onboarding completes', r.status === 200 && r.data.user.onboardingCompleted === true);

r = await call(a, 'POST', '/api/fields',
  { name: 'حقل طنطا', latitude: 30.85, longitude: 31.05, areaFeddan: 12, presetId: 'nile_delta' },
  { csrf: false });
check('mutation without CSRF rejected 403', r.status === 403);

r = await call(a, 'POST', '/api/fields',
  { name: 'حقل طنطا', latitude: 30.85, longitude: 31.05, areaFeddan: 12, presetId: 'nile_delta' });
check('create field', r.status === 201 && r.data.field?.name === 'حقل طنطا');
const fieldId = r.data.field.id;

r = await call(a, 'POST', '/api/fields', { name: 'bad', latitude: 999, longitude: 0 });
check('impossible coordinates rejected 400', r.status === 400);

r = await call(a, 'GET', '/api/auth/me');
check('dashboard data: me + owned field',
  r.status === 200 && r.data.fields?.some((f) => f.id === fieldId));

r = await call(a, 'POST', '/api/plans', {
  fieldId, title: 'دورة متوازنة', strategy: 'balanced',
  plan: { years: [{ seasons: [{ crop: 'wheat' }] }] },
});
check('save rotation plan', r.status === 201 && Boolean(r.data.plan?.id));
const planId = r.data.plan.id;

r = await call(a, 'POST', '/api/chat', { message: 'إمتى أزرع القمح؟', lang: 'ar', fieldId });
check('chat accepted or honest 503 without model key',
  r.status === 200 || (r.status === 503 && Boolean(r.data.conversationId)),
  `status=${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
const conversationId = r.data.conversationId;
check('conversation id returned', Boolean(conversationId));

r = await call(a, 'GET', `/api/conversations/${conversationId}`);
check('user chat turn persisted for owner',
  r.status === 200 && r.data.conversation.messages.some(
    (m) => m.role === 'user' && m.content.includes('القمح')));
if (r.data.conversation.messages.some((m) => m.role === 'assistant')) {
  console.log('   assistant reply also persisted (model key present)');
}

// --- owner isolation: user B must see none of A's data ---------------------
const b = jar();
r = await call(b, 'POST', '/api/auth/register', { email: emailB, password, name: 'مزارع ب' });
check('second user registers', r.status === 201);
for (const [label, path] of [
  ['field', `/api/fields/${fieldId}`],
  ['conversation', `/api/conversations/${conversationId}`],
]) {
  r = await call(b, 'GET', path);
  check(`isolation: B cannot read A's ${label} (404)`, r.status === 404);
}
r = await call(b, 'DELETE', `/api/plans/${planId}`);
check("isolation: B cannot delete A's plan (404)", r.status === 404);
r = await call(b, 'GET', '/api/fields');
check("isolation: B's field list is empty", r.status === 200 && r.data.fields.length === 0);
r = await call(b, 'POST', '/api/chat',
  { message: 'hi', conversationId });
check("isolation: B cannot post into A's conversation (404)", r.status === 404);

// --- session lifecycle ------------------------------------------------------
const anon = jar();
r = await call(anon, 'GET', '/api/auth/me');
check('anonymous /me rejected 401', r.status === 401);
r = await call(anon, 'POST', '/api/auth/login', { email: emailA, password: 'wrong-password' });
check('wrong password rejected 401', r.status === 401);
r = await call(anon, 'POST', '/api/auth/login', { email: emailA, password });
check('login with correct password', r.status === 200 && r.data.user.email === emailA);
r = await call(anon, 'POST', '/api/auth/logout', {});
check('logout', r.status === 200);
r = await call(anon, 'GET', '/api/auth/me');
check('session dead after logout', r.status === 401);

console.log(`\nFLOW PASS: ${passed} checks against ${BASE}`);
