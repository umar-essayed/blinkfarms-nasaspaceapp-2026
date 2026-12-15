'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Language } from '@/lib/types';
import { XIcon } from './Icons';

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

type VoiceState = 'idle' | 'listening' | 'processing' | 'speaking';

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
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [userTranscript, setUserTranscript] = useState<string>('');
  const [assistantReply, setAssistantReply] = useState<string>('');
  const [isMuted, setIsMuted] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const synthRef = useRef<SpeechSynthesis | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const silenceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animFrameRef = useRef<number | null>(null);
  const [volumeLevel, setVolumeLevel] = useState(0);
  // Session generation: incremented on every close/stop so async continuations
  // (recorder onstop, transcribe/chat fetches, TTS callbacks) from a dead
  // session can never process audio, send chat, or speak after closing.
  const sessionGenRef = useRef(0);
  const discardRecordingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const maxRecordTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMutedRef = useRef(false);
  const MAX_RECORD_MS = 60_000; // batch push-to-talk cap, matches server size limit

  useEffect(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      synthRef.current = window.speechSynthesis;
    }
  }, []);

  // When overlay opens, start mic
  useEffect(() => {
    if (isOpen) {
      startVoiceSession();
    } else {
      stopVoiceSession();
    }
    return () => {
      stopVoiceSession();
    };
  }, [isOpen]);

  const startVoiceSession = async () => {
    const gen = ++sessionGenRef.current;
    discardRecordingRef.current = false;
    setErrorMessage(null);
    setUserTranscript('');
    setAssistantReply(
      lang === 'ar'
        ? 'أهلاً بك يا حاج، أنا سامعك.. اتفضل قول اللي شاغل بالك في أرضك.'
        : 'Hello! I am listening. Tell me what is happening on your farm.'
    );

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (gen !== sessionGenRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;

      // Audio analysis for pulsing orb effect
      try {
        const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
        const ctx = new AudioContextClass();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        const source = ctx.createMediaStreamSource(stream);
        source.connect(analyser);
        audioContextRef.current = ctx;
        analyserRef.current = analyser;

        const updateVolume = () => {
          if (!analyserRef.current) return;
          const dataArray = new Uint8Array(analyserRef.current.frequencyBinCount);
          analyserRef.current.getByteFrequencyData(dataArray);
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            sum += dataArray[i];
          }
          const avg = sum / dataArray.length;
          setVolumeLevel(Math.min(100, Math.round((avg / 128) * 100)));
          animFrameRef.current = requestAnimationFrame(updateVolume);
        };
        updateVolume();
      } catch (err) {
        console.warn('Audio analyzer not available', err);
      }

      // Initial greeting voice (batch push-to-talk, not streaming)
      if (gen === sessionGenRef.current) speakGreeting();
    } catch (err: any) {
      console.error('Microphone access denied:', err);
      setErrorMessage(
        lang === 'ar'
          ? 'تعذر الوصول إلى الميكروفون. يرجى تفعيل إذن الميكروفون في المتصفح.'
          : 'Microphone permission denied. Please allow microphone access.'
      );
    }
  };

  const speakGreeting = () => {
    const greeting =
      lang === 'ar'
        ? 'أهلاً بك يا حاج، أنا سامعك.. اتفضل قول اللي شاغل بالك في أرضك.'
        : 'Hello! I am listening. Tell me what is happening on your farm.';

    // True push-to-talk: do not start recording until the user presses start.
    speakText(greeting, () => setVoiceState('idle'));
  };

  const startListening = () => {
    if (!streamRef.current || isMutedRef.current) return;
    const gen = sessionGenRef.current;
    if (synthRef.current?.speaking) synthRef.current.cancel();

    setVoiceState('listening');
    audioChunksRef.current = [];

    try {
      const mediaRecorder = new MediaRecorder(streamRef.current, {
        mimeType: MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
          ? 'audio/webm;codecs=opus'
          : 'audio/webm',
      });
      mediaRecorderRef.current = mediaRecorder;

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      mediaRecorder.onstop = () => {
        if (maxRecordTimerRef.current) clearTimeout(maxRecordTimerRef.current);
        // Closed/muted while recording: discard, never process or send.
        if (discardRecordingRef.current || gen !== sessionGenRef.current) {
          audioChunksRef.current = [];
          return;
        }
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        if (audioBlob.size > 1000) {
          processUserAudio(audioBlob, gen);
        } else {
          setVoiceState('idle');
          setErrorMessage(lang === 'ar' ? 'لم يُسجل صوت كافٍ. اضغط ابدأ الكلام وحاول مرة أخرى.' : 'Not enough audio recorded. Tap start and try again.');
        }
      };

      discardRecordingRef.current = false;
      mediaRecorder.start(250);
      maxRecordTimerRef.current = setTimeout(() => {
        if (gen === sessionGenRef.current) stopListeningAndSend();
      }, MAX_RECORD_MS);
    } catch (e: any) {
      console.error('Failed to start MediaRecorder:', e);
      setVoiceState('idle');
    }
  };

  const stopListeningAndSend = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      mediaRecorderRef.current.stop();
      setVoiceState('processing');
    }
  };

  const processUserAudio = async (blob: Blob, gen: number) => {
    setVoiceState('processing');
    const controller = new AbortController();
    abortRef.current = controller;
    const alive = () => gen === sessionGenRef.current && !controller.signal.aborted;
    try {
      // 1. Batch transcription (Whisper) — field names must match the server:
      //    file + language.
      const formData = new FormData();
      formData.append('file', blob, 'user_audio.webm');
      formData.append('language', lang);

      const transcribeRes = await fetch('/api/voice/transcribe', {
        method: 'POST',
        headers: headers || {},
        body: formData,
        signal: controller.signal,
      });
      if (!alive()) return;
      if (!transcribeRes.ok) {
        const errData = await transcribeRes.json().catch(() => ({}));
        // Honest 503 (no Whisper key): short, and no transcript is invented.
        throw new Error(
          errData.code === 'transcription_not_available'
            ? lang === 'ar' ? 'الصوت غير متاح — اكتب سؤالك.' : 'Voice unavailable — type instead.'
            : lang === 'ar' ? 'فشل تفريغ الصوت' : 'Transcription failed'
        );
      }

      const transcribeData = await transcribeRes.json();
      let transcribedText = (transcribeData.text || '').trim();

      // Filter out Whisper music / ambient noise hallucinations
      transcribedText = transcribedText
        .replace(/\[\s*(موسيقى|موسيقي|music|ضحك|laughter|تصفيق|applause|صوت|noise)\s*\]/gi, '')
        .replace(/\(\s*(موسيقى|موسيقي|music|ضحك|laughter|تصفيق|applause|صوت|noise)\s*\)/gi, '')
        .trim();

      if (!transcribedText || /^(\s*موسيقى\s*|\s*موسيقي\s*|\s*music\s*|\.+)$/i.test(transcribedText)) {
        if (!alive()) return;
        setVoiceState('idle');
        setErrorMessage(lang === 'ar' ? 'لم أسمع كلامًا واضحًا. اضغط ابدأ الكلام وحاول مرة أخرى.' : 'No clear speech heard. Tap start and try again.');
        return;
      }

      setUserTranscript(transcribedText);

      // 2. Chat reply (batch). A non-OK response is an error, never a reply.
      const chatRes = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(headers || {}) },
        body: JSON.stringify({
          message: transcribedText,
          conversationId: conversationId ?? null,
          fieldId: fieldId ?? null,
          lang,
          context: farmContext,
          centralMemory,
        }),
        signal: controller.signal,
      });
      if (!alive()) return;
      const chatData = await chatRes.json().catch(() => ({}));
      if (chatData.conversationId) onConversationId?.(chatData.conversationId);
      if (!chatRes.ok || !chatData.reply) {
        throw new Error(
          chatData.reply || chatData.error ||
            (lang === 'ar' ? 'تعذر الحصول على رد حاليًا.' : 'Could not get a reply right now.')
        );
      }
      const rawReply = chatData.reply;
      
      // Clean reply for TTS (remove markdown tables, asterisks, etc.)
      const cleanedSpokenReply = rawReply
        .replace(/\[MEMORY:[^\]]+\]/g, '')
        .replace(/\*\*/g, '')
        .replace(/###/g, '')
        .replace(/\|/g, ' ')
        .replace(/-{3,}/g, '')
        .trim();

      if (!alive()) return;
      setAssistantReply(rawReply);
      onNewMessage(transcribedText, rawReply);

      // 3. Speak the reply, then wait for the user to press-to-talk again.
      speakText(cleanedSpokenReply, () => {
        if (gen === sessionGenRef.current) setVoiceState('idle');
      });
    } catch (err: any) {
      if (!alive() || err?.name === 'AbortError') return;
      console.error('Voice processing error:', err);
      setErrorMessage(err.message || (lang === 'ar' ? 'حدث خطأ في معالجة الصوت.' : 'Voice processing error.'));
      setVoiceState('idle');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const speakText = (text: string, onEnd?: () => void) => {
    const gen = sessionGenRef.current;
    if (!synthRef.current) {
      if (onEnd && gen === sessionGenRef.current) onEnd();
      return;
    }

    synthRef.current.cancel();
    if (synthRef.current.paused) {
      synthRef.current.resume();
    }
    setVoiceState('speaking');

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang === 'ar' ? 'ar-EG' : 'en-US';
    utterance.rate = 1.0;
    utterance.pitch = 1.0;
    try {
      (window as any).__voiceUtterance = utterance;
    } catch {}

    // Pick appropriate voice if available
    const voices = synthRef.current.getVoices();
    if (voices && voices.length > 0) {
      const match = voices.find((v) =>
        lang === 'ar' ? (v.lang.startsWith('ar') || v.lang.includes('Arabic')) : v.lang.startsWith('en')
      );
      if (match) utterance.voice = match;
    }

    utterance.onend = () => {
      if (gen !== sessionGenRef.current) return; // session closed: stay silent
      setVoiceState('idle');
      if (onEnd) onEnd();
    };

    utterance.onerror = (e) => {
      if (gen !== sessionGenRef.current) return;
      console.warn('Speech synthesis error:', e);
      setVoiceState('idle');
      if (onEnd) onEnd();
    };

    synthRef.current.speak(utterance);
  };

  const stopVoiceSession = () => {
    // Invalidate the session first so recorder onstop / fetch continuations /
    // TTS callbacks become no-ops, then stop hardware and speech immediately.
    sessionGenRef.current += 1;
    discardRecordingRef.current = true;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (maxRecordTimerRef.current) clearTimeout(maxRecordTimerRef.current);
    try { synthRef.current?.cancel(); } catch {}
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try { mediaRecorderRef.current.stop(); } catch {}
    }
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    setVoiceState('idle');
  };

  const toggleMute = () => {
    if (isMuted) {
      isMutedRef.current = false;
      setIsMuted(false);
      startListening();
      return;
    }
    // Mute immediately: cancel speech, discard any in-progress recording
    // (do NOT send it), and abort in-flight processing.
    isMutedRef.current = true;
    setIsMuted(true);
    discardRecordingRef.current = true;
    try { synthRef.current?.cancel(); } catch {}
    if (abortRef.current) abortRef.current.abort();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try { mediaRecorderRef.current.stop(); } catch {}
    }
    setVoiceState('idle');
  };

  if (!isOpen) return null;

  return (
    <div
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-[#1B241A]/95 backdrop-blur-2xl text-[#FAF7F2] select-none p-4 sm:p-8 animate-in fade-in duration-300"
    >
      {/* Top Header: Status & Close */}
      <div className="w-full max-w-xl flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5">
          <img
            src="/logo.png"
            alt="BlinkAI"
            className="w-9 h-9 rounded-full object-cover border border-[#EFDFC8]/40 shadow-md shrink-0"
          />
          <div className="flex flex-col">
            <span className="text-sm font-bold text-[#FAF7F2] flex items-center gap-1.5">
              <span>{lang === 'ar' ? 'محادثة صوتية بالضغط والتحدث' : 'Push-to-Talk Voice Chat'}</span>
            </span>
            <span className="text-[11px] text-[#EDE6D9]">
              {voiceState === 'listening' && (lang === 'ar' ? 'أنا سامعك.. اتفضل اتكلم' : 'Listening to you...')}
              {voiceState === 'processing' && (lang === 'ar' ? 'جاري تفريغ التسجيل وتجهيز الرد...' : 'Transcribing recording & preparing reply...')}
              {voiceState === 'speaking' && (lang === 'ar' ? 'BlinkAI يتحدث الآن' : 'BlinkAI is speaking...')}
              {voiceState === 'idle' && (lang === 'ar' ? 'اضغط ابدأ الكلام، سجّل، ثم اضغط تم الكلام (تسجيل دفعة واحدة، ليس بثًا مباشرًا)' : 'Press start, speak, then press done (batch recording, not live streaming)')}
            </span>
          </div>
        </div>

        <button
          onClick={() => { stopVoiceSession(); onClose(); }}
          className="w-10 h-10 rounded-full bg-white/10 hover:bg-white/20 active:scale-95 text-[#FAF7F2] flex items-center justify-center transition-all"
          title={lang === 'ar' ? 'إغلاق الصوت والرجوع للشات' : 'Close voice and return to chat'}
        >
          <XIcon className="w-4 h-4" />
        </button>
      </div>

      {/* Central Visualizer: Futuristic Glowing Pulsing Audio Orb */}
      <div className="relative flex-1 flex flex-col items-center justify-center w-full max-w-md my-auto">
        <div className="relative flex items-center justify-center w-64 h-64 sm:w-72 sm:h-72">
          {/* Outer Pulsing Glow Rings */}
          <div
            className={`absolute inset-0 rounded-full transition-all duration-700 blur-2xl opacity-40 ${
              voiceState === 'listening'
                ? 'bg-[#2F6E3E] scale-110'
                : voiceState === 'processing'
                ? 'bg-[#EFDFC8] animate-spin'
                : voiceState === 'speaking'
                ? 'bg-[#384536] scale-125 animate-pulse'
                : 'bg-[#384536]/30'
            }`}
            style={{
              transform: voiceState === 'listening' ? `scale(${1 + volumeLevel / 150})` : undefined,
            }}
          />

          {/* Secondary Ring */}
          <div
            className={`absolute inset-4 rounded-full border transition-all duration-300 ${
              voiceState === 'listening'
                ? 'border-[#EFDFC8]/40 animate-ping'
                : voiceState === 'speaking'
                ? 'border-[#EFDFC8]/50 animate-pulse'
                : 'border-white/10'
            }`}
          />

          {/* Core Interactive Glowing Orb with BlinkAI Brand Logo */}
          <div
            onClick={() => {
              if (voiceState === 'listening') {
                stopListeningAndSend();
              } else if (voiceState === 'speaking') {
                if (synthRef.current?.speaking) synthRef.current.cancel();
                startListening();
              } else {
                startListening();
              }
            }}
            className={`relative z-10 w-44 h-44 sm:w-52 sm:h-52 rounded-full flex flex-col items-center justify-center cursor-pointer shadow-2xl transition-all duration-300 active:scale-95 p-3 ${
              voiceState === 'listening'
                ? 'bg-primary shadow-md'
                : voiceState === 'processing'
                ? 'bg-primary shadow-md animate-pulse'
                : voiceState === 'speaking'
                ? 'bg-primary-hover shadow-md'
                : 'bg-text shadow-md'
            }`}
          >
            <img
              src="/logo.png"
              alt="BlinkAI"
              className="w-20 h-20 sm:w-24 sm:h-24 rounded-full object-cover border-2 border-white/30 shadow-2xl mb-1.5 transition-transform duration-200"
              style={{
                transform: voiceState === 'listening' ? `scale(${1 + volumeLevel / 180})` : undefined,
              }}
            />
            <span className="text-[11px] font-bold tracking-wide text-white drop-shadow">
              BlinkAI
            </span>
            <span className="text-[9px] font-semibold text-white/80">
              {voiceState === 'listening' && (lang === 'ar' ? 'المس للإرسال' : 'Tap to send')}
              {voiceState === 'processing' && (lang === 'ar' ? 'بيفكر...' : 'Thinking...')}
              {voiceState === 'speaking' && (lang === 'ar' ? 'المس للمقاطعة' : 'Tap to interrupt')}
              {voiceState === 'idle' && (lang === 'ar' ? 'المس للتحدث' : 'Tap to speak')}
            </span>
          </div>
        </div>

        {/* Transcript of the last batch exchange */}
        <div className="w-full mt-6 px-4 text-center space-y-2">
          {userTranscript && (
            <div className="p-2.5 rounded-2xl bg-[#253024]/80 border border-[#EFDFC8]/15 text-xs sm:text-sm text-[#FAF7F2] font-medium">
              <span className="text-[#EFDFC8] font-bold block text-[10px] mb-0.5">
                {lang === 'ar' ? 'كلامك:' : 'You said:'}
              </span>
              &quot;{userTranscript}&quot;
            </div>
          )}

          {assistantReply && (
            <div className="p-3 rounded-2xl bg-white/95 border border-[#384536]/15 text-xs sm:text-sm text-[#243023] leading-relaxed font-normal max-h-32 overflow-y-auto scrollbar-thin shadow-md">
              <span className="text-[#384536] font-bold block text-[10px] mb-0.5">
                {lang === 'ar' ? 'رد المرشد الزراعي:' : 'Agent Response:'}
              </span>
              {assistantReply}
            </div>
          )}

          {errorMessage && (
            <div className="p-2 rounded-xl bg-[#A8382B]/20 border border-[#A8382B]/30 text-xs text-[#A8382B]">
              {errorMessage}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Controls Bar: End, Mute, Push-to-Talk */}
      <div className="w-full max-w-sm flex items-center justify-center gap-6 shrink-0 pt-4">
        {/* Toggle Mute / Pause */}
        <button
          onClick={toggleMute}
          className={`w-13 h-13 rounded-full flex items-center justify-center text-lg transition-all active:scale-95 ${
            isMuted
              ? 'bg-[#B87314] text-white'
              : 'bg-white/10 hover:bg-white/20 text-white'
          }`}
          title={isMuted ? 'إلغاء الكتم' : 'كتم الميكروفون'}
        >
          {isMuted ? '' : ''}
        </button>

        {/* Big Push-To-Talk Button */}
        <button
          onClick={() => {
            if (voiceState === 'listening') {
              stopListeningAndSend();
            } else {
              startListening();
            }
          }}
          className="px-6 py-3 rounded-full font-bold text-xs shadow-lg transition-all active:scale-95 flex items-center gap-2 bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] border border-[#EFDFC8]/20"
        >
          <span>{voiceState === 'listening' ? '⏹ تم الكلام' : '▶ ابدأ الكلام'}</span>
        </button>

        {/* End Call Button */}
        <button
          onClick={() => { stopVoiceSession(); onClose(); }}
          className="w-13 h-13 rounded-full bg-[#A8382B] hover:bg-[#A8382B] text-white flex items-center justify-center text-lg shadow-lg shadow-[#A8382B]/30 transition-all active:scale-95"
          title={lang === 'ar' ? 'إغلاق الصوت والرجوع للشات' : 'Close voice and return to chat'}
        >
          
        </button>
      </div>
    </div>
  );
}
