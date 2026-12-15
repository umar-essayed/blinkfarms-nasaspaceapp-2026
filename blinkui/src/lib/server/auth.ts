// Server auth: scrypt password hashes, DB-backed sessions (hashed tokens),
// double-submit CSRF, DB-backed rate limits. Server-only.
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
import { NextResponse } from 'next/server';
import { getDb, type Row } from './db';

const scryptAsync = promisify(scrypt) as (
  password: string, salt: Buffer, keylen: number, options: { N: number; r: number; p: number }
) => Promise<Buffer>;

export const SESSION_COOKIE = 'blinkfarms_session';
export const CSRF_COOKIE = 'blinkfarms_csrf';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export interface AuthUser {
  id: string; email: string; name: string; authProvider: string;
  onboardingCompleted: boolean; createdAt: string;
}
export interface SessionContext { user: AuthUser; sessionId: string; csrfToken: string; }

export function rowToUser(r: Row): AuthUser {
  return {
    id: String(r.id), email: String(r.email), name: String(r.name || ''),
    authProvider: String(r.auth_provider || 'password'),
    onboardingCompleted: Number(r.onboarding_completed) === 1,
    createdAt: String(r.created_at),
  };
}
export function publicUser(u: AuthUser) {
  return { id: u.id, email: u.email, name: u.name, role: 'farmer' as const,
    authProvider: u.authProvider, onboardingCompleted: u.onboardingCompleted };
}

// --- passwords -------------------------------------------------------------
const SCRYPT = { N: 16384, r: 8, p: 1 };
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p,
    salt.toString('base64url'), key.toString('base64url')].join('$');
}
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  // Always run scrypt (dummy hash for unknown/passwordless accounts) so
  // response timing does not reveal whether the account exists.
  const fallback = ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p,
    Buffer.alloc(16, 7).toString('base64url'), Buffer.alloc(64, 9).toString('base64url')].join('$');
  const parts = (stored || fallback).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, keyB64] = parts;
  try {
    const expected = Buffer.from(keyB64, 'base64url');
    const actual = await scryptAsync(password, Buffer.from(saltB64, 'base64url'),
      expected.length, { N: Number(n), r: Number(r), p: Number(p) });
    return Boolean(stored) && actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch { return false; }
}
export function validateEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
export function validatePassword(raw: unknown): string | null {
  return typeof raw === 'string' && raw.length >= 8 && raw.length <= 128 ? raw : null;
}

// --- sessions --------------------------------------------------------------
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
function cookieAttrs(request: Request, maxAge: number): string {
  const proto = request.headers.get('x-forwarded-proto') || '';
  // Secure only when the browser will actually keep the cookie: https
  // (direct or forwarded), or production on a real hostname. A
  // production build served over plain http on an IP/LAN/localhost used
  // to get Secure cookies the browser silently dropped — sign-in
  // "succeeded" and bounced straight back to the login form (r12-states).
  let host = '';
  let urlProto = '';
  try {
    const u = new URL(request.url);
    host = u.hostname;
    urlProto = u.protocol.replace(':', '');
  } catch { /* keep defaults */ }
  const localOrIp =
    host === 'localhost' ||
    host.endsWith('.local') ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    host.includes(':');
  const secure =
    proto === 'https' ||
    urlProto === 'https' ||
    (process.env.NODE_ENV === 'production' && !localOrIp && proto !== 'http');
  return `Path=/; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
export async function createSession(request: Request, userId: string): Promise<string[]> {
  const db = await getDb();
  const token = randomBytes(32).toString('base64url');
  const csrf = randomBytes(32).toString('base64url');
  const now = new Date();
  await db.query(
    `INSERT INTO sessions (id, user_id, csrf_token, created_at, expires_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [sha256(token), userId, csrf, now.toISOString(),
     new Date(now.getTime() + SESSION_TTL_MS).toISOString(), now.toISOString()]);
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return [
    `${SESSION_COOKIE}=${token}; HttpOnly; ${cookieAttrs(request, maxAge)}`,
    `${CSRF_COOKIE}=${csrf}; ${cookieAttrs(request, maxAge)}`,
  ];
}
export function clearSessionCookies(request: Request): string[] {
  return [
    `${SESSION_COOKIE}=; HttpOnly; ${cookieAttrs(request, 0)}`,
    `${CSRF_COOKIE}=; ${cookieAttrs(request, 0)}`,
  ];
}
function parseCookies(request: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0) out[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return out;
}
export async function getSession(request: Request): Promise<SessionContext | null> {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token || token.length > 200) return null;
  const db = await getDb();
  const rows = await db.query(
    `SELECT s.id AS session_id, s.csrf_token, s.expires_at, s.last_seen_at,
            u.id, u.email, u.name, u.auth_provider, u.onboarding_completed, u.created_at
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1`,
    [sha256(token)]);
  if (!rows.length) return null;
  const row = rows[0];
  if (new Date(String(row.expires_at)).getTime() <= Date.now()) {
    await db.query('DELETE FROM sessions WHERE id = $1', [String(row.session_id)]);
    return null;
  }
  if (Date.now() - new Date(String(row.last_seen_at)).getTime() > 60_000) {
    await db.query('UPDATE sessions SET last_seen_at = $1 WHERE id = $2',
      [new Date().toISOString(), String(row.session_id)]).catch(() => undefined);
  }
  return { user: rowToUser(row), sessionId: String(row.session_id), csrfToken: String(row.csrf_token) };
}
export async function destroySession(request: Request): Promise<void> {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token) return;
  const db = await getDb();
  await db.query('DELETE FROM sessions WHERE id = $1', [sha256(token)]);
}

