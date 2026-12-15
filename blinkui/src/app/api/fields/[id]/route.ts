import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import { deleteField, getField, parseFieldInput, updateField } from '@/lib/server/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const notFound = () =>
  NextResponse.json({ success: false, error: 'field_not_found' }, { status: 404 });

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;
  const field = await getField(guard.session.user.id, params.id);
  return field ? NextResponse.json({ success: true, field }) : notFound();
}

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const parsed = parseFieldInput(await readJsonBody(request, 128 * 1024), true);
  if (!parsed.ok) {
    return NextResponse.json({ success: false, error: parsed.error }, { status: 400 });
  }
  const field = await updateField(guard.session.user.id, params.id, parsed.value);
  return field ? NextResponse.json({ success: true, field }) : notFound();
}

export async function DELETE(request: Request, { params }: { params: { id: string } }) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  const deleted = await deleteField(guard.session.user.id, params.id);
  return deleted
    ? NextResponse.json({ success: true, ...deleted })
    : notFound();
}
