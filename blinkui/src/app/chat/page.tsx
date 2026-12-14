'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Language, ChatMessage } from '@/lib/types';
import MarkdownMessage, { AnimatedStreamingMessage } from '@/components/MarkdownMessage';
import { SendIcon } from '@/components/Icons';
import LiveVoiceOverlay from '@/components/LiveVoiceOverlay';
import PwaInstallPrompt from '@/components/PwaInstallPrompt';
import { DEMO_FIELDS } from '@/lib/fieldPresets';
import { readAuthProfile } from '@/lib/flow';
import { PageLoading } from '@/components/AppNav';
import { csrfHeaders } from '@/lib/accountClient';

// Read a Supabase session token if one exists locally (sent as Bearer so the
// server can verify it when Supabase auth is configured). Never logged.
function readSessionToken(): string | null {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
        const parsed = JSON.parse(localStorage.getItem(key) || '{}');
        if (parsed?.access_token) return parsed.access_token;
      }
    }
  } catch {}
  return null;
}
function authHeaders(): Record<string, string> {
  const token = readSessionToken();
  // First-party session cookie + CSRF header: signed-in chat is persisted
  // server-side per owner; the Supabase Bearer is only a legacy extra.
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...csrfHeaders() };
}
// Map local session id -> server conversation id (owner-scoped in the DB).
function serverConversationId(localId: string): string | null {
  try {
    const map = JSON.parse(localStorage.getItem('blinkfarms_server_conversations') || '{}');
    return typeof map[localId] === 'string' ? map[localId] : null;
  } catch { return null; }
}
function rememberServerConversation(localId: string, serverId: string) {
  try {
    const map = JSON.parse(localStorage.getItem('blinkfarms_server_conversations') || '{}');
    map[localId] = serverId;
    localStorage.setItem('blinkfarms_server_conversations', JSON.stringify(map));
  } catch {}
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export default function DedicatedChatPage() {
  const router = useRouter();
  const [lang, setLang] = useState<Language>('ar');
  const [bootReady, setBootReady] = useState(false);
  const [lastFailed, setLastFailed] = useState<string | null>(null);
  const [fieldSource, setFieldSource] = useState<'custom' | 'sample' | 'none'>('none');
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(false); // Start collapsed so user sees active chat immediately
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [inputText, setInputText] = useState('');
  const [isChatLoading, setIsChatLoading] = useState(false);
  const [centralMemory, setCentralMemory] = useState<string[]>([]);
  const [isVoiceOverlayOpen, setIsVoiceOverlayOpen] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [isDictating, setIsDictating] = useState(false);
  const [dictationError, setDictationError] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const dictationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const discardDictationRef = useRef(false);
  // Memory facts the user has confirmed/rejected (persisted decisions).
  const [memoryDecisions, setMemoryDecisions] = useState<Record<string, 'confirmed' | 'rejected'>>({});
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Batch dictation: record, then transcribe via Whisper on stop.
  // Server contract is form-data fields `file` + `language` — must match
  // /api/voice/transcribe exactly.
  const handleToggleDictation = async () => {
    if (isDictating) {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try { mediaRecorderRef.current.stop(); } catch {}
      }
      return;
    }
    if (typeof window === 'undefined') return;
    setDictationError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      audioChunksRef.current = [];
      discardDictationRef.current = false;
      const options: MediaRecorderOptions = {};
      if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
        options.mimeType = 'audio/webm;codecs=opus';
      }
      const recorder = new MediaRecorder(stream, options);
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        if (dictationTimerRef.current) clearTimeout(dictationTimerRef.current);
        stream.getTracks().forEach((track) => track.stop());
        setIsDictating(false);
        if (discardDictationRef.current) return;
        const chunks = audioChunksRef.current;
        if (chunks.length === 0) return;
        const blob = new Blob(chunks, { type: options.mimeType || 'audio/webm' });
        if (blob.size < 600) {
          setDictationError(lang === 'ar' ? 'التسجيل قصير جدًا، حاول مرة أخرى.' : 'Recording too short, try again.');
          return;
        }
        try {
          const formData = new FormData();
          formData.append('file', blob, 'dictation.webm');
          formData.append('language', lang);
          const res = await fetch('/api/voice/transcribe', {
            method: 'POST',
            headers: authHeaders(),
            body: formData,
          });
          const data = await res.json().catch(() => ({}));
      if (data.conversationId) rememberServerConversation(activeSession.id, data.conversationId);
          if (!res.ok) {
            setDictationError(
              data.error || (lang === 'ar' ? 'فشل تفريغ الصوت، حاول مرة أخرى.' : 'Transcription failed, try again.')
            );
            return;
          }
          const text = (data.text || '').trim();
          if (text) {
            setInputText((prev) => (prev ? `${prev} ${text}` : text));
          } else {
            setDictationError(lang === 'ar' ? 'لم يُسمع كلام واضح في التسجيل.' : 'No clear speech in the recording.');
          }
        } catch {
          setDictationError(lang === 'ar' ? 'تعذر الاتصال بخدمة التفريغ الصوتي.' : 'Could not reach the transcription service.');
        }
      };
      recorder.start(250);
      mediaRecorderRef.current = recorder;
      setIsDictating(true);
      // Cap batch recording at 60s (matches server size limit).
      dictationTimerRef.current = setTimeout(() => {
        if (recorder.state !== 'inactive') { try { recorder.stop(); } catch {} }
      }, 60_000);
    } catch {
      setIsDictating(false);
      setDictationError(
        lang === 'ar'
          ? 'تعذر الوصول إلى الميكروفون. فعّل إذن الميكروفون في المتصفح.'
          : 'Could not access the microphone. Allow microphone permission in the browser.'
      );
    }
  };

  // Discard any in-progress dictation on unmount.
  useEffect(() => {
    return () => {
      discardDictationRef.current = true;
      if (dictationTimerRef.current) clearTimeout(dictationTimerRef.current);
      try { mediaRecorderRef.current?.stop(); } catch {}
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  // Field context: only values actually stored by the app (preset/custom
  // polygon, wizard answers, field-memory overrides). Anything not stored
  // stays null and is sent as unavailable — never a planted default.
  const [farmerName, setFarmerName] = useState('');
  const [fieldName, setFieldName] = useState<string | null>(null);
  const [areaFeddan, setAreaFeddan] = useState<number | null>(null);
  const [fieldCoords, setFieldCoords] = useState<{ lat: number; lon: number } | null>(null);
  const [wizardData, setWizardData] = useState<any>(null);
  const [fieldMemoryOverrides, setFieldMemoryOverrides] = useState<any>(null);

  const buildFieldContext = () => {
    const ctx: Record<string, any> = {};
    if (fieldName) ctx.fieldName = fieldName;
    if (areaFeddan !== null) ctx.areaFeddan = areaFeddan;
    if (fieldCoords) { ctx.lat = fieldCoords.lat; ctx.lon = fieldCoords.lon; }
    if (wizardData) {
      if (wizardData.previousCrop) ctx.previousCrop = wizardData.previousCrop;
      if (wizardData.soilType) ctx.soilType = wizardData.soilType;
      if (wizardData.irrigationType) ctx.irrigationType = wizardData.irrigationType;
      if (wizardData.subsoilIssue === 'hardpan') ctx.hardpanDetected = true;
      else if (wizardData.subsoilIssue) ctx.hardpanDetected = false;
      if (wizardData.subsoilIssue === 'salinity') ctx.salinityRiskLevel = 'moderate';
    }
    if (fieldMemoryOverrides && typeof fieldMemoryOverrides === 'object') {
      ctx.fieldMemory = fieldMemoryOverrides;
      if (typeof fieldMemoryOverrides.salinityRiskLevel === 'string') {
        ctx.salinityRiskLevel = fieldMemoryOverrides.salinityRiskLevel;
      }
      if (typeof fieldMemoryOverrides.hardpanDetected === 'boolean') {
        ctx.hardpanDetected = fieldMemoryOverrides.hardpanDetected;
      }
    }
    // No weather/anomaly/irrigation values are stored for this page, so they
    // are deliberately omitted (= unavailable to the model and tools).
    return ctx;
  };

  // Initialize and load sessions & central memory from LocalStorage
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
      setIsSidebarOpen(true);
    }

    const savedLang = localStorage.getItem('blinkfarms_lang');
    const effectiveLang: Language = savedLang === 'en' ? 'en' : 'ar';
    setLang(effectiveLang);
    document.documentElement.lang = effectiveLang;
    document.documentElement.dir = effectiveLang === 'ar' ? 'rtl' : 'ltr';
    if (!readAuthProfile()) {
      router.replace('/login?next=%2Fchat');
      return;
    }
    setBootReady(true);

    // Local notes (localStorage only — not server/Field Memory)
    const savedCentralMem = localStorage.getItem('blinkfarms_central_memory');
    if (savedCentralMem) {
      try {
        const parsed = JSON.parse(savedCentralMem);
        if (Array.isArray(parsed)) setCentralMemory(parsed.filter((x) => typeof x === 'string').slice(0, 20));
      } catch {}
    }
    try {
      const decisions = JSON.parse(localStorage.getItem('blinkfarms_memory_decisions') || '{}');
      if (decisions && typeof decisions === 'object') setMemoryDecisions(decisions);
    } catch {}
    try {
      const overrides = JSON.parse(localStorage.getItem('blinkfarms_field_memory_overrides') || 'null');
      if (overrides && typeof overrides === 'object') setFieldMemoryOverrides(overrides);
    } catch {}

    // Read logged in user
    const savedUser = localStorage.getItem('blinkfarms_auth_user');
    if (savedUser) {
      try {
        const u = JSON.parse(savedUser);
        if (u.name) setFarmerName(u.name.split(' ')[0]);
      } catch {}
    }

    // Read Wizard answers
    const savedWizard = localStorage.getItem('blinkfarms_wizard_answers');
    if (savedWizard) {
      try {
        const w = JSON.parse(savedWizard);
        setWizardData(w);
        if (w.areaFeddan) setAreaFeddan(w.areaFeddan);
      } catch {}
    }

    // Selected field: preset (with its real stored coordinates) or the
    // user's custom polygon (centroid). No selection => no field context.
    const savedPresetId = localStorage.getItem('blinkfarms_selected_preset');
    if (savedPresetId && savedPresetId !== 'custom') {
      setFieldSource('sample');
      const p = DEMO_FIELDS.find(f => f.id === savedPresetId);
      if (p) {
        setFieldName(savedLang === 'en' ? p.nameEn : p.nameAr);
        setAreaFeddan(Math.round(p.areaHa * 2.38));
        if (Array.isArray(p.coordinates)) setFieldCoords({ lat: p.coordinates[0], lon: p.coordinates[1] });
      }
    } else if (savedPresetId === 'custom') {
      setFieldSource('custom');
      const savedCustomName = localStorage.getItem('blinkfarms_custom_name');
      if (savedCustomName) setFieldName(savedCustomName);
      const savedArea = localStorage.getItem('blinkfarms_custom_area');
      if (savedArea && Number.isFinite(Number(savedArea))) setAreaFeddan(Number(savedArea));
      try {
        const poly = JSON.parse(localStorage.getItem('blinkfarms_custom_polygon') || 'null');
        if (Array.isArray(poly) && poly.length >= 3) {
          const lat = poly.reduce((acc: number, pt: any) => acc + Number(pt[0]), 0) / poly.length;
          const lon = poly.reduce((acc: number, pt: any) => acc + Number(pt[1]), 0) / poly.length;
          if (Number.isFinite(lat) && Number.isFinite(lon)) setFieldCoords({ lat, lon });
        }
      } catch {}
    }

    // Load or create initial chat session
    const savedSessions = localStorage.getItem('blinkfarms_chat_sessions_v2');
    if (savedSessions) {
      try {
        const parsed: ChatSession[] = JSON.parse(savedSessions);
        if (parsed.length > 0) {
          const cleaned = parsed.map((s) => ({
            ...s,
            messages: s.messages.filter((m) => {
              const text = (m.content || '').trim().toLowerCase();
              return text !== 'موسيقى' && text !== '[موسيقى]' && text !== 'music' && text !== '[music]' && text.length > 0;
            }),
          }));
          setSessions(cleaned);
          setActiveSessionId(cleaned[0].id);
          return;
        }
      } catch (e) {
        console.error('Failed to parse sessions', e);
      }
    }

    // Create default initial session if none exists
    createNewSession(effectiveLang);
  }, []);

  // Handle auto-injected prompt from rotation planner or external links
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const urlParams = new URLSearchParams(window.location.search);
    const incomingPrompt = urlParams.get('prompt');
    if (incomingPrompt && incomingPrompt.trim() && activeSession) {
      setInputText(incomingPrompt);
      const timer = setTimeout(() => {
        handleSendMessage(incomingPrompt);
      }, 600);
      return () => clearTimeout(timer);
    }
  }, [activeSessionId]);

  const createNewSession = (currentLang: Language = lang) => {
    const newId = `session_${Date.now()}`;
    const welcomeMsg: ChatMessage = {
      id: `welcome_${Date.now()}`,
      sender: 'assistant',
      content: currentLang === 'ar' ? 'أهلاً بك! كيف أساعدك اليوم؟' : 'Welcome! How can I help today?',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    const newSession: ChatSession = {
      id: newId,
      title: currentLang === 'ar' ? 'محادثة إرشادية جديدة' : 'New Advisory Chat',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [welcomeMsg],
    };

    setSessions((prev) => {
      const updated = [newSession, ...prev];
      localStorage.setItem('blinkfarms_chat_sessions_v2', JSON.stringify(updated));
      return updated;
    });
    setActiveSessionId(newId);
  };

  const activeSession = sessions.find((s) => s.id === activeSessionId) || sessions[0];

  // Auto scroll to bottom
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSession?.messages, isChatLoading]);

  const toggleLang = () => {
    const nextLang = lang === 'ar' ? 'en' : 'ar';
    setLang(nextLang);
    localStorage.setItem('blinkfarms_lang', nextLang);
    document.documentElement.lang = nextLang;
    document.documentElement.dir = nextLang === 'ar' ? 'rtl' : 'ltr';

    const savedPresetId = localStorage.getItem('blinkfarms_selected_preset');
    if (savedPresetId && savedPresetId !== 'custom') {
      const p = DEMO_FIELDS.find(f => f.id === savedPresetId);
      if (p) setFieldName(nextLang === 'en' ? p.nameEn : p.nameAr);
    }
  };

  const handleDeleteSession = (sessionIdToDelete: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = sessions.filter((s) => s.id !== sessionIdToDelete);
    setSessions(updated);
    localStorage.setItem('blinkfarms_chat_sessions_v2', JSON.stringify(updated));

    if (activeSessionId === sessionIdToDelete) {
      if (updated.length > 0) {
        setActiveSessionId(updated[0].id);
      } else {
        createNewSession();
      }
    }
  };

  const QUICK_PROMPTS =
    lang === 'ar'
      ? [
          'أروي النهاردة ولا لأ؟',
          'إيه بدائل الدورة بعد محصولي؟',
          'طقس حقلّي مناسب للرش؟',
          'إزاي أعالج انضغاط باطن التربة؟',
        ]
      : [
          'Should I irrigate today? What data do you need to answer?',
          'Best 3-year crop succession to save water after my crop?',
          'Are weather & wind conditions safe for spraying today?',
          'How do I biologically remediate subsoil compaction?',
        ];

  const handleVoiceNewMessage = (userText: string, assistantReply: string) => {
    if (!activeSession) return;

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      sender: 'user',
      content: userText,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    const botMsg: ChatMessage = {
      id: `bot_${Date.now() + 1}`,
      sender: 'assistant',
      content: assistantReply,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    let newTitle = activeSession.title;
    if (activeSession.messages.length <= 1) {
      newTitle = userText.length > 28 ? userText.substring(0, 28) + '...' : userText;
    }

    const updatedSession: ChatSession = {
      ...activeSession,
      title: newTitle,
      updatedAt: new Date().toISOString(),
      messages: [...activeSession.messages, userMsg, botMsg],
    };

    const newSessionsList = sessions.map((s) => (s.id === activeSession.id ? updatedSession : s));
    setSessions(newSessionsList);
    localStorage.setItem('blinkfarms_chat_sessions_v2', JSON.stringify(newSessionsList));
  };

  const handleSpeakMessage = (msgId: string, text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;

    if (speakingMessageId === msgId) {
      try { synth.cancel(); } catch {}
      setSpeakingMessageId(null);
      return;
    }

    try {
      synth.cancel();
      synth.resume();
    } catch {}

    setSpeakingMessageId(msgId);

    // Clean text for speech
    const clean = text
      .replace(/\[MEMORY:[^\]]+\]/g, '')
      .replace(/\[موسيقى\]|\[Music\]/gi, '')
      .replace(/[\*#_`~>]/g, '')
      .replace(/\|/g, ' ')
      .replace(/-{3,}/g, '')
      .trim();

    if (!clean) {
      setSpeakingMessageId(null);
      return;
    }

    const utterance = new SpeechSynthesisUtterance(clean);
    const hasArabic = /[\u0600-\u06FF]/.test(clean);
    utterance.lang = hasArabic ? 'ar-EG' : (lang === 'ar' ? 'ar-EG' : 'en-US');
    utterance.rate = 1.0;
    utterance.pitch = 1.0;

    const pickVoice = () => {
      const voices = synth.getVoices();
      if (voices && voices.length > 0) {
        const prefix = hasArabic ? 'ar' : (lang === 'ar' ? 'ar' : 'en');
        const match = voices.find((v) => v.lang.toLowerCase().startsWith(prefix));
        if (match) utterance.voice = match;
      }
    };

    pickVoice();
    if (synth.onvoiceschanged !== undefined) {
      synth.onvoiceschanged = pickVoice;
    }

    utterance.onend = () => {
      setSpeakingMessageId(null);
      delete (window as any).__activeChatUtterance;
    };
    utterance.onerror = () => {
      setSpeakingMessageId(null);
      delete (window as any).__activeChatUtterance;
    };

    // Keep reference in window to prevent Chrome GC reaping it mid-speech
    (window as any).__activeChatUtterance = utterance;

    try {
      synth.speak(utterance);
    } catch (e) {
      console.warn('SpeechSynthesis speak failed', e);
      setSpeakingMessageId(null);
    }
  };

  const handleSendMessage = async (textToSend?: string) => {
    const q = textToSend || inputText;
    if (!q.trim() || isChatLoading || !activeSession) return;

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      sender: 'user',
      content: q,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    };

    // Update active session locally
    const currentMessages = [...activeSession.messages, userMsg];
    let newTitle = activeSession.title;
    if (activeSession.messages.length <= 1) {
      newTitle = q.length > 28 ? q.substring(0, 28) + '...' : q;
    }

    const updatedSession: ChatSession = {
      ...activeSession,
      title: newTitle,
      updatedAt: new Date().toISOString(),
      messages: currentMessages,
    };

    const newSessionsList = sessions.map((s) => (s.id === activeSession.id ? updatedSession : s));
    setSessions(newSessionsList);
    localStorage.setItem('blinkfarms_chat_sessions_v2', JSON.stringify(newSessionsList));
    setInputText('');
    setIsChatLoading(true);

    const appendBotMessage = (content: string, extra: Partial<ChatMessage> = {}) => {
      const botMsg: ChatMessage = {
        id: `bot_${Date.now()}`,
        sender: 'assistant',
        content,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        ...extra,
      };
      const finalizedSession = { ...updatedSession, messages: [...currentMessages, botMsg] };
      const finalSessionsList = sessions.map((s) => (s.id === activeSession.id ? finalizedSession : s));
      setSessions(finalSessionsList);
      localStorage.setItem('blinkfarms_chat_sessions_v2', JSON.stringify(finalSessionsList));
    };

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          message: q,
          conversationId: serverConversationId(activeSession.id),
          lang,
          centralMemory,
          history: currentMessages.map((m) => ({
            role: m.sender === 'assistant' ? 'assistant' : 'user',
            content: m.content || '',
          })),
          context: buildFieldContext(),
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (data.conversationId) rememberServerConversation(activeSession.id, data.conversationId);
      // A non-OK response (e.g. 503 model unavailable, 429, 401) is shown as
      // an error — never rendered as a normal assistant reply, and no memory
      // or tool results are harvested from it.
      if (!res.ok || !data.reply) {
        setLastFailed(q);
        const detail = data.reply || data.error || '';
        appendBotMessage(
          lang === 'ar'
            ? `تعذر الحصول على رد (خطأ ${res.status}). ${detail} حاول مرة أخرى بعد قليل.`
            : `Could not get a reply (error ${res.status}). ${detail} Please try again shortly.`,
          { toolsUsed: Array.isArray(data.invokedTools) ? data.invokedTools : [] }
        );
        return;
      }

      // Proposed memory facts: NOT saved automatically. They are attached to
      // the message and saved to localStorage only if the user confirms.
      const learnedList: string[] = Array.isArray(data.learnedMemory)
        ? data.learnedMemory.filter((x: any) => typeof x === 'string').slice(0, 3)
        : [];
      const rawBotReply = String(data.reply).replace(/\[MEMORY:[^\]]+\]/g, '').trim();
      appendBotMessage(rawBotReply, {
        toolsUsed: data.invokedTools || [],
        learnedMemory: learnedList,
      });
    } catch (err) {
      setLastFailed(q);
      console.error('Chat error:', err);
      appendBotMessage(
        lang === 'ar'
          ? 'تعذر الاتصال بالخادم. تحقق من الإنترنت وحاول مرة أخرى.'
          : 'Could not reach the server. Check your connection and try again.'
      );
    } finally {
      setIsChatLoading(false);
    }
  };

  // Confirm/reject a proposed memory fact. Confirmed facts live only in this
  // browser's localStorage (not server Field Memory), capped at 20 items.
  const handleMemoryDecision = (item: string, decision: 'confirmed' | 'rejected') => {
    const nextDecisions = { ...memoryDecisions, [item]: decision };
    setMemoryDecisions(nextDecisions);
    localStorage.setItem('blinkfarms_memory_decisions', JSON.stringify(nextDecisions));
    if (decision === 'confirmed') {
      let currentMem: string[] = [];
      try { currentMem = JSON.parse(localStorage.getItem('blinkfarms_central_memory') || '[]'); } catch {}
      if (!Array.isArray(currentMem)) currentMem = [];
      if (!currentMem.includes(item)) currentMem = [...currentMem, item].slice(-20);
      localStorage.setItem('blinkfarms_central_memory', JSON.stringify(currentMem));
      setCentralMemory(currentMem);
    }
  };

  if (!bootReady) return <PageLoading lang={lang} />;

  return (
    <div
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="fixed inset-0 w-full h-[100dvh] max-h-[100dvh] overflow-hidden bg-[#F8F5EE] text-[#243023] flex"
    >
      {/* =========================================================================
          1. CHATGPT-LIKE COLLAPSIBLE SIDEBAR
         ========================================================================= */}
      {/* Mobile Backdrop */}
      {isSidebarOpen && (
        <div
          onClick={() => setIsSidebarOpen(false)}
          className="md:hidden fixed inset-0 z-40 bg-[#253024]/40 backdrop-blur-[2px]"
        />
      )}

      <aside
        className={`fixed md:relative inset-y-0 ${
          lang === 'ar' ? 'right-0' : 'left-0'
        } z-50 flex flex-col justify-between bg-[#FBF8F1] border-x border-[#384536]/10 transition-all duration-300 ease-in-out shrink-0 overflow-hidden ${
          isSidebarOpen
            ? 'w-72 translate-x-0'
            : lang === 'ar'
            ? 'w-0 translate-x-full md:translate-x-0 border-none'
            : 'w-0 -translate-x-full md:translate-x-0 border-none'
        }`}
      >
        <div className="flex flex-col h-full w-72 p-5 overflow-hidden">
          {/* Sidebar Top: Brand & New Chat */}
          <div className="space-y-4 pb-4 shrink-0">
            <div className="flex items-center justify-between">
              <Link href="/dashboard" className="flex items-center gap-2">
                <img src="/logo.png" alt="" className="w-9 h-9 rounded-[10px] shrink-0" />
                <span className="font-bold text-[15px] text-[#253024]">BlinkAI</span>
              </Link>
              <button
                onClick={() => setIsSidebarOpen(false)}
                aria-label={lang === 'ar' ? 'إغلاق المحادثات' : 'Close chats'}
                className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#384536]/10 bg-white/70 px-4 text-xs font-bold text-[#384536] shadow-[0_4px_14px_rgba(56,69,54,0.05)] transition hover:bg-[#EFDFC8]/50 active:scale-95"
              >
                {lang === 'ar' ? 'إغلاق' : 'Close'}
              </button>
            </div>

            {/* New Chat Button */}
            <button
              onClick={() => {
                createNewSession();
                if (window.innerWidth < 768) setIsSidebarOpen(false);
              }}
              className="flex min-h-[52px] w-full items-center justify-center rounded-[14px] bg-[#384536] px-5 text-sm font-bold text-[#F8F5EE] shadow-[0_10px_28px_rgba(56,69,54,0.22)] transition hover:bg-[#253024] active:scale-[0.98]"
            >
              <span>{lang === 'ar' ? 'محادثة جديدة' : 'New Chat'}</span>
            </button>
          </div>

          {/* Sessions List */}
          <div className="flex-1 overflow-y-auto py-2 scrollbar-none">
            <span className="text-[11px] font-bold text-[#576855] px-3 block mb-2">
              {lang === 'ar' ? 'المحادثات السابقة' : 'Past Chats'}
            </span>

            {sessions.length === 0 && (
              <p className="px-3 py-3 text-[11px] font-bold text-[#576855] leading-relaxed">
                {lang === 'ar' ? 'مفيش محادثات محفوظة على الجهاز ده لسه.' : 'No chats saved on this device yet.'}
              </p>
            )}
            {sessions.map((s) => (
              <div
                key={s.id}
                onClick={() => {
                  setActiveSessionId(s.id);
                  if (window.innerWidth < 768) setIsSidebarOpen(false);
                }}
                className={`group mb-1 flex min-h-[52px] items-center justify-between gap-2 rounded-[16px] px-3.5 py-2.5 cursor-pointer text-[13px] transition ${
                  activeSessionId === s.id
                    ? 'bg-[#EFDFC8]/70 font-bold text-[#253024] shadow-[0_4px_16px_rgba(56,69,54,0.05)]'
                    : 'text-[#576855] hover:bg-white/70'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  
                  <span className="truncate text-xs">{s.title}</span>
                </div>

                <button
                  onClick={(e) => handleDeleteSession(s.id, e)}
                  className="shrink-0 min-h-[44px] px-2 text-xs font-bold text-[#A8382B] opacity-0 group-hover:opacity-100 focus:opacity-100"
                >
                  {lang === 'ar' ? 'حذف' : 'Delete'}
                </button>
              </div>
            ))}
          </div>

          {/* Sidebar Bottom: Cross-Session Central Memory Box */}
          <div className="pt-4 border-t border-[#384536]/10 space-y-3 shrink-0">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-bold text-[#243023]">
                <div className="flex items-center gap-1.5">
                  
                  <span>{lang === 'ar' ? 'ملاحظات محلية (على هذا الجهاز)' : 'Local notes (this device)'}</span>
                </div>
                {centralMemory.length > 0 && (
                  <button
                    onClick={() => {
                      localStorage.removeItem('blinkfarms_central_memory');
                      setCentralMemory([]);
                    }}
                    title={lang === 'ar' ? 'مسح الذاكرة' : 'Clear Memory'}
                    className="text-[11px] font-bold text-[#A8382B] hover:underline"
                  >
                    {lang === 'ar' ? 'مسح' : 'Clear'}
                  </button>
                )}
              </div>
              <div className="space-y-1 max-h-24 overflow-y-auto">
                {centralMemory.length === 0 ? (
                  <p className="text-[11px] leading-relaxed text-[#576855]">
                    {lang === 'ar' ? 'لا ملاحظات محفوظة على الجهاز ده.' : 'No notes saved on this device.'}
                  </p>
                ) : (
                  centralMemory.map((mem, idx) => (
                    <div key={idx} className="text-[11px] text-[#576855] font-medium truncate flex items-center gap-1.5">
                      <span>•</span>
                      <span>{mem}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <Link
              href="/dashboard"
              className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#384536]/10 bg-white/70 px-4 text-xs font-bold text-[#384536] shadow-[0_4px_14px_rgba(56,69,54,0.05)] transition hover:bg-[#EFDFC8]/50 active:scale-95 w-full"
            >
              
              <span>{lang === 'ar' ? 'رجوع للحقل' : 'Back to field'}</span>
            </Link>
          </div>
        </div>
      </aside>

      {/* =========================================================================
          2. MAIN CHAT WORKSPACE
         ========================================================================= */}
      <main className="flex-1 flex flex-col h-full min-h-0 overflow-hidden min-w-0 bg-[#F8F5EE]">
        {/* Top Header Bar */}
        <header className="px-3 sm:px-8 py-3 bg-[#F8F5EE]/90 backdrop-blur border-b border-[#384536]/10 flex items-center gap-3 shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              onClick={() => setIsSidebarOpen(!isSidebarOpen)}
              className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#384536]/10 bg-white/70 px-4 text-xs font-bold text-[#384536] shadow-[0_4px_14px_rgba(56,69,54,0.05)] transition hover:bg-[#EFDFC8]/50 active:scale-95 shrink-0"
            >
              {lang === 'ar' ? 'المحادثات' : 'Chats'}
            </button>

            <div className="flex items-center gap-2.5 min-w-0">
              <img src="/logo.png" alt="" className="w-9 h-9 rounded-[10px] shrink-0" />
              <div className="truncate">
                <span className="text-[15px] font-bold text-[#253024] block truncate">
                  BlinkAI — {activeSession?.title || (lang === 'ar' ? 'مساعدك الزراعي' : 'Advisor')}
                </span>
                <span className="text-[11px] text-[#576855] font-semibold block truncate [unicode-bidi:isolate]">
                  {fieldSource === 'sample'
                    ? lang === 'ar' ? 'سياق عينة توضيحية · ' : 'Sample-field context · '
                    : fieldSource === 'custom'
                      ? lang === 'ar' ? 'سياق حقلّك المرسوم · ' : 'Your drawn field · '
                      : ''}
                  {fieldName
                    ? `${fieldName}${areaFeddan !== null ? ` • ${areaFeddan} ${lang === 'ar' ? 'فدان' : 'feddans'}` : ''}`
                    : lang === 'ar' ? 'لم يتم اختيار حقل بعد — بيانات الحقل غير متاحة' : 'No field selected yet — field data unavailable'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={toggleLang}
              className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#384536]/10 bg-white/70 px-4 text-xs font-bold text-[#384536] shadow-[0_4px_14px_rgba(56,69,54,0.05)] transition hover:bg-[#EFDFC8]/50 active:scale-95 hidden sm:inline-flex"
            >
              {lang === 'ar' ? 'English' : 'عربي'}
            </button>

          </div>
        </header>

        {/* Messages List Area (Scrolling ONLY here) */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-8 space-y-4 scrollbar-thin">
          <div className="max-w-3xl mx-auto space-y-5">
            {activeSession?.messages.map((m, mIdx) => (
              <div
                key={m.id}
                className={`flex gap-2.5 lg:gap-3.5 ${m.sender === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`relative group min-w-0 text-[15px] leading-[1.85] ${
                    m.sender === 'user'
                      ? 'max-w-[85%] sm:max-w-[75%] rounded-[24px] bg-[#EFDFC8]/80 px-5 py-3.5 text-[#253024] shadow-[0_6px_22px_rgba(56,69,54,0.07)]'
                      : 'w-full max-w-3xl rounded-[24px] border border-white bg-white/85 px-5 py-4 shadow-[0_8px_30px_rgba(56,69,54,0.06)] backdrop-blur sm:px-6'
                  }`}
                >
                  {m.sender === 'assistant' && m.toolsUsed && m.toolsUsed.length > 0 && (
                    <p className="mb-2 text-[11px] font-semibold text-[#576855]">
                      {m.toolsUsed
                        .map((tool) => {
                          const status = (tool as any).status as string | undefined;
                          const statusText =
                            status === 'success'
                              ? lang === 'ar' ? 'تم' : 'done'
                              : status === 'not_available'
                                ? lang === 'ar' ? 'غير متاح' : 'unavailable'
                                : status === 'error'
                                  ? lang === 'ar' ? 'فشل' : 'failed'
                                  : '';
                          const label = lang === 'ar' ? tool.labelAr : tool.labelEn;
                          return statusText ? `${label}: ${statusText}` : label;
                        })
                        .join(' · ')}
                    </p>
                  )}

                  {m.sender === 'assistant' ? (
                    <AnimatedStreamingMessage
                      content={m.content || m.text || ''}
                      isLatest={mIdx === activeSession.messages.length - 1}
                    />
                  ) : (
                    <MarkdownMessage content={m.content || m.text || ''} />
                  )}

                  {/* Proposed memory facts: saved locally only after user confirmation */}
                  {m.sender === 'assistant' && m.learnedMemory && m.learnedMemory.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-[#384536]/10 space-y-1.5">
                      {m.learnedMemory.map((item) => {
                        const decision = memoryDecisions[item];
                        return (
                          <div key={item} className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                            
                            {decision === 'confirmed' ? (
                              <span className="text-[#2F6E3E]">
                                {lang === 'ar' ? `محفوظة محليًا على هذا الجهاز: ${item}` : `Saved locally on this device: ${item}`}
                              </span>
                            ) : decision === 'rejected' ? (
                              <span className="text-[#576855]">
                                {lang === 'ar' ? `لم تُحفظ: ${item}` : `Not saved: ${item}`}
                              </span>
                            ) : (
                              <>
                                <span className="text-[#576855]">
                                  {lang === 'ar' ? `أحفظ محليًا؟ ${item}` : `Save locally? ${item}`}
                                </span>
                                <button
                                  onClick={() => handleMemoryDecision(item, 'confirmed')}
                                  className="min-h-[44px] px-2 font-bold underline underline-offset-4"
                                >
                                  {lang === 'ar' ? 'احفظ' : 'Save'}
                                </button>
                                <button
                                  onClick={() => handleMemoryDecision(item, 'rejected')}
                                  className="min-h-[44px] px-2 font-bold text-[#576855] underline underline-offset-4"
                                >
                                  {lang === 'ar' ? 'لا' : 'No'}
                                </button>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex items-center justify-between mt-2 pt-1.5 border-t border-[#384536]/10">
                    {m.sender === 'assistant' ? (
                      <button
                        onClick={() => handleSpeakMessage(m.id, m.content || m.text || '')}
                        className="min-h-[44px] px-2 -ms-2 text-[#576855] flex items-center"
                        title={speakingMessageId === m.id ? 'إيقاف الصوت' : 'استمع للإجابة بصوت المرشد'}
                      >
                        <span className="text-xs font-bold">
                          {speakingMessageId === m.id
                            ? (lang === 'ar' ? 'إيقاف' : 'Stop')
                            : (lang === 'ar' ? 'استمع' : 'Listen')}
                        </span>
                      </button>
                    ) : <div />}

                    <span dir="ltr" className="text-[11px] text-[#576855] tabular-nums [unicode-bidi:isolate]">
                      {m.timestamp}
                    </span>
                  </div>
                </div>
              </div>
            ))}

            {/* Clean typing loader with dynamic Tool Calling status */}
            {isChatLoading && (
              <p className="flex items-center gap-2.5 rounded-[24px] bg-white/70 px-5 py-4 text-sm text-[#576855] shadow-[0_6px_22px_rgba(56,69,54,0.05)]" role="status">
                <span className="bf-spinner" aria-hidden="true" />
                {lang === 'ar' ? 'جاري تجهيز الرد…' : 'Preparing a reply…'}
              </p>
            )}

            <div ref={chatEndRef} />
          </div>
        </div>

        {/* Quick Suggestion Chips */}
        {activeSession?.messages.length <= 2 && (
          <div className="px-4 sm:px-8 py-2.5 shrink-0 overflow-x-auto scrollbar-none flex gap-2 max-w-3xl mx-auto w-full">
            {QUICK_PROMPTS.map((p, idx) => (
              <button
                key={idx}
                onClick={() => handleSendMessage(p)}
                className="min-h-11 shrink-0 whitespace-nowrap rounded-full border border-[#384536]/10 bg-white/85 px-4 text-xs font-bold text-[#384536] shadow-[0_4px_16px_rgba(56,69,54,0.05)] transition hover:bg-[#EFDFC8]/50 active:scale-95"
              >
                {p}
              </button>
            ))}
          </div>
        )}

        {/* Fixed Bottom Input Bar */}
        <div className="shrink-0 bg-[#F8F5EE]/90 backdrop-blur border-t border-[#384536]/10 p-3 sm:p-5 z-20">
          {lastFailed && !isChatLoading && (
            <div className="max-w-3xl mx-auto mb-2 text-sm font-bold text-[#A8382B] flex items-center justify-between gap-2 flex-wrap" role="alert">
              <span>{lang === 'ar' ? 'آخر سؤال ما وصلوش رد.' : 'Your last question got no reply.'}</span>
              <button
                type="button"
                className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#384536]/10 bg-white/70 px-4 text-xs font-bold text-[#384536] shadow-[0_4px_14px_rgba(56,69,54,0.05)] transition hover:bg-[#EFDFC8]/50 active:scale-95"
                onClick={() => {
                  const q = lastFailed;
                  setLastFailed(null);
                  void handleSendMessage(q);
                }}
              >
                {lang === 'ar' ? 'حاول تاني' : 'Retry'}
              </button>
            </div>
          )}
          {dictationError && (
            <div className="max-w-3xl mx-auto mb-2 text-sm font-bold text-[#A8382B]">
              {dictationError}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendMessage();
            }}
            className="mx-auto flex max-w-3xl items-center gap-1.5 rounded-[24px] border border-[#384536]/10 bg-white p-2 shadow-[0_10px_32px_rgba(56,69,54,0.09)] sm:gap-2"
          >
            {/* 1. Push-to-talk voice button (batch, not live streaming) */}
            <button
              type="button"
              onClick={() => setIsVoiceOverlayOpen(true)}
              className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full bg-[#F8F5EE] px-3.5 text-xs font-bold text-[#384536] transition hover:bg-[#EFDFC8]/60 active:scale-95"
              title={lang === 'ar' ? 'محادثة صوتية بالضغط والتحدث (تسجيل دفعة واحدة)' : 'Push-to-talk voice chat (batch recording)'}
            >
              
              <span>{lang === 'ar' ? 'صوت' : 'Voice'}</span>
            </button>

            {/* 2. Microphone Dictation Button (Speech to Text directly into input) */}
            <button
              type="button"
              onClick={handleToggleDictation}
              className={`inline-flex min-h-11 shrink-0 items-center justify-center rounded-full px-3.5 text-xs font-bold transition active:scale-95 ${isDictating ? 'bg-[#A8382B] text-[#F8F5EE]' : 'bg-[#F8F5EE] text-[#384536] hover:bg-[#EFDFC8]/60'}`}
              title={isDictating ? (lang === 'ar' ? 'إيقاف التسجيل' : 'Stop Dictation') : (lang === 'ar' ? 'إملاء صوتي بالميكروفون' : 'Voice Dictation')}
            >
              <span>{isDictating ? (lang === 'ar' ? 'إيقاف' : 'Stop') : lang === 'ar' ? 'إملاء' : 'Dictate'}</span>
            </button>

            {/* 3. Text Input Box */}
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder={isDictating ? (lang === 'ar' ? 'جاري الاستماع…' : 'Listening…') : lang === 'ar' ? 'اسأل عن الري أو الطقس أو الدورة…' : 'Ask about irrigation, weather, or rotation…'}
              disabled={isChatLoading}
              className="min-h-[52px] min-w-0 flex-1 bg-transparent px-3 text-[15px] text-[#243023] placeholder:text-[#576855]/80 focus:outline-none disabled:opacity-60"
            />

            {/* 4. Send Message Button */}
            <button
              type="submit"
              disabled={isChatLoading || !inputText.trim()}
              className="flex h-[52px] w-[52px] shrink-0 items-center justify-center rounded-[16px] bg-[#384536] text-[#F8F5EE] shadow-[0_8px_22px_rgba(56,69,54,0.22)] transition hover:bg-[#253024] active:scale-95 disabled:bg-[#8A9A8B] disabled:shadow-none"
              title={lang === 'ar' ? 'إرسال' : 'Send'}
            >
              <SendIcon className="w-4 h-4 lg:w-5 lg:h-5 rtl:rotate-180" />
            </button>
          </form>
        </div>
      </main>

      {/* Push-to-talk voice overlay (batch recording, not live streaming) */}
      <LiveVoiceOverlay
        isOpen={isVoiceOverlayOpen}
        onClose={() => setIsVoiceOverlayOpen(false)}
        lang={lang}
        onNewMessage={handleVoiceNewMessage}
        centralMemory={centralMemory}
        farmContext={buildFieldContext()}
      />
    </div>
  );
}
