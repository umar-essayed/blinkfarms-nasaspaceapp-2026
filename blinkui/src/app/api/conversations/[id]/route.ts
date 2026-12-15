import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import { deleteConversation, getConversation, renameConversation } from '@/lib/server/store';
import { cleanManualTitle } from '@/lib/chatTitle';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const notFound = () =>
  NextResponse.json({ success: false, error: 'conversation_not_found' }, { status: 404 });

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;
  const conversation = await getConversation(guard.session.user.id, params.id);
  return conversation
    ? NextResponse.json({ success: true, conversation })
    : notFound();
}

/** Rename (manual title, or the client's derived name mirrored back). */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  const title = cleanManualTitle(body?.title);
  if (!title) {
    return NextResponse.json({ success: false, error: 'invalid_title' }, { status: 400 });
  }
  const renamed = await renameConversation(guard.session.user.id, params.id, title);
  return renamed ? NextResponse.json({ success: true, title }) : notFound();
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const deleted = await deleteConversation(guard.session.user.id, params.id);
  return deleted ? NextResponse.json({ success: true }) : notFound();
}
