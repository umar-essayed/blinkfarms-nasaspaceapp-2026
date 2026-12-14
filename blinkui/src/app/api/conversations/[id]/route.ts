import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/server/auth';
import { deleteConversation, getConversation } from '@/lib/server/store';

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

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const deleted = await deleteConversation(guard.session.user.id, params.id);
  return deleted ? NextResponse.json({ success: true }) : notFound();
}
