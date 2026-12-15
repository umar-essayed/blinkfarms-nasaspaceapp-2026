import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import { createField, listFields, parseFieldInput, type FieldInput } from '@/lib/server/store';
import { fetchLiveDecisionFromPython } from '@/lib/pythonBridgeClient';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;
  return NextResponse.json({ success: true, fields: await listFields(guard.session.user.id) });
}

export async function POST(request: Request) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const parsed = parseFieldInput(await readJsonBody(request, 128 * 1024), false);
  if (!parsed.ok) {
    return NextResponse.json({ success: false, error: parsed.error }, { status: 400 });
  }
  try {
    const field = await createField(guard.session.user.id, parsed.value as FieldInput);
    // Prefetch (r11): warm the declared-TTL decision cache for the new field
    // in the background so the first dashboard open does not pay the cold
    // upstream cost. Fire-and-forget; the cached copy carries its age/TTL
    // when served, and a warm failure changes nothing the user sees.
    if (field && Number.isFinite(field.latitude) && Number.isFinite(field.longitude)) {
      void fetchLiveDecisionFromPython({
        lat: field.latitude,
        lon: field.longitude,
        areaFeddan: field.areaFeddan ?? undefined,
      }).catch(() => undefined);
    }
  
    return NextResponse.json({ success: true, field }, { status: 201 });
  } catch (err) {
    if (err instanceof Error && err.message === 'field_id_conflict') {
      return NextResponse.json(
        { success: false, error: 'field_id_conflict' }, { status: 409 });
    }
    throw err;
  }
}
