'use client';

// ==============================================================================
// BlinkFarms — push-to-talk voice chat overlay (batch, not live streaming).
//
// Opening the overlay requests NOTHING: no microphone, no spoken greeting.
// The mic is requested only when the user presses "start talking".
// Speech-to-text: Web Speech API first (free, Chrome/Edge, needs internet),
// recorder upload to /api/voice/transcribe as fallback (honest 503 when no
// Whisper key is configured — no transcript is invented). The reply is read
// aloud with speechSynthesis (device voice) and can be stopped/interrupted.
// Closing cancels recording, aborts in-flight requests, stops speech, and
// releases the microphone immediately. See useVoiceInput for guarantees.
// ==============================================================================

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Language } from '@/lib/types';
import { CheckIcon, MicIcon, RefreshIcon, StopIcon, VolumeIcon, XIcon } from './Icons';
import { useVoiceInput } from '@/lib/useVoiceInput';
import {
  VOICE_CHAT_TIMEOUT_MS,
  cleanTextForSpeech,
  formatElapsed,
  pickVoice,
} from '@/lib/voice';

interface LiveVoiceOverlayProps {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  onNewMessage: (userText: string, assistantReply: string) => void;
  farmContext: any;
  centralMemory: string[];
  /** Auth/CSRF headers from the chat page (session cookie mutations need them). */
  headers?: Record<string, string>;
  /** Server conversation of the active field-bound session, if any. */
  conversationId?: string | null;
  fieldId?: string | null;
  onConversationId?: (id: string) => void;
}

type OverlayState = 'idle' | 'processing' | 'speaking';

