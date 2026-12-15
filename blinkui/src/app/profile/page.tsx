'use client';

// Profile (/profile): account, preferences, measured usage, field memory,
// permissions/status, privacy. Honesty rules enforced here:
// - Every control shown actually works and persists (server or device,
//   labelled which). No decorative toggles.
// - Usage numbers come from GET /api/profile (DB counts). Tokens / tool
//   calls are not recorded anywhere, so they render «غير متاح».
// - Field memory shows only what is stored: account field wizard data,
//   the device-drawn field copy, and device notes. Nothing invented.
// - Permissions are read with permissions.query only — opening this page
//   never triggers a permission prompt.

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabaseClient';
import { checkPythonEngineHealth } from '@/lib/pythonBridgeClient';
import {
  FIELD_CROPS,
  clearCustomField,
  fieldCropLabel,
  parseFieldCrop,
  parsePlantingDate,
  readCustomField,
  readOnboarding,
  saveCustomFieldCrop,
  writeOnboarding,
  type CustomFieldResult,
  type OnboardingState,
  type UserGoal,
} from '@/lib/flow';
import { AppHeader, MobileNav, PageLoading, useAppGate } from '@/components/AppNav';
import {
  accountApi,
  type ProfileField,
  type ProfileUsage,
  type ProfileUser,
} from '@/lib/accountClient';
import {
  CHAT_LEGACY_KEYS,
  chatStorageKeys,
  clearChatLocalData,
  ownerScopeKey,
  parseMemoryNotes,
  type MemoryNote,
} from '@/lib/chatScope';
import {
  AREA_UNITS,
  areaUnitLabel,
  formatAreaValue,
  readAreaUnit,
  type AreaUnit,
} from '@/lib/units';
import { SETTINGS_EVENT, updateSetting } from '@/lib/settingsClient';
import { calculatePolygonAreaFeddan, type LatLon } from '@/lib/fieldPresets';
import {
  clearDeviceFieldAndWizard,
  clearWizardAnswersForField,
  currentOwnerKey,
  readDeviceFieldState,
} from '@/lib/fieldSync';
import { readTtsAutoplay, writeTtsAutoplay } from '@/lib/voice';
import {
  CheckIcon,
  DownloadIcon,
  GaugeIcon,
  GlobeIcon,
  LayersIcon,
  LeafIcon,
  MapPinIcon,
  MessageCircleIcon,
  MicIcon,
  RefreshIcon,
  RulerIcon,
  ShieldCheckIcon,
  SlidersIcon,
  TrashIcon,
  UserIcon,
  VolumeIcon,
} from '@/components/Icons';

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ok'; user: ProfileUser; usage: ProfileUsage; fields: ProfileField[] }
  | { kind: 'unauthorized' }
  | { kind: 'error' };

type PermState = 'granted' | 'prompt' | 'denied' | 'unavailable' | 'checking';
type EngineState = 'idle' | 'checking' | 'ok' | 'error';

const GOAL_LABELS: Record<UserGoal, [string, string]> = {
  irrigation: ['الري', 'Irrigation'],
  rotation: ['الدورة', 'Rotation'],
  weather: ['الطقس', 'Weather'],
  chat: ['المساعد', 'Assistant'],
};

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={18}
      height={18}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`shrink-0 text-[#7E907C] transition-transform ${open ? 'rotate-180' : ''}`}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

const fmtInt = (n: number) => n.toLocaleString('en-US');
const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleDateString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit' });
};

