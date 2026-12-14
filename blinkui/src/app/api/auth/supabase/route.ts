import { NextResponse } from 'next/server';
import {
  clientIp, createSession, originAllowed, publicUser, rateLimitExceeded,
  readJsonBody, recordAttempt, validateEmail,
} from '@/lib/server/auth';
import { upsertExternalUser } from '@/lib/server/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Optional Supabase path: the browser signs in with Supabase (only when it is
 * configured), then exchanges its access token here. The token is verified
 * against Supabase Auth server-side and a first-party DB session is issued,
 * so fields/plans/chat ownership works identically. Supabase is never
 * required — email/password above is the default path.
 */
export async function POST(request: Request) {
  if (!originAllowed(request)) {
    return NextResponse.json({ success: false, error: 'cross_origin_rejected' }, { status: 403 });
  }
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const supabaseAnon = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
  if (!supabaseUrl || !supabaseAnon) {
    return NextResponse.json({ success: false, error: 'supabase_not_configured' }, { status: 503 });
  }
  const ip = clientIp(request);
  if (await rateLimitExceeded('supabase_exchange_ip', ip, 20, 15 * 60_000)) {
    return NextResponse.json({ success: false, error: 'rate_limited' }, { status: 429 });
  }
  const body = await readJsonBody(request);
  const accessToken = typeof body?.accessToken === 'string' ? body.accessToken : '';
  if (!accessToken || accessToken.length > 8192) {
    return NextResponse.json({ success: false, error: 'missing_access_token' }, { status: 400 });
  }
  await recordAttempt('supabase_exchange_ip', ip);
  let claims: { id?: string; email?: string; user_metadata?: { name?: string } };
  try {
    const res = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { apikey: supabaseAnon, Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    claims = await res.json();
  } catch {
    return NextResponse.json({ success: false, error: 'invalid_supabase_token' }, { status: 401 });
  }
  const email = validateEmail(claims.email);
  if (!claims.id || !email) {
    return NextResponse.json({ success: false, error: 'invalid_supabase_token' }, { status: 401 });
  }
  const user = await upsertExternalUser({
    email, name: claims.user_metadata?.name || email.split('@')[0],
    provider: 'supabase', sub: claims.id,
  });
  const response = NextResponse.json({ success: true, user: publicUser(user) });
  for (const cookie of await createSession(request, user.id)) {
    response.headers.append('Set-Cookie', cookie);
  }
  return response;
}