export default function LiveVoiceOverlay({
  isOpen,
  onClose,
  lang,
  onNewMessage,
  farmContext,
  centralMemory,
  headers,
  conversationId,
  fieldId,
  onConversationId,
}: LiveVoiceOverlayProps) {
  const ar = lang === 'ar';
  const [state, setState] = useState<OverlayState>('idle');
  const [userTranscript, setUserTranscript] = useState('');
  const [assistantReply, setAssistantReply] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const genRef = useRef(0);
  const startBtnRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<Element | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const propsRef = useRef({ farmContext, centralMemory, headers, conversationId, fieldId });
  propsRef.current = { farmContext, centralMemory, headers, conversationId, fieldId };

  const stopSpeaking = useCallback(() => {
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch { /* noop */ }
    }
    setState((prev) => (prev === 'speaking' ? 'idle' : prev));
  }, []);

  const speakReply = useCallback((rawReply: string, gen: number) => {
    const clean = cleanTextForSpeech(rawReply);
    if (!clean || !('speechSynthesis' in window)) {
      if (clean) {
        setNotice(ar
          ? 'قراءة الرد بصوت مش مدعومة في المتصفح ده — الرد مكتوب قدامك.'
          : 'Reading the reply aloud is not supported in this browser — the reply is shown above.');
      }
      setState('idle');
      return;
    }
    const synth = window.speechSynthesis;
    try {
      synth.cancel();
      synth.resume();
    } catch { /* noop */ }
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.lang = ar ? 'ar-EG' : 'en-US';
    utterance.rate = 1.0;
    const voice = pickVoice(synth.getVoices(), lang);
    if (voice) utterance.voice = voice;
    (window as any).__voiceUtterance = utterance;
    const done = () => {
      if (gen === genRef.current) setState('idle');
    };
    utterance.onend = done;
    utterance.onerror = done;
    setState('speaking');
    try {
      synth.speak(utterance);
    } catch {
      done();
    }
  }, [ar, lang]);

  const sendChat = useCallback(async (text: string, gen: number) => {
    setState('processing');
    setUserTranscript(text);
    const controller = new AbortController();
    abortRef.current = controller;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, VOICE_CHAT_TIMEOUT_MS);
    try {
      const p = propsRef.current;
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(p.headers || {}) },
        body: JSON.stringify({
          message: text,
          conversationId: p.conversationId ?? null,
          fieldId: p.fieldId ?? null,
          lang,
          context: p.farmContext,
          centralMemory: p.centralMemory,
        }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (gen !== genRef.current) return;
      if (data.conversationId) onConversationId?.(data.conversationId);
      if (!res.ok || !data.reply) {
        setState('idle');
        setErrorMessage(ar
          ? `تعذر الحصول على رد (خطأ ${res.status}). اضغط ابدأ الكلام وحاول تاني.`
          : `Could not get a reply (error ${res.status}). Press start and try again.`);
        return;
      }
      const rawReply = String(data.reply).replace(/\[MEMORY:[^\]]+\]/g, '').trim();
      setAssistantReply(rawReply);
      onNewMessage(text, rawReply);
      speakReply(rawReply, gen);
    } catch {
      if (gen !== genRef.current) return;
      setState('idle');
      setErrorMessage(timedOut
        ? (ar ? 'الرد أخد وقت طويل واتوقف. حاول تاني.' : 'The reply timed out. Try again.')
        : (ar ? 'تعذر الاتصال بالخادم. اتأكد من الإنترنت وحاول تاني.' : 'Could not reach the server. Check your connection and try again.'));
    } finally {
      clearTimeout(timer);
      if (abortRef.current === controller) abortRef.current = null;
    }
  }, [ar, lang, onConversationId, onNewMessage, speakReply]);

  const voice = useVoiceInput({
    lang,
    headers: () => propsRef.current.headers || {},
    onFinal: (text) => {
      setErrorMessage(null);
      void sendChat(text, genRef.current);
    },
    onError: (message) => {
      setState('idle');
      setErrorMessage(message);
    },
    onNotice: (message) => setNotice(message),
  });
  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  const close = useCallback(() => {
    genRef.current += 1;
    voiceRef.current.cancel();
    abortRef.current?.abort();
    abortRef.current = null;
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch { /* noop */ }
    }
    setState('idle');
    onClose();
  }, [onClose]);

  // Open/close lifecycle: opening only resets text — mic and speech wait for
  // an explicit press. Closing (including unmount) releases everything.
  useEffect(() => {
    if (isOpen) {
      genRef.current += 1;
      setState('idle');
      setUserTranscript('');
      setAssistantReply('');
      setErrorMessage(null);
      setNotice(null);
      returnFocusRef.current = document.activeElement;
      // Keyboard users land on the one primary action (r12).
      const t = setTimeout(() => startBtnRef.current?.focus(), 50);
      return () => clearTimeout(t);
    }
    if (returnFocusRef.current instanceof HTMLElement) {
      returnFocusRef.current.focus();
      returnFocusRef.current = null;
    }
  }, [isOpen]);
  // Escape closes, like every other dialog (r12: it silently did nothing).
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, close]);
  useEffect(() => () => {
    genRef.current += 1;
    abortRef.current?.abort();
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch { /* noop */ }
    }
  }, []);

  if (!isOpen) return null;

  const listening = voice.phase === 'recording' || voice.phase === 'requesting';
  const transcribing = voice.phase === 'transcribing';
  const busy = listening || transcribing || state === 'processing';

  const startTalking = () => {
    setErrorMessage(null);
    setNotice(null);
    if (state === 'speaking') stopSpeaking();
    void voice.start();
  };

  const statusText = listening
    ? voice.phase === 'requesting'
      ? (ar ? 'مستني إذن المايك…' : 'Waiting for microphone permission…')
      : (ar ? 'بيسمعك… اضغط تم لما تخلص' : 'Listening… press done when you finish')
    : transcribing
      ? (ar ? 'بيفرّغ الصوت…' : 'Transcribing…')
      : state === 'processing'
        ? (ar ? 'بيجهّز الرد…' : 'Preparing the reply…')
        : state === 'speaking'
          ? (ar ? 'بيقرا الرد بصوت الجهاز' : 'Reading the reply in the device voice')
          : (ar ? 'اضغط ابدأ الكلام واتكلم، وبعدين اضغط تم' : 'Press start, speak, then press done');

  return (
    <div
      dir={ar ? 'rtl' : 'ltr'}
      role="dialog"
      aria-modal="true"
      aria-label={ar ? 'محادثة صوتية' : 'Voice chat'}
      className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-[#1B241A]/95 backdrop-blur-2xl text-[#FAF7F2] select-none p-4 sm:p-8"
    >
      <div className="w-full max-w-xl flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${listening ? 'bg-[#A8382B] animate-pulse' : 'bg-[#7E907C]'}`} />
          <div className="flex flex-col min-w-0">
            <span className="text-sm font-bold">{ar ? 'محادثة صوتية' : 'Voice chat'}</span>
            <span className="text-[11px] text-[#EDE6D9] truncate" role="status" aria-live="polite">
              {statusText}
            </span>
          </div>
        </div>
        <button
          onClick={close}
          aria-label={ar ? 'إغلاق الصوت والرجوع للشات' : 'Close voice and return to chat'}
          title={ar ? 'إغلاق' : 'Close'}
          className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 active:scale-95 flex items-center justify-center transition-all shrink-0"
        >
          <XIcon className="w-4 h-4" />
        </button>
      </div>

      <div className="relative flex-1 flex flex-col items-center justify-center w-full max-w-md my-auto min-h-0">
        <button
          ref={startBtnRef}
          onClick={() => {
            if (listening) voice.stop();
            else if (!busy) startTalking();
          }}
          aria-label={listening ? (ar ? 'تم الكلام' : 'Done speaking') : (ar ? 'ابدأ الكلام' : 'Start speaking')}
          className={`relative w-40 h-40 sm:w-48 sm:h-48 rounded-full flex flex-col items-center justify-center gap-2 shadow-2xl transition-all active:scale-95 ${
            listening
              ? 'bg-[#A8382B] text-white'
              : state === 'speaking'
                ? 'bg-[#2F6E3E] text-white'
                : 'bg-[#384536] text-[#FAF7F2] hover:bg-[#253024]'
          }`}
          style={{
            transform: listening && voice.level !== null ? `scale(${1 + voice.level / 400})` : undefined,
          }}
        >
          {listening ? <StopIcon className="w-10 h-10" /> : state === 'speaking' ? <VolumeIcon className="w-10 h-10" /> : <MicIcon className="w-10 h-10" />}
          <span className="text-xs font-bold">
            {listening
              ? `${formatElapsed(voice.elapsedSec)} · ${ar ? 'تم' : 'Done'}`
              : transcribing || state === 'processing'
                ? (ar ? 'لحظة…' : 'One moment…')
                : state === 'speaking'
                  ? (ar ? 'اضغط للمقاطعة والكلام' : 'Tap to interrupt and speak')
                  : (ar ? 'ابدأ الكلام' : 'Start speaking')}
          </span>
          {listening && voice.level !== null && (
            <span className="flex items-end gap-1 h-4" aria-hidden="true">
              {[0.25, 0.5, 0.75, 1].map((t) => (
                <span
                  key={t}
                  className={`w-1.5 rounded-full transition-all ${voice.level! >= t * 60 ? 'bg-white' : 'bg-white/30'}`}
                  style={{ height: `${4 + t * 12}px` }}
                />
              ))}
            </span>
          )}
        </button>

        <div className="w-full mt-6 px-2 text-center space-y-2 overflow-y-auto">
          {listening && voice.interim && (
            <p className="text-sm text-[#EDE6D9] italic" aria-live="polite">{voice.interim}</p>
          )}
          {userTranscript && !listening && (
            <div className="p-2.5 rounded-2xl bg-[#253024]/80 border border-[#EFDFC8]/15 text-xs sm:text-sm font-medium">
              <span className="text-[#EFDFC8] font-bold block text-[11px] mb-0.5">{ar ? 'كلامك:' : 'You said:'}</span>
              {userTranscript}
            </div>
          )}
          {assistantReply && (
            <div className="p-3 rounded-2xl bg-white/95 text-xs sm:text-sm text-[#243023] leading-relaxed max-h-36 overflow-y-auto shadow-md text-start">
              <span className="text-[#384536] font-bold block text-[11px] mb-0.5">{ar ? 'الرد:' : 'Reply:'}</span>
              {assistantReply}
            </div>
          )}
          {notice && !errorMessage && (
            <p className="text-xs text-[#EFDFC8]">{notice}</p>
          )}
          {errorMessage && (
            <div className="p-3 rounded-2xl bg-[#A8382B]/20 border border-[#A8382B]/40 text-sm" role="alert">
              <p>{errorMessage}</p>
              <button
                onClick={startTalking}
                className="mt-2 inline-flex min-h-11 items-center px-4 py-2 rounded-full bg-[#FAF7F2] text-[#243023] text-xs font-bold active:scale-95 transition-all gap-1.5"
              >
                <RefreshIcon className="w-3.5 h-3.5" />
                {ar ? 'حاول تاني' : 'Try again'}
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="w-full max-w-sm flex items-center justify-center gap-3 shrink-0 pt-4">
        {listening ? (
          <>
            <button
              onClick={() => voice.cancel()}
              className="px-5 py-3 rounded-full bg-white/10 hover:bg-white/20 text-sm font-bold active:scale-95 transition-all flex items-center gap-2"
            >
              <XIcon className="w-4 h-4" />
              {ar ? 'إلغاء' : 'Cancel'}
            </button>
            <button
              onClick={() => voice.stop()}
              className="px-6 py-3 rounded-full bg-[#2F6E3E] hover:bg-[#253024] text-white text-sm font-bold active:scale-95 transition-all flex items-center gap-2"
            >
              <CheckIcon className="w-4 h-4" />
              {ar ? 'تم الكلام' : 'Done'}
            </button>
          </>
        ) : state === 'speaking' ? (
          <>
            <button
              onClick={stopSpeaking}
              className="px-5 py-3 rounded-full bg-white/10 hover:bg-white/20 text-sm font-bold active:scale-95 transition-all flex items-center gap-2"
            >
              <StopIcon className="w-4 h-4" />
              {ar ? 'وقف الصوت' : 'Stop voice'}
            </button>
            <button
              onClick={startTalking}
              className="px-6 py-3 rounded-full bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] border border-[#EFDFC8]/20 text-sm font-bold active:scale-95 transition-all flex items-center gap-2"
            >
              <MicIcon className="w-4 h-4" />
              {ar ? 'اتكلم' : 'Speak'}
            </button>
          </>
        ) : transcribing || state === 'processing' ? (
          <span className="text-sm font-bold text-[#EDE6D9]" role="status">
            {ar ? 'لحظة…' : 'One moment…'}
          </span>
        ) : null}
        <button
          onClick={close}
          aria-label={ar ? 'إنهاء المحادثة الصوتية' : 'End voice chat'}
          title={ar ? 'إنهاء' : 'End'}
          className="w-12 h-12 rounded-full bg-[#A8382B] hover:bg-[#8f2e23] text-white flex items-center justify-center active:scale-95 transition-all shrink-0"
        >
          <XIcon className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
}
