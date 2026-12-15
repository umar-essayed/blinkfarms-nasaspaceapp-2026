'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Language, ChatMessage } from '@/lib/types';
import MarkdownMessage, { AnimatedStreamingMessage } from '@/components/MarkdownMessage';
import { CheckIcon, LeafIcon, MenuIcon, MessageCircleIcon, MicIcon, PencilIcon, RefreshIcon, SatelliteIcon, SendIcon, SparklesIcon, StopIcon, TrashIcon, UserIcon, VolumeIcon, XIcon } from '@/components/Icons';
import LiveVoiceOverlay from '@/components/LiveVoiceOverlay';
import { useVoiceInput } from '@/lib/useVoiceInput';
import {
  cleanTextForSpeech,
  formatElapsed,
  pickVoice,
  readTtsAutoplay,
  writeTtsAutoplay,
} from '@/lib/voice';
import PwaInstallPrompt from '@/components/PwaInstallPrompt';
import ToolExecutionBadge from '@/components/ToolExecutionBadge';
import { DEMO_FIELDS,
  calculatePolygonAreaFeddan,
  polygonCentroid,
  type LatLon,
} from '@/lib/fieldPresets';
import {
  fieldCropLabel,
  parseFieldCrop,
  readAuthProfile,
  readCustomField,
  readFieldOwner,
  readLang,
  readSelectedPresetId,
  saveCustomField,
  selectSampleField,
  writeLang,
} from '@/lib/flow';
import { MobileNav, PageLoading } from '@/components/AppNav';
import { Alert } from '@/components/ui';
import { fmtDisplayDate } from '@/lib/i18n';
import { accountApi, csrfHeaders, type AccountField } from '@/lib/accountClient';
import { fetchLiveDecisionFromPython } from '@/lib/pythonBridgeClient';
import { bootFieldSelection, deviceSlotIsOthers } from '@/lib/fieldSync';
import {
  CHAT_LEGACY_KEYS,
  NO_FIELD,
  accountFieldKey,
  chatStorageKeys,
  customFieldKey,
  notesForField,
  ownerLangKey,
  ownerScopeKey,
  parseFieldSnapshot,
  parseMemoryNotes,
  readScopedClaimingLegacy,
  resolvePreferredLang,
  sampleFieldKey,
  sessionForField,
  shouldSendOnEnter,
  type FieldSnapshot,
  type MemoryNote,
} from '@/lib/chatScope';
import { areaUnitLabel, formatAreaValue, readAreaUnit } from '@/lib/units';
import { useAreaUnit } from '@/lib/useAreaUnit';
import { SETTINGS_EVENT, syncAccountSettings, updateSetting } from '@/lib/settingsClient';
import {
  applyAutoTitle,
  cleanManualTitle,
  displayChatTitle,
  resolveSessionTitle,
  type TitleSource,
} from '@/lib/chatTitle';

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
// Map local session id -> server conversation id. Scoped to the signed-in
// owner locally (the DB enforces ownership too): a leftover map from the
// previous user on this device must never attach their conversation.
function serverConversationId(owner: string | null, localId: string): string | null {
  if (!owner) return null;
  try {
    const raw = readScopedClaimingLegacy(
      localStorage,
      chatStorageKeys(owner).serverConversations,
      CHAT_LEGACY_KEYS.serverConversations
    );
    const map = JSON.parse(raw || '{}');
    return typeof map[localId] === 'string' ? map[localId] : null;
  } catch { return null; }
}
function rememberServerConversation(owner: string | null, localId: string, serverId: string) {
  if (!owner) return;
  try {
    const key = chatStorageKeys(owner).serverConversations;
    const map = JSON.parse(localStorage.getItem(key) || '{}');
    map[localId] = serverId;
    localStorage.setItem(key, JSON.stringify(map));
    localStorage.removeItem(chatCreateKeyStorageKey(owner, localId));
  } catch {}
}
// Idempotency-Key for the implicit server-conversation creation on a local
// session's first turn: minted once per (session + first message) and
// reused on retry, so a lost response cannot fork a duplicate conversation.
// Editing the first message mints a fresh key (different attempt).
function chatCreateKeyStorageKey(owner: string, localId: string): string {
  return `blinkfarms_chat_create_key:${owner}:${localId}`;
}
function conversationCreateHeaders(
  owner: string | null, localId: string, firstMessage: string
): Record<string, string> {
  if (!owner || serverConversationId(owner, localId)) return {};
  try {
    const storageKey = chatCreateKeyStorageKey(owner, localId);
    const stored = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (stored?.fingerprint === firstMessage && typeof stored?.key === 'string') {
      return { 'Idempotency-Key': stored.key };
    }
    const key = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `k-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(storageKey, JSON.stringify({ fingerprint: firstMessage, key }));
    return { 'Idempotency-Key': key };
  } catch {
    return {};
  }
}
// Mirror a title to the server conversation (owner-checked server-side).
// Best-effort: the local owner-scoped copy is what the UI shows, so a failed
// sync never blocks or renames anything on screen.
function syncServerTitle(owner: string | null, localId: string, title: string) {
  const serverId = serverConversationId(owner, localId);
  if (!serverId || !title) return;
  void fetch(`/api/conversations/${encodeURIComponent(serverId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ title }),
  }).catch(() => {});
}
// Western digits in both languages (ar-EG alone renders ١٢٣).
function stampTime(lang: Language): string {
  const d = new Date();
  const h24 = d.getHours();
  const h = String(h24 % 12 || 12).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const suffix = lang === 'ar' ? (h24 < 12 ? 'ص' : 'م') : h24 < 12 ? 'AM' : 'PM';
  return `${h}:${m} ${suffix}`;
}

interface FieldOption {
  snapshot: FieldSnapshot;
  polygon: LatLon[] | null;
}

function wizardFacts(wizard: unknown): FieldSnapshot['wizard'] {
  if (!wizard || typeof wizard !== 'object') return null;
  const w = wizard as Record<string, unknown>;
  const pick = (k: string) => (typeof w[k] === 'string' && w[k] ? (w[k] as string) : undefined);
  const facts = {
    previousCrop: pick('previousCrop'),
    soilType: pick('soilType'),
    irrigationType: pick('irrigationType'),
    subsoilIssue: pick('subsoilIssue'),
  };
  return Object.values(facts).some(Boolean) ? facts : null;
}

function accountFieldOption(field: AccountField): FieldOption {
  const polygon =
    Array.isArray(field.polygon) && field.polygon.length >= 3 ? (field.polygon as LatLon[]) : null;
  const centre = polygon ? polygonCentroid(polygon) : null;
  const { cropId, plantingDate } = parseFieldCrop(field.wizard);
  return {
    polygon,
    snapshot: {
      key: accountFieldKey(field.id),
      source: 'account',
      name: field.name || null,
      areaFeddan: field.areaFeddan ?? (polygon ? Number(calculatePolygonAreaFeddan(polygon).toFixed(2)) : null),
      lat: centre ? centre[0] : Number.isFinite(field.latitude) ? field.latitude : null,
      lon: centre ? centre[1] : Number.isFinite(field.longitude) ? field.longitude : null,
      cropId,
      plantingDate,
      accountFieldId: field.id,
      wizard: wizardFacts(field.wizard),
    },
  };
}

export interface ChatSession {
  id: string;
  /** '' while unnamed; the localized placeholder is display-only, never stored. */
  title: string;
  /** Manual titles are never overwritten by auto-naming. */
  titleSource?: TitleSource;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
  /** Field this conversation belongs to; context/history never cross fields. */
  fieldKey: string;
  field: FieldSnapshot;
}

