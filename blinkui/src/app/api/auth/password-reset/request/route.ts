// Request a password-reset link. The response is identical whether or
// not the email is registered (and even if it is malformed): the only
// varying field is the global mailConfigured flag, which describes the
// server, not the account. Rate limits are recorded for every request
// so existent and non-existent emails cost the same.
import { NextResponse } from 'next/server';
import {
  clientIp, originAllowed, rateLimitExceeded, readJsonBody,
  recordAttempt, validateEmail,
} from '@/lib/server/auth';
import { requestPasswordReset } from '@/lib/server/passwordReset';
import { mailerConfigured } from '@/lib/server/mailer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  if (!originAllowed(request)) {
    return NextResponse.json({ success: false, error: 'cross_origin_rejected' }, { status: 403 });
  }
  const body = await readJsonBody(request);
  const email = validateEmail(body?.email);
  const lang = body?.lang === 'en' ? 'en' : 'ar';
  const ip = clientIp(request);
  // Per-IP ceiling plus a per-email ceiling (mail-bombing one victim
  // from many IPs). Buckets are hashed in auth_attempts; the email
  // bucket is keyed the same way for unknown addresses.
  const emailKey = email ?? String(body?.email ?? '').trim().toLowerCase().slice(0, 254);
  if ((await rateLimitExceeded('password_reset_ip', ip, 20, 3600_000)) ||
      (await rateLimitExceeded('password_reset_email', emailKey, 5, 3600_000))) {
    return NextResponse.json({ success: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '3600' } });
  }
  await recordAttempt('password_reset_ip', ip);
  await recordAttempt('password_reset_email', emailKey);

  if (!email) {
    // Malformed input gets the same account-blind answer as everything
    // else; the form validates format client-side for honest feedback.
    return NextResponse.json({ success: true, mailConfigured: mailerConfigured() });
  }
  const { mailConfigured } = await requestPasswordReset(request, email, lang);
  return NextResponse.json({ success: true, mailConfigured });
}
