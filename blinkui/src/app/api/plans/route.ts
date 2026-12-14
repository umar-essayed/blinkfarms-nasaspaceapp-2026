import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import { createPlan, listPlans } from '@/lib/server/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;
  return NextResponse.json({ success: true, plans: await listPlans(guard.session.user.id) });
}

export async function POST(request: Request) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const body = await readJsonBody(request, 512 * 1024);
  const title = typeof body?.title === 'string' ? body.title.trim().slice(0, 200) : '';
  const strategy = typeof body?.strategy === 'string' ? body.strategy.slice(0, 80) : '';
  if (!title || !strategy || body?.plan === undefined ||
      JSON.stringify(body.plan).length > 512 * 1024) {
    return NextResponse.json({ success: false, error: 'invalid_plan' }, { status: 400 });
  }
  const plan = await createPlan(guard.session.user.id, {
    fieldId: typeof body.fieldId === 'string' ? body.fieldId : null,
    title, strategy, plan: body.plan,
  });
  if (!plan) {
    return NextResponse.json({ success: false, error: 'field_not_found' }, { status: 404 });
  }
  return NextResponse.json({ success: true, plan }, { status: 201 });
}
