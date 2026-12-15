// Confirm a password reset: consume the single-use token, set the new
// password (project policy: 8–128 chars, same validatePassword as
// register/profile), revoke every session. Expired, used, unknown and
// tampered tokens all get one identical error.
import { NextResponse } from 'next/server';
import {
  clientIp, originAllowed, rateLimitExceeded, readJsonBody,
  recordAttempt, validatePassword,
} from '@/lib/server/auth';
import { confirmPasswordReset } from '@/lib/server/passwordReset';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  if (!originAllowed(request)) {
    return NextResponse.json({ success: false, error: 'cross_origin_rejected' }, { status: 403 });
  }
  const body = await readJsonBody(request);
  const token = typeof body?.token === 'string' ? body.token.trim() : '';
  // Policy first: a weak password must not burn a live token.
  const newPassword = validatePassword(body?.newPassword);
  if (!newPassword) {
    return NextResponse.json({ success: false, error: 'invalid_password' }, { status: 400 });
  }
  if (!token || token.length > 200) {
    return NextResponse.json(
      { success: false, error: 'invalid_or_expired_token' }, { status: 400 });
  }
  const ip = clientIp(request);
  if (await rateLimitExceeded('password_reset_confirm_ip', ip, 20, 15 * 60_000)) {
    return NextResponse.json({ success: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '900' } });
  }
  const result = await confirmPasswordReset(token, newPassword);
  if (!result.ok) {
    await recordAttempt('password_reset_confirm_ip', ip);
    return NextResponse.json({ success: false, error: result.error }, { status: 400 });
  }
  return NextResponse.json({ success: true });
}
