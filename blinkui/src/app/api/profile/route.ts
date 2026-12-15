// Profile: account facts + measured usage + field memory (account fields).
// PATCH updates the display name; DELETE removes the account for real.
import { NextResponse } from 'next/server';
import {
  clearSessionCookies,
  publicUser,
  rateLimitExceeded,
  readJsonBody,
  recordAttempt,
  requireSession,
} from '@/lib/server/auth';
import { listFields } from '@/lib/server/store';
import { getSettings } from '@/lib/server/settingsStore';
import {
  conversationCountsByField,
  deleteAccount,
  getUsage,
  hasPassword,
  updateDisplayName,
  validateDisplayName,
} from '@/lib/server/profileStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;
  const { user } = guard.session;
  const [usage, fields, convCounts, passwordSet, settings] = await Promise.all([
    getUsage(user.id),
    listFields(user.id),
    conversationCountsByField(user.id),
    hasPassword(user.id),
    getSettings(user.id),
  ]);
  return NextResponse.json({
    success: true,
    user: { ...publicUser(user), createdAt: user.createdAt, hasPassword: passwordSet },
    usage,
    settings,
    fields: fields.map((f) => ({ ...f, conversationCount: convCounts[f.id] || 0 })),
  });
}

export async function PATCH(request: Request) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  const name = validateDisplayName(body?.name);
  if (!name) {
    return NextResponse.json({ success: false, error: 'invalid_name' }, { status: 400 });
  }
  const updated = await updateDisplayName(guard.session.user.id, name);
  if (!updated) {
    return NextResponse.json({ success: false, error: 'account_not_found' }, { status: 404 });
  }
  return NextResponse.json({
    success: true,
    user: { ...publicUser({ ...guard.session.user, name }), createdAt: guard.session.user.createdAt },
  });
}

export async function DELETE(request: Request) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  // Explicit typed confirmation on top of auth+CSRF; password accounts
  // additionally prove the password inside deleteAccount.
  if (body?.confirm !== 'DELETE') {
    return NextResponse.json({ success: false, error: 'confirmation_required' }, { status: 400 });
  }
  const key = guard.session.user.id;
  if (await rateLimitExceeded('profile_delete', key, 5, 15 * 60_000)) {
    return NextResponse.json(
      { success: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '900' } }
    );
  }
  const password = typeof body?.password === 'string' ? body.password : null;
  const result = await deleteAccount(guard.session.user.id, password);
  if (!result.ok) {
    await recordAttempt('profile_delete', key);
    return NextResponse.json(
      { success: false, error: result.error },
      { status: result.error === 'not_found' ? 404 : 401 }
    );
  }
  const response = NextResponse.json({ success: true });
  for (const cookie of clearSessionCookies(request)) {
    response.headers.append('Set-Cookie', cookie);
  }
  return response;
}
