import { NextResponse } from 'next/server';
import { requireSession } from '@/lib/server/auth';
import { createSlidingWindowLimiter } from '@/lib/server/proxyGuards';
import {
  deleteScoutingPinPhoto,
  getScoutingPinPhoto,
  setScoutingPinPhoto,
} from '@/lib/server/scoutingStore';
import {
  SCOUTING_PHOTO_MAX_BYTES,
  SCOUTING_PHOTO_MIME,
  sniffPhotoType,
} from '@/lib/scoutingPins';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// One photo per pin, stored in the DB as base64 (see migration 6): no
// filesystem path exists, so there is nothing to traverse, and the same
// code serves SQLite locally and Neon in production. The declared type
// is never trusted — magic bytes decide, exactly like voice upload.
const uploadRateLimited = createSlidingWindowLimiter(20, 60_000);
const ALLOWED_DECLARED_TYPES = new Set(Object.values(SCOUTING_PHOTO_MIME));

const pinNotFound = () =>
  NextResponse.json({ success: false, error: 'pin_not_found' }, { status: 404 });

type Params = { params: { id: string; pinId: string } };
const idsSane = (p: Params['params']) => p.id.length <= 128 && p.pinId.length <= 128;

export async function POST(request: Request, { params }: Params) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  if (!idsSane(params)) return pinNotFound();
  if (uploadRateLimited(request)) {
    return NextResponse.json(
      { success: false, error: 'rate_limited' },
      { status: 429, headers: { 'Retry-After': '60' } });
  }
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > SCOUTING_PHOTO_MAX_BYTES + 64 * 1024) {
    return NextResponse.json(
      { success: false, error: 'photo_too_large' }, { status: 413 });
  }
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json(
      { success: false, error: 'expected_multipart' }, { status: 400 });
  }
  const file = formData.get('file');
  if (!file || !(file instanceof Blob)) {
    return NextResponse.json(
      { success: false, error: 'photo_required' }, { status: 400 });
  }
  if (file.size === 0) {
    return NextResponse.json(
      { success: false, error: 'photo_empty' }, { status: 400 });
  }
  if (file.size > SCOUTING_PHOTO_MAX_BYTES) {
    return NextResponse.json(
      { success: false, error: 'photo_too_large' }, { status: 413 });
  }
  const declared = (file.type || '').split(';')[0].trim().toLowerCase();
  if (declared && !ALLOWED_DECLARED_TYPES.has(declared)) {
    return NextResponse.json(
      { success: false, error: 'unsupported_photo_type' }, { status: 415 });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sniffed = sniffPhotoType(bytes.subarray(0, 16));
  if (!sniffed) {
    return NextResponse.json(
      { success: false, error: 'unsupported_photo_type' }, { status: 415 });
  }
  const pin = await setScoutingPinPhoto(
    guard.session.user.id, params.id, params.pinId, {
      mime: SCOUTING_PHOTO_MIME[sniffed],
      byteSize: bytes.length,
      dataB64: Buffer.from(bytes).toString('base64'),
    });
  return pin
    ? NextResponse.json({ success: true, pin })
    : pinNotFound();
}

export async function GET(request: Request, { params }: Params) {
  const guard = await requireSession(request, false);
  if (!guard.ok) return guard.response;
  if (!idsSane(params)) return pinNotFound();
  const photo = await getScoutingPinPhoto(
    guard.session.user.id, params.id, params.pinId);
  if (!photo) return pinNotFound();
  const bytes = Buffer.from(photo.dataB64, 'base64');
  return new NextResponse(new Uint8Array(bytes), {
    status: 200,
    headers: {
      'Content-Type': photo.mime,
      'Content-Length': String(bytes.length),
      // Sniffed type + nosniff: the bytes can never be reinterpreted as
      // HTML/script by a browser, whatever was uploaded.
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
      // Private: the farmer's own photo, cacheable only by their browser.
      // The UI versions the URL with ?v=<photoUpdatedAt> on replace.
      'Cache-Control': 'private, max-age=86400',
    },
  });
}

export async function DELETE(request: Request, { params }: Params) {
  const guard = await requireSession(request, true);
  if (!guard.ok) return guard.response;
  if (!idsSane(params)) return pinNotFound();
  const outcome = await deleteScoutingPinPhoto(
    guard.session.user.id, params.id, params.pinId);
  if (outcome === 'not_found') return pinNotFound();
  return NextResponse.json({ success: true, deleted: outcome === 'deleted' });
}
