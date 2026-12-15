import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import { parseIdempotencyKey } from '@/lib/server/proxyGuards';
import { createConversation, createConversationIdempotent, listConversations } from '@/lib/server/store';
import { cleanManualTitle } from '@/lib/chatTitle';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;
  return NextResponse.json({
    success: true, conversations: await listConversations(guard.session.user.id),
  });
}

export async function POST(request: Request) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const idem = parseIdempotencyKey(request);
  if (!idem.ok) {
    return NextResponse.json({ success: false, error: idem.error }, { status: 400 });
  }
  const body = await readJsonBody(request);
  const input = {
    title: cleanManualTitle(body?.title) ?? '',
    fieldId: typeof body?.fieldId === 'string' ? body.fieldId : null,
  };
  if (!idem.key) {
    const conversation = await createConversation(guard.session.user.id, input);
    if (!conversation) {
      return NextResponse.json({ success: false, error: 'field_not_found' }, { status: 404 });
    }
    return NextResponse.json({ success: true, conversation }, { status: 201 });
  }
  const result = await createConversationIdempotent(guard.session.user.id, input, idem.key);
  if (result.outcome === 'conflict' || result.outcome === 'gone') {
    return NextResponse.json(
      { success: false, error: `idempotency_${result.outcome}` }, { status: 409 });
  }
  if (result.outcome === 'field_not_found') {
    return NextResponse.json({ success: false, error: 'field_not_found' }, { status: 404 });
  }
  const replayed = result.outcome === 'replayed';
  return NextResponse.json(
    { success: true, conversation: result.value, idempotentReplay: replayed },
    { status: replayed ? 200 : 201, headers: { 'Idempotent-Replay': String(replayed) } });
}
