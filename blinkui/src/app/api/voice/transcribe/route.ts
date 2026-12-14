import { NextResponse } from 'next/server';

// Server-only key. Never expose to the client.
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';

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
      ? { ok: false, status: 503, error: 'Auth is required but not configured on the server' }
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

// Clean common Whisper hallucinations on silence / ambient noise.
function cleanWhisperHallucinations(rawText: string): string {
  if (!rawText) return '';
  const cleaned = rawText
    .replace(/\[\s*(موسيقى|موسيقي|music|ضحك|laughter|تصفيق|applause|صوت|noise)\s*\]/gi, '')
    .replace(/\(\s*(موسيقى|موسيقي|music|ضحك|laughter|تصفيق|applause|صوت|noise)\s*\)/gi, '')
    .trim();
  if (/^(\s*موسيقى\s*|\s*موسيقي\s*|\s*music\s*|\s*توقف\s*|\s*صمت\s*|\.+)$/i.test(cleaned)) {
    return '';
  }
  return cleaned;
}

/**
 * Contract (client must match exactly):
 *   form-data: file=<audio blob>, language=ar|en (optional)
 */
export async function POST(request: Request) {
  try {
    if (rateLimited(clientIp(request))) {
      return NextResponse.json(
        { success: false, error: 'Rate limit exceeded. Please wait a minute and try again.' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }
    const auth = await checkAuth(request);
    if (!auth.ok) {
      return NextResponse.json({ success: false, error: auth.error }, { status: auth.status || 401 });
    }
    if (!GROQ_API_KEY) {
      return NextResponse.json(
        { success: false, error: 'Transcription is not configured on the server.' },
        { status: 503 }
      );
    }

    const contentLength = Number(request.headers.get('content-length') || 0);
    if (contentLength > MAX_AUDIO_BYTES + 64 * 1024) {
      return NextResponse.json({ success: false, error: 'Audio file too large' }, { status: 413 });
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      return NextResponse.json({ success: false, error: 'Expected multipart form-data' }, { status: 400 });
    }
    const file = formData.get('file');
    if (!file || !(file instanceof Blob)) {
      return NextResponse.json(
        { success: false, error: 'Audio file is required in form-data field "file".' },
        { status: 400 }
      );
    }
    if (file.size === 0) {
      return NextResponse.json({ success: false, error: 'Audio file is empty' }, { status: 400 });
    }
    if (file.size > MAX_AUDIO_BYTES) {
      return NextResponse.json(
        { success: false, error: `Audio exceeds ${MAX_AUDIO_BYTES / (1024 * 1024)}MB limit` },
        { status: 413 }
      );
    }
    const mime = (file.type || '').split(';')[0].trim().toLowerCase();
    if (mime && !ALLOWED_AUDIO_TYPES.includes(mime)) {
      return NextResponse.json(
        { success: false, error: `Unsupported audio type: ${mime}` },
        { status: 415 }
      );
    }
    const rawLanguage = formData.get('language');
    const language =
      typeof rawLanguage === 'string' && ALLOWED_LANGUAGES.has(rawLanguage) ? rawLanguage : null;
    const ext = mime === 'audio/mp4' || mime === 'audio/m4a' || mime === 'audio/x-m4a' ? 'm4a'
      : mime === 'audio/ogg' ? 'ogg'
      : mime === 'audio/mpeg' ? 'mp3'
      : mime === 'audio/wav' || mime === 'audio/x-wav' ? 'wav'
      : mime === 'audio/flac' ? 'flac'
      : 'webm';

    const candidateModels = ['whisper-large-v3-turbo', 'whisper-large-v3'];
    let lastError = '';
    for (const model of candidateModels) {
      try {
        const groqFormData = new FormData();
        groqFormData.append('file', file, `recording.${ext}`);
        groqFormData.append('model', model);
        groqFormData.append('response_format', 'json');
        groqFormData.append('temperature', '0.1');
        if (language) groqFormData.append('language', language);

        const groqRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${GROQ_API_KEY}` },
          body: groqFormData,
          signal: AbortSignal.timeout(WHISPER_TIMEOUT_MS),
        });

        if (groqRes.ok) {
          const data = await groqRes.json();
          return NextResponse.json({
            success: true,
            text: cleanWhisperHallucinations(data.text || ''),
            model,
          });
        }
        lastError = `HTTP ${groqRes.status}`;
        console.warn(`Groq Whisper ${model} failed: HTTP ${groqRes.status}`);
      } catch (err: any) {
        lastError = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'network error';
        console.warn(`Whisper ${model} error:`, lastError);
      }
    }

    // All models failed: report failure honestly instead of empty success.
    return NextResponse.json(
      { success: false, error: `Transcription failed (${lastError || 'unknown error'})` },
      { status: 502 }
    );
  } catch (error: any) {
    console.error('Voice transcription error:', error?.message || error);
    return NextResponse.json(
      { success: false, error: 'Internal voice transcription error' },
      { status: 500 }
    );
  }
}
