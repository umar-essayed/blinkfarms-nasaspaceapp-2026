// Voice input/output unit tests (r10 live-talk).
// Run via: npm run test:chat  (voiceTranscription compiled to .test-dist;
// voice.ts is import-free with erasable types, imported directly like the
// boundaries suite). No microphone, network, or Whisper key is involved:
// the endpoint logic is exercised with an injected fake fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_RECORD_MS,
  TRANSCRIPTION_UNAVAILABLE,
  TTS_AUTOPLAY_KEY,
  classifyMicError,
  classifySpeechRecognitionError,
  cleanTextForSpeech,
  extForMime,
  formatElapsed,
  getSpeechRecognitionCtor,
  pickRecorderFormat,
  pickVoice,
  readTtsAutoplay,
  shouldFallbackToRecorder,
  sniffAudioType,
  speechRecognitionLang,
  transcriptionErrorMessage,
  voiceErrorMessage,
  writeTtsAutoplay,
} from '../src/lib/voice.ts';
import { transcribeAudio } from '../.test-dist/ai/voiceTranscription.js';

const okEnv = { secureContext: true, hasMediaDevices: true, hasRecorder: true };
const domErr = (name) => Object.assign(new Error(name), { name });

test('mic errors: environment wins (insecure/unsupported before permission)', () => {
  assert.equal(classifyMicError(domErr('NotAllowedError'), { ...okEnv, secureContext: false }), 'insecure');
  assert.equal(classifyMicError(null, { ...okEnv, hasMediaDevices: false }), 'unsupported');
  assert.equal(classifyMicError(null, { ...okEnv, hasRecorder: false }), 'unsupported');
});

test('mic errors: denied / no device / busy / aborted are distinct', () => {
  assert.equal(classifyMicError(domErr('NotAllowedError'), okEnv), 'denied');
  assert.equal(classifyMicError(domErr('SecurityError'), okEnv), 'denied');
  assert.equal(classifyMicError(domErr('NotFoundError'), okEnv), 'no-device');
  assert.equal(classifyMicError(domErr('OverconstrainedError'), okEnv), 'no-device');
  assert.equal(classifyMicError(domErr('NotReadableError'), okEnv), 'busy');
  assert.equal(classifyMicError(domErr('AbortError'), okEnv), 'aborted');
  assert.equal(classifyMicError(domErr('NotSupportedError'), okEnv), 'unsupported');
  assert.equal(classifyMicError(new Error('???'), okEnv), 'unknown');
});

test('every voice error has a distinct, actionable ar+en message', () => {
  const kinds = ['insecure', 'unsupported', 'denied', 'no-device', 'busy', 'no-speech', 'network', 'language-unsupported', 'service-not-allowed', 'unknown'];
  const arSeen = new Set();
  for (const kind of kinds) {
    const ar = voiceErrorMessage(kind, 'ar');
    const en = voiceErrorMessage(kind, 'en');
    assert.ok(ar.length > 10 && en.length > 10, kind);
    assert.ok(!arSeen.has(ar), `duplicate ar message for ${kind}`);
    arSeen.add(ar);
  }
  assert.match(voiceErrorMessage('denied', 'ar'), /القفل/); // lock-icon guidance
  assert.match(voiceErrorMessage('insecure', 'en'), /HTTPS/);
});

test('speech recognition errors classify; only service failures fall back', () => {
  assert.equal(classifySpeechRecognitionError('not-allowed'), 'denied');
  assert.equal(classifySpeechRecognitionError('audio-capture'), 'no-device');
  assert.equal(classifySpeechRecognitionError('no-speech'), 'no-speech');
  assert.equal(classifySpeechRecognitionError('network'), 'network');
  assert.equal(classifySpeechRecognitionError('language-not-supported'), 'language-unsupported');
  assert.equal(classifySpeechRecognitionError('service-not-allowed'), 'service-not-allowed');
  for (const kind of ['network', 'language-unsupported', 'service-not-allowed']) {
    assert.equal(shouldFallbackToRecorder(kind), true, kind);
  }
  for (const kind of ['denied', 'no-device', 'no-speech', 'busy', 'insecure', 'unknown']) {
    assert.equal(shouldFallbackToRecorder(kind), false, kind);
  }
});

test('speech recognition ctor + language follow the app language', () => {
  class FakeSR {}
  assert.equal(getSpeechRecognitionCtor({ webkitSpeechRecognition: FakeSR }), FakeSR);
  assert.equal(getSpeechRecognitionCtor({ SpeechRecognition: FakeSR }), FakeSR);
  assert.equal(getSpeechRecognitionCtor({}), null);
  assert.equal(getSpeechRecognitionCtor(null), null);
  assert.equal(speechRecognitionLang('ar'), 'ar-EG');
  assert.equal(speechRecognitionLang('en'), 'en-US');
});

test('recorder format: Chrome webm/opus, Safari mp4 (never forced webm)', () => {
  const chrome = (m) => m.startsWith('audio/webm') || m.startsWith('audio/ogg');
  assert.deepEqual(pickRecorderFormat(chrome), { mimeType: 'audio/webm;codecs=opus', ext: 'webm' });
  const safari = (m) => m === 'audio/mp4';
  assert.deepEqual(pickRecorderFormat(safari), { mimeType: 'audio/mp4', ext: 'm4a' });
  assert.deepEqual(pickRecorderFormat(() => false), { mimeType: '', ext: 'webm' });
  assert.equal(extForMime('audio/mp4'), 'm4a');
  assert.equal(extForMime('audio/webm;codecs=opus'), 'webm');
  assert.equal(extForMime(''), 'webm');
});

