'use client';

// ==============================================================================
// BlinkFarms — push-to-talk voice input hook (dictation + live-talk overlay).
//
// Permission is requested ONLY when start() is called from a user press —
// never on page/overlay open. Path order: Web Speech API first (free, no
// key; Chrome/Edge, needs internet), MediaRecorder upload to
// /api/voice/transcribe as fallback when the speech service itself is
// unavailable. Denied/no-device/no-speech are reported, not retried through
// the fallback (same microphone, same failure).
//
// Guarantees: double-tap cannot start two sessions; cancel discards without
// sending; tracks are stopped on stop/cancel/unmount; recording is capped
// at MAX_RECORD_MS; the upload has a hard timeout; no transcript is ever
// invented — failures surface as a bilingual message via onError.
// ==============================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MAX_RECORD_MS,
  SPEECH_START_TIMEOUT_MS,
  TRANSCRIBE_TIMEOUT_MS,
  classifyMicError,
  classifySpeechRecognitionError,
  extForMime,
  getSpeechRecognitionCtor,
  pickRecorderFormat,
  shouldFallbackToRecorder,
  speechRecognitionLang,
  transcriptionErrorMessage,
  voiceErrorMessage,
  type SpeechErrorKind,
  type VoiceLang,
} from './voice';

export type VoicePhase = 'idle' | 'requesting' | 'recording' | 'transcribing';
export type VoiceMode = 'speech' | 'recorder' | null;

export interface UseVoiceInputOptions {
  lang: VoiceLang;
  /** Auth/CSRF headers for the transcribe upload (session mutations). */
  headers?: () => Record<string, string>;
  /** Final transcript. Dictation appends it to the input; the overlay sends it. */
  onFinal: (text: string) => void;
  onError: (message: string, kind: SpeechErrorKind | 'transcription') => void;
  /** Non-fatal notice, e.g. falling back from browser speech to upload. */
  onNotice?: (message: string) => void;
}

