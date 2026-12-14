import { NextResponse } from 'next/server';
import { getDb, isUniqueViolation } from '@/lib/server/db';
import {
  clientIp, createSession, hashPassword, newId, nowIso, originAllowed,
  publicUser, rateLimitExceeded, readJsonBody, recordAttempt,
  validateEmail, validatePassword,
} from '@/lib/server/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  if (!originAllowed(request)) {
    return NextResponse.json({ success: false, error: 'cross_origin_rejected' }, { status: 403 });
  }
  const ip = clientIp(request);
  if (await rateLimitExceeded('register_ip', ip, 10, 3600_000)) {
    return NextResponse.json({ success: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '3600' } });
  }
  const body = await readJsonBody(request);
  const email = validateEmail(body?.email);
  const password = validatePassword(body?.password);
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 120) : '';
  if (!email || !password) {
    return NextResponse.json(
      { success: false, error: 'invalid_email_or_password',
        message: 'A valid email and a password of at least 8 characters are required.' },
      { status: 400 });
  }
  await recordAttempt('register_ip', ip);
  const db = await getDb();
  const id = newId(); const now = nowIso();
  try {
    await db.query(
      `INSERT INTO users (id, email, name, password_hash, auth_provider, onboarding_completed, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, email, name || email.split('@')[0], await hashPassword(password), 'password', 0, now, now]);
  } catch (err) {
    if (isUniqueViolation(err)) {
      return NextResponse.json({ success: false, error: 'email_already_registered' }, { status: 409 });
    }
    throw err;
  }
  const user = { id, email, name: name || email.split('@')[0], authProvider: 'password',
    onboardingCompleted: false, createdAt: now };
  const response = NextResponse.json({ success: true, user: publicUser(user) }, { status: 201 });
  for (const cookie of await createSession(request, id)) response.headers.append('Set-Cookie', cookie);
  return response;
}