test('magic-byte sniff accepts real containers, rejects renamed junk', () => {
  assert.equal(sniffAudioType(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0])), 'webm');
  assert.equal(sniffAudioType(new TextEncoder().encode('OggS....')), 'ogg');
  assert.equal(sniffAudioType(new TextEncoder().encode('RIFF....WAVE')), 'wav');
  assert.equal(sniffAudioType(new TextEncoder().encode('fLaC....')), 'flac');
  assert.equal(sniffAudioType(new TextEncoder().encode('ID3.....')), 'mp3');
  assert.equal(sniffAudioType(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])), 'mp4'); // ftyp
  assert.equal(sniffAudioType(new TextEncoder().encode('<html><script>')), null);
  assert.equal(sniffAudioType(new TextEncoder().encode('MZ......')), null);
  assert.equal(sniffAudioType(new Uint8Array([1, 2])), null);
});

test('transcription errors: unavailable is the honest required wording', () => {
  assert.equal(
    transcriptionErrorMessage('transcription_not_available', 503, 'ar'),
    'التفريغ الصوتي غير متاح حاليًا — اكتب سؤالك.',
  );
  assert.match(transcriptionErrorMessage('transcription_not_available', 503, 'en'), /currently unavailable/);
  assert.match(transcriptionErrorMessage('rate_limited', 429, 'ar'), /دقيقة/);
  assert.match(transcriptionErrorMessage('audio_too_large', 413, 'en'), /too long/i);
  assert.match(transcriptionErrorMessage('timeout', 0, 'ar'), /وقت طويل/);
  assert.equal(TRANSCRIPTION_UNAVAILABLE.ar.startsWith('التفريغ الصوتي غير متاح حاليًا'), true);
});

test('endpoint without a key: 503, code, no invented transcript (ar+en)', async () => {
  for (const language of ['ar', 'en']) {
    const { status, body } = await transcribeAudio(
      { groqApiKey: '', fetchFn: async () => { throw new Error('must not be called'); } },
      { file: new Blob(['x']), ext: 'webm', language },
    );
    assert.equal(status, 503);
    assert.equal(body.code, 'transcription_not_available');
    assert.equal(body.text, null);
    assert.match(body.error, language === 'ar' ? /التفريغ الصوتي غير متاح حاليًا/ : /currently unavailable/);
  }
});

test('endpoint with a bad key: one call only, honest 502, no fake text', async () => {
  let calls = 0;
  const { status, body } = await transcribeAudio(
    {
      groqApiKey: 'bad-key',
      fetchFn: async () => { calls += 1; return { ok: false, status: 401, json: async () => ({}) }; },
    },
    { file: new Blob(['x']), ext: 'webm', language: 'ar' },
  );
  assert.equal(calls, 1); // auth failure must not retry the second model
  assert.equal(status, 502);
  assert.equal(body.code, 'transcription_failed');
  assert.equal(body.text, null);
});

test('endpoint success cleans hallucination markers, keeps real speech', async () => {
  const { status, body } = await transcribeAudio(
    {
      groqApiKey: 'k',
      fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ text: '[موسيقى] أروي النهاردة؟' }) }),
    },
    { file: new Blob(['x']), ext: 'webm', language: 'ar' },
  );
  assert.equal(status, 200);
  assert.equal(body.text, 'أروي النهاردة؟');
});

test('TTS helpers: clean markdown, pick voice by language, elapsed format', () => {
  assert.equal(cleanTextForSpeech('**أروي** | النهاردة [MEMORY:x] ###'), 'أروي النهاردة');
  assert.equal(cleanTextForSpeech('[رابط](https://x.y) و `كود`'), 'رابط و كود');
  const voices = [{ lang: 'en-US' }, { lang: 'ar-SA' }, { lang: 'ar-EG' }];
  assert.equal(pickVoice(voices, 'ar').lang, 'ar-EG');
  assert.equal(pickVoice(voices, 'en').lang, 'en-US');
  assert.equal(pickVoice([], 'ar'), null);
  assert.equal(formatElapsed(0), '0:00');
  assert.equal(formatElapsed(65), '1:05');
  assert.equal(MAX_RECORD_MS, 60_000);
});

test('TTS autoplay setting round-trips through the documented key', () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
  };
  assert.equal(TTS_AUTOPLAY_KEY, 'blinkfarms_voice_tts_autoplay');
  assert.equal(readTtsAutoplay(storage), false); // absent = off
  writeTtsAutoplay(storage, true);
  assert.equal(store.get(TTS_AUTOPLAY_KEY), '1');
  assert.equal(readTtsAutoplay(storage), true);
  writeTtsAutoplay(storage, false);
  assert.equal(readTtsAutoplay(storage), false);
  assert.equal(readTtsAutoplay(null), false);
  assert.equal(readTtsAutoplay({ getItem: () => { throw new Error('denied'); } }), false);
});
