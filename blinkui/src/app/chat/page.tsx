'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Language, ChatMessage } from '@/lib/types';
import MarkdownMessage, { AnimatedStreamingMessage } from '@/components/MarkdownMessage';
import { GlobeIcon, LightningIcon, MenuIcon, MessageCircleIcon, MicIcon, SatelliteIcon, SendIcon, SparklesIcon, StopIcon, TrashIcon, VolumeIcon, XIcon } from '@/components/Icons';
import LiveVoiceOverlay from '@/components/LiveVoiceOverlay';
import PwaInstallPrompt from '@/components/PwaInstallPrompt';
import ToolExecutionBadge from '@/components/ToolExecutionBadge';
import { DEMO_FIELDS,
  calculatePolygonAreaFeddan,
} from '@/lib/fieldPresets';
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
        if (Number.isFinite(w.areaFeddan) && w.areaFeddan > 0) setAreaFeddan(w.areaFeddan);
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
        setAreaFeddan(Number(calculatePolygonAreaFeddan(p.polygonBoundary).toFixed(2)));
        if (Array.isArray(p.coordinates)) setFieldCoords({ lat: p.coordinates[0], lon: p.coordinates[1] });
      }
    } else if (savedPresetId === 'custom') {
      setFieldSource('custom');
      const savedCustomName = localStorage.getItem('blinkfarms_custom_name');
      if (savedCustomName) setFieldName(savedCustomName);
      const savedArea = localStorage.getItem('blinkfarms_custom_area');
      if (savedArea && Number.isFinite(Number(savedArea)) && Number(savedArea) > 0) setAreaFeddan(Number(savedArea));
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
      title: currentLang === 'ar' ? 'محادثة جديدة' : 'New chat',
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
          'Should I irrigate today?',
          'Rotation after my crop?',
          'Safe to spray today?',
          'Fix subsoil compaction?',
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
      className="fixed inset-0 w-full h-[100dvh] max-h-[100dvh] overflow-hidden bg-[#F8F5EE] text-[#243023] font-sans select-none flex"
    >
      {/* =========================================================================
          1. CHATGPT-LIKE COLLAPSIBLE SIDEBAR
         ========================================================================= */}
      {/* Mobile Backdrop */}
      {isSidebarOpen && (
        <div
          onClick={() => setIsSidebarOpen(false)}
          className="md:hidden fixed inset-0 z-40 bg-black/40 backdrop-blur-sm"
        />
      )}

      <aside
        className={`fixed md:relative inset-y-0 ${
          lang === 'ar' ? 'right-0' : 'left-0'
        } z-50 flex flex-col justify-between bg-[#FAF7F2] border-x border-[#384536]/10 transition-all duration-300 ease-in-out shrink-0 overflow-hidden ${
          isSidebarOpen
            ? 'w-72 translate-x-0'
            : lang === 'ar'
            ? 'w-0 translate-x-full md:translate-x-0 border-none'
            : 'w-0 -translate-x-full md:translate-x-0 border-none'
        }`}
      >
        <div className="flex flex-col h-full w-72 p-4 overflow-hidden">
          {/* Sidebar Top: Brand & New Chat */}
          <div className="space-y-3 pb-3 border-b border-[#384536]/10 shrink-0">
            <div className="flex items-center justify-between">
              <Link href="/dashboard" className="flex items-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/blink-ai-logo.png" alt="BlinkAI" className="w-8 h-8 rounded-full object-cover border border-[#384536]/30 shadow-sm" />
                <span className="font-black text-sm text-[#243023]">BlinkAI</span>
              </Link>
              <button
                onClick={() => setIsSidebarOpen(false)}
                aria-label={lang === 'ar' ? 'إغلاق المحادثات' : 'Close chats'}
                className="p-1.5 rounded-xl hover:bg-[#EDE6D9] text-[#576855] text-xs font-bold"
              >
                <XIcon className="w-4 h-4" />
              </button>
            </div>

            {/* New Chat Button */}
            <button
              onClick={() => {
                createNewSession();
                if (window.innerWidth < 768) setIsSidebarOpen(false);
              }}
              className="w-full py-2.5 px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm flex items-center justify-center gap-2 active:scale-95 transition-all"
            >
              <span className="text-base font-bold" aria-hidden="true">+</span>
              <span>{lang === 'ar' ? 'محادثة جديدة' : 'New Chat'}</span>
            </button>
          </div>

          {/* Sessions List */}
          <div className="flex-1 overflow-y-auto py-2.5 space-y-1.5 scrollbar-none">
            <span className="text-[10px] font-bold text-[#7E907C] px-2 block mb-1">
              {lang === 'ar' ? 'المحادثات' : 'Chats'}
            </span>

            {sessions.length === 0 && (
              <p className="px-2 py-2 text-[10px] font-bold text-[#7E907C] leading-relaxed">
                {lang === 'ar' ? 'مفيش محادثات لسه.' : 'No chats yet.'}
              </p>
            )}
            {sessions.map((s) => (
              <div
                key={s.id}
                onClick={() => {
                  setActiveSessionId(s.id);
                  if (window.innerWidth < 768) setIsSidebarOpen(false);
                }}
                className={`group flex items-center justify-between p-2.5 rounded-xl cursor-pointer text-xs font-semibold transition-all ${
                  activeSessionId === s.id
                    ? 'bg-[#EDE6D9] text-[#384536] border border-[#384536]/15 font-bold shadow-xs'
                    : 'hover:bg-[#EDE6D9]/50 text-[#576855]'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <MessageCircleIcon className="w-4 h-4 shrink-0" />
                  <span className="truncate text-xs">{s.title}</span>
                </div>

                <button
                  onClick={(e) => handleDeleteSession(s.id, e)}
                  title={lang === 'ar' ? 'حذف' : 'Delete'}
                  aria-label={lang === 'ar' ? 'حذف المحادثة' : 'Delete chat'}
                  className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 rounded text-[#A8382B] hover:bg-[#A8382B]/10 text-xs transition-opacity shrink-0"
                >
                  <TrashIcon className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>

          {/* Sidebar Bottom: Cross-Session Central Memory Box */}
          <div className="pt-3 border-t border-[#384536]/10 space-y-2.5 shrink-0">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-bold text-[#243023]">
                <div className="flex items-center gap-1.5">
                  <SparklesIcon className="w-4 h-4" />
                  <span>{lang === 'ar' ? 'ملاحظات الجهاز' : 'Device notes'}</span>
                </div>
                {centralMemory.length > 0 && (
                  <button
                    onClick={() => {
                      localStorage.removeItem('blinkfarms_central_memory');
                      setCentralMemory([]);
                    }}
                    title={lang === 'ar' ? 'مسح الذاكرة' : 'Clear Memory'}
                    className="text-[10px] text-[#A8382B] hover:underline"
                  >
                    {lang === 'ar' ? 'مسح' : 'Clear'}
                  </button>
                )}
              </div>
              <div className="space-y-1 max-h-24 overflow-y-auto">
                {centralMemory.length === 0 ? (
                  <p className="text-[10px] text-[#7E907C] italic">
                    {lang === 'ar' ? 'مفيش ملاحظات.' : 'No notes.'}
                  </p>
                ) : (
                  centralMemory.map((mem, idx) => (
                    <div key={idx} className="text-[10px] text-[#384536] font-medium truncate flex items-center gap-1">
                      <span>•</span>
                      <span>{mem}</span>
                    </div>
                  ))
                )}
              </div>
            </div>

            <Link
              href="/dashboard"
              className="w-full py-2 px-3 rounded-xl bg-white hover:bg-[#EDE6D9] text-[#243023] text-xs font-bold flex items-center justify-center gap-2 transition-all border border-[#384536]/10 shadow-xs"
            >
              <SatelliteIcon className="w-4 h-4" />
              <span>{lang === 'ar' ? 'الرادار' : 'Radar'}</span>
            </Link>
          </div>
        </div>
      </aside>

      {/* =========================================================================
          2. MAIN CHAT WORKSPACE
         ========================================================================= */}
      <main className="flex-1 flex flex-col h-full min-h-0 overflow-hidden min-w-0 bg-[#F8F5EE]">
        {/* Top Header Bar */}
        <header className="h-14 sm:h-16 px-3 sm:px-6 bg-[#FAF7F2] border-b border-[#384536]/10 flex items-center gap-2 shrink-0 shadow-xs">
          <div className="flex items-center gap-2 sm:gap-3 flex-1 min-w-0">
            <button
              onClick={() => setIsSidebarOpen(!isSidebarOpen)}
              className="inline-flex items-center justify-center w-11 h-11 rounded-xl bg-[#EDE6D9] hover:bg-[#384536] hover:text-[#FAF7F2] text-[#243023] text-xs font-bold transition-all active:scale-95 shadow-xs shrink-0"
              title={lang === 'ar' ? 'المحادثات والذاكرة' : 'Toggle Sidebar'}
              aria-label={lang === 'ar' ? 'المحادثات والذاكرة' : 'Toggle sidebar'}
            >
              <MenuIcon className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2.5 flex-1 min-w-0">
              <img src="/blink-ai-logo.png" alt="" className="hidden sm:block w-8 h-8 rounded-full object-cover border border-[#384536]/30 shrink-0 shadow-sm" />
              <div className="flex-1 min-w-0">
                <bdi className="text-sm font-black text-[#243023] block truncate">
                  {activeSession?.title || (lang === 'ar' ? 'المساعد' : 'Assistant')}
                </bdi>
                <span className="text-[10px] text-[#7E907C] font-semibold block truncate [unicode-bidi:isolate]">
                  {fieldSource === 'sample'
                    ? lang === 'ar' ? 'عينة · ' : 'Sample · '
                    : fieldSource === 'custom'
                      ? lang === 'ar' ? 'حقلّك · ' : 'Your field · '
                      : ''}
                  {fieldName
                    ? `${fieldName}${areaFeddan !== null ? ` • ${Number(areaFeddan.toFixed(2))} ${lang === 'ar' ? 'فدان' : 'feddans'}` : ''}`
                    : lang === 'ar' ? 'مفيش حقل مختار' : 'No field selected'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={toggleLang}
              aria-label={lang === 'ar' ? 'Switch to English' : 'التبديل للعربية'}
              title={lang === 'ar' ? 'English' : 'عربي'}
              className="inline-flex items-center justify-center gap-1 min-h-[44px] min-w-[44px] text-xs font-bold px-2.5 rounded-full bg-[#EDE6D9] hover:bg-[#384536] hover:text-white text-[#243023] active:scale-95 transition-all"
            >
              <GlobeIcon className="w-4 h-4" />
              <span dir={lang === 'ar' ? 'ltr' : 'rtl'}>{lang === 'ar' ? 'EN' : 'ع'}</span>
            </button>
            <Link
              href="/dashboard"
              className="text-xs font-bold rounded-full bg-[#EDE6D9] text-[#576855] hover:bg-[#384536] hover:text-white active:scale-95 transition-all flex items-center justify-center w-11 h-11"
              title={lang === 'ar' ? 'الرجوع للرادار' : 'Back to Radar'}
              aria-label={lang === 'ar' ? 'الرجوع للرادار' : 'Back to Radar'}
            >
              <XIcon className="w-5 h-5" />
            </Link>
          </div>
        </header>

        {/* Messages List Area (Scrolling ONLY here) */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 sm:p-5 lg:p-8 space-y-3.5 lg:space-y-5 scrollbar-thin">
          <div className="max-w-4xl lg:max-w-5xl mx-auto space-y-4">
            {activeSession?.messages.map((m, mIdx) => (
              <div
                key={m.id}
                className={`flex gap-2.5 lg:gap-3.5 ${m.sender === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {m.sender === 'assistant' && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src="/blink-ai-logo.png"
                    alt="BlinkAI"
                    className="w-7 h-7 sm:w-8 sm:h-8 lg:w-9 lg:h-9 rounded-full object-cover border border-[#384536]/30 shadow-sm shrink-0"
                  />
                )}

                <div
                  className={`relative group max-w-[85%] sm:max-w-[78%] lg:max-w-[75%] rounded-2xl lg:rounded-3xl px-3.5 sm:px-6 py-2.5 sm:py-4 text-xs sm:text-sm lg:text-[16px] leading-relaxed shadow-sm min-w-0 ${
                    m.sender === 'user'
                      ? 'bg-[#384536] text-[#FAF7F2] rounded-br-xs'
                      : 'bg-white text-[#243023] border border-[#384536]/10 rounded-bl-xs'
                  }`}
                >
                  {/* Tool Execution Badges (status shown honestly inside each badge) */}
                  {m.sender === 'assistant' && m.toolsUsed && m.toolsUsed.length > 0 && (
                    <div className="mb-2 pb-2 border-b border-[#384536]/8 space-y-1.5">
                      <div className="flex items-center gap-1.5 text-[10px] font-bold text-[#576855]">
                        <LightningIcon className="w-3.5 h-3.5" />
                        <span>{lang === 'ar' ? 'الأدوات:' : 'Tools:'}</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {m.toolsUsed.map((tool, idx) => (
                          <ToolExecutionBadge key={idx} tool={tool} lang={lang} />
                        ))}
                      </div>
                    </div>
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
                    <div className="mt-2 pt-1.5 border-t border-[#384536]/8 space-y-1.5">
                      {m.learnedMemory.map((item) => {
                        const decision = memoryDecisions[item];
                        return (
                          <div key={item} className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
                            
                            {decision === 'confirmed' ? (
                              <span className="text-[#2F6E3E]">
                                {lang === 'ar' ? `اتحفظت: ${item}` : `Saved: ${item}`}
                              </span>
                            ) : decision === 'rejected' ? (
                              <span className="text-[#576855]">
                                {lang === 'ar' ? `ما اتحفظتش: ${item}` : `Not saved: ${item}`}
                              </span>
                            ) : (
                              <>
                                <span className="text-[#576855]">
                                  {lang === 'ar' ? `أحفظ؟ ${item}` : `Save? ${item}`}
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

                  <div className="flex items-center justify-between mt-1.5 pt-1 border-t border-[#384536]/8">
                    {m.sender === 'assistant' ? (
                      <button
                        onClick={() => handleSpeakMessage(m.id, m.content || m.text || '')}
                        className="text-[11px] p-1 rounded-lg hover:bg-[#FAF7F2] text-[#576855] hover:text-[#384536] transition-all flex items-center gap-1 font-medium"
                        title={speakingMessageId === m.id ? 'إيقاف الصوت' : 'استمع للإجابة بصوت المرشد'}
                      >
                        {speakingMessageId === m.id ? <StopIcon className="w-4 h-4" /> : <VolumeIcon className="w-4 h-4" />}
                        <span className="text-[10px] hidden sm:inline">
                          {speakingMessageId === m.id
                            ? (lang === 'ar' ? 'إيقاف' : 'Stop')
                            : (lang === 'ar' ? 'استمع' : 'Listen')}
                        </span>
                      </button>
                    ) : <div />}

                    <span
                      dir="ltr"
                      className={`text-[9px] tabular-nums [unicode-bidi:isolate] ${
                        m.sender === 'user' ? 'text-[#FAF7F2]/80' : 'text-[#7E907C]'
                      }`}
                    >
                      {m.timestamp}
                    </span>
                  </div>
                </div>
              </div>
            ))}

            {/* Clean typing loader with dynamic Tool Calling status */}
            {isChatLoading && (
              <div className="flex gap-2.5 items-center justify-start" role="status">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/blink-ai-logo.png"
                  alt="BlinkAI"
                  className="w-7 h-7 rounded-full object-cover border border-[#384536]/30 shadow-sm shrink-0 animate-pulse"
                />
                <div className="bg-white border border-[#384536]/10 rounded-2xl px-3.5 py-2.5 shadow-sm flex items-center gap-2">
                  <div className="flex items-center gap-1" aria-hidden="true">
                    <div className="w-1.5 h-1.5 rounded-full bg-[#384536] animate-bounce" style={{ animationDelay: '0ms' }} />
                    <div className="w-1.5 h-1.5 rounded-full bg-[#384536] animate-bounce" style={{ animationDelay: '150ms' }} />
                    <div className="w-1.5 h-1.5 rounded-full bg-[#384536] animate-bounce" style={{ animationDelay: '300ms' }} />
                  </div>
                  <span className="text-[11px] font-semibold text-[#576855] animate-pulse">
                    {lang === 'ar' ? 'بيجهّز الرد…' : 'Replying…'}
                  </span>
                </div>
              </div>
            )}

            {(activeSession?.messages.length ?? 0) <= 2 && !isChatLoading && (
              <div className="flex flex-col items-center text-center pt-10 sm:pt-16 pb-6">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src="/blink-ai-logo.png"
                  alt="BlinkAI"
                  className="w-14 h-14 rounded-full object-cover border border-[#384536]/30 shadow-sm"
                />
                <p className="mt-4 text-sm sm:text-base font-black text-[#243023]">
                  {lang === 'ar' ? 'اسأل عن حقلّك' : 'Ask about your field'}
                </p>
                <p className="mt-1 text-[11px] font-semibold text-[#7E907C]">
                  {lang === 'ar' ? 'بمصدرها — أو «غير متاح».' : 'Sourced — or “unavailable”.'}
                </p>
                <div className="mt-6 flex flex-wrap justify-center gap-2 w-full max-w-xl">
                  {QUICK_PROMPTS.map((prompt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleSendMessage(prompt)}
                      className="inline-flex items-center min-h-[44px] rounded-full bg-[#EDE6D9]/70 hover:bg-[#EDE6D9] text-[#384536] text-xs sm:text-sm font-bold px-4 active:scale-95 transition-all"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div ref={chatEndRef} />
          </div>
        </div>

        {/* Fixed Bottom Input Bar */}
        <div className="shrink-0 bg-[#FAF7F2] border-t border-[#384536]/15 p-3 sm:p-4 lg:p-5 shadow-lg z-20">
          {lastFailed && !isChatLoading && (
            <div className="max-w-4xl lg:max-w-5xl mx-auto mb-2 text-sm font-bold text-[#A8382B] flex items-center justify-between gap-2 flex-wrap" role="alert">
              <span>{lang === 'ar' ? 'مفيش رد على آخر سؤال.' : 'No reply to your last question.'}</span>
              <button
                type="button"
                className="px-3 py-1.5 rounded-full bg-[#EDE6D9] hover:bg-[#384536] hover:text-white text-[#243023] text-xs font-bold active:scale-95 transition-all"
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
            <div className="max-w-4xl lg:max-w-5xl mx-auto mb-2 text-sm font-bold text-[#A8382B]">
              {dictationError}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendMessage();
            }}
            className="max-w-4xl lg:max-w-5xl mx-auto flex items-center gap-2 lg:gap-3"
          >
            {/* 1. Push-to-talk voice button (batch, not live streaming) */}
            <button
              type="button"
              onClick={() => setIsVoiceOverlayOpen(true)}
              className="h-11 w-11 sm:w-auto lg:h-12 px-0 sm:px-3.5 lg:px-5 rounded-2xl bg-[#EDE6D9] hover:bg-[#384536] hover:text-[#FAF7F2] text-[#243023] border border-[#384536]/15 text-xs lg:text-sm font-black flex items-center justify-center gap-1.5 lg:gap-2 shadow-xs transition-all active:scale-95 shrink-0"
              title={lang === 'ar' ? 'محادثة صوتية بالضغط والتحدث (تسجيل دفعة واحدة)' : 'Push-to-talk voice chat (batch recording)'}
              aria-label={lang === 'ar' ? 'محادثة صوتية' : 'Voice chat'}
            >
              <VolumeIcon className="w-5 h-5" />
              <span className="hidden sm:inline">{lang === 'ar' ? 'صوت' : 'Voice'}</span>
            </button>

            {/* 2. Microphone Dictation Button (Speech to Text directly into input) */}
            <button
              type="button"
              onClick={handleToggleDictation}
              className={`h-11 w-11 lg:h-12 lg:w-12 rounded-2xl border text-sm lg:text-base transition-all active:scale-95 shrink-0 flex items-center justify-center ${
                isDictating
                  ? 'bg-[#A8382B] text-white animate-pulse border-[#A8382B] shadow-md ring-2 ring-[#A8382B]/30'
                  : 'bg-[#EDE6D9] text-[#384536] border-[#384536]/15 hover:bg-[#E3D9C9] shadow-xs'
              }`}
              title={isDictating ? (lang === 'ar' ? 'إيقاف التسجيل' : 'Stop Dictation') : (lang === 'ar' ? 'إملاء صوتي بالميكروفون' : 'Voice Dictation')}
              aria-label={isDictating ? (lang === 'ar' ? 'إيقاف الإملاء' : 'Stop dictation') : (lang === 'ar' ? 'إملاء صوتي' : 'Voice dictation')}
            >
              {isDictating ? <StopIcon className="w-5 h-5" /> : <MicIcon className="w-5 h-5" />}
            </button>

            {/* 3. Text Input Box */}
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder={isDictating ? (lang === 'ar' ? 'بيسمعك…' : 'Listening…') : (lang === 'ar' ? 'اسأل عن حقلّك…' : 'Ask about your field…')}
              disabled={isChatLoading}
              className="flex-1 h-11 lg:h-12 px-4 lg:px-5 rounded-2xl bg-white text-xs sm:text-sm lg:text-base font-medium text-[#243023] placeholder:text-[#7E907C] focus:outline-none focus:ring-2 focus:ring-[#384536] border border-[#384536]/15 shadow-sm min-w-0 disabled:opacity-60"
            />

            {/* 4. Send Message Button */}
            <button
              type="submit"
              disabled={isChatLoading || !inputText.trim()}
              className="h-11 lg:h-12 px-3.5 lg:px-5 rounded-2xl bg-[#384536] hover:bg-[#253024] disabled:opacity-40 text-[#FAF7F2] shadow-sm active:scale-95 transition-all shrink-0 flex items-center justify-center font-bold text-xs lg:text-sm"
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
