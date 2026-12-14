import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/server/auth';
import { deletePlan } from '@/lib/server/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const deleted = await deletePlan(guard.session.user.id, params.id);
  return deleted
    ? NextResponse.json({ success: true })
    : NextResponse.json({ success: false, error: 'plan_not_found' }, { status: 404 });
}
