import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import {
  deleteScoutingPin,
  getScoutingPin,
  updateScoutingPin,
} from '@/lib/server/scoutingStore';
import { parseScoutingPinInput } from '@/lib/scoutingPins';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Another account's pin (or field) is indistinguishable from a missing
// one: same 404, same body, nothing leaked.
const pinNotFound = () =>
  NextResponse.json({ success: false, error: 'pin_not_found' }, { status: 404 });

type Params = { params: { id: string; pinId: string } };
const idsSane = (p: Params['params']) => p.id.length <= 128 && p.pinId.length <= 128;

export async function GET(request: Request, { params }: Params) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;
  if (!idsSane(params)) return pinNotFound();
  const pin = await getScoutingPin(guard.session.user.id, params.id, params.pinId);
  return pin ? NextResponse.json({ success: true, pin }) : pinNotFound();
}

export async function PATCH(request: Request, { params }: Params) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  if (!idsSane(params)) return pinNotFound();
  const parsed = parseScoutingPinInput(await readJsonBody(request, 16 * 1024), true);
  if (!parsed.ok) {
    return NextResponse.json({ success: false, error: parsed.error }, { status: 400 });
  }
  const result = await updateScoutingPin(
    guard.session.user.id, params.id, params.pinId, parsed.value);
  switch (result.outcome) {
    case 'updated':
      return NextResponse.json({ success: true, pin: result.pin });
    case 'not_found':
      return pinNotFound();
    case 'too_far':
      return NextResponse.json(
        {
          success: false,
          error: 'pin_too_far_from_field',
          distanceToFieldM: result.distanceToFieldM,
        },
        { status: 400 });
  }
}

export async function DELETE(request: Request, { params }: Params) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  if (!idsSane(params)) return pinNotFound();
  const deleted = await deleteScoutingPin(
    guard.session.user.id, params.id, params.pinId);
  return deleted ? NextResponse.json({ success: true }) : pinNotFound();
}