export default function ProfilePage() {
  const router = useRouter();
  const { ready, lang, toggleLang, profile } = useAppGate('/profile');
  const ar = lang === 'ar';
  const owner = ownerScopeKey(profile);

  const [load, setLoad] = useState<LoadState>({ kind: 'loading' });
  const [open, setOpen] = useState<Record<string, boolean>>({
    account: false,
    prefs: true,
    usage: false,
    memory: false,
    status: false,
    privacy: false,
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [unit, setUnit] = useState<AreaUnit>('feddan');
  const [ttsAutoplay, setTtsAutoplay] = useState(false);
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null);
  const [deviceField, setDeviceField] = useState<CustomFieldResult>({ kind: 'none' });
  const [notes, setNotes] = useState<MemoryNote[]>([]);
  const [decisionsCount, setDecisionsCount] = useState(0);
  const [localChats, setLocalChats] = useState<number | null>(null);
  const [perms, setPerms] = useState<{ mic: PermState; geo: PermState }>({
    mic: 'checking',
    geo: 'checking',
  });
  const [online, setOnline] = useState(true);
  const [engine, setEngine] = useState<EngineState>('idle');

  // Account forms
  const [nameDraft, setNameDraft] = useState('');
  const [nameBusy, setNameBusy] = useState(false);
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [pwBusy, setPwBusy] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);

  // Confirmations: one armed action at a time, keyed by id.
  const [armed, setArmed] = useState<string | null>(null);
  const [deletePw, setDeletePw] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  // Field-memory editing, keyed by field id / 'device'.
  const [editing, setEditing] = useState<string | null>(null);
  const [cropDraft, setCropDraft] = useState('');
  const [dateDraft, setDateDraft] = useState('');

  const refreshLocal = useCallback(() => {
    setUnit(readAreaUnit());
    setTtsAutoplay(readTtsAutoplay(window.localStorage));
    setOnboarding(readOnboarding());
    // Another user's device field is never shown in this profile.
    const device = readDeviceFieldState();
    setDeviceField(
      device.ownerTag && device.ownerTag !== currentOwnerKey()
        ? { kind: 'none' }
        : readCustomField());
    try {
      const keys = owner ? chatStorageKeys(owner) : null;
      const notesRaw = keys
        ? localStorage.getItem(keys.centralMemory) ?? localStorage.getItem(CHAT_LEGACY_KEYS.centralMemory)
        : localStorage.getItem(CHAT_LEGACY_KEYS.centralMemory);
      setNotes(parseMemoryNotes(notesRaw));
      const decRaw = keys
        ? localStorage.getItem(keys.decisions) ?? localStorage.getItem(CHAT_LEGACY_KEYS.decisions)
        : localStorage.getItem(CHAT_LEGACY_KEYS.decisions);
      const dec = decRaw ? JSON.parse(decRaw) : null;
      setDecisionsCount(dec && typeof dec === 'object' ? Object.keys(dec).length : 0);
      const sessRaw = keys
        ? localStorage.getItem(keys.sessions)
        : localStorage.getItem(CHAT_LEGACY_KEYS.sessions);
      const sess = sessRaw ? JSON.parse(sessRaw) : [];
      setLocalChats(Array.isArray(sess) ? sess.length : null);
    } catch {
      setNotes([]);
      setDecisionsCount(0);
      setLocalChats(null);
    }
  }, [owner]);

  const loadProfile = useCallback(async () => {
    setLoad((prev) => (prev.kind === 'ok' ? prev : { kind: 'loading' }));
    try {
      const { status, data } = await accountApi.profile();
      if (status === 401) return setLoad({ kind: 'unauthorized' });
      if (status !== 200 || !data.user || !data.usage) return setLoad({ kind: 'error' });
      // Ghost cleanup: a device copy mirroring a record that no longer
      // exists (deleted on another device) is erased with its wizard
      // answers — only when the slot is this user's.
      const device = readDeviceFieldState();
      if (
        device.accountFieldId &&
        device.ownerTag === currentOwnerKey() &&
        !(data.fields || []).some((f) => f.id === device.accountFieldId)
      ) {
        clearDeviceFieldAndWizard(device);
        refreshLocal();
      }
      setLoad({ kind: 'ok', user: data.user, usage: data.usage, fields: data.fields || [] });
      setNameDraft(data.user.name || '');
    } catch {
      setLoad({ kind: 'error' });
    }
  }, [refreshLocal]);

  useEffect(() => {
    if (!ready) return;
    refreshLocal();
    void loadProfile();
    // Account sync may land after first paint: reflect restored values.
    const onSettings = () => refreshLocal();
    window.addEventListener(SETTINGS_EVENT, onSettings);
    return () => window.removeEventListener(SETTINGS_EVENT, onSettings);
  }, [ready, refreshLocal, loadProfile]);

  // Permissions: query only, never request. Unsupported names (Safari
  // microphone) resolve to 'unavailable', not a guessed state.
  useEffect(() => {
    if (!ready) return;
    setOnline(navigator.onLine);
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    let cancelled = false;
    const statuses: PermissionStatus[] = [];
    const query = async (name: string, key: 'mic' | 'geo') => {
      try {
        if (!navigator.permissions?.query) throw new Error('unsupported');
        const st = await navigator.permissions.query({ name: name as PermissionName });
        if (cancelled) return;
        statuses.push(st);
        const apply = () =>
          setPerms((p) => ({ ...p, [key]: st.state as PermState }));
        apply();
        st.onchange = apply;
      } catch {
        if (!cancelled) setPerms((p) => ({ ...p, [key]: 'unavailable' }));
      }
    };
    void query('microphone', 'mic');
    void query('geolocation', 'geo');
    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      statuses.forEach((st) => { st.onchange = null; });
    };
  }, [ready]);

  const checkEngine = useCallback(async () => {
    setEngine('checking');
    const res = await checkPythonEngineHealth(4000);
    setEngine(res.healthy ? 'ok' : 'error');
  }, []);

  const toggleSection = (id: string) => {
    setOpen((o) => ({ ...o, [id]: !o[id] }));
    if (id === 'status' && !open[id]) void checkEngine();
  };

  if (!ready) return <PageLoading lang={lang} />;

  const user = load.kind === 'ok' ? load.user : null;
  const usage = load.kind === 'ok' ? load.usage : null;
  const fields = load.kind === 'ok' ? load.fields : [];

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 4000);
  };

  const saveName = async () => {
    const name = nameDraft.trim();
    if (!name || !user || name === user.name) return;
    setNameBusy(true);
    try {
      const { status, data } = await accountApi.updateName(name);
      if (status === 200 && data.user) {
        setLoad((prev) =>
          prev.kind === 'ok' ? { ...prev, user: { ...prev.user, name: data.user!.name } } : prev
        );
        try {
          const raw = localStorage.getItem('blinkfarms_auth_user');
          if (raw) {
            const p = JSON.parse(raw);
            localStorage.setItem('blinkfarms_auth_user', JSON.stringify({ ...p, name: data.user.name }));
          }
        } catch { /* server copy is the truth */ }
        setNameDraft(data.user.name);
        flash(ar ? 'اتحفظ الاسم.' : 'Name saved.');
      } else {
        flash(ar ? 'ما اتحفظش — جرّب تاني.' : 'Not saved — try again.');
      }
    } catch {
      flash(ar ? 'ما اتحفظش — مفيش اتصال.' : 'Not saved — no connection.');
    } finally {
      setNameBusy(false);
    }
  };

  const savePassword = async () => {
    setPwError(null);
    if (pw.next.length < 8) {
      return setPwError(ar ? 'الجديدة 8 حروف على الأقل.' : 'New password: 8+ characters.');
    }
    if (pw.next !== pw.confirm) {
      return setPwError(ar ? 'الجديدة مش متطابقة.' : 'New passwords do not match.');
    }
    setPwBusy(true);
    try {
      const { status, data } = await accountApi.changePassword(pw.current, pw.next);
      if (status === 200) {
        setPw({ current: '', next: '', confirm: '' });
        flash(
          ar
            ? `اتغيرت كلمة السر${data.revokedSessions ? ` واتقفلت ${data.revokedSessions} جلسة تانية` : ''}.`
            : `Password changed${data.revokedSessions ? `; ${data.revokedSessions} other session(s) signed out` : ''}.`
        );
        void loadProfile();
      } else if (data.error === 'current_password_wrong') {
        setPwError(ar ? 'الحالية غلط.' : 'Current password is wrong.');
      } else if (data.error === 'same_password') {
        setPwError(ar ? 'الجديدة زي الحالية.' : 'New password equals the current one.');
      } else if (status === 429) {
        setPwError(ar ? 'محاولات كتير — استنى شوية.' : 'Too many attempts — wait a bit.');
      } else {
        setPwError(ar ? 'ما اتغيرتش — جرّب تاني.' : 'Not changed — try again.');
      }
    } catch {
      setPwError(ar ? 'مفيش اتصال.' : 'No connection.');
    } finally {
      setPwBusy(false);
    }
  };

  const logout = async () => {
    try { await accountApi.logout(); } catch { /* local cleanup still runs */ }
    try { await supabase?.auth.signOut(); } catch { /* ignore */ }
    try {
      clearChatLocalData(localStorage, owner);
      localStorage.removeItem('blinkfarms_auth_user');
    } catch { /* ignore */ }
    router.push('/');
  };

  const exportData = async () => {
    setBusy('export');
    try {
      const { status, blob } = await accountApi.exportData();
      if (status !== 200 || !blob) throw new Error('export failed');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `blinkfarms-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      flash(ar ? 'نزل ملف بياناتك.' : 'Your data file downloaded.');
    } catch {
      flash(ar ? 'التصدير فشل — جرّب تاني.' : 'Export failed — try again.');
    } finally {
      setBusy(null);
    }
  };

  const clearConversations = async () => {
    setBusy('clear-chats');
    try {
      const { status } = await accountApi.clearServerConversations();
      if (status !== 200) throw new Error('clear failed');
      try {
        localStorage.removeItem(CHAT_LEGACY_KEYS.sessions);
        localStorage.removeItem(CHAT_LEGACY_KEYS.serverConversations);
        if (owner) {
          localStorage.removeItem(chatStorageKeys(owner).sessions);
          localStorage.removeItem(chatStorageKeys(owner).serverConversations);
        }
      } catch { /* server copy is cleared */ }
      setArmed(null);
      refreshLocal();
      void loadProfile();
      flash(ar ? 'اتمسحت المحادثات.' : 'Conversations cleared.');
    } catch {
      flash(ar ? 'ما اتمسحتش — جرّب تاني.' : 'Not cleared — try again.');
    } finally {
      setBusy(null);
    }
  };

  const writeNotes = (next: MemoryNote[]) => {
    try {
      if (owner) {
        localStorage.setItem(chatStorageKeys(owner).centralMemory, JSON.stringify(next));
        localStorage.removeItem(CHAT_LEGACY_KEYS.centralMemory);
      } else {
        localStorage.setItem(CHAT_LEGACY_KEYS.centralMemory, JSON.stringify(next));
      }
    } catch { /* storage unavailable */ }
    setNotes(next);
  };

  const clearNotes = () => {
    try {
      localStorage.removeItem(CHAT_LEGACY_KEYS.centralMemory);
      localStorage.removeItem(CHAT_LEGACY_KEYS.decisions);
      if (owner) {
        localStorage.removeItem(chatStorageKeys(owner).centralMemory);
        localStorage.removeItem(chatStorageKeys(owner).decisions);
      }
    } catch { /* ignore */ }
    setArmed(null);
    refreshLocal();
    flash(ar ? 'اتمسحت ملاحظات الجهاز.' : 'Device notes cleared.');
  };

  const deleteAccount = async () => {
    setBusy('delete-account');
    try {
      const { status, data } = await accountApi.deleteAccount(
        user?.hasPassword ? deletePw : null
      );
      if (status !== 200) {
        flash(
          data.error === 'password_wrong'
            ? ar ? 'كلمة السر غلط — الحساب ما اتمسحش.' : 'Wrong password — account not deleted.'
            : ar ? 'الحساب ما اتمسحش — جرّب تاني.' : 'Account not deleted — try again.'
        );
        return;
      }
      try {
        clearChatLocalData(localStorage, owner);
        for (const f of fields) {
          clearWizardAnswersForField({
            accountFieldId: f.id, name: f.name, polygon: f.polygon,
          });
        }
        localStorage.removeItem('blinkfarms_priorities');
        localStorage.removeItem('blinkfarms_area_feddan');
        localStorage.removeItem('blinkfarms_selected_preset');
        clearCustomField();
        localStorage.removeItem('blinkfarms_auth_user');
        localStorage.removeItem('blinkfarms_onboarding_v1');
      } catch { /* ignore */ }
      try { await supabase?.auth.signOut(); } catch { /* ignore */ }
      router.push('/');
    } catch {
      flash(ar ? 'مفيش اتصال — الحساب ما اتمسحش.' : 'No connection — account not deleted.');
    } finally {
      setBusy(null);
    }
  };

  // --- field memory -------------------------------------------------------
  const deviceMatchesAccount = (f: ProfileField) =>
    deviceField.kind === 'ok' &&
    (deviceField.field.accountFieldId
      ? deviceField.field.accountFieldId === f.id
      : deviceField.field.name === f.name &&
        Array.isArray(f.polygon) &&
        JSON.stringify(deviceField.field.polygon) === JSON.stringify(f.polygon));
  const deviceIsAccountCopy = fields.some(deviceMatchesAccount);

  const startEditField = (id: string, cropId: string | null, plantingDate: string | null) => {
    setEditing(id);
    setCropDraft(cropId ?? '');
    setDateDraft(plantingDate ?? '');
    setArmed(null);
  };

  const saveAccountFieldCrop = async (f: ProfileField) => {
    setBusy(`field-${f.id}`);
    const cropId = cropDraft || null;
    const plantingDate = parsePlantingDate(dateDraft);
    const wizard = {
      ...(f.wizard && typeof f.wizard === 'object' ? (f.wizard as Record<string, unknown>) : {}),
      currentCropId: cropId,
      plantingDate,
    };
    try {
      const { status, data } = await accountApi.updateField(f.id, { wizard });
      if (status !== 200 || !data.field) throw new Error('save failed');
      if (deviceMatchesAccount(f)) saveCustomFieldCrop(cropId, plantingDate);
      setEditing(null);
      refreshLocal();
      void loadProfile();
      flash(ar ? 'اتحفظ محصول الحقل.' : 'Field crop saved.');
    } catch {
      flash(ar ? 'ما اتحفظش — جرّب تاني.' : 'Not saved — try again.');
    } finally {
      setBusy(null);
    }
  };

  const clearAccountFieldMemory = async (f: ProfileField) => {
    setBusy(`field-${f.id}`);
    const wizard = {
      ...(f.wizard && typeof f.wizard === 'object' ? (f.wizard as Record<string, unknown>) : {}),
    };
    delete wizard.currentCropId;
    delete wizard.plantingDate;
    delete wizard.rotationWizard;
    try {
      const { status } = await accountApi.updateField(f.id, { wizard, priorities: null });
      if (status !== 200) throw new Error('clear failed');
      if (deviceMatchesAccount(f)) saveCustomFieldCrop(null, null);
      clearWizardAnswersForField({
        accountFieldId: f.id, name: f.name, polygon: f.polygon,
      });
      setArmed(null);
      setEditing(null);
      refreshLocal();
      void loadProfile();
      flash(ar ? 'اتمسحت ذاكرة الحقل.' : 'Field memory cleared.');
    } catch {
      flash(ar ? 'ما اتمسحتش — جرّب تاني.' : 'Not cleared — try again.');
    } finally {
      setBusy(null);
    }
  };

  const saveDeviceCrop = () => {
    saveCustomFieldCrop(cropDraft || null, parsePlantingDate(dateDraft));
    setEditing(null);
    refreshLocal();
    flash(ar ? 'اتحفظ محصول الحقل.' : 'Field crop saved.');
  };

  const clearDeviceField = () => {
    // Device-only copy (account fields delete from /fields by name):
    // erase the copy and its wizard answers together, no ghost.
    clearDeviceFieldAndWizard(readDeviceFieldState());
    setArmed(null);
    refreshLocal();
    flash(ar ? 'اتمسح حقل الجهاز.' : 'Device field cleared.');
  };

  const noteFieldLabel = (note: MemoryNote): string => {
    if (!note.fieldKey) return ar ? 'غير مرتبطة بحقل' : 'Not tied to a field';
    if (note.fieldKey.startsWith('account:')) {
      const f = fields.find((x) => `account:${x.id}` === note.fieldKey);
      return f ? f.name : ar ? 'حقل في الحساب' : 'Account field';
    }
    if (note.fieldKey.startsWith('sample:')) return ar ? 'عينة' : 'Sample';
    return ar ? 'حقل على الجهاز' : 'Device field';
  };

  // --- shared bits ----------------------------------------------------------
  const pill =
    'inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-2xl text-xs font-bold active:scale-95 transition-all disabled:opacity-40';
  const pillGhost = `${pill} bg-white hover:bg-[#EDE6D9] text-[#243023] border border-[#384536]/10 shadow-xs`;
  const pillSoft = `${pill} bg-[#EDE6D9] hover:bg-[#E4DBCB] text-[#243023] border border-[#384536]/10 shadow-sm`;
  const pillForest = `${pill} bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] shadow-sm`;
  const pillDanger = `${pill} bg-[#A8382B] hover:bg-[#8F2E23] text-[#FAF7F2] shadow-sm`;
  const input =
    'min-h-[44px] w-full rounded-2xl border border-[#384536]/10 bg-white px-3 text-sm font-bold text-[#243023] focus:outline-none focus:border-[#2F6E3E]/50';

  const sectionHead = (
    id: string,
    icon: React.ReactNode,
    title: string,
    summary?: string
  ) => (
    <button
      type="button"
      aria-expanded={Boolean(open[id])}
      onClick={() => toggleSection(id)}
      className="w-full flex items-center gap-2.5 min-h-[52px] py-2 text-start"
    >
      <span className="text-[#2F6E3E] shrink-0">{icon}</span>
      <span className="text-sm font-black text-[#243023]">{title}</span>
      {summary && (
        <span className="text-xs font-bold text-[#7E907C] truncate min-w-0">
          <bdi>{summary}</bdi>
        </span>
      )}
      <span className="ms-auto"><Chevron open={Boolean(open[id])} /></span>
    </button>
  );

  const confirmRow = (id: string, label: string, action: () => void, busyId?: string) =>
    armed === id ? (
      <span className="inline-flex gap-2 flex-wrap" role="alert">
        <button
          type="button"
          className={pillDanger}
          disabled={busy === (busyId ?? id)}
          onClick={action}
        >
          <TrashIcon className="w-4 h-4" size={16} />
          {ar ? 'أيوه، امسح' : 'Yes, clear'}
        </button>
        <button type="button" className={pillGhost} onClick={() => setArmed(null)}>
          {ar ? 'إلغاء' : 'Cancel'}
        </button>
      </span>
    ) : (
      <button type="button" className={pillGhost} onClick={() => setArmed(id)}>
        <TrashIcon className="w-4 h-4" size={16} />
        {label}
      </button>
    );

  const areaText = (areaFeddan: number | null) => {
    const value = formatAreaValue(areaFeddan, unit);
    return value === null ? null : { value, label: areaUnitLabel(unit, ar) };
  };

  const cropEditor = (onSave: () => void, busyId: string) => (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <select
        aria-label={ar ? 'المحصول الحالي' : 'Current crop'}
        className="min-h-[44px] min-w-0 flex-1 rounded-2xl border border-[#384536]/10 bg-white px-3 text-sm font-bold text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#2F6E3E] sm:max-w-[240px]"
        value={cropDraft}
        onChange={(e) => setCropDraft(e.target.value)}
      >
        <option value="">{ar ? 'المحصول — مش مُدخل' : 'Crop — not entered'}</option>
        {FIELD_CROPS.map((c) => (
          <option key={c.id} value={c.id}>{ar ? c.ar : c.en}</option>
        ))}
      </select>
      <input
        type="date"
        aria-label={ar ? 'تاريخ الزراعة' : 'Planting date'}
        title={ar ? 'تاريخ الزراعة' : 'Planting date'}
        className="min-h-[44px] w-[150px] rounded-2xl border border-[#384536]/10 bg-white px-3 text-sm font-bold text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#2F6E3E]"
        value={dateDraft}
        max={new Date().toISOString().slice(0, 10)}
        onChange={(e) => setDateDraft(e.target.value)}
      />
      <button type="button" className={pillForest} disabled={busy === busyId} onClick={onSave}>
        <CheckIcon className="w-4 h-4" size={16} />
        {ar ? 'احفظ' : 'Save'}
      </button>
      <button type="button" className={pillGhost} onClick={() => setEditing(null)}>
        {ar ? 'إلغاء' : 'Cancel'}
      </button>
    </div>
  );

  const permLabel = (s: PermState) =>
    s === 'granted'
      ? ar ? 'مسموح' : 'Allowed'
      : s === 'denied'
        ? ar ? 'ممنوع' : 'Blocked'
        : s === 'prompt'
          ? ar ? 'لسه ما اتطلبش' : 'Not asked yet'
          : s === 'checking'
            ? ar ? 'جاري الفحص…' : 'Checking…'
            : ar ? 'غير متاح في المتصفح ده' : 'Unavailable in this browser';

  const providerLabel = !user
    ? null
    : user.authProvider === 'google'
      ? 'Google'
      : user.authProvider === 'supabase'
        ? 'Supabase'
        : ar ? 'بريد وكلمة سر' : 'Email & password';

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="min-h-dvh bg-[#F8F5EE] text-[#243023] pb-24 sm:pb-12 w-full max-w-full overflow-x-hidden font-sans select-none">
      <AppHeader active="profile" lang={lang} />
      <main className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 lg:pt-8 pb-16 w-full min-w-0">
        <div className="max-w-3xl">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-11 h-11 rounded-2xl bg-[#384536] text-[#FAF7F2] flex items-center justify-center shrink-0">
              <UserIcon className="w-5 h-5" size={20} />
            </span>
            <div className="min-w-0 flex-1">
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight truncate">
                <bdi>{user?.name || profile?.name || (ar ? 'حسابي' : 'My account')}</bdi>
              </h1>
              {(user?.email || profile?.email) && (
                <p className="text-xs font-bold text-[#576855] truncate">
                  <bdi dir="ltr">{user?.email || profile?.email}</bdi>
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => { void logout(); }}
              className="inline-flex shrink-0 items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/15 text-[#A8382B] text-xs font-bold active:scale-95 transition-all"
            >
              {ar ? 'تسجيل الخروج' : 'Log out'}
            </button>
          </div>

          {notice && (
            <p className="mt-4 rounded-2xl bg-[#EDE6D9]/60 border border-[#384536]/10 px-4 py-3 text-xs font-bold text-[#2F6E3E]" role="status">
              {notice}
            </p>
          )}

          {load.kind === 'loading' && (
            <p className="mt-6 text-xs font-bold text-[#576855]" role="status">
              {ar ? 'بيجيب بيانات حسابك…' : 'Loading your account…'}
            </p>
          )}
          {load.kind === 'unauthorized' && (
            <div className="mt-6 border-t border-[#384536]/10 pt-5" role="alert">
              <p className="font-black">{ar ? 'جلستك خلصت' : 'Your session ended'}</p>
              <p className="mt-1 text-xs font-bold text-[#576855]">
                {ar ? 'سجّل دخول تاني عشان تشوف حسابك واستهلاكك.' : 'Sign in again to see your account and usage.'}
              </p>
              <Link href="/login?next=/profile" className={`${pillForest} mt-4`}>
                {ar ? 'تسجيل الدخول' : 'Sign in'}
              </Link>
            </div>
          )}
          {load.kind === 'error' && (
            <div className="mt-6 border-t border-[#384536]/10 pt-5" role="alert">
              <p className="font-black text-[#A8382B]">{ar ? 'بيانات الحساب غير متاحة' : 'Account data unavailable'}</p>
              <button type="button" className={`${pillGhost} mt-4`} onClick={() => void loadProfile()}>
                <RefreshIcon className="w-4 h-4" size={16} />
                {ar ? 'حاول تاني' : 'Try again'}
              </button>
            </div>
          )}

          {/* 1) Account */}
          <section className="mt-4 border-t border-[#384536]/10" aria-label={ar ? 'الحساب' : 'Account'}>
            {sectionHead('account', <UserIcon className="w-5 h-5" size={20} />, ar ? 'الحساب' : 'Account',
              ar ? 'الاسم وكلمة السر' : 'Name & password')}
            {open.account && (
              <div className="pb-5 space-y-4">
                {user ? (
                  <>
                    <dl className="divide-y divide-[#384536]/10 text-sm">
                      <div className="py-3 flex items-baseline justify-between gap-3 min-w-0">
                        <dt className="text-[#576855] shrink-0">{ar ? 'البريد' : 'Email'}</dt>
                        <dd className="font-bold text-end min-w-0 [overflow-wrap:anywhere]"><bdi dir="ltr">{user.email}</bdi></dd>
                      </div>
                      <div className="py-3 flex items-baseline justify-between gap-3 min-w-0">
                        <dt className="text-[#576855] shrink-0">{ar ? 'الدخول' : 'Sign-in'}</dt>
                        <dd className="font-bold text-end"><bdi>{providerLabel}</bdi></dd>
                      </div>
                      <div className="py-3 flex items-baseline justify-between gap-3 min-w-0">
                        <dt className="text-[#576855] shrink-0">{ar ? 'من' : 'Member since'}</dt>
                        <dd className="font-bold text-end">
                          {fmtDate(user.createdAt) ? (
                            <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{fmtDate(user.createdAt)}</span>
                          ) : (
                            ar ? 'غير مسجل' : 'Not recorded'
                          )}
                        </dd>
                      </div>
                    </dl>
                    <div>
                      <label htmlFor="profile-name" className="text-sm font-bold block mb-2">
                        {ar ? 'الاسم' : 'Name'}
                      </label>
                      <div className="flex gap-2 flex-wrap">
                        <input
                          id="profile-name"
                          className={`${input} flex-1 min-w-[180px]`}
                          value={nameDraft}
                          maxLength={120}
                          autoComplete="name"
                          onChange={(e) => setNameDraft(e.target.value)}
                        />
                        <button
                          type="button"
                          className={pillForest}
                          disabled={nameBusy || !nameDraft.trim() || nameDraft.trim() === user.name}
                          onClick={() => void saveName()}
                        >
                          <CheckIcon className="w-4 h-4" size={16} />
                          {ar ? 'احفظ' : 'Save'}
                        </button>
                      </div>
                    </div>
                    {user.hasPassword ? (
                      <div>
                        <p className="text-sm font-bold mb-2">{ar ? 'كلمة السر' : 'Password'}</p>
                        <div className="grid gap-2 sm:grid-cols-3">
                          <input
                            type="password"
                            aria-label={ar ? 'كلمة السر الحالية' : 'Current password'}
                            placeholder={ar ? 'الحالية' : 'Current'}
                            autoComplete="current-password"
                            className={input}
                            value={pw.current}
                            onChange={(e) => setPw({ ...pw, current: e.target.value })}
                          />
                          <input
                            type="password"
                            aria-label={ar ? 'كلمة السر الجديدة' : 'New password'}
                            placeholder={ar ? 'الجديدة (8+)' : 'New (8+)'}
                            autoComplete="new-password"
                            className={input}
                            value={pw.next}
                            onChange={(e) => setPw({ ...pw, next: e.target.value })}
                          />
                          <input
                            type="password"
                            aria-label={ar ? 'تأكيد كلمة السر الجديدة' : 'Confirm new password'}
                            placeholder={ar ? 'تأكيد الجديدة' : 'Confirm new'}
                            autoComplete="new-password"
                            className={input}
                            value={pw.confirm}
                            onChange={(e) => setPw({ ...pw, confirm: e.target.value })}
                          />
                        </div>
                        {pwError && <p className="mt-2 text-xs font-bold text-[#A8382B]" role="alert">{pwError}</p>}
                        <button
                          type="button"
                          className={`${pillSoft} mt-3`}
                          disabled={pwBusy || !pw.current || !pw.next || !pw.confirm}
                          onClick={() => void savePassword()}
                        >
                          {ar ? 'غيّر كلمة السر' : 'Change password'}
                        </button>
                        <p className="mt-2 text-[11px] text-[#576855]">
                          {ar ? 'التغيير بيقفل جلساتك على أجهزة تانية.' : 'Changing it signs out your other devices.'}
                        </p>
                      </div>
                    ) : (
                      <p className="text-sm">
                        <span className="font-bold">{ar ? 'كلمة السر' : 'Password'}</span>{' '}
                        <span className="text-[#576855] font-bold">
                          · {ar ? 'غير متاح — دخولك بـ' : 'Unavailable — you sign in with '}<bdi>{providerLabel}</bdi>
                        </span>
                      </p>
                    )}
                  </>
                ) : (
                  load.kind !== 'loading' && (
                    <p className="text-xs font-bold text-[#576855]">
                      {ar ? 'غير متاح دلوقتي.' : 'Unavailable right now.'}
                    </p>
                  )
                )}
                <button
                  type="button"
                  className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/15 text-[#A8382B] text-xs font-bold active:scale-95 transition-all"
                  onClick={() => void logout()}
                >
                  {ar ? 'تسجيل الخروج' : 'Sign out'}
                </button>
              </div>
            )}
          </section>

          {/* 2) Preferences */}
          <section className="border-t border-[#384536]/10" aria-label={ar ? 'التفضيلات' : 'Preferences'}>
            {sectionHead('prefs', <SlidersIcon className="w-5 h-5" size={20} />, ar ? 'التفضيلات' : 'Preferences',
              `${ar ? 'عربي' : 'English'} · ${areaUnitLabel(unit, ar)}`)}
            {open.prefs && (
              <div className="pb-5 space-y-4">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <span className="text-sm font-bold inline-flex items-center gap-2">
                    <GlobeIcon className="w-4 h-4 text-[#2F6E3E]" size={16} />
                    {ar ? 'اللغة' : 'Language'}
                  </span>
                  <div className="flex items-center bg-[#EDE6D9] p-1 rounded-2xl text-xs font-bold border border-[#384536]/10 shadow-sm" role="group" aria-label={ar ? 'اللغة' : 'Language'}>
                    {(['ar', 'en'] as const).map((l) => (
                      <button
                        key={l}
                        type="button"
                        aria-pressed={lang === l}
                        disabled={lang === l}
                        onClick={toggleLang}
                        className={`inline-flex items-center min-h-[44px] px-3 rounded-xl transition-all ${lang === l ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold' : 'text-[#576855] hover:text-[#243023]'}`}
                      >
                        {l === 'ar' ? 'عربي' : 'English'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <span className="text-sm font-bold inline-flex items-center gap-2">
                    <RulerIcon className="w-4 h-4 text-[#2F6E3E]" size={16} />
                    {ar ? 'وحدة المساحة' : 'Area unit'}
                  </span>
                  <div className="flex items-center bg-[#EDE6D9] p-1 rounded-2xl text-xs font-bold border border-[#384536]/10 shadow-sm" role="group" aria-label={ar ? 'وحدة المساحة' : 'Area unit'}>
                    {AREA_UNITS.map((u) => (
                      <button
                        key={u}
                        type="button"
                        aria-pressed={unit === u}
                        onClick={() => { setUnit(u); updateSetting({ areaUnit: u }); }}
                        className={`inline-flex items-center min-h-[44px] px-3 rounded-xl transition-all ${unit === u ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold' : 'text-[#576855] hover:text-[#243023]'}`}
                      >
                        {areaUnitLabel(u, ar)}
                      </button>
                    ))}
                  </div>
                </div>
                {onboarding && (
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <span className="text-sm font-bold">{ar ? 'هدفك' : 'Your goal'}</span>
                    <div className="inline-flex items-center bg-[#EDE6D9] p-1 rounded-2xl text-xs font-bold border border-[#384536]/10 shadow-sm flex-wrap" role="radiogroup" aria-label={ar ? 'هدفك' : 'Your goal'}>
                      {(Object.keys(GOAL_LABELS) as UserGoal[]).map((g) => (
                        <button
                          key={g}
                          type="button"
                          role="radio"
                          aria-checked={onboarding.goal === g}
                          onClick={() => { setOnboarding(writeOnboarding({ ...onboarding, goal: g })); updateSetting({ goal: g }); }}
                          className={`inline-flex items-center min-h-[44px] px-3 rounded-xl transition-all ${onboarding.goal === g ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold' : 'text-[#576855] hover:text-[#243023]'}`}
                        >
                          {ar ? GOAL_LABELS[g][0] : GOAL_LABELS[g][1]}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <span className="text-sm font-bold inline-flex items-center gap-2">
                    <VolumeIcon className="w-4 h-4 text-[#2F6E3E]" size={16} />
                    {ar ? 'قراءة ردود المساعد صوتيًا' : 'Read assistant replies aloud'}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={ttsAutoplay}
                    onClick={() => { const next = !ttsAutoplay; setTtsAutoplay(next); updateSetting({ ttsAutoplay: next }); }}
                    className={`min-h-[44px] px-4 rounded-2xl text-xs font-bold border shadow-sm transition-all ${ttsAutoplay ? 'bg-[#384536] text-[#FAF7F2] border-[#384536]' : 'bg-[#EDE6D9] text-[#576855] border-[#384536]/10'}`}
                  >
                    {ttsAutoplay ? (ar ? 'شغال' : 'On') : (ar ? 'مقفول' : 'Off')}
                  </button>
                </div>
                <p className="text-[11px] leading-relaxed text-[#576855]">
                  {ar
                    ? 'اللغة والوحدة والهدف وقراءة الردود محفوظة على حسابك وترجع على أي جهاز بعد الدخول. الوحدة بتظهر في كل الصفحات والشات، وقراءة الردود بصوت الجهاز.'
                    : 'Language, unit, goal and read-aloud are saved on your account and restored on any device after sign-in. The unit applies everywhere, chat included; read-aloud uses the device voice.'}
                </p>
              </div>
            )}
          </section>

          {/* 3) Usage — measured counts only */}
          <section className="border-t border-[#384536]/10" aria-label={ar ? 'الاستهلاك' : 'Usage'}>
            {sectionHead('usage', <GaugeIcon className="w-5 h-5" size={20} />, ar ? 'الاستهلاك' : 'Usage',
              usage ? `${fmtInt(usage.fields)} ${ar ? 'حقل' : 'fields'} · ${fmtInt(usage.messages)} ${ar ? 'رسالة' : 'messages'}` : undefined)}
            {open.usage && (
              <div className="pb-5">
                {usage ? (
                  <>
                    <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-5">
                      {(
                        [
                          [ar ? 'حقول' : 'Fields', fmtInt(usage.fields)],
                          [ar ? 'محادثات' : 'Conversations', fmtInt(usage.conversations)],
                          [ar ? 'رسائل' : 'Messages', fmtInt(usage.messages)],
                          [ar ? 'منك' : 'From you', fmtInt(usage.userMessages)],
                          [ar ? 'من المساعد' : 'From assistant', fmtInt(usage.assistantMessages)],
                          [ar ? 'خطط دورة' : 'Rotation plans', fmtInt(usage.rotationPlans)],
                          [ar ? 'جلسات نشطة' : 'Active sessions', fmtInt(usage.activeSessions)],
                          [ar ? 'حروف الرسائل' : 'Message characters', fmtInt(usage.messageChars)],
                        ] as [string, string][]
                      ).map(([label, value]) => (
                        <div key={label} className="flex flex-col">
                          <dt className="order-2 text-xs font-bold text-[#576855] mt-0.5">{label}</dt>
                          <dd dir="ltr" className="order-1 text-2xl font-black tabular-nums [unicode-bidi:isolate] text-start">{value}</dd>
                        </div>
                      ))}
                      <div className="flex flex-col">
                        <dt className="order-2 text-xs font-bold text-[#576855] mt-0.5">{ar ? 'إجمالي مساحة حقولك' : 'Total field area'}</dt>
                        <dd className="order-1 text-2xl font-black">
                          {areaText(usage.totalAreaFeddan) ? (
                            <>
                              <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{areaText(usage.totalAreaFeddan)!.value}</span>{' '}
                              <span className="text-sm text-[#576855]">{areaText(usage.totalAreaFeddan)!.label}</span>
                            </>
                          ) : (
                            <span className="text-sm text-[#576855]">{ar ? 'غير متاح' : 'Unavailable'}</span>
                          )}
                        </dd>
                      </div>
                    </dl>
                    <ul className="mt-5 divide-y divide-[#384536]/10 text-sm">
                      <li className="py-3 flex items-center justify-between gap-3">
                        <span className="font-bold">{ar ? 'آخر محادثة' : 'Last conversation'}</span>
                        <span className="text-xs font-bold text-[#576855]">
                          {fmtDate(usage.lastConversationAt) ? (
                            <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{fmtDate(usage.lastConversationAt)}</span>
                          ) : (
                            ar ? 'مفيش' : 'None'
                          )}
                        </span>
                      </li>
                      {[
                        ar ? 'توكنز النموذج' : 'Model tokens',
                        ar ? 'طلبات الأدوات' : 'Tool calls',
                        ar ? 'حدود الاستخدام' : 'Usage limits',
                      ].map((label) => (
                        <li key={label} className="py-3 flex items-center justify-between gap-3">
                          <span className="font-bold">{label}</span>
                          <span className="text-xs font-bold text-[#B87314]">
                            {ar ? 'غير متاح — مش بتتسجل' : 'Unavailable — not recorded'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="text-xs font-bold text-[#576855]">
                    {load.kind === 'loading'
                      ? ar ? 'بيتحسب…' : 'Counting…'
                      : ar ? 'غير متاح دلوقتي.' : 'Unavailable right now.'}
                  </p>
                )}
              </div>
            )}
          </section>

          {/* 4) Field memory — only what is actually stored */}
          <section className="border-t border-[#384536]/10" aria-label={ar ? 'ذاكرة الحقل' : 'Field memory'}>
            {sectionHead('memory', <LeafIcon className="w-5 h-5" size={20} />, ar ? 'ذاكرة الحقل' : 'Field memory',
              load.kind === 'ok'
                ? `${fmtInt(fields.length)} ${ar ? 'حقل' : 'fields'} · ${fmtInt(notes.length)} ${ar ? 'ملاحظة' : 'notes'}`
                : `${fmtInt(notes.length)} ${ar ? 'ملاحظة' : 'notes'}`)}
            {open.memory && (
              <div className="pb-5 space-y-6">
                {load.kind === 'ok' && fields.length === 0 && deviceField.kind !== 'ok' && (
                  <p className="text-xs font-bold text-[#576855]">
                    {ar ? 'مفيش حقول محفوظة لسه.' : 'No saved fields yet.'}{' '}
                    <Link href="/fields/new" className="underline underline-offset-4 font-black text-[#2F6E3E]">
                      {ar ? 'ارسم حقل' : 'Draw a field'}
                    </Link>
                  </p>
                )}
                {fields.map((f) => {
                  const { cropId, plantingDate } = parseFieldCrop(f.wizard);
                  const wizard = f.wizard && typeof f.wizard === 'object'
                    ? (f.wizard as Record<string, unknown>) : {};
                  const hasRotation = Boolean(wizard.rotationWizard);
                  const hasPriorities = Boolean(f.priorities);
                  const area = areaText(
                    f.areaFeddan ??
                      (Array.isArray(f.polygon) && f.polygon.length >= 3
                        ? calculatePolygonAreaFeddan(f.polygon as LatLon[])
                        : null)
                  );
                  return (
                    <article key={f.id} className="border-b border-[#384536]/10 pb-5 last:border-0 last:pb-0">
                      <div className="flex items-start justify-between gap-3 min-w-0">
                        <h3 className="font-black min-w-0">
                          <bdi>{f.name}</bdi>
                          <span className="text-xs font-black text-[#2F6E3E]">
                            {' '}· {ar ? 'في حسابك' : 'In your account'}
                            {deviceMatchesAccount(f) ? (ar ? ' · محمّل على الجهاز' : ' · loaded on device') : ''}
                          </span>
                        </h3>
                        {area && (
                          <p className="shrink-0 inline-flex items-baseline gap-1.5">
                            <span dir="ltr" className="tabular-nums [unicode-bidi:isolate] text-xl font-black text-[#2F6E3E]">{area.value}</span>
                            <span className="text-xs font-bold text-[#576855]">{area.label}</span>
                          </p>
                        )}
                      </div>
                      <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs font-bold text-[#576855]">
                        <span>
                          {fieldCropLabel(cropId, ar) ? (
                            <bdi>{fieldCropLabel(cropId, ar)}</bdi>
                          ) : (
                            ar ? 'المحصول مش مُدخل' : 'Crop not entered'
                          )}
                        </span>
                        <span>
                          {plantingDate ? (
                            <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{fmtDate(plantingDate)}</span>
                          ) : (
                            ar ? 'تاريخ الزراعة مش مُدخل' : 'Planting date not entered'
                          )}
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <MessageCircleIcon className="w-3.5 h-3.5" size={14} />
                          <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{fmtInt(f.conversationCount)}</span>
                          {ar ? 'محادثة' : 'chats'}
                        </span>
                        {hasRotation && <span>{ar ? 'إجابات دورة محفوظة' : 'Rotation answers saved'}</span>}
                        {hasPriorities && <span>{ar ? 'أولويات محفوظة' : 'Priorities saved'}</span>}
                      </p>
                      {editing === f.id ? (
                        cropEditor(() => void saveAccountFieldCrop(f), `field-${f.id}`)
                      ) : (
                        <div className="mt-3 flex gap-2 flex-wrap">
                          <button type="button" className={pillSoft} onClick={() => startEditField(f.id, cropId, plantingDate)}>
                            {ar ? 'عدّل المحصول' : 'Edit crop'}
                          </button>
                          {(cropId || plantingDate || hasRotation || hasPriorities) &&
                            confirmRow(`clear-field-${f.id}`, ar ? 'امسح الذاكرة' : 'Clear memory',
                              () => void clearAccountFieldMemory(f), `field-${f.id}`)}
                        </div>
                      )}
                      {armed === `clear-field-${f.id}` && (
                        <p className="mt-2 text-xs font-bold text-[#A8382B]" role="alert">
                          {ar
                            ? 'هيتمسح المحصول والتاريخ وإجابات الدورة والأولويات. الحقل وحدوده والمحادثات هيفضلوا.'
                            : 'Crop, date, rotation answers and priorities go. The field, boundary and chats stay.'}
                        </p>
                      )}
                    </article>
                  );
                })}

                {deviceField.kind === 'ok' && !deviceIsAccountCopy && (
                  <article className="border-b border-[#384536]/10 pb-5 last:border-0 last:pb-0">
                    <div className="flex items-start justify-between gap-3 min-w-0">
                      <h3 className="font-black min-w-0">
                        <bdi>{deviceField.field.name || (ar ? 'حقلّي' : 'My field')}</bdi>
                        <span className="text-xs font-black text-[#B87314]">
                          {' '}· {ar ? 'على الجهاز بس' : 'Device only'}
                        </span>
                      </h3>
                      {areaText(calculatePolygonAreaFeddan(deviceField.field.polygon)) && (
                        <p className="shrink-0 inline-flex items-baseline gap-1.5">
                          <span dir="ltr" className="tabular-nums [unicode-bidi:isolate] text-xl font-black text-[#2F6E3E]">
                            {areaText(calculatePolygonAreaFeddan(deviceField.field.polygon))!.value}
                          </span>
                          <span className="text-xs font-bold text-[#576855]">
                            {areaText(calculatePolygonAreaFeddan(deviceField.field.polygon))!.label}
                          </span>
                        </p>
                      )}
                    </div>
                    <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs font-bold text-[#576855]">
                      <span>
                        {fieldCropLabel(deviceField.field.cropId, ar) ? (
                          <bdi>{fieldCropLabel(deviceField.field.cropId, ar)}</bdi>
                        ) : (
                          ar ? 'المحصول مش مُدخل' : 'Crop not entered'
                        )}
                      </span>
                      <span>
                        {deviceField.field.plantingDate ? (
                          <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{fmtDate(deviceField.field.plantingDate)}</span>
                        ) : (
                          ar ? 'تاريخ الزراعة مش مُدخل' : 'Planting date not entered'
                        )}
                      </span>
                    </p>
                    {editing === 'device' ? (
                      cropEditor(saveDeviceCrop, 'device')
                    ) : (
                      <div className="mt-3 flex gap-2 flex-wrap">
                        <button
                          type="button"
                          className={pillSoft}
                          onClick={() => startEditField('device', deviceField.field.cropId, deviceField.field.plantingDate)}
                        >
                          {ar ? 'عدّل المحصول' : 'Edit crop'}
                        </button>
                        {confirmRow('clear-device', ar ? 'امسح حقل الجهاز' : 'Clear device field', clearDeviceField)}
                      </div>
                    )}
                    {armed === 'clear-device' && (
                      <p className="mt-2 text-xs font-bold text-[#A8382B]" role="alert">
                        {ar ? 'الحذف نهائي من الجهاز ده.' : 'Deletion from this device is final.'}
                      </p>
                    )}
                  </article>
                )}
                {deviceField.kind === 'corrupt' && (
                  <p className="text-xs font-bold text-[#A8382B]" role="alert">
                    {ar ? 'بيانات حقل الجهاز تالفة — امسحها من «حقولي».' : 'Device field data is corrupt — clear it from Fields.'}
                  </p>
                )}

                <div>
                  <h3 className="text-sm font-black inline-flex items-center gap-2">
                    <LayersIcon className="w-4 h-4 text-[#2F6E3E]" size={16} />
                    {ar ? 'ملاحظات الجهاز' : 'Device notes'}
                    <span dir="ltr" className="tabular-nums [unicode-bidi:isolate] text-[#576855]">{fmtInt(notes.length)}</span>
                  </h3>
                  {notes.length === 0 ? (
                    <p className="mt-1 text-xs font-bold text-[#576855]">
                      {ar ? 'مفيش ملاحظات محفوظة على الجهاز.' : 'No notes saved on this device.'}
                    </p>
                  ) : (
                    <ul className="mt-2 divide-y divide-[#384536]/10">
                      {notes.map((note, i) => (
                        <li key={`${i}-${note.text.slice(0, 24)}`} className="py-3 flex items-start gap-3 min-w-0">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-bold [overflow-wrap:anywhere]"><bdi>{note.text}</bdi></p>
                            <p className="text-[11px] font-bold text-[#7E907C] mt-0.5">
                              <bdi>{noteFieldLabel(note)}</bdi>
                            </p>
                          </div>
                          {armed === `note-${i}` ? (
                            <span className="shrink-0 inline-flex gap-2" role="alert">
                              <button
                                type="button"
                                className={pillDanger}
                                onClick={() => {
                                  writeNotes(notes.filter((_, j) => j !== i));
                                  setArmed(null);
                                }}
                              >
                                {ar ? 'امسح' : 'Delete'}
                              </button>
                              <button type="button" className={pillGhost} onClick={() => setArmed(null)}>
                                {ar ? 'إلغاء' : 'Cancel'}
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              aria-label={ar ? 'امسح الملاحظة' : 'Delete note'}
                              className="shrink-0 inline-flex items-center justify-center w-11 h-11 rounded-2xl bg-white hover:bg-[#A8382B]/10 text-[#A8382B] border border-[#384536]/10 active:scale-95 transition-all"
                              onClick={() => setArmed(`note-${i}`)}
                            >
                              <TrashIcon className="w-4 h-4" size={16} />
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {decisionsCount > 0 && (
                    <p className="mt-2 text-[11px] font-bold text-[#576855]">
                      {ar ? 'قرارات ذاكرة محفوظة: ' : 'Saved memory decisions: '}
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{fmtInt(decisionsCount)}</span>
                    </p>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* 5) Permissions & status — read-only, no prompts on open */}
          <section className="border-t border-[#384536]/10" aria-label={ar ? 'الصلاحيات والحالة' : 'Permissions & status'}>
            {sectionHead('status', <ShieldCheckIcon className="w-5 h-5" size={20} />, ar ? 'الصلاحيات والحالة' : 'Permissions & status')}
            {open.status && (
              <div className="pb-5">
                <ul className="divide-y divide-[#384536]/10 text-sm">
                  <li className="py-3 flex items-center justify-between gap-3">
                    <span className="font-bold inline-flex items-center gap-2">
                      <MicIcon className="w-4 h-4 text-[#2F6E3E]" size={16} />
                      {ar ? 'المايك' : 'Microphone'}
                    </span>
                    <span className={`text-xs font-bold ${perms.mic === 'granted' ? 'text-[#2F6E3E]' : perms.mic === 'denied' ? 'text-[#A8382B]' : 'text-[#576855]'}`}>
                      {permLabel(perms.mic)}
                    </span>
                  </li>
                  <li className="py-3 flex items-center justify-between gap-3">
                    <span className="font-bold inline-flex items-center gap-2">
                      <MapPinIcon className="w-4 h-4 text-[#2F6E3E]" size={16} />
                      {ar ? 'الموقع' : 'Location'}
                    </span>
                    <span className={`text-xs font-bold ${perms.geo === 'granted' ? 'text-[#2F6E3E]' : perms.geo === 'denied' ? 'text-[#A8382B]' : 'text-[#576855]'}`}>
                      {permLabel(perms.geo)}
                    </span>
                  </li>
                  <li className="py-3 flex items-center justify-between gap-3">
                    <span className="font-bold">{ar ? 'الاتصال' : 'Connection'}</span>
                    <span className={`text-xs font-bold ${online ? 'text-[#2F6E3E]' : 'text-[#A8382B]'}`}>
                      {online ? (ar ? 'متصل' : 'Online') : ar ? 'مش متصل' : 'Offline'}
                    </span>
                  </li>
                  <li className="py-3 flex items-center justify-between gap-3">
                    <span className="font-bold">{ar ? 'بيانات حسابك' : 'Your account data'}</span>
                    <span className={`text-xs font-bold ${load.kind === 'ok' ? 'text-[#2F6E3E]' : 'text-[#A8382B]'}`}>
                      {load.kind === 'ok'
                        ? ar ? 'بترد' : 'Responding'
                        : load.kind === 'loading'
                          ? ar ? 'جاري الفحص…' : 'Checking…'
                          : ar ? 'غير متاحة' : 'Unavailable'}
                    </span>
                  </li>
                  <li className="py-3 flex items-center justify-between gap-3 flex-wrap">
                    <span className="font-bold">{ar ? 'محرك الحساب' : 'Calculation engine'}</span>
                    {engine === 'checking' || engine === 'idle' ? (
                      <span className="text-xs font-bold text-[#576855]" role="status">
                        {ar ? 'جاري الفحص…' : 'Checking…'}
                      </span>
                    ) : engine === 'ok' ? (
                      <span className="text-xs font-bold text-[#2F6E3E]">{ar ? 'بيرد' : 'Responding'}</span>
                    ) : (
                      <span className="inline-flex items-center gap-2">
                        <span className="text-xs font-bold text-[#A8382B]">{ar ? 'مش بيرد' : 'Not responding'}</span>
                        <button type="button" className={pillGhost} onClick={() => void checkEngine()}>
                          <RefreshIcon className="w-4 h-4" size={16} />
                          {ar ? 'افحص تاني' : 'Check again'}
                        </button>
                      </span>
                    )}
                  </li>
                </ul>
                <p className="mt-2 text-[11px] leading-relaxed text-[#576855]">
                  {ar
                    ? 'الصلاحيات بتتغير من إعدادات المتصفح — الصفحة دي بتقراها بس.'
                    : 'Permissions change in browser settings — this page only reads them.'}
                </p>
              </div>
            )}
          </section>

          {/* 6) Privacy */}
          <section className="border-t border-b border-[#384536]/10" aria-label={ar ? 'الخصوصية' : 'Privacy'}>
            {sectionHead('privacy', <DownloadIcon className="w-5 h-5" size={20} />, ar ? 'الخصوصية' : 'Privacy')}
            {open.privacy && (
              <div className="pb-6 space-y-5">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="min-w-0">
                    <p className="text-sm font-bold">{ar ? 'تصدير بياناتك' : 'Export your data'}</p>
                    <p className="text-[11px] font-bold text-[#576855] mt-0.5">
                      {ar
                        ? 'ملف JSON: حسابك وحقولك وخططك ومحادثاتك من السيرفر. بيانات الجهاز مش فيه.'
                        : 'JSON file: account, fields, plans and chats from the server. Device data is not in it.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    className={pillSoft}
                    disabled={busy === 'export' || load.kind !== 'ok'}
                    onClick={() => void exportData()}
                  >
                    <DownloadIcon className="w-4 h-4" size={16} />
                    {ar ? 'نزّل' : 'Download'}
                  </button>
                </div>

                <div className="flex items-center justify-between gap-3 flex-wrap border-t border-[#384536]/10 pt-4">
                  <div className="min-w-0">
                    <p className="text-sm font-bold">
                      {ar ? 'مسح المحادثات' : 'Clear conversations'}{' '}
                      {usage && (
                        <span dir="ltr" className="tabular-nums [unicode-bidi:isolate] text-[#576855]">{fmtInt(usage.conversations)}</span>
                      )}
                      {localChats !== null && localChats > 0 && (
                        <span className="text-xs text-[#576855]">
                          {' '}· {ar ? 'على الجهاز' : 'on device'}{' '}
                          <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">{fmtInt(localChats)}</span>
                        </span>
                      )}
                    </p>
                    <p className="text-[11px] font-bold text-[#576855] mt-0.5">
                      {ar ? 'من السيرفر والجهاز. المسح نهائي.' : 'From server and device. Clearing is final.'}
                    </p>
                  </div>
                  {confirmRow('clear-chats', ar ? 'امسح' : 'Clear',
                    () => void clearConversations())}
                </div>

                <div className="flex items-center justify-between gap-3 flex-wrap border-t border-[#384536]/10 pt-4">
                  <div className="min-w-0">
                    <p className="text-sm font-bold">
                      {ar ? 'مسح ملاحظات الجهاز' : 'Clear device notes'}{' '}
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate] text-[#576855]">{fmtInt(notes.length)}</span>
                    </p>
                    <p className="text-[11px] font-bold text-[#576855] mt-0.5">
                      {ar ? 'الملاحظات وقرارات الذاكرة على الجهاز ده. المسح نهائي.' : 'Notes and memory decisions on this device. Clearing is final.'}
                    </p>
                  </div>
                  {confirmRow('clear-notes', ar ? 'امسح' : 'Clear', clearNotes)}
                </div>

                {user && (
                  <div className="border-t border-[#384536]/10 pt-4">
                    <p className="text-sm font-black text-[#A8382B]">{ar ? 'حذف الحساب' : 'Delete account'}</p>
                    <p className="text-[11px] font-bold text-[#576855] mt-0.5">
                      {ar
                        ? 'بيتمسح حسابك وحقولك وخططك ومحادثاتك من السيرفر، وحقل الجهاز وملاحظاته من هنا. نهائي ومفيش رجوع.'
                        : 'Deletes your account, fields, plans and chats from the server, plus the device field and notes here. Final, no undo.'}
                    </p>
                    {armed === 'delete-account' ? (
                      <div className="mt-3 space-y-3" role="alert">
                        {user.hasPassword && (
                          <input
                            type="password"
                            aria-label={ar ? 'كلمة السر لتأكيد الحذف' : 'Password to confirm deletion'}
                            placeholder={ar ? 'كلمة السر للتأكيد' : 'Password to confirm'}
                            autoComplete="current-password"
                            className={`${input} sm:max-w-[280px]`}
                            value={deletePw}
                            onChange={(e) => setDeletePw(e.target.value)}
                          />
                        )}
                        <div className="flex gap-2 flex-wrap">
                          <button
                            type="button"
                            className={pillDanger}
                            disabled={busy === 'delete-account' || (user.hasPassword && !deletePw)}
                            onClick={() => void deleteAccount()}
                          >
                            <TrashIcon className="w-4 h-4" size={16} />
                            {ar ? 'أيوه، احذف حسابي نهائيًا' : 'Yes, delete my account'}
                          </button>
                          <button
                            type="button"
                            className={pillGhost}
                            onClick={() => { setArmed(null); setDeletePw(''); }}
                          >
                            {ar ? 'إلغاء' : 'Cancel'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className={`${pillGhost} mt-3 !text-[#A8382B]`}
                        onClick={() => setArmed('delete-account')}
                      >
                        <TrashIcon className="w-4 h-4" size={16} />
                        {ar ? 'احذف حسابي' : 'Delete my account'}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          <p className="text-[11px] leading-relaxed text-[#576855] pt-4">
            <Link href="/fields" className="font-bold underline underline-offset-4">
              {ar ? 'حقولي' : 'My fields'}
            </Link>
          </p>
        </div>
      </main>
      <MobileNav active="profile" lang={lang} />
    </div>
  );
}
