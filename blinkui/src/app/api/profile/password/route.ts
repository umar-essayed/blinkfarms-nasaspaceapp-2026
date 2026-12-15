// Change password: current password verified, other sessions revoked.
// Accounts without a local password (Google/Supabase-only) get an honest
// 409 — there is nothing here to change.
import { NextResponse } from 'next/server';
import {
  rateLimitExceeded,
  readJsonBody,
  recordAttempt,
  requireSession,
  validatePassword,
} from '@/lib/server/auth';
import { changePassword } from '@/lib/server/profileStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  const current = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
  const next = validatePassword(body?.newPassword);
  if (!current || current.length > 128 || !next) {
    return NextResponse.json(
      { success: false, error: 'invalid_password' },
      { status: 400 }
    );
  }
  const key = guard.session.user.id;
  if (await rateLimitExceeded('profile_password', key, 5, 15 * 60_000)) {
    return NextResponse.json(
      { success: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '900' } }
    );
  }
  const result = await changePassword(
    guard.session.user.id,
    guard.session.sessionId,
    current,
    next
  );
  if (!result.ok) {
    if (result.error === 'current_password_wrong') {
      await recordAttempt('profile_password', key);
    }
    const status =
      result.error === 'no_password' ? 409 : result.error === 'same_password' ? 400 : 401;
    return NextResponse.json({ success: false, error: result.error }, { status });
  }
  return NextResponse.json({ success: true, revokedSessions: result.revokedSessions });
}
