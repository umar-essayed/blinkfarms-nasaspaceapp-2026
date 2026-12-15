// Clear all server conversations for this account (privacy control).
// Device-local chat copies are cleared by the client separately.
import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import { clearConversations } from '@/lib/server/profileStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(request: Request) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request);
  if (body?.confirm !== 'CLEAR') {
    return NextResponse.json({ success: false, error: 'confirmation_required' }, { status: 400 });
  }
  const deleted = await clearConversations(guard.session.user.id);
  return NextResponse.json({ success: true, deletedConversations: deleted });
}
