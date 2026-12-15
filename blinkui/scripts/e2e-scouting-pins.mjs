// Round-14 scouting-pins E2E against a RUNNING BlinkFarms UI server with
// a real local database (SQLite file or Postgres). Proves, server-side:
// - create/list/patch/delete round-trip on the owner's field, with
//   inside/outside-boundary declared from the real polygon
// - idempotent create: retry replays, same key + different payload 409s
// - impossible inputs rejected (coords, note, date, far-away pin)
// - two-account isolation: every verb on another account's field/pin/
//   photo is the same 404 as a missing row, nothing leaks
// - photo upload by magic bytes (declared type never trusted), size cap,
//   owner-scoped serving with nosniff, replace + delete
// - deleting the field cascades its pins away
// Usage: BASE_URL=http://127.0.0.1:3000 node scripts/e2e-scouting-pins.mjs
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
let passed = 0;
function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function makeClient() {
  const cookies = new Map();
  async function raw(method, path, { body, headers = {}, form } = {}) {
    const h = { Origin: BASE, ...headers };
    h.Cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    if (method !== 'GET') h['x-csrf-token'] = cookies.get('blinkfarms_csrf') || '';
    let payload;
    if (form) {
      payload = form; // fetch sets the multipart content-type itself
    } else if (body !== undefined) {
      h['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${BASE}${path}`, { method, headers: h, body: payload });
    for (const line of res.headers.getSetCookie?.() || []) {
      const [pair] = line.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const buf = Buffer.from(await res.arrayBuffer());
    let data = {};
    try { data = JSON.parse(buf.toString('utf8')); } catch { /* binary photo */ }
    return { status: res.status, data, buf, headers: res.headers };
  }
  return {
    call: (method, path, body, headers) => raw(method, path, { body, headers }),
    upload: (path, blob, filename) => {
      const form = new FormData();
      form.append('file', blob, filename);
      return raw('POST', path, { form });
    },
  };
}

const POLY = [[30.85, 31.05], [30.85, 31.06], [30.86, 31.06], [30.86, 31.05]];
const stamp = Date.now();
const a = makeClient();
const b = makeClient();
const anon = makeClient();

// Minimal real 1x1 PNG and a JPEG-magic payload; the server sniffs magic
// bytes, so these prove the gate without a fixture file.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64');
const JPEG_MAGIC = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  Buffer.from('JFIF\0scouting-e2e', 'latin1'),
  Buffer.from([0xff, 0xd9]),
]);

// --- accounts + field ---------------------------------------------------------
let r = await a.call('POST', '/api/auth/register', {
  email: `e2e-scout-a-${stamp}@example.com`, password: 'scout-pass-a1', name: 'مزارع أ',
});
check('register A', r.status === 201, `status=${r.status}`);
r = await b.call('POST', '/api/auth/register', {
  email: `e2e-scout-b-${stamp}@example.com`, password: 'scout-pass-b1', name: 'مزارع ب',
});
check('register B', r.status === 201, `status=${r.status}`);
r = await a.call('POST', '/api/fields', {
  name: 'حقل المعاينة', latitude: 30.855, longitude: 31.055, polygon: POLY,
});
check('create field A', r.status === 201, `status=${r.status}`);
const fieldId = r.data.field.id;
const pinsPath = `/api/fields/${fieldId}/scouting-pins`;

// --- unauthenticated ------------------------------------------------------------
r = await anon.call('GET', pinsPath);
check('anonymous list is 401', r.status === 401, `status=${r.status}`);
r = await anon.call('POST', pinsPath, { latitude: 30.855, longitude: 31.055, note: 'x' });
check('anonymous create is 401/403', r.status === 401 || r.status === 403, `status=${r.status}`);

// --- create + inside/outside declaration -----------------------------------------
const idemKey = `scout-create-${stamp}`;
const draft = {
  latitude: 30.855, longitude: 31.055,
  note: 'اصفرار في الركن الشمالي', observedAt: '2026-12-14',
};
r = await a.call('POST', pinsPath, draft, { 'Idempotency-Key': idemKey });
check('create pin inside field', r.status === 201, `status=${r.status} ${JSON.stringify(r.data)}`);
const pin = r.data.pin;
check('pin declared inside boundary', pin.insideField === true && pin.distanceToFieldM === 0);
check('pin note/date round-trip',
  pin.note === draft.note && pin.observedAt === '2026-12-14T12:00:00.000Z');
check('pin starts without photo', pin.hasPhoto === false);

r = await a.call('POST', pinsPath, draft, { 'Idempotency-Key': idemKey });
check('idempotent retry replays same pin (200)',
  r.status === 200 && r.data.pin.id === pin.id && r.data.idempotentReplay === true,
  `status=${r.status}`);
r = await a.call('POST', pinsPath, { ...draft, note: 'ملاحظة مختلفة' },
  { 'Idempotency-Key': idemKey });
check('same key + different payload conflicts 409', r.status === 409, `status=${r.status}`);
r = await a.call('GET', pinsPath);
check('retry/conflict left exactly one pin', r.data.pins.length === 1);

r = await a.call('POST', pinsPath, {
  latitude: 30.861, longitude: 31.055, note: 'بره الحدود بشوية', observedAt: '2026-12-15',
});
check('near-outside pin accepted', r.status === 201, `status=${r.status}`);
check('near-outside pin declared outside with distance',
  r.data.pin.insideField === false &&
  r.data.pin.distanceToFieldM > 50 && r.data.pin.distanceToFieldM < 200,
  `d=${r.data.pin.distanceToFieldM}`);
const outsidePin = r.data.pin;

// --- impossible inputs --------------------------------------------------------------
const badCases = [
  [{ latitude: 91, longitude: 31.055, note: 'x' }, 'invalid_coordinates', 'latitude 91'],
  [{ latitude: 30.855, longitude: 999, note: 'x' }, 'invalid_coordinates', 'longitude 999'],
  [{ latitude: 0, longitude: 0, note: 'x' }, 'invalid_coordinates', 'null island'],
  [{ latitude: '30.855', longitude: 31.055, note: 'x' }, 'invalid_coordinates', 'string latitude'],
  [{ latitude: 30.855, longitude: 31.055, note: 'x'.repeat(501) }, 'note_too_long', 'note 501 chars'],
  [{ latitude: 30.855, longitude: 31.055, note: 'x', observedAt: '2999-01-01' },
    'invalid_observed_at', 'future date'],
  [{ latitude: 30.855, longitude: 31.055, note: 'x', observedAt: 'امبارح' },
    'invalid_observed_at', 'garbage date'],
  [{ latitude: 31.5, longitude: 31.055, note: 'بعيد' }, 'pin_too_far_from_field', 'pin ~70km away'],
];
for (const [body, error, label] of badCases) {
  r = await a.call('POST', pinsPath, body);
  check(`reject ${label}`, r.status === 400 && r.data.error === error,
    `status=${r.status} error=${r.data.error}`);
}
r = await a.call('GET', pinsPath);
check('rejected inputs stored nothing', r.data.pins.length === 2);

// --- patch + delete -------------------------------------------------------------------
r = await a.call('PATCH', `${pinsPath}/${pin.id}`, { note: 'اصفرار بيزيد', observedAt: '2026-12-15' });
check('patch note/date', r.status === 200 && r.data.pin.note === 'اصفرار بيزيد',
  `status=${r.status}`);
r = await a.call('PATCH', `${pinsPath}/${pin.id}`, { latitude: 31.5, longitude: 31.055 });
check('patch move to far away rejected',
  r.status === 400 && r.data.error === 'pin_too_far_from_field', `status=${r.status}`);
r = await a.call('PATCH', `${pinsPath}/${pin.id}`, { latitude: 30.9 });
check('patch one-axis move rejected', r.status === 400, `status=${r.status}`);
r = await a.call('GET', `${pinsPath}/${pin.id}`);
check('pin unchanged after rejected patches',
  r.data.pin.latitude === 30.855 && r.data.pin.note === 'اصفرار بيزيد');

// --- photo: magic bytes, serving, replace, delete --------------------------------------
r = await a.upload(`${pinsPath}/${pin.id}/photo`,
  new Blob([PNG_1X1], { type: 'image/png' }), 'leaf.png');
check('upload PNG photo', r.status === 200 && r.data.pin.hasPhoto === true,
  `status=${r.status} ${JSON.stringify(r.data)}`);
r = await a.call('GET', `${pinsPath}/${pin.id}/photo`);
check('photo served byte-identical', r.status === 200 && r.buf.equals(PNG_1X1));
check('photo content-type + nosniff + private cache',
  (r.headers.get('content-type') || '').includes('image/png') &&
  r.headers.get('x-content-type-options') === 'nosniff' &&
  (r.headers.get('cache-control') || '').includes('private'));

r = await a.upload(`${pinsPath}/${pin.id}/photo`,
  new Blob(['<script>alert(1)</script>'], { type: 'image/png' }), 'evil.png');
check('script disguised as PNG rejected 415', r.status === 415, `status=${r.status}`);
r = await a.upload(`${pinsPath}/${pin.id}/photo`,
  new Blob([Buffer.alloc(1.6 * 1024 * 1024, 0xff)], { type: 'image/jpeg' }), 'big.jpg');
check('oversized photo rejected 413', r.status === 413, `status=${r.status}`);
r = await a.call('GET', `${pinsPath}/${pin.id}/photo`);
check('rejected uploads left the original photo intact', r.buf.equals(PNG_1X1));

r = await a.upload(`${pinsPath}/${pin.id}/photo`,
  new Blob([JPEG_MAGIC], { type: 'image/jpeg' }), 'leaf.jpg');
check('replace photo with JPEG', r.status === 200 && r.data.pin.hasPhoto === true);
r = await a.call('GET', `${pinsPath}/${pin.id}/photo`);
check('replaced photo served as jpeg',
  r.buf.equals(JPEG_MAGIC) && (r.headers.get('content-type') || '').includes('image/jpeg'));

// --- two-account isolation ---------------------------------------------------------------
r = await b.call('GET', pinsPath);
check("B listing A's field pins is 404", r.status === 404, `status=${r.status}`);
r = await b.call('POST', pinsPath, { latitude: 30.855, longitude: 31.055, note: 'سرقة' });
check("B creating on A's field is 404", r.status === 404, `status=${r.status}`);
r = await b.call('GET', `${pinsPath}/${pin.id}`);
check("B reading A's pin is 404", r.status === 404, `status=${r.status}`);
r = await b.call('PATCH', `${pinsPath}/${pin.id}`, { note: 'عبث' });
check("B patching A's pin is 404", r.status === 404, `status=${r.status}`);
r = await b.call('DELETE', `${pinsPath}/${pin.id}`);
check("B deleting A's pin is 404", r.status === 404, `status=${r.status}`);
r = await b.call('GET', `${pinsPath}/${pin.id}/photo`);
check("B fetching A's photo is 404", r.status === 404, `status=${r.status}`);
r = await b.upload(`${pinsPath}/${pin.id}/photo`,
  new Blob([PNG_1X1], { type: 'image/png' }), 'x.png');
check("B replacing A's photo is 404", r.status === 404, `status=${r.status}`);
r = await b.call('DELETE', `${pinsPath}/${pin.id}/photo`);
check("B deleting A's photo is 404", r.status === 404, `status=${r.status}`);
// Same shape as a genuinely missing pin: no existence oracle.
r = await a.call('GET', `${pinsPath}/00000000-0000-0000-0000-000000000000`);
check('missing pin is the same 404 shape',
  r.status === 404 && r.data.error === 'pin_not_found');
r = await a.call('GET', pinsPath);
check("A's pins untouched by B", r.data.pins.length === 2 &&
  r.data.pins.some((p) => p.id === pin.id && p.note === 'اصفرار بيزيد' && p.hasPhoto));

// --- photo delete, pin delete, field cascade ----------------------------------------------
r = await a.call('DELETE', `${pinsPath}/${pin.id}/photo`);
check('delete photo', r.status === 200 && r.data.deleted === true);
r = await a.call('GET', `${pinsPath}/${pin.id}/photo`);
check('deleted photo is 404', r.status === 404);
r = await a.call('DELETE', `${pinsPath}/${outsidePin.id}`);
check('delete pin', r.status === 200);
r = await a.call('GET', pinsPath);
check('one pin remains', r.data.pins.length === 1);

r = await a.call('DELETE', `/api/fields/${fieldId}`);
check('delete field', r.status === 200, `status=${r.status}`);
r = await a.call('GET', pinsPath);
check('pins cascade away with the field (list 404)', r.status === 404);

console.log(`\nscouting-pins e2e: ${passed}/${passed} passed`);
