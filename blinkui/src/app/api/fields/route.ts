import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import { parseIdempotencyKey } from '@/lib/server/proxyGuards';
import {
  createField, createFieldIdempotent, listFields, parseFieldInput, type FieldInput,
} from '@/lib/server/store';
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
  const idem = parseIdempotencyKey(request);
  if (!idem.ok) {
    return NextResponse.json({ success: false, error: idem.error }, { status: 400 });
  }
  const parsed = parseFieldInput(await readJsonBody(request, 128 * 1024), false);
  if (!parsed.ok) {
    return NextResponse.json({ success: false, error: parsed.error }, { status: 400 });
  }
  const input = parsed.value as FieldInput;
  // Prefetch (r11): warm the declared-TTL decision cache for a newly
  // created field in the background so the first dashboard open does not
  // pay the cold upstream cost. Fire-and-forget; the cached copy carries
  // its age/TTL when served, and a warm failure changes nothing seen.
  const prefetch = (field: { latitude: number; longitude: number; areaFeddan?: number | null }) => {
    if (Number.isFinite(field.latitude) && Number.isFinite(field.longitude)) {
      void fetchLiveDecisionFromPython({
        lat: field.latitude,
        lon: field.longitude,
        areaFeddan: field.areaFeddan ?? undefined,
      }).catch(() => undefined);
    }
  };
  try {
    if (!idem.key) {
      const field = await createField(guard.session.user.id, input);
      prefetch(field);
      return NextResponse.json({ success: true, field }, { status: 201 });
    }
    const result = await createFieldIdempotent(guard.session.user.id, input, idem.key);
    if (result.outcome === 'conflict' || result.outcome === 'gone') {
      return NextResponse.json(
        { success: false, error: `idempotency_${result.outcome}` }, { status: 409 });
    }
    if (result.outcome === 'field_not_found') {
      return NextResponse.json({ success: false, error: 'field_not_found' }, { status: 404 });
    }
    const replayed = result.outcome === 'replayed';
    if (!replayed) prefetch(result.value);
    return NextResponse.json(
      { success: true, field: result.value, idempotentReplay: replayed },
      { status: replayed ? 200 : 201, headers: { 'Idempotent-Replay': String(replayed) } });
  } catch (err) {
    // Client field id owned by another account (fields slice): 409, and
    // nothing about the other account's record leaks.
    if (err instanceof Error && err.message === 'field_id_conflict') {
      return NextResponse.json(
        { success: false, error: 'field_id_conflict' }, { status: 409 });
    }
    throw err;
  }
}
