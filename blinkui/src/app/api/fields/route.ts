import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import { parseIdempotencyKey } from '@/lib/server/proxyGuards';
import {
  createField, createFieldIdempotent, listFields, parseFieldInput, type FieldInput,
} from '@/lib/server/store';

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
  if (!idem.key) {
    const field = await createField(guard.session.user.id, input);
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
  return NextResponse.json(
    { success: true, field: result.value, idempotentReplay: replayed },
    { status: replayed ? 200 : 201, headers: { 'Idempotent-Replay': String(replayed) } });
}