export function useVoiceInput(options: UseVoiceInputOptions) {
  const [phase, setPhaseState] = useState<VoicePhase>('idle');
  const [mode, setMode] = useState<VoiceMode>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [level, setLevel] = useState<number | null>(null); // recorder path only
  const [interim, setInterim] = useState('');

  const optsRef = useRef(options);
  optsRef.current = options;
  const phaseRef = useRef<VoicePhase>('idle');
  const genRef = useRef(0);
  const discardRef = useRef(false);
  const erroredRef = useRef(false);
  const fallbackTriedRef = useRef(false);
  const recognitionRef = useRef<any>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const finalTextRef = useRef('');
  const abortRef = useRef<AbortController | null>(null);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const levelTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const startTsRef = useRef(0);

  const setPhase = useCallback((p: VoicePhase) => {
    phaseRef.current = p;
    setPhaseState(p);
  }, []);

  const clearTimers = useCallback(() => {
    if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
    if (maxTimerRef.current) clearTimeout(maxTimerRef.current);
    if (levelTimerRef.current) clearInterval(levelTimerRef.current);
    elapsedTimerRef.current = null;
    maxTimerRef.current = null;
    levelTimerRef.current = null;
  }, []);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => {
      try { t.stop(); } catch { /* already stopped */ }
    });
    streamRef.current = null;
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setLevel(null);
  }, []);

  const finishToIdle = useCallback(() => {
    clearTimers();
    stopStream();
    recognitionRef.current = null;
    recorderRef.current = null;
    setInterim('');
    setMode(null);
    setPhase('idle');
  }, [clearTimers, setPhase, stopStream]);

  const fail = useCallback((kind: SpeechErrorKind) => {
    erroredRef.current = true;
    finishToIdle();
    optsRef.current.onError(voiceErrorMessage(kind, optsRef.current.lang), kind);
  }, [finishToIdle]);

  const startClock = useCallback((gen: number, onCap: () => void) => {
    startTsRef.current = Date.now();
    setElapsedSec(0);
    elapsedTimerRef.current = setInterval(() => {
      if (gen === genRef.current) {
        setElapsedSec(Math.floor((Date.now() - startTsRef.current) / 1000));
      }
    }, 250);
    maxTimerRef.current = setTimeout(() => {
      if (gen === genRef.current && !discardRef.current) onCap();
    }, MAX_RECORD_MS);
  }, []);

  // --- Path 2: record + upload ---------------------------------------------
  const uploadRecording = useCallback(async (blob: Blob, gen: number) => {
    const { lang } = optsRef.current;
    setPhase('transcribing');
    const controller = new AbortController();
    abortRef.current = controller;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, TRANSCRIBE_TIMEOUT_MS);
    try {
      const formData = new FormData();
      formData.append('file', blob, `voice.${extForMime(blob.type)}`);
      formData.append('language', lang);
      const res = await fetch('/api/voice/transcribe', {
        method: 'POST',
        headers: optsRef.current.headers?.() || {},
        body: formData,
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (gen !== genRef.current || discardRef.current) return;
      if (!res.ok) {
        erroredRef.current = true;
        finishToIdle();
        optsRef.current.onError(
          transcriptionErrorMessage(data?.code, res.status, lang),
          'transcription',
        );
        return;
      }
      const text = String(data?.text || '').trim();
      finishToIdle();
      if (text) optsRef.current.onFinal(text);
      else optsRef.current.onError(voiceErrorMessage('no-speech', lang), 'no-speech');
    } catch (err: any) {
      if (gen !== genRef.current || discardRef.current) return;
      erroredRef.current = true;
      finishToIdle();
      optsRef.current.onError(
        timedOut
          ? transcriptionErrorMessage('timeout', 0, lang)
          : lang === 'ar'
            ? 'تعذر الاتصال بخدمة التفريغ الصوتي. اتأكد من الإنترنت وحاول تاني.'
            : 'Could not reach the transcription service. Check your connection and try again.',
        'transcription',
      );
    } finally {
      clearTimeout(timer);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [finishToIdle, setPhase]);

  const startRecorder = useCallback(async (gen: number) => {
    const env = {
      secureContext: typeof window !== 'undefined' && window.isSecureContext,
      hasMediaDevices: typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia,
      hasRecorder: typeof MediaRecorder !== 'undefined',
    };
    if (!env.secureContext || !env.hasMediaDevices || !env.hasRecorder) {
      fail(classifyMicError(null, env));
      return;
    }
    setMode('recorder');
    setPhase('requesting');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (gen === genRef.current && !discardRef.current) fail(classifyMicError(err, env));
      return;
    }
    if (gen !== genRef.current || discardRef.current) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    streamRef.current = stream;
    chunksRef.current = [];
    const format = pickRecorderFormat((m) => MediaRecorder.isTypeSupported(m));
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(stream, format.mimeType ? { mimeType: format.mimeType } : undefined);
    } catch (err) {
      fail(classifyMicError(err, env));
      return;
    }
    recorderRef.current = recorder;
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
    };
    recorder.onerror = () => {
      if (gen === genRef.current && !discardRef.current) fail('unknown');
    };
    recorder.onstop = () => {
      clearTimers();
      stopStream();
      if (gen !== genRef.current || discardRef.current) return;
      const type = recorder.mimeType || format.mimeType || 'audio/webm';
      const blob = new Blob(chunksRef.current, { type });
      chunksRef.current = [];
      if (blob.size < 600) {
        fail('no-speech');
        return;
      }
      void uploadRecording(blob, gen);
    };

    // Level meter (throttled; the old overlay re-rendered at 60fps).
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      if (Ctx) {
        const ctx = new Ctx();
        void ctx.resume().catch(() => {});
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        ctx.createMediaStreamSource(stream).connect(analyser);
        audioCtxRef.current = ctx;
        levelTimerRef.current = setInterval(() => {
          if (gen !== genRef.current) return;
          const data = new Uint8Array(analyser.frequencyBinCount);
          analyser.getByteFrequencyData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) sum += data[i];
          setLevel(Math.min(100, Math.round((sum / data.length / 128) * 100)));
        }, 120);
      }
    } catch {
      /* meter is decoration; recording continues without it */
    }

    try {
      recorder.start(250);
    } catch (err) {
      fail(classifyMicError(err, env));
      return;
    }
    setPhase('recording');
    startClock(gen, () => {
      if (recorder.state !== 'inactive') {
        try { recorder.stop(); } catch { /* onstop still fires or already done */ }
      }
    });
  }, [clearTimers, fail, setPhase, startClock, stopStream, uploadRecording]);

  // --- Path 1: Web Speech API ----------------------------------------------
  const startSpeech = useCallback((gen: number, Ctor: new () => any) => {
    const { lang } = optsRef.current;
    setMode('speech');
    setPhase('requesting');
    finalTextRef.current = '';
    const recognition = new Ctor();
    recognitionRef.current = recognition;
    recognition.lang = speechRecognitionLang(lang);
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.maxAlternatives = 1;

    // Some browsers neither start nor error when the speech service is
    // unreachable; do not hang in "waiting for permission" forever.
    const startTimer = setTimeout(() => {
      if (gen !== genRef.current || discardRef.current || erroredRef.current) return;
      if (recognitionRef.current !== recognition || phaseRef.current !== 'requesting') return;
      try { recognition.abort(); } catch { /* noop */ }
      recognitionRef.current = null;
      if (!fallbackTriedRef.current) {
        fallbackTriedRef.current = true;
        optsRef.current.onNotice?.(
          lang === 'ar'
            ? 'التعرف الصوتي في المتصفح مش بيرد، هسجّل وأفرّغ التسجيل بدل كده.'
            : 'Browser speech recognition is not responding; recording and transcribing instead.',
        );
        void startRecorder(gen);
      } else {
        fail('network');
      }
    }, SPEECH_START_TIMEOUT_MS);
    recognition.onstart = () => {
      clearTimeout(startTimer);
      if (gen !== genRef.current) return;
      setPhase('recording');
      startClock(gen, () => {
        try { recognition.stop(); } catch { /* already stopped */ }
      });
    };
    recognition.onresult = (event: any) => {
      if (gen !== genRef.current || discardRef.current) return;
      let interimText = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result[0]?.transcript || '';
        if (result.isFinal) finalTextRef.current += transcript;
        else interimText += transcript;
      }
      setInterim(interimText.trim());
    };
    recognition.onerror = (event: any) => {
      clearTimeout(startTimer);
      if (gen !== genRef.current || discardRef.current) return;
      const kind = classifySpeechRecognitionError(String(event?.error || ''));
      if (kind === 'aborted') return; // our own cancel/stop; onend decides
      if (shouldFallbackToRecorder(kind) && !fallbackTriedRef.current) {
        fallbackTriedRef.current = true;
        erroredRef.current = false;
        clearTimers();
        recognitionRef.current = null;
        optsRef.current.onNotice?.(
          lang === 'ar'
            ? 'التعرف الصوتي في المتصفح مش متاح، هسجّل وأفرّغ التسجيل بدل كده.'
            : 'Browser speech recognition is unavailable; recording and transcribing instead.',
        );
        void startRecorder(gen);
        return;
      }
      fail(kind);
    };
    recognition.onend = () => {
      clearTimeout(startTimer);
      if (gen !== genRef.current || discardRef.current || erroredRef.current) return;
      // A fallback may have taken over this generation.
      if (recognitionRef.current !== recognition) return;
      const text = finalTextRef.current.trim();
      finishToIdle();
      if (text) optsRef.current.onFinal(text);
      else optsRef.current.onError(voiceErrorMessage('no-speech', lang), 'no-speech');
    };

    try {
      recognition.start();
    } catch {
      // InvalidStateError etc.: treat like a service failure, try upload path.
      if (!fallbackTriedRef.current) {
        fallbackTriedRef.current = true;
        void startRecorder(gen);
      } else {
        fail('unknown');
      }
    }
  }, [clearTimers, fail, finishToIdle, setPhase, startClock, startRecorder]);

  const start = useCallback(async () => {
    if (phaseRef.current !== 'idle') return; // double-tap guard
    const gen = ++genRef.current;
    discardRef.current = false;
    erroredRef.current = false;
    fallbackTriedRef.current = false;
    setInterim('');
    setElapsedSec(0);

    if (typeof window === 'undefined' || !window.isSecureContext) {
      fail('insecure');
      return;
    }
    // If permission was already denied, say so immediately with guidance
    // instead of firing a prompt the browser will silently auto-reject.
    try {
      const status = await navigator.permissions?.query({ name: 'microphone' as PermissionName });
      if (gen !== genRef.current) return;
      if (status?.state === 'denied') {
        fail('denied');
        return;
      }
    } catch {
      /* Permissions API unavailable (Safari/Firefox): getUserMedia decides */
    }
    if (phaseRef.current !== 'idle' && gen !== genRef.current) return;

    const Ctor = getSpeechRecognitionCtor(window);
    if (Ctor) startSpeech(gen, Ctor);
    else void startRecorder(gen);
  }, [fail, startRecorder, startSpeech]);

  /** Stop recording and deliver the transcript (input or send, caller's call). */
  const stop = useCallback(() => {
    if (phaseRef.current === 'requesting') {
      // Still waiting on the permission prompt: treat as cancel.
      discardRef.current = true;
      genRef.current += 1;
      finishToIdle();
      return;
    }
    if (phaseRef.current !== 'recording') return;
    if (recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch { /* onend will fire */ }
    } else if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try { recorderRef.current.stop(); } catch { /* onstop will fire */ }
    }
  }, [finishToIdle]);

  /** Discard everything: no transcript, no upload, mic released immediately. */
  const cancel = useCallback(() => {
    discardRef.current = true;
    genRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    try { recognitionRef.current?.abort(); } catch { /* noop */ }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try { recorderRef.current.stop(); } catch { /* noop */ }
    }
    finishToIdle();
  }, [finishToIdle]);

  // Unmount: release the mic and abort anything in flight.
  useEffect(() => {
    return () => {
      discardRef.current = true;
      genRef.current += 1;
      abortRef.current?.abort();
      try { recognitionRef.current?.abort(); } catch { /* noop */ }
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try { recorderRef.current.stop(); } catch { /* noop */ }
      }
      clearTimers();
      streamRef.current?.getTracks().forEach((t) => {
        try { t.stop(); } catch { /* noop */ }
      });
      audioCtxRef.current?.close().catch(() => {});
    };
  }, [clearTimers]);

  return {
    phase,
    mode,
    elapsedSec,
    level,
    interim,
    isActive: phase !== 'idle',
    start,
    stop,
    cancel,
  };
}