export default function DedicatedChatPage() {
  const router = useRouter();
  const areaUnit = useAreaUnit();
  const [lang, setLang] = useState<Language>('ar');
  const [bootReady, setBootReady] = useState(false);
  const [lastFailed, setLastFailed] = useState<{ sessionId: string; text: string; turnKey: string; message: string } | null>(null);
  const [loadingElapsed, setLoadingElapsed] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const [owner, setOwner] = useState<string | null>(null);
  const ownerRef = useRef<string | null>(null);
  const [field, setField] = useState<FieldSnapshot>(NO_FIELD);
  const [fieldOptions, setFieldOptions] = useState<FieldOption[]>([]);
  const [fieldsError, setFieldsError] = useState(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(false); // Start collapsed so user sees active chat immediately
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>('');
  const [inputText, setInputText] = useState('');
  const [loadingSessionId, setLoadingSessionId] = useState<string | null>(null);
  const [centralMemory, setCentralMemory] = useState<MemoryNote[]>([]);
  const [isVoiceOverlayOpen, setIsVoiceOverlayOpen] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  // Memory facts the user has confirmed/rejected (persisted decisions).
  const [memoryDecisions, setMemoryDecisions] = useState<Record<string, 'confirmed' | 'rejected'>>({});
  // Inline rename (header): which session, and the draft text.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const renameCancelledRef = useRef(false);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const [voiceNotice, setVoiceNotice] = useState<{ text: string; kind: 'error' | 'info'; retry: boolean } | null>(null);
  const [ttsAutoplay, setTtsAutoplay] = useState(false);
  const ttsAutoplayRef = useRef(false);
  // Auto-speak: account setting with device copy (lib/settings.ts).
  // Sync on open restores it (and language) from the account.
  useEffect(() => {
    const on = readTtsAutoplay(window.localStorage);
    ttsAutoplayRef.current = on;
    setTtsAutoplay(on);
    void syncAccountSettings().then((resolved) => {
      if (resolved?.ttsAutoplay !== null && resolved?.ttsAutoplay !== undefined) {
        ttsAutoplayRef.current = resolved.ttsAutoplay;
        setTtsAutoplay(resolved.ttsAutoplay);
      }
      if (resolved?.lang) {
        setLang(resolved.lang);
        document.documentElement.lang = resolved.lang;
        document.documentElement.dir = resolved.lang === 'ar' ? 'rtl' : 'ltr';
      }
    });
    const onSettings = (e: Event) => {
      const detail = (e as CustomEvent).detail as
        | { lang?: Language; ttsAutoplay?: boolean | null }
        | undefined;
      if (detail?.lang) setLang(detail.lang);
      if (typeof detail?.ttsAutoplay === 'boolean') {
        ttsAutoplayRef.current = detail.ttsAutoplay;
        setTtsAutoplay(detail.ttsAutoplay);
      }
    };
    window.addEventListener(SETTINGS_EVENT, onSettings);
    return () => window.removeEventListener(SETTINGS_EVENT, onSettings);
  }, []);
  const toggleTtsAutoplay = () => {
    const next = !ttsAutoplayRef.current;
    ttsAutoplayRef.current = next;
    setTtsAutoplay(next);
    writeTtsAutoplay(window.localStorage, next);
    updateSetting({ ttsAutoplay: next });
    if (!next && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch {}
      setSpeakingMessageId(null);
    }
  };
  // Stop any speech when leaving the chat page.
  useEffect(() => () => {
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
  }, []);

  // Push-to-talk dictation: Web Speech API first (free, Chrome/Edge, needs
  // internet), recorder upload to /api/voice/transcribe as fallback. The
  // transcript lands in the input for review — it is never auto-sent.
  // Permission is requested only on this button press. See useVoiceInput.
  const dictation = useVoiceInput({
    lang,
    headers: authHeaders,
    onFinal: (text) => {
      setVoiceNotice(null);
      setInputText((prev) => (prev ? `${prev} ${text}` : text));
      composerRef.current?.focus();
    },
    onError: (message, kind) => {
      setVoiceNotice({ text: message, kind: 'error', retry: kind !== 'aborted' });
    },
    onNotice: (message) => setVoiceNotice({ text: message, kind: 'info', retry: false }),
  });
  const isDictating = dictation.phase === 'recording' || dictation.phase === 'requesting';

  // Field context comes from the active session's bound snapshot (name,
  // crop, planting date, coords as entered/stored for THAT field) plus —
  // for the device-drawn field only — the wizard answers and field-memory
  // overrides stored on this device. Anything not stored stays omitted
  // (= unavailable to the model and tools), never a planted default.
  const [wizardData, setWizardData] = useState<any>(null);
  const [fieldMemoryOverrides, setFieldMemoryOverrides] = useState<any>(null);
  const sessionsRef = useRef<ChatSession[]>([]);
  sessionsRef.current = sessions;
  const promptHandledRef = useRef(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const persistSessions = (next: ChatSession[]) => {
    const o = ownerRef.current;
    if (!o) return; // no owner identity: in-memory only, never a shared key
    try {
      localStorage.setItem(chatStorageKeys(o).sessions, JSON.stringify(next));
    } catch {}
  };

  const buildFieldContext = (snap: FieldSnapshot = field) => {
    const ctx: Record<string, any> = { areaUnit: readAreaUnit() };
    if (snap.source === 'none') return ctx;
    if (snap.name) ctx.fieldName = snap.name;
    if (snap.areaFeddan !== null) ctx.areaFeddan = snap.areaFeddan;
    if (snap.lat !== null && snap.lon !== null) { ctx.lat = snap.lat; ctx.lon = snap.lon; }
    if (snap.cropId) ctx.currentCropId = snap.cropId;
    if (snap.plantingDate) ctx.plantingDate = snap.plantingDate;
    if (snap.accountFieldId) ctx.fieldId = snap.accountFieldId;
    // Wizard facts: the account field's own blob, or device answers for the
    // device/sample field. Never another field's answers.
    const facts = snap.wizard ?? (snap.source !== 'account' ? wizardData : null);
    if (facts) {
      if (facts.previousCrop) ctx.previousCrop = facts.previousCrop;
      if (facts.soilType) ctx.soilType = facts.soilType;
      if (facts.irrigationType) ctx.irrigationType = facts.irrigationType;
      if (facts.subsoilIssue === 'hardpan') ctx.hardpanDetected = true;
      else if (facts.subsoilIssue) ctx.hardpanDetected = false;
      if (facts.subsoilIssue === 'salinity') ctx.salinityRiskLevel = 'moderate';
    }
    // Overrides describe the device-drawn field only.
    if (snap.source === 'custom' && fieldMemoryOverrides && typeof fieldMemoryOverrides === 'object') {
      ctx.fieldMemory = fieldMemoryOverrides;
      if (typeof fieldMemoryOverrides.salinityRiskLevel === 'string') {
        ctx.salinityRiskLevel = fieldMemoryOverrides.salinityRiskLevel;
      }
      if (typeof fieldMemoryOverrides.hardpanDetected === 'boolean') {
        ctx.hardpanDetected = fieldMemoryOverrides.hardpanDetected;
      }
    }
    return ctx;
  };

  // The field currently selected on this device, as a snapshot. A device
  // field tagged to a different owner is ignored entirely (hand-over leak).
  const deviceFieldSnapshot = (ownerKey: string | null, effectiveLang: Language): FieldOption => {
    const selected = readSelectedPresetId();
    if (selected && selected !== 'custom') {
      const preset = DEMO_FIELDS.find((f) => f.id === selected);
      if (preset) {
        return {
          polygon: preset.polygonBoundary as LatLon[],
          snapshot: {
            key: sampleFieldKey(preset.id),
            source: 'sample',
            name: effectiveLang === 'en' ? preset.nameEn : preset.nameAr,
            areaFeddan: Number(calculatePolygonAreaFeddan(preset.polygonBoundary).toFixed(2)),
            lat: Array.isArray(preset.coordinates) ? preset.coordinates[0] : null,
            lon: Array.isArray(preset.coordinates) ? preset.coordinates[1] : null,
            // Sample assumed crop is labelled sample data; no planting date.
            cropId: preset.assumedCropId || null,
            plantingDate: null,
            accountFieldId: null,
            wizard: null,
          },
        };
      }
    }
    if (selected === 'custom') {
      const tag = readFieldOwner();
      if (tag && ownerKey && tag !== ownerKey) return { snapshot: NO_FIELD, polygon: null };
      const stored = readCustomField();
      if (stored.kind === 'ok') {
        const centre = polygonCentroid(stored.field.polygon);
        return {
          polygon: stored.field.polygon,
          snapshot: {
            key: stored.field.accountFieldId
              ? accountFieldKey(stored.field.accountFieldId)
              : customFieldKey(stored.field.name, stored.field.polygon),
            source: stored.field.accountFieldId ? 'account' : 'custom',
            name: stored.field.name,
            areaFeddan: stored.field.storedAreaFeddan ??
              Number(calculatePolygonAreaFeddan(stored.field.polygon).toFixed(2)),
            lat: centre ? centre[0] : null,
            lon: centre ? centre[1] : null,
            cropId: stored.field.cropId,
            plantingDate: stored.field.plantingDate,
            accountFieldId: stored.field.accountFieldId,
            wizard: null,
          },
        };
      }
    }
    return { snapshot: NO_FIELD, polygon: null };
  };

  const makeSession = (snap: FieldSnapshot, currentLang: Language): ChatSession => ({
    id: `session_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    title: '',
    titleSource: 'auto',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    messages: [{
      id: `welcome_${Date.now()}`,
      sender: 'assistant',
      // Rendered in the current language at display time (see message list);
      // the stored copy is only history context.
      content: currentLang === 'ar' ? 'أهلاً بك! كيف أساعدك اليوم؟' : 'Welcome! How can I help today?',
      timestamp: stampTime(currentLang),
    }],
    fieldKey: snap.key,
    field: snap,
  });

  // Initialize: owner-scoped sessions/notes, field-bound context.
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth >= 1024) {
      setIsSidebarOpen(true);
    }
    const profile = readAuthProfile();
    const ownerKey = ownerScopeKey(profile);
    // The signed-in account's saved language wins over the device language,
    // so switching accounts on one device restores each account's choice.
    const effectiveLang: Language = resolvePreferredLang(
      ownerKey ? localStorage.getItem(ownerLangKey(ownerKey)) : null,
      readLang()
    );
    setLang(effectiveLang);
    document.documentElement.lang = effectiveLang;
    document.documentElement.dir = effectiveLang === 'ar' ? 'rtl' : 'ltr';
    if (!profile) {
      router.replace('/login?next=%2Fchat');
      return;
    }
    ownerRef.current = ownerKey;
    setOwner(ownerKey);
    // bootReady flips after field resolution below (no ghost flash).

    if (ownerKey) {
      const keys = chatStorageKeys(ownerKey);
      setCentralMemory(parseMemoryNotes(
        readScopedClaimingLegacy(localStorage, keys.centralMemory, CHAT_LEGACY_KEYS.centralMemory)
      ));
      try {
        const decisions = JSON.parse(
          readScopedClaimingLegacy(localStorage, keys.decisions, CHAT_LEGACY_KEYS.decisions) || '{}'
        );
        if (decisions && typeof decisions === 'object') setMemoryDecisions(decisions);
      } catch {}
    }
    try {
      const overrides = JSON.parse(localStorage.getItem('blinkfarms_field_memory_overrides') || 'null');
      if (overrides && typeof overrides === 'object') setFieldMemoryOverrides(overrides);
    } catch {}
    try {
      const w = JSON.parse(localStorage.getItem('blinkfarms_wizard_answers') || 'null');
      if (w && typeof w === 'object') setWizardData(w);
    } catch {}

    // Field resolution by the shared boot rule (fieldSync): owned
    // device field refreshed from its record / ghost-cleaned when
    // deleted elsewhere → newest account field → sample only when
    // confirmed field-less → no field. Another user's device field is
    // never shown and never overwritten. Boot waits for this (bounded
    // by the fetch timeout) so no ghost/previous-user field flashes.
    void (async () => {
      const { decision, accountFields } = await bootFieldSelection({
        allowSampleFallback: false,
      });
      const device = deviceFieldSnapshot(ownerKey, effectiveLang);
      const initial: FieldOption =
        decision.kind === 'account'
          ? accountFieldOption(decision.field)
          : decision.kind === 'device' && decision.accountField
            ? accountFieldOption(decision.accountField)
            : decision.kind === 'device'
              ? device
              : decision.kind === 'sample' && decision.presetId
                ? (() => {
                    const preset = DEMO_FIELDS.find(
                      (f) => f.id === decision.presetId);
                    return preset
                      ? {
                          polygon: preset.polygonBoundary as LatLon[],
                          snapshot: {
                            key: sampleFieldKey(preset.id),
                            source: 'sample' as const,
                            name: effectiveLang === 'en'
                              ? preset.nameEn : preset.nameAr,
                            areaFeddan: Number(
                              calculatePolygonAreaFeddan(
                                preset.polygonBoundary).toFixed(2)),
                            lat: preset.coordinates[0],
                            lon: preset.coordinates[1],
                            cropId: preset.assumedCropId || null,
                            plantingDate: null,
                            accountFieldId: null,
                            wizard: null,
                          },
                        }
                      : { snapshot: NO_FIELD, polygon: null };
                  })()
                : { snapshot: NO_FIELD, polygon: null };
      setField(initial.snapshot);

      // r13 warm-up: opening the chat quietly starts this field's cold
      // decision fetch in idle time, so the dashboard (or a field-status
      // question here) reads the declared-age cache instead of waiting
      // on slow sources. Fire-and-forget, nothing shown, failure silent.
      const snap = initial.snapshot;
      if (
        typeof snap.lat === 'number' && Number.isFinite(snap.lat) &&
        typeof snap.lon === 'number' && Number.isFinite(snap.lon)
      ) {
        const warm = () => {
          void fetchLiveDecisionFromPython({
            lat: snap.lat as number,
            lon: snap.lon as number,
            areaFeddan: snap.areaFeddan ?? undefined,
            cropId: snap.cropId ?? undefined,
            plantingDate: snap.plantingDate ?? undefined,
            polygonBoundary: initial.polygon ?? undefined,
          }).catch(() => undefined);
        };
        if ('requestIdleCallback' in window) {
          window.requestIdleCallback(warm, { timeout: 3000 });
        } else {
          setTimeout(warm, 800);
        }
      }

      // Switcher options: every account field, plus the device/sample
      // field when it is not already one of them.
      if (accountFields === null) {
        setFieldsError(true);
        setFieldOptions(
          initial.snapshot.source === 'none' ? [] : [initial]);
      } else {
        const options = accountFields.map(accountFieldOption);
        const extra =
          initial.snapshot.source === 'custom' ||
          initial.snapshot.source === 'sample'
            ? [initial]
            : [];
        setFieldOptions([...options, ...extra]);
      }

      // Load this owner's sessions; legacy unbound sessions bind to the
      // field selected now (they predate field binding — best effort).
      // Sessions bound to an account field that no longer exists are
      // unlinked (messages/title retained, field context removed) —
      // the local mirror of the server's ON DELETE SET NULL.
      let loaded: ChatSession[] = [];
      if (ownerKey) {
        try {
          const raw = readScopedClaimingLegacy(
            localStorage, chatStorageKeys(ownerKey).sessions, CHAT_LEGACY_KEYS.sessions
          );
          const parsed = JSON.parse(raw || '[]');
          if (Array.isArray(parsed)) {
            loaded = parsed
              .filter((x) => x && typeof x.id === 'string' && Array.isArray(x.messages))
              .map((x) => ({
                ...x,
                ...resolveSessionTitle(x),
                messages: x.messages.filter((m: ChatMessage) => {
                  const text = (m.content || '').trim().toLowerCase();
                  return text !== 'موسيقى' && text !== '[موسيقى]' && text !== 'music' && text !== '[music]' && text.length > 0;
                }),
                fieldKey: typeof x.fieldKey === 'string' && x.fieldKey ? x.fieldKey : initial.snapshot.key,
                field: x.field ? parseFieldSnapshot(x.field) : initial.snapshot,
              }));
          }
        } catch {}
      }
      if (accountFields !== null) {
        const liveIds = new Set(accountFields.map((f) => f.id));
        loaded = loaded.map((x) => {
          const boundId = x.field?.accountFieldId ??
            (x.fieldKey.startsWith('account:')
              ? x.fieldKey.slice('account:'.length)
              : null);
          return boundId && !liveIds.has(boundId)
            ? { ...x, fieldKey: NO_FIELD.key, field: { ...NO_FIELD } }
            : x;
        });
      }
      // Refresh snapshots bound to the current field with its live data;
      // a device-key session for a field that now has an account id
      // rebinds to the account identity.
      loaded = loaded.map((x) =>
        x.fieldKey === initial.snapshot.key ||
        (decision.kind === 'device' && x.fieldKey === device.snapshot.key)
          ? { ...x, fieldKey: initial.snapshot.key, field: initial.snapshot }
          : x
      );
      if (loaded.length === 0) {
        loaded = [makeSession(initial.snapshot, effectiveLang)];
      }
      // Only sessions without user messages rebind to the adopted field;
      // a contextless conversation with history is never re-attributed.
      const existing = sessionForField(loaded, initial.snapshot.key);
      if (!existing && initial.snapshot.source !== 'none') {
        const rebound = loaded.map((x) =>
          x.fieldKey === NO_FIELD.key &&
          !x.messages.some((m) => m.sender === 'user')
            ? { ...x, fieldKey: initial.snapshot.key, field: initial.snapshot }
            : x
        );
        if (sessionForField(rebound, initial.snapshot.key)) {
          loaded = rebound;
        } else {
          loaded = [makeSession(initial.snapshot, effectiveLang), ...loaded];
        }
      }
      setSessions(loaded);
      persistSessions(loaded);
      const active =
        sessionForField(loaded, initial.snapshot.key) || loaded[0];
      setActiveSessionId(active.id);
      if (active.fieldKey !== initial.snapshot.key) setField(active.field);
      setBootReady(true);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-injected prompt (?prompt=): handled exactly once, then stripped
  // from the URL so switching sessions/fields can never resend it.
  useEffect(() => {
    if (typeof window === 'undefined' || promptHandledRef.current || !activeSessionId) return;
    const urlParams = new URLSearchParams(window.location.search);
    const incomingPrompt = urlParams.get('prompt');
    if (!incomingPrompt || !incomingPrompt.trim()) return;
    promptHandledRef.current = true;
    urlParams.delete('prompt');
    const qs = urlParams.toString();
    window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''));
    const timer = setTimeout(() => { void handleSendMessage(incomingPrompt); }, 600);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSessionId]);

  const createNewSession = (currentLang: Language = lang, snap: FieldSnapshot = field) => {
    const newSession = makeSession(snap, currentLang);
    setSessions((prev) => {
      const next = [newSession, ...prev];
      persistSessions(next);
      return next;
    });
    setActiveSessionId(newSession.id);
    return newSession;
  };

  // Switch the chat to another field: context, history, notes, and the
  // server conversation all follow the field-bound session. The device
  // copy is synced the same way the fields page does it.
  const switchField = (option: FieldOption) => {
    const snap = option.snapshot;
    if (snap.key === field.key) return;
    if ((snap.source === 'account' || snap.source === 'custom') && option.polygon) {
      // Refuses silently while the slot belongs to another user: the
      // switch then lives in memory only, their copy untouched.
      saveCustomField({
        name: snap.name || (lang === 'ar' ? 'حقلّي' : 'My field'),
        polygon: option.polygon,
        areaFeddan: snap.areaFeddan ?? calculatePolygonAreaFeddan(option.polygon),
        cropId: snap.cropId,
        plantingDate: snap.plantingDate,
        accountFieldId: snap.accountFieldId,
      });
    } else if (snap.source === 'sample' && !deviceSlotIsOthers()) {
      selectSampleField(snap.key.replace(/^sample:/, ''));
    }
    setField(snap);
    setInputText('');
    setLastFailed(null);
    setVoiceNotice(null);
    const existing = sessionForField(sessionsRef.current, snap.key);
    if (existing) {
      // Refresh the snapshot with the field's current crop/date.
      setSessions((prev) => {
        const next = prev.map((x) => (x.id === existing.id ? { ...x, field: snap } : x));
        persistSessions(next);
        return next;
      });
      setActiveSessionId(existing.id);
    } else {
      createNewSession(lang, snap);
    }
  };

  const selectSession = (session: ChatSession) => {
    if (session.fieldKey !== field.key) {
      const option = fieldOptions.find((o) => o.snapshot.key === session.fieldKey);
      if (option) {
        switchField(option);
        // The clicked session wins over switchField's most-recent pick, and
        // its snapshot refreshes to the field's current crop/date.
        setSessions((prev) => {
          const next = prev.map((x) =>
            x.id === session.id ? { ...x, field: option.snapshot } : x
          );
          persistSessions(next);
          return next;
        });
      } else {
        setField(session.field);
      }
    }
    setActiveSessionId(session.id);
    if (window.innerWidth < 768) setIsSidebarOpen(false);
  };

  const activeSession = sessions.find((s) => s.id === activeSessionId) || sessions[0];
  const isChatLoading = loadingSessionId !== null && loadingSessionId === activeSession?.id;

  // Elapsed seconds while waiting: a live-data reply can take ~7s, and a
  // frozen «بيجهّز الرد…» reads as stuck (r12).
  useEffect(() => {
    if (!loadingSessionId) { setLoadingElapsed(0); return; }
    const t0 = Date.now();
    const iv = setInterval(() => setLoadingElapsed(Math.floor((Date.now() - t0) / 1000)), 500);
    return () => clearInterval(iv);
  }, [loadingSessionId]);

  // Auto-scroll only when already near the bottom; never yank the view
  // away from someone reading an earlier reply (r12).
  useEffect(() => {
    if (nearBottomRef.current) {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      setShowJump(false);
    } else if (activeSession?.messages.length) {
      setShowJump(true);
    }
  }, [activeSession?.messages, isChatLoading]);

  // Composer grows with Shift+Enter lines, capped (then it scrolls).
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [inputText]);

  // Tab title follows the UI language (chat page only).
  useEffect(() => {
    document.title = lang === 'ar' ? 'المساعد · BlinkFarms' : 'Assistant · BlinkFarms';
  }, [lang]);


  const startRename = (session: ChatSession, e?: React.MouseEvent) => {
    e?.stopPropagation();
    selectSession(session);
    renameCancelledRef.current = false;
    setRenameDraft(session.title);
    setRenamingId(session.id);
  };

  const cancelRename = () => {
    // Guard: the blur that follows unmounting the input must not save.
    renameCancelledRef.current = true;
    setRenamingId(null);
  };

  const commitRename = () => {
    if (!renamingId || renameCancelledRef.current) return;
    const cleaned = cleanManualTitle(renameDraft);
    setRenamingId(null);
    if (!cleaned) return; // empty draft cancels; the old name stays
    setSessions((prev) => {
      const next = prev.map((x) =>
        x.id === renamingId
          ? { ...x, title: cleaned, titleSource: 'manual' as TitleSource, updatedAt: new Date().toISOString() }
          : x
      );
      persistSessions(next);
      return next;
    });
    syncServerTitle(ownerRef.current, renamingId, cleaned);
  };
  const handleDeleteSession = (sessionIdToDelete: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const remaining = sessionsRef.current.filter((x) => x.id !== sessionIdToDelete);
    setSessions(remaining);
    persistSessions(remaining);
    if (activeSessionId === sessionIdToDelete) {
      const next = sessionForField(remaining, field.key) || remaining[0];
      if (next) {
        setActiveSessionId(next.id);
        if (next.fieldKey !== field.key) setField(next.field);
      } else {
        createNewSession();
      }
    }
  };

  // Contextual starters (r12): with a field, the four questions the brain
  // can actually answer for it; without one, questions that work anyway.
  const QUICK_PROMPTS = field.source === 'none'
    ? lang === 'ar'
      ? ['يعني إيه NDVI؟', 'امتى أزرع القمح؟', 'إزاي أعالج انضغاط باطن التربة؟', 'تقدر تعمل إيه؟']
      : ['What is NDVI?', 'When do I plant wheat?', 'Fix subsoil compaction?', 'What can you do?']
    : lang === 'ar'
      ? [
          'أروي النهاردة ولا لأ؟',
          'إيه حالة حقلّي دلوقتي؟',
          'إيه بدائل الدورة بعد محصولي؟',
          'طقس حقلّي مناسب للرش؟',
        ]
      : [
          'Should I irrigate today?',
          'How is my field doing?',
          'Rotation after my crop?',
          'Safe to spray today?',
        ];
  // Follow-ups under the latest reply, minus the question just asked.
  const FOLLOW_UPS = (lang === 'ar'
    ? ['أروي النهاردة ولا لأ؟', 'إيه حالة حقلّي دلوقتي؟', 'إيه بدائل الدورة بعد محصولي؟', 'حالة العطش والرطوبة؟']
    : ['Should I irrigate today?', 'How is my field doing?', 'Rotation after my crop?', 'Thirst and moisture status?']
  ).filter((q) => {
    const lastUser = [...(activeSession?.messages || [])].reverse().find((m) => m.sender === 'user');
    return !lastUser || lastUser.content !== q;
  }).slice(0, 3);

  const handleVoiceNewMessage = (userText: string, assistantReply: string) => {
    const sessionId = activeSession?.id;
    if (!sessionId) return;
    const stamp = () => stampTime(lang);
    setSessions((prev) => {
      const next = prev.map((x) => {
        if (x.id !== sessionId) return x;
        return {
          ...applyAutoTitle(x, userText),
          updatedAt: new Date().toISOString(),
          messages: [
            ...x.messages,
            { id: `u_${Date.now()}`, sender: 'user' as const, content: userText, timestamp: stamp() },
            { id: `bot_${Date.now() + 1}`, sender: 'assistant' as const, content: assistantReply, timestamp: stamp() },
          ],
        };
      });
      persistSessions(next);
      return next;
    });
  };

  // TTS via speechSynthesis (free, device voice — quality is the device's,
  // never claimed natural). Tap again to stop.
  const handleSpeakMessage = (msgId: string, text: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setVoiceNotice({
        text: lang === 'ar'
          ? 'قراءة الرد بصوت مش مدعومة في المتصفح ده.'
          : 'Reading replies aloud is not supported in this browser.',
        kind: 'error',
        retry: false,
      });
      return;
    }
    const synth = window.speechSynthesis;
    if (speakingMessageId === msgId) {
      try { synth.cancel(); } catch {}
      setSpeakingMessageId(null);
      return;
    }
    const clean = cleanTextForSpeech(text);
    if (!clean) return;
    try {
      synth.cancel();
      synth.resume();
    } catch {}
    setSpeakingMessageId(msgId);
    const speakLang = /[\u0600-\u06FF]/.test(clean) ? 'ar' : lang;
    const utterance = new SpeechSynthesisUtterance(clean);
    utterance.lang = speakLang === 'ar' ? 'ar-EG' : 'en-US';
    utterance.rate = 1.0;
    utterance.pitch = 1.0;
    const done = () => {
      setSpeakingMessageId((prev) => (prev === msgId ? null : prev));
      delete (window as any).__activeChatUtterance;
    };
    utterance.onend = done;
    utterance.onerror = done;
    // Keep a reference so Chrome does not GC the utterance mid-speech.
    (window as any).__activeChatUtterance = utterance;
    const speakNow = () => {
      const voice = pickVoice(synth.getVoices(), speakLang);
      if (voice) utterance.voice = voice;
      try {
        synth.speak(utterance);
      } catch (e) {
        console.warn('SpeechSynthesis speak failed', e);
        done();
      }
    };
    if (synth.getVoices().length > 0) {
      speakNow();
    } else {
      // Voices load async in Chrome; wait briefly, then speak regardless
      // (the utterance lang still guides the default voice). Listening with
      // addEventListener instead of overwriting onvoiceschanged.
      let spoken = false;
      const once = () => {
        if (spoken) return;
        spoken = true;
        speakNow();
      };
      synth.addEventListener('voiceschanged', once, { once: true });
      setTimeout(once, 400);
    }
  };

  const mintTurnKey = () =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `t-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

  const cancelSend = () => {
    abortRef.current?.abort();
  };

  const handleSendMessage = async (textToSend?: string, opts?: { appendUser?: boolean; turnKey?: string }) => {
    const q = (textToSend ?? inputText).trim();
    const session = activeSession;
    if (!q || !session || loadingSessionId === session.id) return;
    // Capture session + field now: switching field/session mid-flight must
    // not move this turn's context, history, or reply to another field.
    const sessionId = session.id;
    const snap = session.field;
    const appendUser = opts?.appendUser !== false;
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      sender: 'user',
      content: q,
      timestamp: stampTime(lang),
    };
    const currentMessages = appendUser ? [...session.messages, userMsg] : session.messages;
    // Name the chat from its first meaningful message, immediately (before
    // the reply lands). Greeting-only keeps the placeholder; a manual or
    // already-derived title is never overwritten.
    const named = applyAutoTitle(session, q);
    const newlyNamed = named.title !== session.title ? named.title : null;
    setSessions((prev) => {
      const next = prev.map((x) => x.id === sessionId ? {
        ...applyAutoTitle(x, q),
        updatedAt: new Date().toISOString(),
        messages: appendUser ? currentMessages : x.messages,
      } : x);
      persistSessions(next);
      return next;
    });
    if (appendUser && textToSend === undefined) setInputText('');
    setLastFailed(null);
    setLoadingSessionId(sessionId);
    nearBottomRef.current = true;
    // One turn key per attempt, reused verbatim on retry so the server
    // stores the question once even after a lost response (r12).
    const turnKey = opts?.turnKey || mintTurnKey();
    const controller = new AbortController();
    abortRef.current = controller;

    const appendBotMessage = (content: string, extra: Partial<ChatMessage> = {}) => {
      const botMsg: ChatMessage = {
        id: `bot_${Date.now()}`,
        sender: 'assistant',
        content,
        timestamp: stampTime(lang),
        ...extra,
      };
      setSessions((prev) => {
        const next = prev.map((x) =>
          x.id === sessionId
            ? { ...x, updatedAt: new Date().toISOString(), messages: [...x.messages, botMsg] }
            : x
        );
        persistSessions(next);
        return next;
      });
      return botMsg.id;
    };

    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json', ...authHeaders(),
          'x-chat-turn-key': turnKey,
          ...conversationCreateHeaders(ownerRef.current, sessionId, q),
        },
        body: JSON.stringify({
          message: q,
          conversationId: serverConversationId(ownerRef.current, sessionId),
          fieldId: snap.accountFieldId,
          lang,
          // Only notes confirmed on THIS field travel with it.
          centralMemory: notesForField(centralMemory, snap.key),
          history: currentMessages.map((m) => ({
            role: m.sender === 'assistant' ? 'assistant' : 'user',
            content: m.content || '',
          })),
          context: buildFieldContext(snap),
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (data.conversationId) rememberServerConversation(ownerRef.current, sessionId, data.conversationId);
      // The server conversation may have been created by an earlier
      // greeting (title ''); mirror the name this turn derived.
      if (newlyNamed) syncServerTitle(ownerRef.current, sessionId, newlyNamed);
      // A non-OK response (e.g. 503, 429, 401) is shown as an error — never
      // rendered as a normal assistant reply, and nothing is harvested.
      if (!res.ok || !data.reply) {
        // Failure lives in the retry bar only — never as a fake assistant
        // bubble polluting the thread and the model history (r12).
        const message =
          res.status === 429
            ? lang === 'ar' ? 'طلبات كتير بسرعة — استنى دقيقة وحاول تاني.' : 'Too many requests — wait a minute and retry.'
            : res.status === 401 || res.status === 403
              ? lang === 'ar' ? 'الجلسة انتهت — سجّل دخولك تاني.' : 'Session expired — sign in again.'
              : lang === 'ar' ? 'مفيش رد على آخر سؤال.' : 'No reply to your last question.';
        setLastFailed({ sessionId, text: q, turnKey, message });
        return;
      }
      const learnedList: string[] = Array.isArray(data.learnedMemory)
        ? data.learnedMemory.filter((x: any) => typeof x === 'string').slice(0, 3)
        : [];
      const rawBotReply = String(data.reply).replace(/\[MEMORY:[^\]]+\]/g, '').trim();
      const botMsgId = appendBotMessage(rawBotReply, {
        toolsUsed: data.invokedTools || [],
        learnedMemory: learnedList,
      });
      if (ttsAutoplayRef.current) handleSpeakMessage(botMsgId, rawBotReply);
    } catch (err: any) {
      const cancelled = err?.name === 'AbortError';
      setLastFailed({
        sessionId, text: q, turnKey,
        message: cancelled
          ? lang === 'ar' ? 'وقفت الرد. السؤال محفوظ — حاول تاني لما تحب.' : 'Reply stopped. Your question is saved — retry anytime.'
          : lang === 'ar' ? 'تعذر الاتصال بالخادم. تحقق من الإنترنت وحاول تاني.' : 'Could not reach the server. Check your connection and try again.',
      });
      if (!cancelled) console.error('Chat error:', err);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLoadingSessionId((prev) => (prev === sessionId ? null : prev));
    }
  };

  const copyMessage = async (msgId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(msgId);
      setTimeout(() => setCopiedId((prev) => (prev === msgId ? null : prev)), 2000);
    } catch {
      setVoiceNotice({
        text: lang === 'ar' ? 'النسخ مش متاح في المتصفح ده.' : 'Copy is not available in this browser.',
        kind: 'error', retry: false,
      });
    }
  };

  // Confirm/reject a proposed memory fact. Confirmed facts live only in this
  // browser's localStorage (not server Field Memory), capped at 20 items.
  const handleMemoryDecision = (item: string, decision: 'confirmed' | 'rejected') => {
    const nextDecisions = { ...memoryDecisions, [item]: decision };
    setMemoryDecisions(nextDecisions);
    if (ownerRef.current) {
      try {
        localStorage.setItem(chatStorageKeys(ownerRef.current).decisions, JSON.stringify(nextDecisions));
      } catch {}
    }
    if (decision === 'confirmed') {
      // Tag the note with the field it was confirmed on; it is only ever
      // sent with that field again.
      setCentralMemory((prev) => {
        const next = prev.some((n) => n.text === item)
          ? prev
          : [...prev, { text: item, fieldKey: field.key }].slice(-20);
        if (ownerRef.current) {
          try {
            localStorage.setItem(chatStorageKeys(ownerRef.current).centralMemory, JSON.stringify(next));
          } catch {}
        }
        return next;
      });
    }
  };

  if (!bootReady) return <PageLoading lang={lang} />;

  return (
    <div
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="fixed inset-0 w-full h-[100dvh] max-h-[100dvh] overflow-hidden bg-[#F8F5EE] text-[#243023] font-sans select-none flex max-md:pb-24"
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
        } z-[2100] md:z-50 flex flex-col justify-between bg-[#FAF7F2] border-x border-[#384536]/10 transition-all duration-300 ease-in-out shrink-0 overflow-hidden ${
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
              <Link href="/dashboard" className="flex min-h-11 items-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/blink-ai-logo.png" alt="BlinkAI" className="w-8 h-8 rounded-full object-cover border border-[#384536]/30 shadow-sm" />
                <span className="font-black text-sm text-[#243023]">BlinkAI</span>
              </Link>
              <button
                onClick={() => setIsSidebarOpen(false)}
                aria-label={lang === 'ar' ? 'إغلاق المحادثات' : 'Close chats'}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-xl hover:bg-[#EDE6D9] text-[#576855] text-xs font-bold"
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
              className="w-full min-h-11 py-2.5 px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm flex items-center justify-center gap-2 active:scale-95 transition-all"
            >
              <span className="text-base font-bold" aria-hidden="true">+</span>
              <span>{lang === 'ar' ? 'محادثة جديدة' : 'New Chat'}</span>
            </button>
          </div>

          {/* Sessions List */}
          <div className="flex-1 overflow-y-auto py-2.5 space-y-1.5 scrollbar-none">
            <span className="text-[11px] font-bold text-[#7E907C] px-2 block mb-1">
              {lang === 'ar' ? 'المحادثات' : 'Chats'}
            </span>

            {sessions.length === 0 && (
              <p className="px-2 py-2 text-[11px] font-bold text-[#7E907C] leading-relaxed">
                {lang === 'ar' ? 'مفيش محادثات لسه.' : 'No chats yet.'}
              </p>
            )}
            {sessions.map((s) => (
              <div
                key={s.id}
                role="button"
                tabIndex={0}
                aria-current={activeSessionId === s.id ? 'true' : undefined}
                aria-label={displayChatTitle(s.title, lang)}
                onClick={() => selectSession(s)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectSession(s); }
                }}
                className={`group flex items-center justify-between p-2.5 rounded-xl cursor-pointer text-xs font-semibold transition-all focus:outline-none focus:ring-2 focus:ring-[#384536] ${
                  activeSessionId === s.id
                    ? 'bg-[#EDE6D9] text-[#384536] border border-[#384536]/15 font-bold shadow-xs'
                    : 'hover:bg-[#EDE6D9]/50 text-[#576855]'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <MessageCircleIcon className="w-4 h-4 shrink-0" />
                  <span className="min-w-0">
                    <bdi
                      className="truncate text-xs block"
                      title={displayChatTitle(s.title, lang)}
                    >
                      {displayChatTitle(s.title, lang)}
                    </bdi>
                    {s.field?.name && (
                      <span className="truncate text-[11px] font-semibold text-[#7E907C] flex items-center gap-1">
                        <LeafIcon className="w-3 h-3 shrink-0" />
                        <bdi className="truncate">{s.field.name}</bdi>
                      </span>
                    )}
                  </span>
                </div>

                <span className="flex items-center shrink-0">
                  <button
                    onClick={(e) => startRename(s, e)}
                    title={lang === 'ar' ? 'إعادة تسمية' : 'Rename'}
                    aria-label={lang === 'ar' ? 'إعادة تسمية المحادثة' : 'Rename chat'}
                    className="opacity-60 hover:opacity-100 focus:opacity-100 flex min-h-11 min-w-11 items-center justify-center rounded text-[#576855] hover:bg-[#384536]/10 text-xs transition-opacity"
                  >
                    <PencilIcon className="w-3.5 h-3.5" />
                  </button>
                  <button
                    onClick={(e) => handleDeleteSession(s.id, e)}
                    title={lang === 'ar' ? 'حذف' : 'Delete'}
                    aria-label={lang === 'ar' ? 'حذف المحادثة' : 'Delete chat'}
                    className="opacity-60 hover:opacity-100 focus:opacity-100 flex min-h-11 min-w-11 items-center justify-center rounded text-[#A8382B] hover:bg-[#A8382B]/10 text-xs transition-opacity"
                  >
                    <TrashIcon className="w-4 h-4" />
                  </button>
                </span>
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
                      if (owner) {
                        try { localStorage.removeItem(chatStorageKeys(owner).centralMemory); } catch {}
                      }
                      setCentralMemory([]);
                    }}
                    title={lang === 'ar' ? 'مسح الذاكرة' : 'Clear Memory'}
                    className="inline-flex min-h-11 items-center px-2 text-[11px] font-bold text-[#A8382B] hover:underline"
                  >
                    {lang === 'ar' ? 'مسح' : 'Clear'}
                  </button>
                )}
              </div>
              <div className="space-y-1 max-h-24 overflow-y-auto">
                {centralMemory.length === 0 ? (
                  <p className="text-[11px] text-[#7E907C] italic">
                    {lang === 'ar' ? 'مفيش ملاحظات.' : 'No notes.'}
                  </p>
                ) : (
                  centralMemory.map((mem, idx) => (
                    <div key={idx} className="text-[11px] text-[#384536] font-medium truncate flex items-center gap-1">
                      <span>•</span>
                      <bdi className="truncate" title={mem.text}>{mem.text}</bdi>
                    </div>
                  ))
                )}
              </div>
            </div>

            <Link
              href="/dashboard"
              className="w-full min-h-11 py-2 px-3 rounded-xl bg-white hover:bg-[#EDE6D9] text-[#243023] text-xs font-bold flex items-center justify-center gap-2 transition-all border border-[#384536]/10 shadow-xs"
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
      <main className="relative flex-1 flex flex-col h-full min-h-0 overflow-hidden min-w-0 bg-[#F8F5EE]">
        <h1 className="sr-only">{lang === 'ar' ? 'المساعد — اسأل عن حقلّك' : 'Assistant — ask about your field'}</h1>
        {/* Top Header Bar */}
        <header className="min-h-14 sm:min-h-16 px-3 sm:px-6 py-1.5 bg-[#FAF7F2] border-b border-[#384536]/10 flex items-center gap-2 shrink-0 shadow-xs">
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
                {renamingId && activeSession && renamingId === activeSession.id ? (
                  <span className="flex items-center gap-1 min-w-0">
                    <input
                      autoFocus
                      dir="auto"
                      value={renameDraft}
                      maxLength={80}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename();
                        if (e.key === 'Escape') cancelRename();
                      }}
                      onBlur={commitRename}
                      aria-label={lang === 'ar' ? 'اسم المحادثة' : 'Chat name'}
                      placeholder={displayChatTitle('', lang)}
                      className="flex-1 min-w-0 min-h-11 px-2 rounded-lg bg-white border border-[#384536]/25 text-sm font-black text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]"
                    />
                    <button
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={commitRename}
                      title={lang === 'ar' ? 'حفظ' : 'Save'}
                      aria-label={lang === 'ar' ? 'حفظ الاسم' : 'Save name'}
                      className="flex min-h-11 min-w-11 items-center justify-center rounded-lg bg-[#384536] text-[#FAF7F2] shrink-0"
                    >
                      <CheckIcon className="w-4 h-4" />
                    </button>
                    <button
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={cancelRename}
                      title={lang === 'ar' ? 'إلغاء' : 'Cancel'}
                      aria-label={lang === 'ar' ? 'إلغاء إعادة التسمية' : 'Cancel rename'}
                      className="flex min-h-11 min-w-11 items-center justify-center rounded-lg bg-[#EDE6D9] text-[#576855] shrink-0"
                    >
                      <XIcon className="w-4 h-4" />
                    </button>
                  </span>
                ) : (
                  <span className="flex items-center gap-1 min-w-0">
                    <bdi
                      className="text-sm font-black text-[#243023] truncate"
                      title={displayChatTitle(activeSession?.title, lang)}
                    >
                      {displayChatTitle(activeSession?.title, lang)}
                    </bdi>
                    {activeSession && (
                      <button
                        onClick={() => startRename(activeSession)}
                        title={lang === 'ar' ? 'إعادة تسمية' : 'Rename'}
                        aria-label={lang === 'ar' ? 'إعادة تسمية المحادثة' : 'Rename chat'}
                        className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-[#7E907C] hover:bg-[#EDE6D9] hover:text-[#384536] shrink-0 transition-colors"
                      >
                        <PencilIcon className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </span>
                )}
                <span className="text-[11px] text-[#7E907C] font-semibold flex items-center gap-1.5 min-w-0">
                  <LeafIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  {fieldOptions.length > 1 ? (
                    <select
                      value={field.key}
                      onChange={(e) => {
                        const option = fieldOptions.find((o) => o.snapshot.key === e.target.value);
                        if (option) switchField(option);
                      }}
                      aria-label={lang === 'ar' ? 'بدّل الحقل' : 'Switch field'}
                      className="bg-transparent font-bold text-[#384536] max-w-[42vw] sm:max-w-[220px] truncate focus:outline-none cursor-pointer min-h-11"
                    >
                      {fieldOptions.map((o) => (
                        <option key={o.snapshot.key} value={o.snapshot.key}>
                          {o.snapshot.source === 'sample'
                            ? `${lang === 'ar' ? 'عينة' : 'Sample'} · ${o.snapshot.name ?? ''}`
                            : o.snapshot.name ?? (lang === 'ar' ? 'حقلّي' : 'My field')}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <bdi className="truncate font-bold text-[#384536]">
                      {field.source === 'none'
                        ? lang === 'ar' ? 'مفيش حقل مختار' : 'No field selected'
                        : `${field.source === 'sample' ? (lang === 'ar' ? 'عينة · ' : 'Sample · ') : ''}${field.name ?? ''}`}
                    </bdi>
                  )}
                  <span className="truncate tabular-nums">
                    {fieldCropLabel(field.cropId, lang === 'ar')}
                    {field.plantingDate && (
                      <span className="hidden sm:inline"> · <bdi>{fmtDisplayDate(field.plantingDate, lang) ?? field.plantingDate}</bdi></span>
                    )}
                    {field.areaFeddan !== null && (
                      <> · <span dir="ltr" className="[unicode-bidi:isolate]">{formatAreaValue(field.areaFeddan, areaUnit)}</span>{' '}
                      {areaUnitLabel(areaUnit, lang === 'ar')}</>
                    )}
                    {fieldsError && (
                      <> · {lang === 'ar' ? 'حقول الحساب غير متاحة' : 'account fields unavailable'}</>
                    )}
                  </span>
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* One profile icon: language/settings/account/usage on /profile */}
            <Link
              href="/profile"
              aria-label={lang === 'ar' ? 'حسابي' : 'Profile'}
              title={lang === 'ar' ? 'حسابي' : 'Profile'}
              className="inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-full bg-[#EDE6D9] hover:bg-[#384536] hover:text-white text-[#243023] active:scale-95 transition-all"
            >
              <UserIcon className="w-5 h-5" />
            </Link>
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

        {(field.source === 'account' || field.source === 'custom') &&
          (!field.cropId || !field.plantingDate) && (
            <div className="shrink-0 px-3 sm:px-6 py-1.5 bg-[#EFDFC8]/60 border-b border-[#384536]/10 flex items-center gap-2 text-[11px] font-bold text-[#7A5A1E]">
              <LeafIcon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                {lang === 'ar' ? 'ناقص: ' : 'Missing: '}
                {[
                  !field.cropId ? (lang === 'ar' ? 'المحصول' : 'crop') : null,
                  !field.plantingDate ? (lang === 'ar' ? 'تاريخ الزراعة' : 'planting date') : null,
                ].filter(Boolean).join(' · ')}
              </span>
              <Link href="/fields" className="underline underline-offset-4 shrink-0 min-h-11 px-1 inline-flex items-center">
                {lang === 'ar' ? 'أكمله' : 'Add'}
              </Link>
            </div>
          )}

        {/* Messages List Area (Scrolling ONLY here) */}
        <div
          ref={scrollRef}
          role="log"
          aria-live="polite"
          aria-label={lang === 'ar' ? 'المحادثة' : 'Conversation'}
          onScroll={() => {
            const el = scrollRef.current;
            if (!el) return;
            nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
            if (nearBottomRef.current) setShowJump(false);
          }}
          className="relative flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 sm:p-5 lg:p-8 space-y-3.5 lg:space-y-5 scrollbar-thin"
        >
          <div className="max-w-4xl lg:max-w-5xl mx-auto space-y-4">
            {activeSession?.messages
              .filter((m) => !m.id.startsWith('welcome_'))
              .map((m, mIdx) => (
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
                    <div className="mb-2">
                      <div className="flex flex-wrap gap-1.5">
                        {m.toolsUsed.map((tool, idx) => (
                          <ToolExecutionBadge key={idx} tool={tool} lang={lang} />
                        ))}
                      </div>
                    </div>
                  )}

                  {m.sender === 'assistant' ? (
                    <AnimatedStreamingMessage
                      content={
                        m.id.startsWith('welcome_')
                          ? lang === 'ar' ? 'أهلاً بك! كيف أساعدك اليوم؟' : 'Welcome! How can I help today?'
                          : m.content || m.text || ''
                      }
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
                          <div key={item} className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                            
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
                    {m.sender === 'assistant' && !m.id.startsWith('welcome_') ? (
                      <span className="flex items-center gap-1">
                        <button
                          onClick={() => handleSpeakMessage(m.id, m.content || m.text || '')}
                          aria-label={speakingMessageId === m.id
                            ? (lang === 'ar' ? 'إيقاف الصوت' : 'Stop audio')
                            : (lang === 'ar' ? 'استمع للإجابة' : 'Listen to the reply')}
                          className="text-[11px] min-h-[44px] min-w-11 px-2 rounded-lg hover:bg-[#FAF7F2] text-[#576855] hover:text-[#384536] transition-all flex items-center justify-center gap-1 font-bold"
                        >
                          {speakingMessageId === m.id ? <StopIcon className="w-4 h-4" /> : <VolumeIcon className="w-4 h-4" />}
                          <span className="text-[11px] hidden sm:inline">
                            {speakingMessageId === m.id
                              ? (lang === 'ar' ? 'إيقاف' : 'Stop')
                              : (lang === 'ar' ? 'استمع' : 'Listen')}
                          </span>
                        </button>
                        <button
                          onClick={() => void copyMessage(m.id, m.content || m.text || '')}
                          aria-label={lang === 'ar' ? 'نسخ الرد' : 'Copy reply'}
                          className="text-[11px] min-h-[44px] min-w-11 px-2 rounded-lg hover:bg-[#FAF7F2] text-[#576855] hover:text-[#384536] transition-all flex items-center justify-center gap-1 font-bold"
                        >
                          {copiedId === m.id && <CheckIcon className="w-4 h-4" />}
                          <span className="text-[11px]">
                            {copiedId === m.id
                              ? (lang === 'ar' ? 'اتنسخ' : 'Copied')
                              : (lang === 'ar' ? 'نسخ' : 'Copy')}
                          </span>
                        </button>
                        {mIdx === activeSession.messages.length - 1 && !isChatLoading && (
                          <button
                            onClick={() => {
                              const lastUser = [...activeSession.messages].reverse()
                                .find((x) => x.sender === 'user');
                              if (lastUser) void handleSendMessage(lastUser.content, { appendUser: false });
                            }}
                            aria-label={lang === 'ar' ? 'إعادة الرد على آخر سؤال' : 'Regenerate reply to last question'}
                            className="text-[11px] min-h-[44px] min-w-11 px-2 rounded-lg hover:bg-[#FAF7F2] text-[#576855] hover:text-[#384536] transition-all flex items-center justify-center gap-1 font-bold"
                          >
                            <RefreshIcon className="w-4 h-4" />
                            <span className="text-[11px] hidden sm:inline">
                              {lang === 'ar' ? 'إعادة' : 'Retry'}
                            </span>
                          </button>
                        )}
                      </span>
                    ) : <div />}

                    <span
                      dir="ltr"
                      className={`text-[11px] tabular-nums [unicode-bidi:isolate] ${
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
                  <span className="text-[11px] font-semibold text-[#576855]">
                    {loadingElapsed >= 4
                      ? lang === 'ar'
                        ? `بيجلب بيانات حقلّك الحية… ${loadingElapsed} ث`
                        : `Fetching your live field data… ${loadingElapsed}s`
                      : lang === 'ar' ? 'بيجهّز الرد…' : 'Replying…'}
                  </span>
                  <button
                    type="button"
                    onClick={cancelSend}
                    aria-label={lang === 'ar' ? 'وقف الرد' : 'Stop reply'}
                    className="min-h-[44px] px-2.5 rounded-full bg-[#EDE6D9] hover:bg-[#A8382B] hover:text-white text-[#243023] text-[11px] font-bold active:scale-95 transition-all"
                  >
                    {lang === 'ar' ? 'وقف' : 'Stop'}
                  </button>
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

            {!isChatLoading &&
              (activeSession?.messages.length ?? 0) > 2 &&
              activeSession?.messages[activeSession.messages.length - 1]?.sender === 'assistant' && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {FOLLOW_UPS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void handleSendMessage(q)}
                      className="inline-flex items-center min-h-[44px] rounded-full bg-[#EDE6D9]/70 hover:bg-[#EDE6D9] text-[#384536] text-xs font-bold px-3.5 active:scale-95 transition-all"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}

            <div ref={chatEndRef} />
          </div>
        </div>

        {showJump && (
          <button
            type="button"
            onClick={() => {
              nearBottomRef.current = true;
              setShowJump(false);
              chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
            }}
            className="absolute bottom-28 start-1/2 -translate-x-1/2 rtl:translate-x-1/2 z-30 px-4 min-h-[44px] rounded-full bg-[#384536] text-[#FAF7F2] text-xs font-bold shadow-lg active:scale-95 transition-all"
          >
            {lang === 'ar' ? 'آخر رسالة ↓' : 'Latest ↓'}
          </button>
        )}

        {/* Fixed Bottom Input Bar */}
        <div className="shrink-0 bg-[#FAF7F2] border-t border-[#384536]/15 p-3 sm:p-4 lg:p-5 shadow-lg z-20">
          {lastFailed && lastFailed.sessionId === activeSession?.id && !isChatLoading && (
            <Alert tone="danger" className="max-w-4xl lg:max-w-5xl mx-auto mb-2">
              <span className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">{lastFailed.message}</span>
              <button
                type="button"
                className="inline-flex min-h-11 items-center px-3 py-1.5 rounded-full bg-[#EDE6D9] hover:bg-[#384536] hover:text-white text-[#243023] text-xs font-bold active:scale-95 transition-all"
                onClick={() => {
                  const { text: q, turnKey } = lastFailed;
                  setLastFailed(null);
                  // Same question, same turn key: no duplicate locally,
                  // in model history, or in server storage (r12).
                  void handleSendMessage(q, { appendUser: false, turnKey });
                }}
              >
                {lang === 'ar' ? 'حاول تاني' : 'Retry'}
              </button>
              <button
                type="button"
                onClick={() => setLastFailed(null)}
                aria-label={lang === 'ar' ? 'إخفاء' : 'Dismiss'}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-[#EDE6D9] text-[#384536] active:scale-95 transition-all"
              >
                <XIcon className="w-4 h-4" />
              </button>
              </span>
            </Alert>
          )}
          {dictation.isActive && voiceNotice?.kind === 'info' && (
            <div className="max-w-4xl lg:max-w-5xl mx-auto mb-1.5 text-xs font-bold text-[#576855]" role="status">
              {voiceNotice.text}
            </div>
          )}
          {dictation.isActive ? (
            <div className="max-w-4xl lg:max-w-5xl mx-auto mb-2 flex items-center gap-2.5 text-sm font-bold text-[#243023]" role="status" aria-live="polite">
              <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${dictation.phase === 'transcribing' ? 'bg-[#B87314] animate-pulse' : 'bg-[#A8382B] animate-pulse'}`} />
              <span className="tabular-nums shrink-0">{formatElapsed(dictation.elapsedSec)}</span>
              {dictation.level !== null && dictation.phase === 'recording' && (
                <span className="flex items-end gap-0.5 h-4 shrink-0" aria-hidden="true">
                  {[0.25, 0.5, 0.75, 1].map((t) => (
                    <span
                      key={t}
                      className={`w-1 rounded-full transition-all ${dictation.level! >= t * 60 ? 'bg-[#2F6E3E]' : 'bg-[#384536]/25'}`}
                      style={{ height: `${4 + t * 12}px` }}
                    />
                  ))}
                </span>
              )}
              <span className="truncate font-medium text-[#384536]">
                {dictation.phase === 'requesting'
                  ? (lang === 'ar' ? 'مستني إذن المايك…' : 'Waiting for microphone permission…')
                  : dictation.phase === 'transcribing'
                    ? (lang === 'ar' ? 'بيفرّغ الصوت…' : 'Transcribing…')
                    : dictation.interim || (lang === 'ar' ? 'بيسمعك… اضغط وقف لما تخلص' : 'Listening… tap stop when done')}
              </span>
              <button
                type="button"
                onClick={dictation.cancel}
                className="ms-auto shrink-0 min-h-11 px-3 py-1.5 rounded-full bg-[#EDE6D9] hover:bg-[#A8382B] hover:text-white text-[#243023] text-xs font-bold active:scale-95 transition-all flex items-center gap-1"
              >
                <XIcon className="w-3.5 h-3.5" />
                {lang === 'ar' ? 'إلغاء' : 'Cancel'}
              </button>
            </div>
          ) : voiceNotice && (
            <Alert
              tone={voiceNotice.kind === 'error' ? 'danger' : 'info'}
              className="max-w-4xl lg:max-w-5xl mx-auto mb-2"
            >
              <span className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1">{voiceNotice.text}</span>
              {voiceNotice.retry && (
                <button
                  type="button"
                  onClick={() => { setVoiceNotice(null); void dictation.start(); }}
                  className="inline-flex min-h-11 items-center px-3 py-1.5 rounded-full bg-[#EDE6D9] hover:bg-[#384536] hover:text-white text-[#243023] text-xs font-bold active:scale-95 transition-all gap-1"
                >
                  <RefreshIcon className="w-3.5 h-3.5" />
                  {lang === 'ar' ? 'حاول تاني' : 'Retry'}
                </button>
              )}
              <button
                type="button"
                onClick={() => setVoiceNotice(null)}
                aria-label={lang === 'ar' ? 'إخفاء' : 'Dismiss'}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-full hover:bg-[#EDE6D9] text-[#384536] active:scale-95 transition-all"
              >
                <XIcon className="w-3.5 h-3.5" />
              </button>
              </span>
            </Alert>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendMessage();
            }}
            className="max-w-4xl lg:max-w-5xl mx-auto flex items-end gap-2 lg:gap-3"
          >
            {/* 1. Push-to-talk voice button (batch, not live streaming) */}
            <button
              type="button"
              onClick={() => setIsVoiceOverlayOpen(true)}
              className="h-11 w-11 sm:w-auto lg:h-12 px-0 sm:px-3.5 lg:px-5 rounded-2xl bg-[#EDE6D9] hover:bg-[#384536] hover:text-[#FAF7F2] text-[#243023] border border-[#384536]/15 text-xs lg:text-sm font-black flex items-center justify-center gap-1.5 lg:gap-2 shadow-xs transition-all active:scale-95 shrink-0"
              title={lang === 'ar' ? 'محادثة صوتية بالضغط والتحدث (تسجيل دفعة واحدة)' : 'Push-to-talk voice chat (batch recording)'}
              aria-label={lang === 'ar' ? 'محادثة صوتية' : 'Voice chat'}
            >
              <MicIcon className="w-5 h-5" />
              <span className="hidden sm:inline">{lang === 'ar' ? 'صوت' : 'Voice'}</span>
            </button>

            {/* 2. Microphone dictation: browser speech first, upload fallback;
                transcript lands in the input, never auto-sent. */}
            <button
              type="button"
              onClick={() => (dictation.isActive ? dictation.stop() : void dictation.start())}
              disabled={dictation.phase === 'transcribing'}
              className={`h-11 w-11 lg:h-12 lg:w-12 rounded-2xl border text-sm lg:text-base transition-all active:scale-95 shrink-0 flex items-center justify-center ${
                isDictating
                  ? 'bg-[#A8382B] text-white animate-pulse border-[#A8382B] shadow-md ring-2 ring-[#A8382B]/30'
                  : 'bg-[#EDE6D9] text-[#384536] border-[#384536]/15 hover:bg-[#E3D9C9] shadow-xs'
              }`}
              title={isDictating ? (lang === 'ar' ? 'إيقاف التسجيل' : 'Stop Dictation') : (lang === 'ar' ? 'إملاء صوتي بالميكروفون' : 'Voice Dictation')}
              aria-label={isDictating ? (lang === 'ar' ? 'إيقاف الإملاء' : 'Stop dictation') : (lang === 'ar' ? 'إملاء صوتي' : 'Voice dictation')}
              aria-pressed={isDictating}
            >
              {dictation.phase === 'transcribing'
                ? <RefreshIcon className="w-5 h-5 animate-spin" />
                : isDictating ? <StopIcon className="w-5 h-5" /> : <MicIcon className="w-5 h-5" />}
            </button>

            {/* 2b. Auto-speak replies toggle (persisted; profile shows it too) */}
            <button
              type="button"
              onClick={toggleTtsAutoplay}
              aria-pressed={ttsAutoplay}
              title={ttsAutoplay
                ? (lang === 'ar' ? 'قراءة الردود بصوت: شغالة — اضغط للإيقاف' : 'Read replies aloud: on — tap to turn off')
                : (lang === 'ar' ? 'قراءة الردود بصوت: مقفولة — اضغط للتشغيل' : 'Read replies aloud: off — tap to turn on')}
              aria-label={lang === 'ar' ? 'قراءة الردود بصوت تلقائيًا' : 'Read replies aloud automatically'}
              className={`h-11 w-11 lg:h-12 lg:w-12 rounded-2xl border text-sm transition-all active:scale-95 shrink-0 flex items-center justify-center ${
                ttsAutoplay
                  ? 'bg-[#384536] text-[#FAF7F2] border-[#384536] shadow-md'
                  : 'bg-[#EDE6D9] text-[#384536]/60 border-[#384536]/15 hover:bg-[#E3D9C9] shadow-xs'
              }`}
            >
              <VolumeIcon className="w-5 h-5" />
            </button>

            {/* 3. Composer: Enter sends, Shift+Enter adds a line. */}
            <textarea
              ref={composerRef}
              rows={1}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (shouldSendOnEnter(e)) {
                  e.preventDefault();
                  void handleSendMessage();
                }
              }}
              placeholder={dictation.phase === 'transcribing' ? (lang === 'ar' ? 'بيفرّغ الصوت…' : 'Transcribing…') : isDictating ? (lang === 'ar' ? 'بيسمعك…' : 'Listening…') : isChatLoading ? (lang === 'ar' ? 'اكتب سؤالك التالي…' : 'Type your next question…') : (lang === 'ar' ? 'اسأل عن حقلّك…' : 'Ask about your field…')}
              aria-label={lang === 'ar' ? 'اكتب سؤالك' : 'Type your question'}
              className="flex-1 min-h-11 lg:min-h-12 max-h-[120px] resize-none overflow-y-auto px-4 lg:px-5 py-2.5 lg:py-3 rounded-2xl bg-white text-xs sm:text-sm lg:text-base leading-relaxed font-medium text-[#243023] placeholder:text-[#7E907C] focus:outline-none focus:ring-2 focus:ring-[#384536] border border-[#384536]/15 shadow-sm min-w-0"
            />

            {/* 4. Send Message Button */}
            <button
              type="submit"
              disabled={isChatLoading || !inputText.trim()}
              className="h-11 lg:h-12 px-3.5 lg:px-5 rounded-2xl bg-[#384536] hover:bg-[#253024] disabled:opacity-40 text-[#FAF7F2] shadow-sm active:scale-95 transition-all shrink-0 flex items-center justify-center font-bold text-xs lg:text-sm"
              title={lang === 'ar' ? 'إرسال' : 'Send'}
              aria-label={lang === 'ar' ? 'إرسال' : 'Send'}
            >
              <SendIcon className="w-4 h-4 lg:w-5 lg:h-5 rtl:rotate-180" />
            </button>
          </form>
        </div>
      </main>

      {/* Same shared mobile bottom nav as every app page; the root
          reserves pb-24 on mobile so it never covers the composer. */}
      <MobileNav active="chat" lang={lang} />

      {/* Push-to-talk voice overlay (batch recording, not live streaming) */}
      <LiveVoiceOverlay
        isOpen={isVoiceOverlayOpen}
        onClose={() => setIsVoiceOverlayOpen(false)}
        lang={lang}
        onNewMessage={handleVoiceNewMessage}
        centralMemory={notesForField(centralMemory, activeSession?.fieldKey ?? field.key)}
        farmContext={buildFieldContext(activeSession?.field ?? field)}
        headers={authHeaders()}
        conversationId={activeSession ? serverConversationId(owner, activeSession.id) : null}
        fieldId={activeSession?.field.accountFieldId ?? field.accountFieldId}
        onConversationId={(id) => {
          if (activeSession) rememberServerConversation(owner, activeSession.id, id);
        }}
      />
    </div>
  );
}
