// Profile E2E against a RUNNING BlinkFarms UI server.
// Proves: measured usage counts, owner isolation (second account sees
// only its own zeros / export), name change persists, password change
// verifies current + revokes other sessions + new password logs in,
// export contains own data and no hashes, clear conversations, and
// account deletion really removes the account.
// Usage: BASE_URL=http://127.0.0.1:3000 node scripts/e2e-profile.mjs
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
let passed = 0;
function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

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
    try { data = JSON.parse(text); } catch { /* export is JSON too */ }
    return { status: res.status, data, text, headers: res.headers };
  }
  return { call, cookies };
}

const stamp = Date.now();
const emailA = `e2e-profile-a-${stamp}@example.com`;
const emailB = `e2e-profile-b-${stamp}@example.com`;
const a = makeClient();
const b = makeClient();

let r = await a.call('GET', '/api/profile');
check('profile requires auth', r.status === 401, `status=${r.status}`);

r = await a.call('POST', '/api/auth/register', {
  email: emailA, password: 'profile-pass-1', name: 'مزارع أ',
});
check('register A', r.status === 201, `status=${r.status}`);

r = await a.call('GET', '/api/profile');
check('profile ok with createdAt + hasPassword',
  r.status === 200 && Boolean(r.data.user.createdAt) && r.data.user.hasPassword === true);
check('usage starts at measured zeros',
  r.data.usage.fields === 0 && r.data.usage.conversations === 0 && r.data.usage.messages === 0);
check('tokens/toolCalls/limits are null (not recorded), never numbers',
  r.data.usage.modelTokens === null && r.data.usage.toolCalls === null && r.data.usage.limits === null);
check('total area null when no field has an area', r.data.usage.totalAreaFeddan === null);

// Seed real data: one field + one conversation (via public APIs).
r = await a.call('POST', '/api/fields', {
  name: 'حقل البروفايل', latitude: 30.85, longitude: 31.05, areaFeddan: 4.5,
  wizard: { currentCropId: 'wheat', plantingDate: '2026-11-20' },
});
check('create field', r.status === 201, `status=${r.status}`);
const fieldId = r.data.field.id;
r = await a.call('POST', '/api/conversations', { title: 'ري القمح', fieldId });
check('create conversation', r.status === 201, `status=${r.status}`);

r = await a.call('GET', '/api/profile');
check('usage counts the field + conversation',
  r.data.usage.fields === 1 && r.data.usage.conversations === 1,
  JSON.stringify(r.data.usage));
check('total area is the stored sum', r.data.usage.totalAreaFeddan === 4.5);
check('field memory carries crop + conversation count',
  r.data.fields[0].wizard.currentCropId === 'wheat' && r.data.fields[0].conversationCount === 1);

// Owner isolation: B sees only B.
r = await b.call('POST', '/api/auth/register', {
  email: emailB, password: 'profile-pass-2', name: 'مزارع ب',
});
check('register B', r.status === 201);
r = await b.call('GET', '/api/profile');
check('B usage is empty, A data invisible',
  r.data.usage.fields === 0 && r.data.usage.conversations === 0 && r.data.fields.length === 0);
r = await b.call('GET', '/api/profile/export');
check('B export has no A data',
  r.status === 200 && !r.text.includes(emailA) && !r.text.includes('حقل البروفايل'));
r = await b.call('PATCH', `/api/fields/${fieldId}`, { wizard: {} });
check('B cannot touch A field (404)', r.status === 404, `status=${r.status}`);

// Name change persists.
r = await a.call('PATCH', '/api/profile', { name: '  اسم   جديد  ' });
check('rename ok + normalised', r.status === 200 && r.data.user.name === 'اسم جديد');
r = await a.call('GET', '/api/profile');
check('rename persisted', r.data.user.name === 'اسم جديد');
r = await a.call('PATCH', '/api/profile', { name: '   ' });
check('empty name rejected', r.status === 400);

// Export: own data, attachment, no secrets.
r = await a.call('GET', '/api/profile/export');
check('export ok + attachment',
  r.status === 200 && (r.headers.get('content-disposition') || '').includes('attachment'));
check('export contains account/field/conversation',
  r.data.account.email === emailA && r.data.fields.length === 1 && r.data.conversations.length === 1);
check('export has no password hash / session material',
  !r.text.includes('password_hash') && !r.text.includes('scrypt$') && !r.text.includes('csrf'));

// Password change: wrong current rejected, right one works + revokes others.
const aSecond = makeClient();
r = await aSecond.call('POST', '/api/auth/login', { email: emailA, password: 'profile-pass-1' });
check('second session login', r.status === 200);
r = await a.call('POST', '/api/profile/password', {
  currentPassword: 'wrong-password', newPassword: 'profile-pass-9',
});
check('wrong current password rejected', r.status === 401 && r.data.error === 'current_password_wrong');
r = await a.call('POST', '/api/profile/password', {
  currentPassword: 'profile-pass-1', newPassword: 'profile-pass-1',
});
check('same password rejected', r.status === 400 && r.data.error === 'same_password');
r = await a.call('POST', '/api/profile/password', {
  currentPassword: 'profile-pass-1', newPassword: 'profile-pass-9',
});
check('password changed, other session revoked',
  r.status === 200 && r.data.revokedSessions >= 1, JSON.stringify(r.data));
r = await aSecond.call('GET', '/api/profile');
check('revoked session is really dead', r.status === 401);
r = await a.call('GET', '/api/profile');
check('current session survives password change', r.status === 200);
const aRelogin = makeClient();
r = await aRelogin.call('POST', '/api/auth/login', { email: emailA, password: 'profile-pass-1' });
check('old password no longer logs in', r.status === 401);
r = await aRelogin.call('POST', '/api/auth/login', { email: emailA, password: 'profile-pass-9' });
check('new password logs in', r.status === 200);

// Clear conversations: needs confirm, then counts drop.
r = await a.call('DELETE', '/api/profile/conversations', {});
check('clear without confirm rejected', r.status === 400);
r = await a.call('DELETE', '/api/profile/conversations', { confirm: 'CLEAR' });
check('clear conversations', r.status === 200 && r.data.deletedConversations === 1);
r = await a.call('GET', '/api/profile');
check('conversation count now zero, field untouched',
  r.data.usage.conversations === 0 && r.data.usage.fields === 1);

// Account deletion: wrong password keeps account, right one removes it.
r = await b.call('DELETE', '/api/profile', { confirm: 'DELETE', password: 'nope-nope' });
check('delete with wrong password rejected', r.status === 401);
r = await b.call('GET', '/api/profile');
check('B still alive after wrong-password delete', r.status === 200);
r = await b.call('DELETE', '/api/profile', { password: 'profile-pass-2' });
check('delete without confirm rejected', r.status === 400);
r = await b.call('DELETE', '/api/profile', { confirm: 'DELETE', password: 'profile-pass-2' });
check('account deleted', r.status === 200);
r = await b.call('GET', '/api/profile');
check('deleted account session dead', r.status === 401);
const bRelogin = makeClient();
r = await bRelogin.call('POST', '/api/auth/login', { email: emailB, password: 'profile-pass-2' });
check('deleted account cannot log in', r.status === 401);
r = await a.call('GET', '/api/profile');
check('A untouched by B deletion', r.status === 200 && r.data.usage.fields === 1);

console.log(`\nprofile e2e: ${passed} checks passed`);
