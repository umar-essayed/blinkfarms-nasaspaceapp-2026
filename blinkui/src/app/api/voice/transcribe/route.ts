import { NextResponse } from 'next/server';
import { transcribeAudio } from '@/lib/ai/voiceTranscription';
import { sniffAudioType } from '@/lib/voice';

// Server-only key. Never expose to the client. Read per request so setting
// GROQ_API_KEY in the server environment enables Groq/Whisper without a
// code change (a process restart may still be required by the host).
const groqApiKey = () => process.env.GROQ_API_KEY || '';

// ~8MB ≈ a couple of minutes of opus; the client caps recording at 60s.
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const WHISPER_TIMEOUT_MS = 30_000;
const ALLOWED_LANGUAGES = new Set(['ar', 'en']);
const ALLOWED_AUDIO_TYPES = [
  'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav',
  'audio/x-wav', 'audio/flac', 'audio/m4a', 'audio/x-m4a',
];

// Best-effort per-IP rate limit (in-memory; also enforce at the edge in prod).
const RATE_LIMIT = 10;
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map<string, number[]>();

function clientIp(request: Request): string {
  const fwd = request.headers.get('x-forwarded-for');
  return (fwd ? fwd.split(',')[0].trim() : '') || request.headers.get('x-real-ip') || 'unknown';
}

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (rateBuckets.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= RATE_LIMIT) {
    rateBuckets.set(ip, hits);
    return true;
  }
  hits.push(now);
  rateBuckets.set(ip, hits);
  if (rateBuckets.size > 5000) rateBuckets.clear();
  return false;
}

/** Same auth contract as /api/chat (see that route for details). */
async function checkAuth(request: Request): Promise<{ ok: boolean; status?: number; error?: string }> {
  const requireAuth = process.env.BLINKFARMS_REQUIRE_AUTH === '1';
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const supabaseAnon = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';

  if (!token) {
    return requireAuth
      ? { ok: false, status: 401, error: 'Authentication required' }
      : { ok: true };
  }
  if (!supabaseUrl || !supabaseAnon) {
    return requireAuth
      ? { ok: false, status: 503, error: 'Auth unavailable' }
      : { ok: true };
  }
  try {
    const res = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { apikey: supabaseAnon, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    return res.ok ? { ok: true } : { ok: false, status: 401, error: 'Invalid session token' };
  } catch {
    return requireAuth
      ? { ok: false, status: 503, error: 'Could not verify session token' }
      : { ok: true };
  }
}

/**
 * Contract (client must match exactly):
 *   form-data: file=<audio blob>, language=ar|en (optional)
 */
export async function POST(request: Request) {
  try {
    if (rateLimited(clientIp(request))) {
      return NextResponse.json(
        { success: false, code: 'rate_limited', error: 'Too many requests — retry in a minute.' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }
    const auth = await checkAuth(request);
    if (!auth.ok) {
      return NextResponse.json({ success: false, code: auth.status === 503 ? 'auth_unavailable' : 'unauthorized', error: auth.error }, { status: auth.status || 401 });
    }
    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > MAX_AUDIO_BYTES + 64 * 1024) {
      return NextResponse.json({ success: false, code: 'audio_too_large', error: 'Audio file too large' }, { status: 413 });
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json({ success: false, code: 'bad_request', error: 'Expected multipart form-data' }, { status: 400 });
    }
    const file = formData.get('file');
    if (!file || !(file instanceof Blob)) {
      return NextResponse.json(
        { success: false, code: 'bad_request', error: 'Audio file required.' },
        { status: 400 }
      );
    }
    if (file.size === 0) {
      return NextResponse.json({ success: false, code: 'empty_audio', error: 'Audio file is empty' }, { status: 400 });
    }
    if (file.size > MAX_AUDIO_BYTES) {
      return NextResponse.json(
        { success: false, code: 'audio_too_large', error: `Audio exceeds ${MAX_AUDIO_BYTES / (1024 * 1024)}MB limit` },
        { status: 413 }
      );
    }
    const mime = (file.type || '').split(';')[0].trim().toLowerCase();
    if (mime && !ALLOWED_AUDIO_TYPES.includes(mime)) {
      return NextResponse.json(
        { success: false, code: 'unsupported_audio_type', error: `Unsupported audio type: ${mime}` },
        { status: 415 }
      );
    }
    // Do not trust the declared type: sniff the container magic bytes and
    // reject anything that is not really one of the allowed audio formats.
    // The raw audio is never stored; it is forwarded to Whisper in-memory.
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const sniffed = sniffAudioType(head);
    if (!sniffed) {
      return NextResponse.json(
        { success: false, code: 'unsupported_audio_type', error: 'Unrecognised audio format' },
        { status: 415 }
      );
    }
    const rawLanguage = formData.get('language');
    const language =
      typeof rawLanguage === 'string' && ALLOWED_LANGUAGES.has(rawLanguage) ? rawLanguage : null;
    const ext = sniffed === 'mp4' ? 'm4a' : sniffed;

    // Whisper when GROQ_API_KEY is set; explicit transcription_not_available
    // (no invented transcript) otherwise. See voiceTranscription.ts.
    const { status, body } = await transcribeAudio(
      { groqApiKey: groqApiKey(), fetchFn: fetch, timeoutMs: WHISPER_TIMEOUT_MS },
      { file, ext, language }
    );
    return NextResponse.json(body, { status });
  } catch (error: any) {
    console.error('Voice transcription error:', error?.message || error);
    return NextResponse.json(
      { success: false, code: 'internal_error', error: 'Internal voice transcription error' },
      { status: 500 }
    );
  }
}
