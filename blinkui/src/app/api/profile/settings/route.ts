// Account settings: language / area unit / read-aloud / goal, stored
// on the account so a new browser/device restores them after sign-in.
// Conflict rule (lib/settings.ts): account wins on sign-in; explicit
// changes write here immediately; signed-out stays device-only.
import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import { getSettings, updateSettings } from '@/lib/server/settingsStore';
import { validateSettingsPatch } from '@/lib/settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;
  const settings = await getSettings(guard.session.user.id);
  return NextResponse.json({ success: true, settings });
}

export async function PATCH(request: Request) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  const validated = validateSettingsPatch(body);
  if (!validated.ok) {
    return NextResponse.json(
      { success: false, error: validated.error },
      { status: 400 }
    );
  }
  const settings = await updateSettings(guard.session.user.id, validated.patch);
  return NextResponse.json({ success: true, settings });
}
