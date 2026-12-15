// ==============================================================================
// BlinkFarms — Voice transcription (Groq Whisper), same honesty logic as chat.
//
// - GROQ_API_KEY present -> Groq Whisper (turbo, then large-v3), hallucination
//   cleanup, mode "groq_whisper" with the model that actually answered.
// - No key -> explicit 503 `transcription_not_available`, text: null. There is
//   no deterministic speech-to-text in this app, so no transcript is invented;
//   the user is told to type instead (the deterministic chat still answers).
// - All models fail -> 502 `transcription_failed`, never empty success.
//
// Pure module: fetch is injected so tests run offline.
// ==============================================================================

export const WHISPER_CANDIDATE_MODELS = ['whisper-large-v3-turbo', 'whisper-large-v3'];

// Clean common Whisper hallucinations on silence / ambient noise.
export function cleanWhisperHallucinations(rawText: string): string {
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

export interface TranscribeDeps {
  groqApiKey: string;
  fetchFn: (url: string, init: any) => Promise<any>;
  timeoutMs?: number;
}

export async function transcribeAudio(
  deps: TranscribeDeps,
  input: { file: Blob; ext: string; language: string | null }
): Promise<{ status: number; body: Record<string, any> }> {
  const ar = input.language !== 'en';
  if (!deps.groqApiKey) {
    return {
      status: 503,
      body: {
        success: false,
        code: 'transcription_not_available',
        mode: 'unavailable',
        reason: 'groq_not_configured',
        text: null,
        error: ar
          ? 'التفريغ الصوتي غير متاح حاليًا: خدمة Whisper غير مهيأة على الخادم، ولن يتم اختراع نص من التسجيل. اكتب سؤالك نصيًا وسيرد عليك المساعد.'
          : 'Voice transcription is currently unavailable: Whisper is not configured on the server, and no transcript will be invented from the recording. Type your question instead and the assistant will reply.',
      },
    };
  }

  let lastError = '';
  for (const model of WHISPER_CANDIDATE_MODELS) {
    try {
      const formData = new FormData();
      formData.append('file', input.file, `recording.${input.ext}`);
      formData.append('model', model);
      formData.append('response_format', 'json');
      formData.append('temperature', '0.1');
      if (input.language) formData.append('language', input.language);

      const res = await deps.fetchFn('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${deps.groqApiKey}` },
        body: formData,
        signal: AbortSignal.timeout(deps.timeoutMs ?? 30_000),
      });

      if (res.ok) {
        const data = await res.json();
        return {
          status: 200,
          body: {
            success: true,
            mode: 'groq_whisper',
            text: cleanWhisperHallucinations(data.text || ''),
            model,
          },
        };
      }
      lastError = `HTTP ${res.status}`;
      // An auth/bad-request rejection will fail identically on the second
      // model; do not burn a second slow call on it.
      if (res.status === 400 || res.status === 401 || res.status === 403) break;
    } catch (err: any) {
      lastError = err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'network error';
    }
  }

  return {
    status: 502,
    body: {
      success: false,
      code: 'transcription_failed',
      mode: 'groq_whisper',
      text: null,
      error: ar
        ? `فشل تفريغ الصوت (${lastError || 'خطأ غير معروف'}). لم يتم توليد نص بديل؛ حاول مرة أخرى أو اكتب سؤالك.`
        : `Transcription failed (${lastError || 'unknown error'}). No substitute transcript was generated; try again or type your question.`,
    },
  };
}