// --- request guards ----------------------------------------------------------
export function clientIp(request: Request): string {
  const fwd = request.headers.get('x-forwarded-for');
  return (fwd ? fwd.split(',')[0].trim() : '') || request.headers.get('x-real-ip') || 'unknown';
}
/** Reject cross-origin mutations when Origin is present (CSRF defence in depth). */
export function originAllowed(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || '';
    return new URL(origin).host === host;
  } catch { return false; }
}
export function csrfValid(request: Request, session: SessionContext): boolean {
  const header = request.headers.get('x-csrf-token') || '';
  const cookie = parseCookies(request)[CSRF_COOKIE] || '';
  const eq = (a: string, b: string) =>
    a.length === b.length && a.length > 0 &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
  return eq(header, session.csrfToken) && eq(cookie, session.csrfToken);
}

export type GuardResult =
  | { ok: true; session: SessionContext }
  | { ok: false; response: NextResponse };

/** Authenticated + (for mutations) CSRF + same-origin. */
export async function requireSession(request: Request, mutation: boolean): Promise<GuardResult> {
  if (mutation && !originAllowed(request)) {
    return { ok: false, response: NextResponse.json(
      { success: false, error: 'cross_origin_rejected' }, { status: 403 }) };
  }
  const session = await getSession(request);
  if (!session) {
    return { ok: false, response: NextResponse.json(
      { success: false, error: 'authentication_required' }, { status: 401 }) };
  }
  if (mutation && !csrfValid(request, session)) {
    return { ok: false, response: NextResponse.json(
      { success: false, error: 'csrf_token_invalid' }, { status: 403 }) };
  }
  return { ok: true, session };
}

/**
 * Session gate for the data proxies (decision/telemetry/simulate/live-data/
 * weather/gis). Every app page that calls them already redirects signed-out
 * visitors to /login, so requiring the session cookie here closes anonymous
 * quota burn without changing the guest experience (landing + login call no
 * proxy). Tiles stay public by decision (see docs/ARCHITECTURE.md).
 * BLINKFARMS_ALLOW_PUBLIC_PROXIES=1 is the operator's explicit opt-out for a
 * public demo; it is off by default and never set by the app itself.
 * POST proxies also get the same-origin check (cookie-authenticated
 * mutations must not be triggerable cross-site); no CSRF token is required
 * because these routes mutate nothing and their responses are unreadable
 * cross-origin — the origin check is defence in depth, declared as such.
 */
export type ProxyGuardResult =
  | { ok: true; session: SessionContext | null }
  | { ok: false; status: number; error: string; message: string };

export async function requireProxySession(
  request: Request, mutation: boolean
): Promise<ProxyGuardResult> {
  if (process.env.BLINKFARMS_ALLOW_PUBLIC_PROXIES === '1') {
    return { ok: true, session: await getSession(request).catch(() => null) };
  }
  if (mutation && !originAllowed(request)) {
    return { ok: false, status: 403, error: 'cross_origin_rejected',
      message: 'Cross-origin requests are not accepted.' };
  }
  const session = await getSession(request);
  if (!session) {
    return { ok: false, status: 401, error: 'authentication_required',
      message: 'Sign in required.' };
  }
  return { ok: true, session };
}

// --- DB-backed rate limiting -------------------------------------------------
export async function rateLimitExceeded(
  kind: string, key: string, limit: number, windowMs: number
): Promise<boolean> {
  const db = await getDb();
  const bucket = sha256(`${kind}:${key}`);
  const since = new Date(Date.now() - windowMs).toISOString();
  const rows = await db.query<{ n: number | string }>(
    'SELECT COUNT(*) AS n FROM auth_attempts WHERE bucket = $1 AND created_at >= $2',
    [bucket, since]);
  return Number(rows[0]?.n || 0) >= limit;
}
export async function recordAttempt(kind: string, key: string): Promise<void> {
  const db = await getDb();
  await db.query('INSERT INTO auth_attempts (id, kind, bucket, created_at) VALUES ($1, $2, $3, $4)',
    [randomUUID(), kind, sha256(`${kind}:${key}`), new Date().toISOString()]);
  // Opportunistic cleanup keeps the table small without a cron.
  if (Math.random() < 0.02) {
    await db.query('DELETE FROM auth_attempts WHERE created_at < $1',
      [new Date(Date.now() - 24 * 3600_000).toISOString()]).catch(() => undefined);
  }
}

export async function readJsonBody(request: Request, maxBytes = 64 * 1024): Promise<Record<string, unknown> | null> {
  const raw = await request.text();
  if (raw.length > maxBytes) return null;
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}
export const nowIso = () => new Date().toISOString();
export const newId = () => randomUUID();
