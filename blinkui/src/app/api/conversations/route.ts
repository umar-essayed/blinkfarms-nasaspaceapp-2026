import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import { createConversation, listConversations } from '@/lib/server/store';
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
  const body = await readJsonBody(request);
  const conversation = await createConversation(guard.session.user.id, {
    title: cleanManualTitle(body?.title) ?? '',
    fieldId: typeof body?.fieldId === 'string' ? body.fieldId : null,
  });
  if (!conversation) {
    return NextResponse.json({ success: false, error: 'field_not_found' }, { status: 404 });
  }
  return NextResponse.json({ success: true, conversation }, { status: 201 });
}
