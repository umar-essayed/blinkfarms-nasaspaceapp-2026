import { NextResponse } from 'next/server';
import {
  clientIp, createSession, originAllowed, publicUser, rateLimitExceeded,
  readJsonBody, recordAttempt, rowToUser, validateEmail, verifyPassword,
} from '@/lib/server/auth';
import { findUserByEmail, listFields } from '@/lib/server/store';
import { warmFieldDecision } from '@/lib/server/decisionWarm';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  if (!originAllowed(request)) {
    return NextResponse.json({ success: false, error: 'cross_origin_rejected' }, { status: 403 });
  }
  const body = await readJsonBody(request);
  const email = validateEmail(body?.email);
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!email || !password || password.length > 128) {
    return NextResponse.json({ success: false, error: 'invalid_credentials' }, { status: 401 });
  }
  const ip = clientIp(request);
  const accountKey = `${ip}:${email}`;
  if ((await rateLimitExceeded('login_account', accountKey, 10, 15 * 60_000)) ||
      (await rateLimitExceeded('login_ip', ip, 30, 15 * 60_000))) {
    return NextResponse.json({ success: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '900' } });
  }
  const row = await findUserByEmail(email);
  const ok = await verifyPassword(password, row ? (row.password_hash as string | null) : null);
  if (!row || !ok) {
    await recordAttempt('login_account', accountKey);
    await recordAttempt('login_ip', ip);
    return NextResponse.json({ success: false, error: 'invalid_credentials' }, { status: 401 });
  }
  const user = rowToUser(row);
  // r13 warm-up: start the cold decision fetch for the user's most
  // recent field now, while they navigate, so the first dashboard open
  // reads the declared-age cache instead of waiting on sources.
  // Fire-and-forget; login never waits on it and failure is invisible.
  void listFields(user.id)
    .then((fields) => warmFieldDecision(fields[0]))
    .catch(() => undefined);
  const response = NextResponse.json({ success: true, user: publicUser(user) });
  for (const cookie of await createSession(request, user.id)) {
    response.headers.append('Set-Cookie', cookie);
  }
  return response;
}
