import { NextResponse } from 'next/server';
import { readJsonBody, requireSession } from '@/lib/server/auth';
import {
  createSlidingWindowLimiter,
  parseIdempotencyKey,
} from '@/lib/server/proxyGuards';
import {
  createScoutingPin,
  createScoutingPinIdempotent,
  listScoutingPins,
} from '@/lib/server/scoutingStore';
import { parseScoutingPinInput, type ScoutingPinInput } from '@/lib/scoutingPins';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Abuse brake, same in-process honesty as the other limiters
// (docs/ARCHITECTURE.md): a farmer adding real observations never
// approaches 30 pins a minute; a script does.
const createRateLimited = createSlidingWindowLimiter(30, 60_000);

const fieldNotFound = () =>
  NextResponse.json({ success: false, error: 'field_not_found' }, { status: 404 });

export async function GET(request: Request, { params }: { params: { id: string } }) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;
  if (params.id.length > 128) return fieldNotFound();
  const pins = await listScoutingPins(guard.session.user.id, params.id);
  return pins
    ? NextResponse.json({ success: true, pins })
    : fieldNotFound();
}

export async function POST(request: Request, { params }: { params: { id: string } }) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  if (params.id.length > 128) return fieldNotFound();
  if (createRateLimited(request)) {
    return NextResponse.json(
      { success: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '60' } });
  }
  const idem = parseIdempotencyKey(request);
  if (!idem.ok) {
    return NextResponse.json({ success: false, error: idem.error }, { status: 400 });
  }
  const parsed = parseScoutingPinInput(await readJsonBody(request, 16 * 1024), false);
  if (!parsed.ok) {
    return NextResponse.json({ success: false, error: parsed.error }, { status: 400 });
  }
  const input = parsed.value as ScoutingPinInput;
  const ownerId = guard.session.user.id;
  const result = idem.key
    ? await createScoutingPinIdempotent(ownerId, params.id, input, idem.key)
    : await createScoutingPin(ownerId, params.id, input);

  switch (result.outcome) {
    case 'created':
      return NextResponse.json(
        { success: true, pin: result.pin, idempotentReplay: false },
        { status: 201, headers: { 'Idempotent-Replay': 'false' } });
    case 'replayed':
      return NextResponse.json(
        { success: true, pin: result.pin, idempotentReplay: true },
        { status: 200, headers: { 'Idempotent-Replay': 'true' } });
    case 'field_not_found':
      return fieldNotFound();
    case 'too_far':
      return NextResponse.json(
        {
          success: false,
          error: 'pin_too_far_from_field',
          distanceToFieldM: result.distanceToFieldM,
        },
        { status: 400 });
    case 'limit_reached':
      return NextResponse.json(
        { success: false, error: 'pin_limit_reached' }, { status: 400 });
    case 'conflict':
    case 'gone':
      return NextResponse.json(
        { success: false, error: `idempotency_${result.outcome}` }, { status: 409 });
  }
}
