// ==============================================================================
// BlinkFarms — Voice input/output primitives (pure, unit-tested offline).
//
// Two speech-to-text paths, in order:
//   1. Web Speech API (SpeechRecognition / webkitSpeechRecognition): free, no
//      key, but effectively Chrome/Edge only, needs internet (audio is sent to
//      the browser vendor's service), and Arabic quality varies by device.
//   2. MediaRecorder upload -> /api/voice/transcribe (Groq Whisper). Without a
//      server key that endpoint answers an honest 503 and NO transcript is
//      invented; the UI says transcription is unavailable and to type instead.
//
// TTS is speechSynthesis only (free, no key, voice quality is the device's —
// never claimed to be a natural/human voice).
// ==============================================================================

export type VoiceLang = 'ar' | 'en';

/** Hard cap for one push-to-talk recording (matches the server size limit). */
export const MAX_RECORD_MS = 60_000;
/** Client-side deadline for the transcribe upload (server Whisper cap is 30s). */
export const TRANSCRIBE_TIMEOUT_MS = 35_000;
/** If SpeechRecognition never starts (service unreachable, no error event
 *  — observed in headless Chromium), fall back to recorder upload. */
export const SPEECH_START_TIMEOUT_MS = 8_000;
/** Deadline for the chat reply inside the voice overlay. */
export const VOICE_CHAT_TIMEOUT_MS = 60_000;

/**
 * localStorage key for the "speak assistant replies automatically" setting.
 * Value: '1' = on, '0' = off, absent = off. The profile page displays/edits
 * this same key; the chat page reads it before speaking a new reply.
 * (The push-to-talk overlay always speaks its reply — opening it is the
 * explicit opt-in — and always offers a stop button.)
 */
export const TTS_AUTOPLAY_KEY = 'blinkfarms_voice_tts_autoplay';

