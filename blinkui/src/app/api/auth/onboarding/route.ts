import { NextResponse } from 'next/server';
import { getDb } from '@/lib/server/db';
import { nowIso, publicUser, readJsonBody, requireSession } from '@/lib/server/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Mark onboarding complete (and optionally set display name) for the session user. */
export async function POST(request: Request) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 120) : '';
  const db = await getDb();
  if (name) {
    await db.query(
      'UPDATE users SET onboarding_completed = $1, name = $2, updated_at = $3 WHERE id = $4',
      [1, name, nowIso(), guard.session.user.id]);
  } else {
    await db.query(
      'UPDATE users SET onboarding_completed = $1, updated_at = $2 WHERE id = $3',
      [1, nowIso(), guard.session.user.id]);
  }
  return NextResponse.json({
    success: true,
    user: publicUser({ ...guard.session.user, onboardingCompleted: true,
      name: name || guard.session.user.name }),
  });
}
