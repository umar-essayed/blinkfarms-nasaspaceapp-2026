// Units + account-settings E2E against a RUNNING BlinkFarms UI server.
// Proves: settings default to null (never invented), PATCH persists,
// invalid/unknown patches are rejected, owner isolation between two
// real accounts, settings survive a wiped device (fresh client +
// login restores them), a partial patch does not clobber other
// fields, export carries settings, and chat answers in the ACCOUNT
// unit even when the client sends no unit (account wins — the wiped
// device case). Dashboard/fields/map render through the same
// lib/units formatter + useAreaUnit hook covered by unit tests.
// Usage: BASE_URL=http://127.0.0.1:3000 node scripts/e2e-units-settings.mjs
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
let passed = 0;
function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}
const stripIso = (t) => String(t || '').replace(/[⁦-⁩]/g, '');

function makeClient() {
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
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* html pages */ }
    return { status: res.status, data, text };
  }
  return { call, cookies };
}

const stamp = Date.now();
const emailA = `e2e-units-a-${stamp}@example.com`;
const emailB = `e2e-units-b-${stamp}@example.com`;
const a = makeClient();
const b = makeClient();

let r = await a.call('GET', '/api/profile/settings');
check('settings require auth', r.status === 401, `status=${r.status}`);

r = await a.call('POST', '/api/auth/register', {
  email: emailA, password: 'units-pass-1', name: 'مزارع الوحدات',
});
check('register A', r.status === 201, `status=${r.status}`);

r = await a.call('GET', '/api/profile/settings');
check('defaults are null, never invented',
  r.status === 200 &&
  r.data.settings.lang === null && r.data.settings.areaUnit === null &&
  r.data.settings.ttsAutoplay === null && r.data.settings.goal === null,
  JSON.stringify(r.data.settings));

r = await a.call('PATCH', '/api/profile/settings', {
  lang: 'en', areaUnit: 'hectare', ttsAutoplay: true, goal: 'rotation',
});
check('patch all settings', r.status === 200 &&
  r.data.settings.lang === 'en' && r.data.settings.areaUnit === 'hectare' &&
  r.data.settings.ttsAutoplay === true && r.data.settings.goal === 'rotation',
  JSON.stringify(r.data));

r = await a.call('PATCH', '/api/profile/settings', { areaUnit: 'acre' });
check('invalid unit rejected', r.status === 400);
r = await a.call('PATCH', '/api/profile/settings', { theme: 'dark' });
check('unknown setting rejected', r.status === 400);
r = await a.call('PATCH', '/api/profile/settings', {});
check('empty patch rejected', r.status === 400);

r = await a.call('PATCH', '/api/profile/settings', { lang: 'ar' });
check('partial patch keeps other fields',
  r.status === 200 && r.data.settings.lang === 'ar' &&
  r.data.settings.areaUnit === 'hectare' && r.data.settings.goal === 'rotation',
  JSON.stringify(r.data.settings));

// Owner isolation with a second real account.
r = await b.call('POST', '/api/auth/register', {
  email: emailB, password: 'units-pass-2', name: 'مزارع ب',
});
check('register B', r.status === 201);
r = await b.call('GET', '/api/profile/settings');
check('B sees own nulls, not A settings',
  r.data.settings.areaUnit === null && r.data.settings.lang === null);
r = await b.call('PATCH', '/api/profile/settings', { areaUnit: 'sqm' });
check('B sets sqm', r.status === 200 && r.data.settings.areaUnit === 'sqm');
r = await a.call('GET', '/api/profile/settings');
check('A untouched by B patch', r.data.settings.areaUnit === 'hectare');

// Wiped device: brand-new client, no cookies/localStorage, login only.
const wiped = makeClient();
r = await wiped.call('POST', '/api/auth/login', { email: emailA, password: 'units-pass-1' });
check('login on wiped device', r.status === 200);
r = await wiped.call('GET', '/api/profile/settings');
check('settings restored after wipe + login',
  r.data.settings.lang === 'ar' && r.data.settings.areaUnit === 'hectare' &&
  r.data.settings.ttsAutoplay === true && r.data.settings.goal === 'rotation',
  JSON.stringify(r.data.settings));

// Chat in account unit: client sends NO areaUnit (wiped device copy).
r = await wiped.call('POST', '/api/chat', {
  message: 'حالة الحقل', lang: 'ar',
  context: { fieldName: 'حقل الاختبار', areaFeddan: 10 },
});
check('chat field status in account hectare',
  r.status === 200 && stripIso(r.data.reply).includes('4.20 هكتار') &&
  !stripIso(r.data.reply).includes('فدان'),
  stripIso(r.data.reply).slice(0, 300));

r = await wiped.call('POST', '/api/chat', {
  message: 'ربح القمح؟', lang: 'ar', context: { areaFeddan: 10 },
});
// Econ-perf slice superseded catalog economics: profit is unavailable
// until the user enters price/cost/yield — no per-hectare catalog figure.
check('chat profit unavailable without user inputs (no catalog EGP)',
  r.status === 200 && stripIso(r.data.reply).includes('الربح غير متاح') &&
  !stripIso(r.data.reply).includes('جنيه/هكتار') &&
  !stripIso(r.data.reply).includes('جنيه/فدان'),
  stripIso(r.data.reply).slice(0, 400));

// Client unit cannot override the account unit.
r = await wiped.call('POST', '/api/chat', {
  message: 'حالة الحقل', lang: 'ar',
  context: { fieldName: 'حقل الاختبار', areaFeddan: 10, areaUnit: 'sqm' },
});
check('account unit beats client unit in chat',
  r.status === 200 && stripIso(r.data.reply).includes('4.20 هكتار'),
  stripIso(r.data.reply).slice(0, 300));

// Changing the unit reflects in chat immediately.
r = await wiped.call('PATCH', '/api/profile/settings', { areaUnit: 'sqm' });
check('change unit to sqm', r.status === 200 && r.data.settings.areaUnit === 'sqm');
r = await wiped.call('POST', '/api/chat', {
  message: 'حالة الحقل', lang: 'ar',
  context: { fieldName: 'حقل الاختبار', areaFeddan: 10 },
});
check('chat now in m²', r.status === 200 &&
  stripIso(r.data.reply).includes('42,008 م²'),
  stripIso(r.data.reply).slice(0, 300));

// Profile + export carry settings.
r = await wiped.call('GET', '/api/profile');
check('profile includes settings', r.status === 200 && r.data.settings.areaUnit === 'sqm');
r = await wiped.call('GET', '/api/profile/export');
check('export includes settings',
  r.status === 200 && r.data.settings.areaUnit === 'sqm' && r.data.settings.goal === 'rotation');

// Clearing a field returns it to never-set.
r = await wiped.call('PATCH', '/api/profile/settings', { goal: null });
check('clear goal to null', r.status === 200 && r.data.settings.goal === null &&
  r.data.settings.areaUnit === 'sqm');

// Dashboard page serves (renders unit via useAreaUnit + lib/units).
r = await wiped.call('GET', '/dashboard');
check('dashboard serves', r.status === 200);

console.log(`\nunits/settings e2e: ${passed} checks passed`);