export function readTtsAutoplay(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  try {
    return storage?.getItem(TTS_AUTOPLAY_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeTtsAutoplay(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  on: boolean,
): void {
  try {
    storage?.setItem(TTS_AUTOPLAY_KEY, on ? '1' : '0');
  } catch {
    /* private mode etc.: setting simply does not persist */
  }
}

// ---------------------------------------------------------------------------
// Error taxonomy: every failure the user can hit gets its own honest message
// in both languages, with the concrete next step (never a false promise).
// ---------------------------------------------------------------------------

export type MicErrorKind =
  | 'insecure'
  | 'unsupported'
  | 'denied'
  | 'no-device'
  | 'busy'
  | 'aborted'
  | 'unknown';

export type SpeechErrorKind =
  | MicErrorKind
  | 'no-speech'
  | 'network'
  | 'language-unsupported'
  | 'service-not-allowed';

export interface MicEnv {
  secureContext: boolean;
  hasMediaDevices: boolean;
  hasRecorder: boolean;
}

/** Classify a getUserMedia / MediaRecorder failure. Env wins over the error:
 *  on a non-HTTPS page mediaDevices is simply absent and the DOMException
 *  (if any) would mislead the user into checking permissions. */
export function classifyMicError(err: unknown, env: MicEnv): MicErrorKind {
  if (!env.secureContext) return 'insecure';
  if (!env.hasMediaDevices || !env.hasRecorder) return 'unsupported';
  const name = (err as { name?: string } | null)?.name || '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'denied';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return 'no-device';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'busy';
    case 'AbortError':
      return 'aborted';
    case 'NotSupportedError':
      return 'unsupported';
    default:
      return 'unknown';
  }
}

/** Classify a SpeechRecognition `error` event code. */
export function classifySpeechRecognitionError(code: string): SpeechErrorKind {
  switch (code) {
    case 'not-allowed':
      return 'denied';
    case 'audio-capture':
      return 'no-device';
    case 'no-speech':
      return 'no-speech';
    case 'network':
      return 'network';
    case 'language-not-supported':
      return 'language-unsupported';
    case 'service-not-allowed':
      return 'service-not-allowed';
    case 'aborted':
      return 'aborted';
    default:
      return 'unknown';
  }
}

/** Failures where the microphone itself is fine and the recorder+upload path
 *  is worth trying once. Denied / no-device / no-speech would fail the same
 *  way on the fallback, so they are reported directly instead. */
export function shouldFallbackToRecorder(kind: SpeechErrorKind): boolean {
  return kind === 'network' || kind === 'language-unsupported' || kind === 'service-not-allowed';
}

const MIC_MESSAGES: Record<SpeechErrorKind, Record<VoiceLang, string>> = {
  insecure: {
    ar: 'المايك محتاج اتصال آمن (HTTPS). افتح الموقع برابط https وحاول تاني، أو اكتب سؤالك.',
    en: 'The microphone needs a secure connection (HTTPS). Open the site over https and try again, or type your question.',
  },
  unsupported: {
    ar: 'المتصفح ده مش بيدعم التسجيل الصوتي. جرّب Chrome أو اكتب سؤالك.',
    en: 'This browser does not support voice recording. Try Chrome, or type your question.',
  },
  denied: {
    ar: 'إذن المايك مرفوض. فعّله من أيقونة القفل جنب عنوان الموقع (إعدادات الموقع ← الميكروفون ← سماح) ثم حاول تاني.',
    en: 'Microphone permission is blocked. Allow it from the lock icon next to the address bar (Site settings → Microphone → Allow), then try again.',
  },
  'no-device': {
    ar: 'مش لاقي مايك على الجهاز. وصّل مايك أو سماعة بمايك وحاول تاني.',
    en: 'No microphone found on this device. Connect a mic or headset and try again.',
  },
  busy: {
    ar: 'المايك مشغول في تطبيق أو تبويب تاني. اقفله وحاول تاني.',
    en: 'The microphone is busy in another app or tab. Close it and try again.',
  },
  aborted: {
    ar: 'اتلغى التسجيل.',
    en: 'Recording cancelled.',
  },
  'no-speech': {
    ar: 'مسمعتش كلام واضح. قرّب من المايك واتكلم بصوت أوضح وحاول تاني.',
    en: 'No clear speech heard. Move closer to the mic, speak up, and try again.',
  },
  network: {
    ar: 'خدمة التعرف على الصوت في المتصفح محتاجة إنترنت ومش واصلة دلوقتي. اتأكد من الاتصال وحاول تاني، أو اكتب سؤالك.',
    en: 'The browser speech service needs internet and is unreachable right now. Check your connection and try again, or type your question.',
  },
  'language-unsupported': {
    ar: 'المتصفح مش بيدعم التعرف الصوتي باللغة دي. اكتب سؤالك أو جرّب Chrome.',
    en: 'This browser does not support speech recognition in this language. Type your question or try Chrome.',
  },
  'service-not-allowed': {
    ar: 'خدمة التعرف على الصوت مش مسموحة في المتصفح ده. اكتب سؤالك أو جرّب Chrome.',
    en: 'The speech recognition service is not allowed in this browser. Type your question or try Chrome.',
  },
  unknown: {
    ar: 'حصلت مشكلة في المايك. حاول تاني، أو اكتب سؤالك.',
    en: 'Something went wrong with the microphone. Try again, or type your question.',
  },
};

export function voiceErrorMessage(kind: SpeechErrorKind, lang: VoiceLang): string {
  return MIC_MESSAGES[kind][lang];
}

// ---------------------------------------------------------------------------
// Transcription (upload path) messages, keyed by the server's error code.
// ---------------------------------------------------------------------------

export const TRANSCRIPTION_UNAVAILABLE: Record<VoiceLang, string> = {
  ar: 'التفريغ الصوتي غير متاح حاليًا — اكتب سؤالك.',
  en: 'Voice transcription is currently unavailable — type your question.',
};

export function transcriptionErrorMessage(
  code: string | null | undefined,
  status: number,
  lang: VoiceLang,
): string {
  if (code === 'transcription_not_available') return TRANSCRIPTION_UNAVAILABLE[lang];
  if (code === 'rate_limited' || status === 429) {
    return lang === 'ar'
      ? 'محاولات صوت كتير في وقت قصير. استنى دقيقة وحاول تاني.'
      : 'Too many voice attempts in a short time. Wait a minute and try again.';
  }
  if (code === 'audio_too_large' || status === 413) {
    return lang === 'ar'
      ? 'التسجيل طويل زيادة. سجّل جملة أقصر وحاول تاني.'
      : 'Recording too long. Record a shorter sentence and try again.';
  }
  if (status === 401 || status === 403) {
    return lang === 'ar'
      ? 'جلستك انتهت. سجّل دخولك تاني عشان تستخدم الصوت.'
      : 'Your session expired. Sign in again to use voice.';
  }
  if (code === 'timeout') {
    return lang === 'ar'
      ? 'التفريغ أخد وقت طويل واتوقف. حاول تاني أو اكتب سؤالك.'
      : 'Transcription timed out. Try again or type your question.';
  }
  return lang === 'ar'
    ? 'فشل تفريغ الصوت. حاول تاني أو اكتب سؤالك.'
    : 'Transcription failed. Try again or type your question.';
}

// ---------------------------------------------------------------------------
// Web Speech API helpers
// ---------------------------------------------------------------------------

export function getSpeechRecognitionCtor(win: any): (new () => any) | null {
  if (!win) return null;
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export function speechRecognitionLang(lang: VoiceLang): string {
  return lang === 'ar' ? 'ar-EG' : 'en-US';
}

// ---------------------------------------------------------------------------
// MediaRecorder mime choice. Safari records mp4/aac and rejects a forced
// 'audio/webm'; the blob type + filename must match what was really recorded
// or the server/Whisper receives mislabelled bytes.
// ---------------------------------------------------------------------------

export interface RecorderFormat {
  mimeType: string; // '' = let the browser choose its default
  ext: string;
}

const RECORDER_CANDIDATES: RecorderFormat[] = [
  { mimeType: 'audio/webm;codecs=opus', ext: 'webm' },
  { mimeType: 'audio/webm', ext: 'webm' },
  { mimeType: 'audio/mp4', ext: 'm4a' },
  { mimeType: 'audio/ogg;codecs=opus', ext: 'ogg' },
  { mimeType: 'audio/ogg', ext: 'ogg' },
];

export function pickRecorderFormat(
  isTypeSupported: (mime: string) => boolean,
): RecorderFormat {
  for (const candidate of RECORDER_CANDIDATES) {
    try {
      if (isTypeSupported(candidate.mimeType)) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return { mimeType: '', ext: 'webm' };
}

export function extForMime(mime: string): string {
  const base = (mime || '').split(';')[0].trim().toLowerCase();
  switch (base) {
    case 'audio/mp4':
    case 'audio/m4a':
    case 'audio/x-m4a':
      return 'm4a';
    case 'audio/ogg':
      return 'ogg';
    case 'audio/mpeg':
      return 'mp3';
    case 'audio/wav':
    case 'audio/x-wav':
      return 'wav';
    case 'audio/flac':
      return 'flac';
    default:
      return 'webm';
  }
}

/** Magic-byte sniff so the server does not trust the client-declared type.
 *  Returns the container family or null when unrecognised. */
export function sniffAudioType(bytes: Uint8Array): string | null {
  if (!bytes || bytes.length < 4) return null;
  const ascii = (start: number, len: number) =>
    String.fromCharCode.apply(null, Array.from(bytes.slice(start, start + len)));
  // WebM/Matroska EBML header
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'webm';
  if (ascii(0, 4) === 'OggS') return 'ogg';
  if (ascii(0, 4) === 'RIFF' && bytes.length >= 12 && ascii(8, 4) === 'WAVE') return 'wav';
  if (ascii(0, 4) === 'fLaC') return 'flac';
  if (ascii(0, 3) === 'ID3') return 'mp3';
  // MP3 frame sync
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'mp3';
  // ISO-BMFF (mp4/m4a): 'ftyp' box at offset 4
  if (bytes.length >= 8 && ascii(4, 4) === 'ftyp') return 'mp4';
  return null;
}

// ---------------------------------------------------------------------------
// TTS helpers
// ---------------------------------------------------------------------------

/** Strip markdown/memory markers so speechSynthesis reads words, not symbols. */
export function cleanTextForSpeech(text: string): string {
  return (text || '')
    .replace(/\[MEMORY:[^\]]+\]/g, '')
    .replace(/\[موسيقى\]|\[Music\]/gi, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[\*#_`~>]/g, '')
    .replace(/\|/g, ' ')
    .replace(/-{3,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function pickVoice<T extends { lang: string }>(
  voices: readonly T[] | null | undefined,
  lang: VoiceLang,
): T | null {
  if (!voices || voices.length === 0) return null;
  const prefix = lang === 'ar' ? 'ar' : 'en';
  return (
    voices.find((v) => v.lang.toLowerCase() === (lang === 'ar' ? 'ar-eg' : 'en-us')) ||
    voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ||
    null
  );
}

export function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
