// End-to-end password-reset proof against a RUNNING BlinkFarms UI server
// in local-dev mode (dev link logged, no mail provider configured):
//
//   DATABASE_URL=sqlite:/tmp/reset-e2e.db \
//   BLINKFARMS_DEV_RESET_LINK_LOG=1 npm run dev -- -p 3123   (log to file)
//   BASE_URL=http://127.0.0.1:3123 \
//   RESET_LOG_FILE=/tmp/reset-server.log \
//   RESET_DB_FILE=/tmp/reset-e2e.db \
//   npm run test:e2e-password-reset
//
// Proves: account-blind request response, hash-only token storage,
// 30-minute expiry, prior-token invalidation, tampered/used/expired
// rejection, weak password does not burn the token, all sessions
// revoked on reset, old password dead / new password works, rate limit.
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3123').replace(/\/$/, '');
const LOG_FILE = process.env.RESET_LOG_FILE;
const DB_FILE = process.env.RESET_DB_FILE;
if (!LOG_FILE || !DB_FILE) {
  throw new Error('RESET_LOG_FILE and RESET_DB_FILE are required (dev link + token table proof)');
}

let passed = 0;
function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    header() { return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; '); },
  };
}

async function call(j, method, path, body, { origin = BASE } = {}) {
  const headers = { 'Content-Type': 'application/json', Origin: origin };
  if (j) headers.Cookie = j.header();
  const res = await fetch(`${BASE}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  j?.absorb(res);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

/** Latest dev reset link for an email from the server log. */
async function devLinkFor(email, previousToken = null) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (existsSync(LOG_FILE)) {
      const log = readFileSync(LOG_FILE, 'utf8');
      const matches = [...log.matchAll(
        new RegExp(`dev link for ${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: (\\S+)`, 'g'))];
      const last = matches[matches.length - 1]?.[1];
      if (last) {
        const token = new URL(last).searchParams.get('token');
        if (token && token !== previousToken) return { url: last, token };
      }
    }
    await sleep(200);
  }
  throw new Error(`dev reset link for ${email} never appeared in ${LOG_FILE}`);
}

const stamp = Date.now();
const email = `reset-farmer-${stamp}@example.com`;
const unknownEmail = `reset-nobody-${stamp}@example.com`;
const oldPassword = 'old-password-42';
const newPassword = 'new-password-99';

// Two live sessions for the same account (must both die on reset).
const jar1 = jar();
let r = await call(jar1, 'POST', '/api/auth/register', { email, password: oldPassword, name: 'مزارع' });
check('register creates account + session', r.status === 201, JSON.stringify(r.data));
const jar2 = jar();
r = await call(jar2, 'POST', '/api/auth/login', { email, password: oldPassword });
check('second session logs in', r.status === 200);
r = await call(jar2, 'GET', '/api/auth/me');
check('second session is live before reset', r.status === 200);

// Mail is not configured in this run and the API must say so.
r = await call(null, 'GET', '/api/auth/password-reset/status');
check('status honestly reports mail not configured',
  r.status === 200 && r.data.mailConfigured === false, JSON.stringify(r.data));

// Account-blind request: unknown vs known email, identical response.
const unknown = await call(null, 'POST', '/api/auth/password-reset/request',
  { email: unknownEmail, lang: 'ar' });
const known = await call(null, 'POST', '/api/auth/password-reset/request',
  { email, lang: 'ar' });
check('request for unknown email: same status + body as known email',
  unknown.status === known.status &&
  JSON.stringify(unknown.data) === JSON.stringify(known.data),
  `${JSON.stringify(unknown.data)} vs ${JSON.stringify(known.data)}`);
check('request response carries mailConfigured=false (no false success)',
  known.data.success === true && known.data.mailConfigured === false);

const first = await devLinkFor(email);
check('dev link logged locally (flag on, non-production)', first.url.includes('/reset-password?token='));

// Hash-only storage + 30-minute TTL, straight from the token table.
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(DB_FILE);
const rows = db.prepare(
  `SELECT t.token_hash, t.created_at, t.expires_at, t.used_at
   FROM password_reset_tokens t JOIN users u ON u.id = t.user_id WHERE u.email = ?`
).all(email);
check('exactly one token row stored', rows.length === 1);
check('stored value is sha256(token), never the raw token',
  rows[0].token_hash === createHash('sha256').update(first.token).digest('hex') &&
  rows[0].token_hash !== first.token);
const ttlMs = new Date(rows[0].expires_at) - new Date(rows[0].created_at);
check('token TTL is 30 minutes (<= 60)', ttlMs === 30 * 60 * 1000, `ttl=${ttlMs}`);
check('token starts unused', rows[0].used_at === null);

// A fresh request invalidates the previous token.
r = await call(null, 'POST', '/api/auth/password-reset/request', { email, lang: 'ar' });
check('second request accepted identically', r.status === 200);
const second = await devLinkFor(email, first.token);
check('second request mints a different token', second.token !== first.token);
r = await call(null, 'POST', '/api/auth/password-reset/confirm',
  { token: first.token, newPassword });
check('superseded token rejected', r.status === 400 && r.data.error === 'invalid_or_expired_token');

// Tampered token: same generic rejection.
const tampered = second.token.slice(0, -1) + (second.token.endsWith('A') ? 'B' : 'A');
r = await call(null, 'POST', '/api/auth/password-reset/confirm',
  { token: tampered, newPassword });
check('tampered token rejected with same error',
  r.status === 400 && r.data.error === 'invalid_or_expired_token');

// Weak password: policy error, token NOT burned.
r = await call(null, 'POST', '/api/auth/password-reset/confirm',
  { token: second.token, newPassword: 'short' });
check('weak password rejected by project policy',
  r.status === 400 && r.data.error === 'invalid_password');

// Cross-origin confirm refused before anything else.
r = await call(null, 'POST', '/api/auth/password-reset/confirm',
  { token: second.token, newPassword }, { origin: 'https://evil.example' });
check('cross-origin confirm rejected 403', r.status === 403);

// The real reset.
r = await call(null, 'POST', '/api/auth/password-reset/confirm',
  { token: second.token, newPassword });
check('valid token sets the new password', r.status === 200 && r.data.success === true,
  JSON.stringify(r.data));

// All prior sessions revoked.
r = await call(jar1, 'GET', '/api/auth/me');
check('session 1 revoked after reset', r.status === 401);
r = await call(jar2, 'GET', '/api/auth/me');
check('session 2 revoked after reset', r.status === 401);

// Old password dead, new password works.
const jar3 = jar();
r = await call(jar3, 'POST', '/api/auth/login', { email, password: oldPassword });
check('old password no longer logs in', r.status === 401);
r = await call(jar3, 'POST', '/api/auth/login', { email, password: newPassword });
check('new password logs in', r.status === 200);

// Single use: replaying the consumed token fails.
r = await call(null, 'POST', '/api/auth/password-reset/confirm',
  { token: second.token, newPassword: 'another-password-1' });
check('reused token rejected', r.status === 400 && r.data.error === 'invalid_or_expired_token');

// Expired token: mint one, push its expiry into the past in the DB.
r = await call(null, 'POST', '/api/auth/password-reset/request', { email, lang: 'en' });
check('third request accepted', r.status === 200);
const third = await devLinkFor(email, second.token);
db.prepare('UPDATE password_reset_tokens SET expires_at = ? WHERE token_hash = ?')
  .run(new Date(Date.now() - 60_000).toISOString(),
    createHash('sha256').update(third.token).digest('hex'));
r = await call(null, 'POST', '/api/auth/password-reset/confirm',
  { token: third.token, newPassword: 'expired-attempt-1' });
check('expired token rejected', r.status === 400 && r.data.error === 'invalid_or_expired_token');
const jar4 = jar();
r = await call(jar4, 'POST', '/api/auth/login', { email, password: newPassword });
check('password unchanged by expired attempt', r.status === 200);
db.close();

// Rate limit: 5 requests/hour per email, then 429 — same for unknown
// addresses (fresh unknown email so earlier buckets do not interfere).
const bombEmail = `reset-bomb-${stamp}@example.com`;
let lastStatus = 0;
for (let i = 0; i < 6; i += 1) {
  const res = await call(null, 'POST', '/api/auth/password-reset/request', { email: bombEmail });
  lastStatus = res.status;
  if (i < 5 && res.status !== 200) break;
}
check('6th request within the hour is rate-limited (429)', lastStatus === 429,
  `lastStatus=${lastStatus}`);

console.log(`\npassword-reset e2e: ${passed}/${passed} checks passed`);
