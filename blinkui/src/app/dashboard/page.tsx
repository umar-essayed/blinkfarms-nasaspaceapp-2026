'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import {
  DataAvailabilityStatus,
  FieldMemoryState,
  FlashDroughtTelemetry,
  Language,
  RotationStrategy,
  UnifiedFarmVitals,
} from '@/lib/types';
import {
  DEFAULT_PRIORITIES,
  DEMO_FIELDS,
  FieldPreset,
  UserPriorities,
  calculatePolygonAreaFeddan,
  deriveFieldMemoryFromCoords,
  polygonCentroid,
} from '@/lib/fieldPresets';
import { simulateRotationStrategies } from '@/lib/fieldShiftEngine';
import {
  clearLiveDecisionCache,
  fetchLiveDecisionFromPython,
  fetchSimulationFromPython,
  peekLiveDecision,
  type LiveUrgency,
} from '@/lib/pythonBridgeClient';
import { mapLiveDecision } from '@/lib/liveDecision';
import { dirFor, fmtDisplayDate, t } from '@/lib/i18n';
import { Alert } from '@/components/ui';
import {
  fieldCropLabel,
  isFieldCropId,
  parseAccountRotationWizard,
  parseFieldCrop,
  parseStoredRotationWizard,
  readCustomField,
  readOnboarding,
  rotationWizardFieldKey,
  rotationWizardStorageKey,
  saveFieldSelection,
  setupChecklist,
} from '@/lib/flow';
import { accountApi, type AccountField } from '@/lib/accountClient';
import {
  appendMeasurement,
  latestMeasurement,
  measurementFingerprint,
  measurementStorageKey,
  parseStoredMeasurement,
  type FieldMeasurement,
} from '@/lib/fieldMeasurement';
import FieldMeasurementEntry from '@/components/FieldMeasurementEntry';
import { SETTINGS_EVENT, syncAccountSettings } from '@/lib/settingsClient';
import {
  accountPolygon,
  adoptAccountFieldToDevice,
  bootFieldSelection,
  deviceSlotIsOthers,
  fieldSaveErrorMessage,
  newClientFieldId,
  readDeviceFieldState,
  saveBoundaryToAccount,
} from '@/lib/fieldSync';
import { PageLoading } from '@/components/AppNav';
import FarmSetupGateway from '@/components/FarmSetupGateway';
import AgronomicWizard, { WizardAnswers } from '@/components/AgronomicWizard';
import { UserProfile } from '@/components/AuthGateway';
import CropRotationPlanner from '@/components/CropRotationPlanner';
import RotationAssumptions from '@/components/RotationAssumptions';
import {
  hasInlineOverrides,
  inlineOverridesStorageKey,
  memoryPatchForInputs,
  parseInlineOverrides,
  prioritiesForInputs,
  resolveRotationInputs,
  type InlineRotationOverrides,
} from '@/lib/rotationDefaults';
import LiveDataList from '@/components/LiveDataList';
import FarmerMorningVitals from '@/components/FarmerMorningVitals';
import NasaScienceLabModal from '@/components/NasaScienceLabModal';
import {
  InfoIcon,
  LightningIcon,
  RefreshIcon,
  SatelliteIcon,
  UserIcon,
} from '@/components/Icons';

// Round 6: the map is the first thing under the header, full-bleed
// edge to edge — no card, border, or radius around it.
const FieldMap = dynamic(() => import('@/components/FieldMap'), {
  ssr: false,
  loading: () => (
    <div
      className="flex h-[54dvh] min-h-[360px] w-full items-center justify-center bg-[#1B241A] text-[#FAF7F2]/70 sm:h-[58dvh] sm:max-h-[640px]"
      role="status"
      aria-busy="true"
      aria-label="تحميل الخريطة"
    >
      <SatelliteIcon className="h-8 w-8 animate-pulse" />
    </div>
  ),
});

type SimulationStatus = 'loading' | 'ready' | 'local';

export default function BlinkFarmsApp() {
  const router = useRouter();
  const [lang, setLang] = useState<Language>('ar');
  const d = t(lang);
  const [activeTab, setActiveTab] = useState<'radar' | 'rotation'>('radar');
  const [appStep, setAppStep] = useState<'farm_setup' | 'dashboard'>('dashboard');
  const [bootReady, setBootReady] = useState(false);
  const [checklistDismissed, setChecklistDismissed] = useState(false);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);

  const [currentLat, setCurrentLat] = useState(30.85);
  const [currentLon, setCurrentLon] = useState(31.05);
  const [currentFieldName, setCurrentFieldName] =
    useState('دلتا النيل (طنطا / الغربية)');
  const [selectedPresetId, setSelectedPresetId] = useState('nile_delta');
  // Area of the sample polygon actually shown — never a planted default
  // that disagrees with the map/fields pages for the same field.
  const [currentAreaFeddan, setCurrentAreaFeddan] = useState(() =>
    Number(calculatePolygonAreaFeddan(DEMO_FIELDS[0].polygonBoundary).toFixed(2))
  );
  const [customPolygon, setCustomPolygon] = useState<[number, number][] | null>(null);
  // User-entered current crop + planting date for the custom field.
  // Null = not entered: no crop is invented, ETc stays unavailable.
  const [customCrop, setCustomCrop] = useState<{
    cropId: string | null;
    plantingDate: string | null;
  }>({ cropId: null, plantingDate: null });
  // Account identity of the field on screen (null = sample / device-only).
  // Wizard sync, boundary edits and deletes address the record by this
  // id — never by name+polygon matching.
  const [accountFieldId, setAccountFieldId] = useState<string | null>(null);
  const [accountFields, setAccountFields] = useState<AccountField[]>([]);
  const [fieldNotice, setFieldNotice] = useState<{
    text: string; kind: 'error' | 'ok';
  } | null>(null);
  // One client id per new-field save intent: retries never duplicate.
  const pendingFieldIdRef = useRef<string | null>(null);

  const activePreset = useMemo(
    () => DEMO_FIELDS.find((p) => p.id === selectedPresetId),
    [selectedPresetId]
  );

  const activePolygonBoundary = useMemo(() => {
    if (selectedPresetId !== 'custom') return activePreset?.polygonBoundary;
    if (customPolygon && customPolygon.length >= 3) return customPolygon;
    return undefined;
  }, [selectedPresetId, activePreset, customPolygon]);

  const displayFieldName = useMemo(() => {
    if (selectedPresetId !== 'custom' && activePreset) {
      return lang === 'ar' ? activePreset.nameAr : activePreset.nameEn;
    }
    return currentFieldName;
  }, [selectedPresetId, activePreset, lang, currentFieldName]);

  // The wizard is an optional refinement, never a gate: the planner
  // renders immediately from known field data + declared assumptions.
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardAnswers, setWizardAnswers] = useState<WizardAnswers | null>(null);
  const [inlineOverrides, setInlineOverrides] =
    useState<InlineRotationOverrides>({});
  const [customMemoryOverrides, setCustomMemoryOverrides] =
    useState<Partial<FieldMemoryState> | null>(null);
  const [priorities, setPriorities] = useState<UserPriorities>(DEFAULT_PRIORITIES);
  const [selectedStrategyId, setSelectedStrategyId] =
    useState<'balanced' | 'water_saving' | 'current'>('balanced');
  const [whatIfWaterCutPercent, setWhatIfWaterCutPercent] = useState(0);
  const [whatIfHeatwaveC, setWhatIfHeatwaveC] = useState(0);

  const [scienceModalConfig, setScienceModalConfig] = useState<{
    isOpen: boolean;
    tab: 'diagnostic' | 'satellites' | 'equations' | 'topsis';
    eqId?: number;
    targetMetric?: 'health' | 'irrigation' | 'spray' | 'temp' | 'drought' | 'rotation';
  }>({ isOpen: false, tab: 'diagnostic', targetMetric: 'health' });

  // ---- Field data state: null means unavailable, never a default number.
  const [liveTelemetry, setLiveTelemetry] = useState<FlashDroughtTelemetry | null>(null);
  const [serverVitals, setServerVitals] = useState<UnifiedFarmVitals | null>(null);
  const [liveStrategies, setLiveStrategies] = useState<RotationStrategy[] | null>(null);
  const [telemetryStatus, setTelemetryStatus] =
    useState<DataAvailabilityStatus>('loading');
  const [simulationStatus, setSimulationStatus] = useState<SimulationStatus>('loading');
  const [retryNonce, setRetryNonce] = useState(0);
  const [decisionMeta, setDecisionMeta] = useState<{
    urgency: LiveUrgency | null;
    depthWarning: boolean;
    netOnly: boolean;
    rootDepthM: number | null;
    generatedAtUtc: string | null;
    cacheHit: boolean;
    cacheAgeSec: number;
    cacheStale: boolean;
    cacheRefreshing: boolean;
    anySourceStale: boolean;
    depthMm: number | null;
    et0MmDay: number | null;
    etcMmDay: number | null;
    kc: number | null;
    depthUnavailable: 'no_crop' | 'soil_source' | 'conflict' | 'other' | null;
    ndvi: {
      value: number;
      basis: 'polygon_mean' | 'point' | 'point_fallback' | 'caller_supplied';
      ageDays: number | null;
      coveragePct: number | null;
      samplesValid: number | null;
    } | null;
    esiUnavailable: 'night' | 'stale_ndvi' | 'no_ndvi' | 'other' | null;
    urgencyEscalatedByEsi: boolean;
    depthRangeMm: {
      low: number; high: number;
      refillLow: number | null; refillHigh: number | null;
      cappedByBound: boolean;
    } | null;
    volumeRangePerFeddanM3: { low: number; high: number } | null;
    splitRemainderMm: number | null;
    saturationWarning: boolean;
    calibration:
      | 'uncalibrated_model'
      | 'field_measurement_applied'
      | 'field_measurement_stale';
    measurementAgeDays: number | null;
  } | null>(null);
  // R11 field measurement for the current field only (account record
  // when one matches, else owner-scoped device copy, labelled).
  const [fieldMeasurement, setFieldMeasurement] =
    useState<FieldMeasurement | null>(null);
  const [measurementStorage, setMeasurementStorage] =
    useState<'account' | 'device' | null>(null);
  // Field key whose measurement load finished; the decision waits for it
  // so a corrected field never flashes the uncalibrated decision first.
  const [measurementLoadedFor, setMeasurementLoadedFor] =
    useState<string | null>(null);
  // r13 progressive: fast weather-only numbers shown while the full
  // decision fetches; sequence guard so a late answer for a previous
  // field can never overwrite the current field's screen.
  const [fastMetrics, setFastMetrics] = useState<{
    tempC: number | null;
    et0MmDay: number | null;
    rhPct: number | null;
    windKmH: number | null;
    rain24hMm: number | null;
  } | null>(null);
  const [soilAutoRetryPending, setSoilAutoRetryPending] = useState(false);
  const decisionSeqRef = useRef(0);
  const soilAutoRetriedRef = useRef<Set<string>>(new Set());

  /** Changing field wipes every trace of the previous field's data. */
  const clearFieldData = useCallback(() => {
    setLiveTelemetry(null);
    setServerVitals(null);
    setLiveStrategies(null);
    setTelemetryStatus('loading');
    setSimulationStatus('loading');
    setDecisionMeta(null);
    // A measurement belongs to one field; never carry it across a switch.
    setFieldMeasurement(null);
    setMeasurementStorage(null);
    setScienceModalConfig((prev) => ({ ...prev, isOpen: false }));
  }, []);

  const retryTelemetry = useCallback(() => {
    // Explicit retry must really refetch, not re-serve the cached copy.
    clearLiveDecisionCache();
    setTelemetryStatus('loading');
    setRetryNonce((n) => n + 1);
  }, []);

  // Restore session, then resolve WHICH field this is by the fieldSync
  // boot rule: owned device field (refreshed from its server record,
  // ghost-cleaned when deleted elsewhere) → newest account field →
  // labelled sample only when the account is confirmed field-less (or
  // offline). Another user's device field is never shown or touched.
  // The map renders only after this resolves, so no sample flash and no
  // previous-user field can appear.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const savedLang = localStorage.getItem('blinkfarms_lang') as Language | null;
      const effectiveLang: Language = savedLang === 'en' ? 'en' : 'ar';
      setLang(effectiveLang);
      document.documentElement.lang = effectiveLang;
      document.documentElement.dir = dirFor(effectiveLang);

      const searchParams = new URLSearchParams(window.location.search);
      if (searchParams.get('tab') === 'rotation') setActiveTab('rotation');

      const savedUser = localStorage.getItem('blinkfarms_auth_user');
      if (!savedUser) {
        router.replace('/login?next=%2Fdashboard');
        return;
      }
      try {
        const parsedUser = JSON.parse(savedUser);
        // A localStorage profile alone is not a session: only profiles recorded
        // after real Supabase/Google verification may open the dashboard.
        if (!['supabase','google','password','email'].includes(parsedUser?.authProvider) && !(parsedUser?.id && parsedUser?.email)) {
          localStorage.removeItem('blinkfarms_auth_user');
          router.replace('/login?next=%2Fdashboard');
          return;
        }
        setCurrentUser(parsedUser);
      } catch {
        localStorage.removeItem('blinkfarms_auth_user');
        router.replace('/login?next=%2Fdashboard');
        return;
      }

      const { decision, accountFields: fields } =
        await bootFieldSelection({ allowSampleFallback: true });
      if (cancelled) return;
      if (fields) setAccountFields(fields);

      // Wizard answers belong to one field identity (account id when the
      // field has a record). Server answers win; device copy is the
      // offline fallback; legacy global answers migrate once.
      const applyWizard = (fieldKey: string, server: AccountField | null) => {
        const serverAnswers = server
          ? parseAccountRotationWizard(server.wizard)
          : null;
        const scoped = parseStoredRotationWizard(
          localStorage.getItem(rotationWizardStorageKey(fieldKey)));
        const answers = (serverAnswers ?? scoped?.answers) as
          WizardAnswers | undefined;
        if (answers) {
          setWizardAnswers(answers);
          if (scoped?.overrides) {
            setCustomMemoryOverrides(
              scoped.overrides as Partial<FieldMemoryState>);
          }
          const priorities = server?.priorities ?? scoped?.priorities;
          if (priorities) {
            setPriorities(priorities as unknown as UserPriorities);
          }
          return;
        }
        const savedWizard = localStorage.getItem('blinkfarms_wizard_answers');
        const savedCompleted =
          localStorage.getItem('blinkfarms_wizard_completed');
        if (savedCompleted === 'true' && savedWizard) {
          try {
            const parsed = JSON.parse(savedWizard);
            setWizardAnswers(parsed);
            localStorage.setItem(rotationWizardStorageKey(fieldKey),
              JSON.stringify({ answers: parsed, priorities: null, overrides: null }));
          } catch {
            /* corrupted local state: wizard will re-run */
          }
        }
      };

      const applyAccountField = (field: AccountField) => {
        const polygon = accountPolygon(field);
        const { cropId, plantingDate } = parseFieldCrop(field.wizard);
        setAccountFieldId(field.id);
        setSelectedPresetId('custom');
        setCustomPolygon(polygon);
        setCurrentFieldName(field.name);
        setCustomCrop({ cropId, plantingDate });
        const centre = polygon ? polygonCentroid(polygon) : null;
        setCurrentLat(centre ? centre[0] : field.latitude);
        setCurrentLon(centre ? centre[1] : field.longitude);
        const area = field.areaFeddan ??
          (polygon ? calculatePolygonAreaFeddan(polygon) : null);
        if (area !== null && area > 0) {
          setCurrentAreaFeddan(Number(area.toFixed(2)));
        }
        applyWizard(
          rotationWizardFieldKey({ accountFieldId: field.id }), field);
      };

      if (decision.kind === 'account') {
        applyAccountField(decision.field);
      } else if (decision.kind === 'device' && decision.accountField) {
        applyAccountField(decision.accountField);
      } else if (decision.kind === 'device') {
        const device = decision.device;
        setAccountFieldId(device.accountFieldId);
        setSelectedPresetId('custom');
        setCustomPolygon(device.polygon);
        if (device.name) setCurrentFieldName(device.name);
        setCustomCrop({
          cropId: device.cropId, plantingDate: device.plantingDate,
        });
        const centre = device.polygon ? polygonCentroid(device.polygon) : null;
        if (centre) {
          setCurrentLat(centre[0]);
          setCurrentLon(centre[1]);
        }
        const area = device.storedAreaFeddan ??
          (device.polygon ? calculatePolygonAreaFeddan(device.polygon) : null);
        if (area !== null && area > 0) {
          setCurrentAreaFeddan(Number(area.toFixed(2)));
        }
        applyWizard(rotationWizardFieldKey({
          accountFieldId: device.accountFieldId,
          name: device.name, polygon: device.polygon,
        }), null);
      } else {
        // Labelled sample: confirmed no account fields, or offline.
        const presetId =
          decision.kind === 'sample' ? decision.presetId : null;
        const preset =
          DEMO_FIELDS.find((f) => f.id === presetId) ?? DEMO_FIELDS[0];
        setAccountFieldId(null);
        setSelectedPresetId(preset.id);
        setCustomPolygon(null);
        setCurrentLat(preset.coordinates[0]);
        setCurrentLon(preset.coordinates[1]);
        setCurrentFieldName(
          effectiveLang === 'en' ? preset.nameEn : preset.nameAr);
        setCurrentAreaFeddan(
          Number(calculatePolygonAreaFeddan(preset.polygonBoundary).toFixed(2)));
        applyWizard(
          rotationWizardFieldKey({ presetId: preset.id }), null);
      }
      setAppStep('dashboard');
      setBootReady(true);
      // Account settings win over this device; unit listeners in the
      // child components update live, language applies here.
      void syncAccountSettings().then((resolved) => {
        if (resolved?.lang) {
          setLang(resolved.lang);
          document.documentElement.lang = resolved.lang;
          document.documentElement.dir = dirFor(resolved.lang);
        }
      });
    })();
    return () => { cancelled = true; };
  }, [router]);

  // --- R11 field measurement: account field record first (owner-scoped
  // server row), device-local owner+field scoped copy as labelled
  // fallback for sample/device-only fields.
  const measurementOwnerId = currentUser?.id || currentUser?.email || 'unknown';
  const measurementFieldKey =
    selectedPresetId === 'custom'
      ? `custom:${currentFieldName}:${currentLat.toFixed(4)},${currentLon.toFixed(4)}`
      : `preset:${selectedPresetId}`;

  const findAccountField = useCallback(async () => {
    try {
      const { status, data } = await accountApi.listFields();
      if (status !== 200) return null;
      const custom = readCustomField();
      return (
        (data.fields || []).find((f) =>
          selectedPresetId !== 'custom'
            ? f.presetId === selectedPresetId
            : custom.kind === 'ok' &&
              f.name === custom.field.name &&
              Array.isArray(f.polygon) &&
              JSON.stringify(f.polygon) === JSON.stringify(custom.field.polygon)
        ) ?? null
      );
    } catch {
      return null;
    }
  }, [selectedPresetId]);

  useEffect(() => {
    if (!bootReady) return;
    let cancelled = false;
    (async () => {
      // Bounded wait: a hung account lookup must not block the decision;
      // past 3 s the device copy / uncalibrated label governs.
      const accountField = await Promise.race([
        findAccountField(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
      ]);
      if (cancelled) return;
      const wizard =
        accountField?.wizard && typeof accountField.wizard === 'object'
          ? (accountField.wizard as Record<string, unknown>)
          : null;
      const fromAccount = latestMeasurement(wizard?.fieldMeasurements);
      if (fromAccount) {
        setFieldMeasurement(fromAccount);
        setMeasurementStorage('account');
        setMeasurementLoadedFor(measurementFieldKey);
        return;
      }
      const fromDevice = parseStoredMeasurement(
        localStorage.getItem(
          measurementStorageKey(measurementOwnerId, measurementFieldKey)
        ),
        measurementOwnerId
      );
      if (!cancelled && fromDevice) {
        setFieldMeasurement(fromDevice);
        setMeasurementStorage('device');
      }
      if (!cancelled) setMeasurementLoadedFor(measurementFieldKey);
    })();
    return () => {
      cancelled = true;
    };
    // measurementFieldKey covers identity; owner is fixed per session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bootReady, measurementFieldKey, findAccountField]);

  const saveFieldMeasurement = useCallback(
    async (next: FieldMeasurement) => {
      const accountField = await findAccountField();
      if (accountField) {
        const wizard = {
          ...(accountField.wizard && typeof accountField.wizard === 'object'
            ? (accountField.wizard as Record<string, unknown>)
            : {}),
        };
        wizard.fieldMeasurements = appendMeasurement(
          wizard.fieldMeasurements,
          next
        );
        const { status } = await accountApi.updateField(accountField.id, {
          wizard,
        });
        if (status !== 200) throw new Error('measurement save failed');
        setMeasurementStorage('account');
      } else {
        const key = measurementStorageKey(
          measurementOwnerId,
          measurementFieldKey
        );
        const existing = parseStoredMeasurement(
          localStorage.getItem(key),
          measurementOwnerId
        );
        localStorage.setItem(
          key,
          JSON.stringify({
            ownerId: measurementOwnerId,
            measurements: appendMeasurement(
              existing ? [existing] : [],
              next
            ),
          })
        );
        setMeasurementStorage('device');
      }
      setFieldMeasurement(next);
    },
    [findAccountField, measurementOwnerId, measurementFieldKey]
  );

  const clearFieldMeasurement = useCallback(async () => {
    const accountField = await findAccountField();
    if (accountField) {
      const wizard = {
        ...(accountField.wizard && typeof accountField.wizard === 'object'
          ? (accountField.wizard as Record<string, unknown>)
          : {}),
        fieldMeasurements: [],
      };
      const { status } = await accountApi.updateField(accountField.id, {
        wizard,
      });
      if (status !== 200) throw new Error('measurement clear failed');
    }
    localStorage.removeItem(
      measurementStorageKey(measurementOwnerId, measurementFieldKey)
    );
    setFieldMeasurement(null);
    setMeasurementStorage(null);
  }, [findAccountField, measurementOwnerId, measurementFieldKey]);
  useEffect(() => {
    const onSettings = (e: Event) => {
      const detail = (e as CustomEvent).detail as { lang?: Language } | undefined;
      if (detail?.lang) {
        setLang(detail.lang);
        document.documentElement.lang = detail.lang;
        document.documentElement.dir = dirFor(detail.lang);
      }
    };
    window.addEventListener(SETTINGS_EVENT, onSettings);
    return () => window.removeEventListener(SETTINGS_EVENT, onSettings);
  }, []);

  // Live irrigation decision for the current field only. The engine's live
  // endpoint feeds on keyless weather/soil inputs; the old telemetry call
  // needed caller-supplied NDVI/soil moisture and always returned nulls.
  // r13 progressive: (1) a recent declared-age copy of THIS field's
  // decision paints instantly while the fresh fetch runs; (2) a fast
  // weather-only bundle races the full decision so first useful numbers
  // do not wait on the slowest source; (3) field switches abort this
  // caller and a sequence guard drops late answers; (4) a depth blocked
  // only by the slow soil source auto-retries once, declared, after the
  // background warm has had time to fill the soil cache.
  useEffect(() => {
    if (!bootReady) return;
    // Wait for this field's measurement load (account lookup is fast;
    // a corrected field must not flash the uncalibrated decision).
    if (measurementLoadedFor !== measurementFieldKey) return;
    const seq = ++decisionSeqRef.current;
    const controller = new AbortController();
    const timers: ReturnType<typeof setTimeout>[] = [];
    const params = {
      lat: currentLat,
      lon: currentLon,
      areaFeddan: currentAreaFeddan,
      // Custom field: only the crop/date the user entered. Sample:
      // its declared assumed crop (labelled sample), no date.
      cropId:
        selectedPresetId === 'custom'
          ? customCrop.cropId ?? undefined
          : activePreset?.assumedCropId,
      plantingDate:
        selectedPresetId === 'custom'
          ? customCrop.plantingDate ?? undefined
          : undefined,
      polygonBoundary: activePolygonBoundary,
      fieldMeasurement,
    };
    const apply = (res: Awaited<ReturnType<typeof fetchLiveDecisionFromPython>>) => {
      const mapped = mapLiveDecision(res, {
        lat: currentLat,
        lon: currentLon,
        areaFeddan: currentAreaFeddan,
        fieldName: currentFieldName,
      });
      if (!mapped) return 'error' as const;
      if (!mapped.hasAnyMetric) return 'empty' as const;
      setLiveTelemetry(mapped.telemetry);
      setServerVitals(mapped.vitals);
      setDecisionMeta({
        urgency: mapped.urgency,
        depthWarning: mapped.depthWarning,
        netOnly: mapped.netOnly,
        rootDepthM: mapped.rootDepthM,
        generatedAtUtc: mapped.generatedAtUtc,
        cacheHit: mapped.cacheHit,
        cacheAgeSec: mapped.cacheAgeSec,
        cacheStale: mapped.cacheStale,
        cacheRefreshing: mapped.cacheRefreshing,
        anySourceStale: mapped.anySourceStale,
        depthMm: mapped.vitals.irrigationPrescription.depthMm,
        et0MmDay: mapped.et0MmDay,
        etcMmDay: mapped.etcMmDay,
        kc: mapped.kc,
        depthUnavailable: mapped.depthUnavailable,
        ndvi: mapped.ndvi,
        esiUnavailable: mapped.esiUnavailable,
        urgencyEscalatedByEsi: mapped.urgencyEscalatedByEsi,
        depthRangeMm: mapped.depthRangeMm,
        volumeRangePerFeddanM3: mapped.volumeRangePerFeddanM3,
        splitRemainderMm: mapped.splitRemainderMm,
        saturationWarning: mapped.saturationWarning,
        calibration: mapped.calibration,
        measurementAgeDays: mapped.measurementAgeDays,
      });
      setTelemetryStatus('ready');
      return mapped;
    };

    // One declared auto-retry per field when sources hiccup (soil slow,
    // weather timeout, empty bundle): background warms fill the caches,
    // so the retry usually lands a complete decision without the
    // farmer having to tap anything.
    const scheduleAutoRetry = () => {
      if (soilAutoRetriedRef.current.has(measurementFieldKey)) return;
      soilAutoRetriedRef.current.add(measurementFieldKey);
      setSoilAutoRetryPending(true);
      timers.push(setTimeout(() => {
        if (decisionSeqRef.current !== seq) return;
        void fetchLiveDecisionFromPython({
          ...params,
          forceRefresh: true,
          signal: controller.signal,
        })
          .then((fresh) => {
            if (decisionSeqRef.current !== seq) return;
            setSoilAutoRetryPending(false);
            const mapped = apply(fresh);
            if (typeof mapped === 'string') setTelemetryStatus(mapped);
          })
          .catch(() => {
            if (decisionSeqRef.current === seq) setSoilAutoRetryPending(false);
          });
      }, 12000));
    };

    setFastMetrics(null);
    setSoilAutoRetryPending(false);
    // Instant paint from a recent copy of this exact decision, age
    // declared by the age line; the fresh fetch below replaces it.
    const peeked = peekLiveDecision(params);
    const peekApplied = peeked ? apply(peeked) : null;
    if (!peekApplied || typeof peekApplied === 'string') {
      setTelemetryStatus('loading');
      // Fast weather-only numbers in parallel with the full decision.
      void fetchLiveDecisionFromPython({ ...params, fast: true, signal: controller.signal })
        .then((res) => {
          if (decisionSeqRef.current !== seq) return;
          const mapped = mapLiveDecision(res, {
            lat: currentLat,
            lon: currentLon,
            areaFeddan: currentAreaFeddan,
            fieldName: currentFieldName,
          });
          if (!mapped || !mapped.hasAnyMetric) return;
          setFastMetrics({
            tempC: mapped.vitals.temperature.ambientAirC,
            et0MmDay: mapped.et0MmDay,
            rhPct: mapped.vitals.sprayWindow.relativeHumidityPct,
            windKmH: mapped.vitals.sprayWindow.windSpeedKmH,
            rain24hMm: mapped.vitals.sprayWindow.rainMm,
          });
        })
        .catch(() => undefined);
    }

    (async () => {
      try {
        const res = await fetchLiveDecisionFromPython({
          ...params,
          signal: controller.signal,
        });
        if (decisionSeqRef.current !== seq) return;
        const mapped = apply(res);
        if (typeof mapped === 'string') {
          setLiveTelemetry(null);
          setServerVitals(null);
          setDecisionMeta(null);
          setTelemetryStatus(mapped);
          scheduleAutoRetry();
          return;
        }
        setFastMetrics(null);
        if (mapped.cacheRefreshing) {
          // Declared-stale copy served; one quiet refetch picks up the
          // background refresh when it lands.
          timers.push(setTimeout(() => {
            if (decisionSeqRef.current !== seq) return;
            void fetchLiveDecisionFromPython({ ...params, signal: controller.signal })
              .then((fresh) => {
                if (decisionSeqRef.current === seq) apply(fresh);
              })
              .catch(() => undefined);
          }, 6000));
        }
        const depthMm = mapped.vitals.irrigationPrescription.depthMm;
        if (depthMm === null && mapped.depthUnavailable === 'soil_source') {
          // Soil map is slow (measured 8.7-12.5 s) and warms in the
          // background; retry once, declared on screen, instead of
          // leaving "unavailable" as the first impression.
          scheduleAutoRetry();
        }
      } catch {
        if (decisionSeqRef.current !== seq) return;
        // Keep an instantly-painted copy on screen if the refresh
        // failed; its declared age already says how old it is.
        if (!peekApplied || typeof peekApplied === 'string') {
          setLiveTelemetry(null);
          setServerVitals(null);
          setDecisionMeta(null);
          setTelemetryStatus('error');
          scheduleAutoRetry();
        }
      }
    })();
    return () => {
      controller.abort();
      timers.forEach(clearTimeout);
    };
    // fieldMeasurement identity: a saved/cleared reading recomputes the
    // decision (cache key carries its fingerprint, so no stale copy).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentLat, currentLon, currentFieldName, currentAreaFeddan, retryNonce, bootReady, selectedPresetId, customCrop, activePreset, activePolygonBoundary, measurementLoadedFor, measurementFieldKey, measurementFingerprint(fieldMeasurement)]);

  const unifiedVitals = liveTelemetry ? serverVitals : null;

  // What drives the recommendation, with provenance: inline edits >
  // saved wizard answers > declared assumptions/defaults. The planner
  // renders from this immediately; nothing waits for setup.
  const baseFieldMemory = useMemo(
    () => deriveFieldMemoryFromCoords(currentLat, currentLon),
    [currentLat, currentLon]
  );
  const rotationInputs = useMemo(
    () => resolveRotationInputs({
      wizardAnswers, overrides: inlineOverrides, baseMemory: baseFieldMemory,
    }),
    [wizardAnswers, inlineOverrides, baseFieldMemory]
  );
  const effectivePriorities = useMemo(
    () => prioritiesForInputs(rotationInputs, priorities),
    [rotationInputs, priorities]
  );

  const fieldMemory = useMemo<FieldMemoryState>(() => ({
    ...baseFieldMemory,
    ...(customMemoryOverrides ?? {}),
    // User-stated values only; assumptions stay in the labelled base.
    ...memoryPatchForInputs(rotationInputs),
  }), [baseFieldMemory, customMemoryOverrides, rotationInputs]);

  // Inline edits are device-local per field (account id, else sample id,
  // else the single device field slot by name) and reload on field switch
  // — never carried across fields.
  const inlineFieldKey = accountFieldId
    ? `account:${accountFieldId}`
    : selectedPresetId !== 'custom'
      ? `preset:${selectedPresetId}`
      : `custom-name:${currentFieldName}`;
  useEffect(() => {
    if (!bootReady) return;
    try {
      setInlineOverrides(parseInlineOverrides(
        localStorage.getItem(inlineOverridesStorageKey(inlineFieldKey))));
    } catch {
      setInlineOverrides({});
    }
  }, [bootReady, inlineFieldKey]);

  const handleInlineOverride = (
    key: keyof InlineRotationOverrides, value: string | null
  ) => {
    setInlineOverrides((prev) => {
      const next = { ...prev };
      if (value === null) delete next[key];
      else (next as Record<string, string>)[key] = value;
      try {
        if (hasInlineOverrides(next)) {
          localStorage.setItem(
            inlineOverridesStorageKey(inlineFieldKey), JSON.stringify(next));
        } else {
          localStorage.removeItem(inlineOverridesStorageKey(inlineFieldKey));
        }
      } catch { /* storage unavailable: edits still apply this session */ }
      return next;
    });
  };

  // Local rotation simulation exists only as a labelled fallback.
  const localStrategies = useMemo(
    () =>
      simulateRotationStrategies(
        fieldMemory,
        effectivePriorities,
        currentLat,
        currentLon,
        whatIfWaterCutPercent,
        whatIfHeatwaveC
      ),
    [fieldMemory, effectivePriorities, currentLat, currentLon, whatIfWaterCutPercent, whatIfHeatwaveC]
  );
  const strategies = liveStrategies ?? localStrategies;

  useEffect(() => {
    if (!bootReady) return;
    let cancelled = false;
    setSimulationStatus('loading');
    (async () => {
      try {
        const res = await fetchSimulationFromPython({
          lat: currentLat,
          lon: currentLon,
          priorities: effectivePriorities,
          fieldMemory,
          whatIfWaterCutPercent,
          whatIfHeatwaveC,
          areaFeddan: currentAreaFeddan,
          polygonBoundary: activePolygonBoundary,
          subParcels:
            selectedPresetId === 'custom' ? undefined : activePreset?.internalSubParcels,
          lang,
          allowedCategories:
            rotationInputs.cropCategory.value !== 'all'
              ? [rotationInputs.cropCategory.value]
              : undefined,
        });
        if (cancelled) return;
        if (res.success && res.strategies && res.strategies.length > 0) {
          setLiveStrategies(res.strategies);
          setSimulationStatus('ready');
        } else {
          setLiveStrategies(null);
          setSimulationStatus('local');
        }
      } catch {
        if (cancelled) return;
        setLiveStrategies(null);
        setSimulationStatus('local');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    fieldMemory,
    effectivePriorities,
    currentLat,
    currentLon,
    whatIfWaterCutPercent,
    whatIfHeatwaveC,
    currentAreaFeddan,
    activePolygonBoundary,
    activePreset,
    selectedPresetId,
    lang,
    rotationInputs,
    retryNonce,
    bootReady,
  ]);

  const validCoords = (lat: number, lon: number) =>
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180;

  // Wizard answers are per-field: switching fields loads that field's
  // scoped answers or clears them — never carries the previous field's.
  const loadWizardForField = (fieldKey: string) => {
    const scoped = parseStoredRotationWizard(
      localStorage.getItem(rotationWizardStorageKey(fieldKey)));
    if (scoped) {
      setWizardAnswers(scoped.answers as unknown as WizardAnswers);
      setCustomMemoryOverrides(
        (scoped.overrides as Partial<FieldMemoryState> | null) ?? null);
      if (scoped.priorities) {
        setPriorities(scoped.priorities as unknown as UserPriorities);
      }
    } else {
      setWizardAnswers(null);
      setCustomMemoryOverrides(null);
      setPriorities(DEFAULT_PRIORITIES);
    }
  };

  const handleSelectPreset = (preset: FieldPreset) => {
    clearFieldData();
    loadWizardForField(rotationWizardFieldKey({ presetId: preset.id }));
    setCustomCrop({ cropId: null, plantingDate: null });
    setAccountFieldId(null);
    setFieldNotice(null);
    setSelectedPresetId(preset.id);
    setCustomPolygon(null);
    // Never persist a selection over another user's device slot.
    if (!deviceSlotIsOthers()) {
      localStorage.setItem('blinkfarms_selected_preset', preset.id);
    }
    // Selecting a sample must not delete the user's drawn boundary:
    // it stays stored and reopenable from /fields.
    setCurrentLat(preset.coordinates[0]);
    setCurrentLon(preset.coordinates[1]);
    setCurrentFieldName(lang === 'ar' ? preset.nameAr : preset.nameEn);
    setCurrentAreaFeddan(Number(calculatePolygonAreaFeddan(preset.polygonBoundary).toFixed(2)));
    setAppStep('dashboard');
  };

  // Switch to one of the account's fields from the picker: identity is
  // the record id; the device copy mirrors it when the slot is ours.
  const handleSelectAccountField = (field: AccountField) => {
    clearFieldData();
    adoptAccountFieldToDevice(field);
    loadWizardForField(rotationWizardFieldKey({ accountFieldId: field.id }));
    const polygon = accountPolygon(field);
    const { cropId, plantingDate } = parseFieldCrop(field.wizard);
    setAccountFieldId(field.id);
    setFieldNotice(null);
    setSelectedPresetId('custom');
    setCustomPolygon(polygon);
    setCurrentFieldName(field.name);
    setCustomCrop({ cropId, plantingDate });
    const centre = polygon ? polygonCentroid(polygon) : null;
    setCurrentLat(centre ? centre[0] : field.latitude);
    setCurrentLon(centre ? centre[1] : field.longitude);
    const area = field.areaFeddan ??
      (polygon ? calculatePolygonAreaFeddan(polygon) : null);
    if (area !== null && area > 0) setCurrentAreaFeddan(Number(area.toFixed(2)));
    setAppStep('dashboard');
  };

  // A named point field from setup: saved to the account first (one
  // step, idempotent retry), then mirrored on the device. A point is
  // not a boundary: no invented square around the location.
  const handleSelectCustom = async (
    lat: number,
    lon: number,
    name: string,
    areaFeddan: number,
    gatewayCropId?: string
  ) => {
    if (!validCoords(lat, lon)) return;
    // Gateway crop ids are its own list; only engine catalog ids may be
    // stored as the field's current crop (berseem → clover_berseem).
    const cropId = gatewayCropId === 'berseem'
      ? 'clover_berseem'
      : isFieldCropId(gatewayCropId) ? gatewayCropId : null;
    if (!pendingFieldIdRef.current) {
      pendingFieldIdRef.current = newClientFieldId();
    }
    try {
      const { status, data } = await accountApi.createField({
        id: pendingFieldIdRef.current,
        name,
        latitude: lat,
        longitude: lon,
        areaFeddan: areaFeddan > 0 ? areaFeddan : null,
        polygon: null,
        wizard: { currentCropId: cropId, plantingDate: null },
      });
      if ((status !== 201 && status !== 200) || !data.field) {
        throw new Error(`save failed: ${status}`);
      }
      pendingFieldIdRef.current = null;
      adoptAccountFieldToDevice(data.field);
      setAccountFields((prev) =>
        [data.field!, ...prev.filter((f) => f.id !== data.field!.id)]);
      clearFieldData();
      loadWizardForField(
        rotationWizardFieldKey({ accountFieldId: data.field.id }));
      setAccountFieldId(data.field.id);
      setFieldNotice(null);
      setCustomCrop({ cropId, plantingDate: null });
      setSelectedPresetId('custom');
      setCustomPolygon(null);
      setCurrentLat(lat);
      setCurrentLon(lon);
      setCurrentFieldName(name);
      if (areaFeddan > 0) setCurrentAreaFeddan(areaFeddan);
      setAppStep('dashboard');
    } catch {
      setFieldNotice({
        kind: 'error',
        text: lang === 'ar'
          ? 'ما اتحفظش الحقل في حسابك — جرّب تاني.'
          : 'The field was not saved to your account — retry.',
      });
      setAppStep('dashboard');
    }
  };

  // Map click / pin drag / locate-me moves the analytics point ONLY.
  // It never erases the boundary, name, crop or account identity (the
  // map itself promises "boundary unchanged"); reload restores the
  // field's own centre. On a sample it stays a sample point.
  const handleLocationChange = (newLat: number, newLon: number) => {
    if (!validCoords(newLat, newLon)) return;
    setCurrentLat(newLat);
    setCurrentLon(newLon);
  };

  // Drawing/editing a boundary is one step: server first (validation +
  // derived area), then the device copy with the account id. Editing
  // the current account field PATCHes that record and keeps its name,
  // crop and wizard answers; drawing over a sample creates a new field.
  // On failure nothing changes on screen or device — retry reuses the
  // same client id, so it can never duplicate.
  const handleCustomPolygonChange = async (
    coords: [number, number][]
  ) => {
    if (!coords.length || !coords.every(([la, lo]) => validCoords(la, lo))) return;
    const editing = selectedPresetId === 'custom' ? accountFieldId : null;
    const name = editing
      ? currentFieldName
      : lang === 'ar' ? 'حقلّي' : 'My field';
    if (!editing && !pendingFieldIdRef.current) {
      pendingFieldIdRef.current = newClientFieldId();
    }
    try {
      const field = await saveBoundaryToAccount({
        polygon: coords,
        name,
        accountFieldId: editing,
        clientFieldId: pendingFieldIdRef.current ?? undefined,
        cropId: editing ? customCrop.cropId : null,
        plantingDate: editing ? customCrop.plantingDate : null,
      });
      pendingFieldIdRef.current = null;
      setAccountFields((prev) =>
        [field, ...prev.filter((f) => f.id !== field.id)]);
      clearFieldData();
      if (!editing) {
        // A new parcel is a new identity: previous crop/date/wizard
        // answers must not drive it.
        setCustomCrop({ cropId: null, plantingDate: null });
        loadWizardForField(
          rotationWizardFieldKey({ accountFieldId: field.id }));
      }
      setAccountFieldId(field.id);
      setSelectedPresetId('custom');
      setCustomPolygon(accountPolygon(field) ?? coords);
      setCurrentFieldName(field.name);
      setCurrentLat(field.latitude);
      setCurrentLon(field.longitude);
      if (field.areaFeddan !== null && field.areaFeddan > 0) {
        setCurrentAreaFeddan(field.areaFeddan);
      }
      setFieldNotice({
        kind: 'ok',
        text: lang === 'ar'
          ? 'اتحفظت الحدود في حسابك.'
          : 'Boundary saved to your account.',
      });
    } catch (err) {
      setFieldNotice({
        kind: 'error',
        text: fieldSaveErrorMessage(err, lang === 'ar'),
      });
    }
  };

  // Clearing the drawn boundary unlinks it from the field record
  // (polygon → null server first); the field, crop and wizard answers
  // stay. It is not a field delete — that lives on /fields by name.
  const handleBoundaryClear = async () => {
    if (selectedPresetId !== 'custom') return;
    if (!accountFieldId) {
      // Device-only legacy copy: clearing is local and explicit.
      const device = readDeviceFieldState();
      if (device.polygon) {
        saveFieldSelection({
          name: device.name || currentFieldName,
          polygon: null,
          areaFeddan: device.storedAreaFeddan,
          cropId: device.cropId,
          plantingDate: device.plantingDate,
          accountFieldId: null,
        });
      }
      clearFieldData();
      setCustomPolygon(null);
      return;
    }
    try {
      const { status, data } = await accountApi.updateField(accountFieldId, {
        polygon: null,
      });
      if (status !== 200 || !data.field) throw new Error(`clear failed: ${status}`);
      adoptAccountFieldToDevice(data.field);
      setAccountFields((prev) =>
        prev.map((f) => (f.id === data.field!.id ? data.field! : f)));
      clearFieldData();
      setCustomPolygon(null);
      setFieldNotice({
        kind: 'ok',
        text: lang === 'ar'
          ? 'اتمسحت الحدود — الحقل باقي.'
          : 'Boundary cleared — the field remains.',
      });
    } catch {
      setFieldNotice({
        kind: 'error',
        text: lang === 'ar'
          ? 'ما اتمسحتش الحدود — جرّب تاني.'
          : 'Boundary was not cleared — retry.',
      });
    }
  };

  // Locate-me lives on the map itself (FieldMap pin button); the header
  // copy was a duplicate eating the field name's room on mobile.

  const handleWizardComplete = async (
    answers: WizardAnswers,
    updatedPriorities: UserPriorities,
    updatedMemory: Partial<FieldMemoryState>
  ) => {
    setWizardAnswers(answers);
    setPriorities(updatedPriorities);
    setCustomMemoryOverrides(updatedMemory);
    if (answers.areaFeddan > 0) setCurrentAreaFeddan(answers.areaFeddan);
    const custom = readCustomField();
    const fieldKey = rotationWizardFieldKey({
      accountFieldId,
      presetId: selectedPresetId,
      name: custom.kind === 'ok' ? custom.field.name : currentFieldName,
      polygon: custom.kind === 'ok' ? custom.field.polygon : activePolygonBoundary ?? null,
    });
    localStorage.setItem(rotationWizardStorageKey(fieldKey), JSON.stringify({
      answers, priorities: updatedPriorities, overrides: updatedMemory,
    }));

    // Full answers supersede inline edits — cleared only once the save
    // actually succeeded, so a failed account save keeps both the wizard
    // (with its error) and the inline edits intact.
    const finishWizardUi = () => {
      setInlineOverrides({});
      try {
        localStorage.removeItem(inlineOverridesStorageKey(inlineFieldKey));
      } catch { /* ignore */ }
      setWizardOpen(false);
    };

    // Account copy, addressed by record id. A device-only custom field
    // is first saved to the account (one step) so its answers have a
    // record to live on; a sample stays honestly local-only. A failed
    // account save is an error, never a faked success.
    if (selectedPresetId !== 'custom') { finishWizardUi(); return; }
    let recordId = accountFieldId;
    let existingWizard: Record<string, unknown> = {};
    const known = accountFields.find((f) => f.id === recordId);
    if (known?.wizard && typeof known.wizard === 'object') {
      existingWizard = known.wizard as Record<string, unknown>;
    }
    if (!recordId) {
      if (custom.kind !== 'ok') return;
      if (!pendingFieldIdRef.current) {
        pendingFieldIdRef.current = newClientFieldId();
      }
      const field = await saveBoundaryToAccount({
        polygon: custom.field.polygon,
        name: custom.field.name || currentFieldName,
        clientFieldId: pendingFieldIdRef.current,
        cropId: custom.field.cropId,
        plantingDate: custom.field.plantingDate,
      }).catch(() => null);
      if (!field) {
        throw new Error(
          lang === 'ar'
            ? 'اتحفظ على الجهاز بس، وفشل الحفظ في سجل الحقل بالحساب'
            : 'Saved on this device only; saving to the account field record failed');
      }
      pendingFieldIdRef.current = null;
      recordId = field.id;
      setAccountFieldId(field.id);
      setAccountFields((prev) =>
        [field, ...prev.filter((f) => f.id !== field.id)]);
      if (field.wizard && typeof field.wizard === 'object') {
        existingWizard = field.wizard as Record<string, unknown>;
      }
      // Answers now also live under the id key.
      localStorage.setItem(
        rotationWizardStorageKey(
          rotationWizardFieldKey({ accountFieldId: field.id })),
        JSON.stringify({
          answers, priorities: updatedPriorities, overrides: updatedMemory,
        }));
    }
    const wizard = { ...existingWizard, rotationWizard: answers };
    const { status, data } = await accountApi.updateField(recordId, {
      wizard,
      priorities: updatedPriorities,
    }).catch(() => ({ status: 0, data: {} as { field?: AccountField } }));
    if (status !== 200 || !data.field) {
      throw new Error(
        lang === 'ar'
          ? 'اتحفظ على الجهاز بس، وفشل الحفظ في سجل الحقل بالحساب'
          : 'Saved on this device only; saving to the account field record failed');
    }
    setAccountFields((prev) =>
      prev.map((f) => (f.id === data.field!.id ? data.field! : f)));
    finishWizardUi();
  };

  const openScience = (
    tab?: 'diagnostic' | 'satellites' | 'equations' | 'topsis',
    eqId?: number,
    targetMetric?: 'health' | 'irrigation' | 'spray' | 'temp' | 'drought' | 'rotation'
  ) =>
    setScienceModalConfig({
      isOpen: true,
      tab: tab || 'diagnostic',
      eqId,
      targetMetric: targetMetric || 'health',
    });

  const navButton = (
    tab: 'radar' | 'rotation',
    label: string,
    icon: React.ReactNode
  ) => (
    <button
      type="button"
      onClick={() => setActiveTab(tab)}
      aria-current={activeTab === tab ? 'page' : undefined}
      aria-label={label}
      title={label}
      className={`min-h-11 min-w-11 justify-center rounded-full transition-all flex items-center ${
        activeTab === tab
          ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold'
          : 'text-[#576855] hover:text-[#243023]'
      }`}
    >
      {icon}
    </button>
  );

  if (!bootReady) return <PageLoading lang={lang} />;

  const checklist = setupChecklist({
    hasAccount: Boolean(currentUser),
    onboarding: readOnboarding(),
    hasCustomField:
      readCustomField().kind === 'ok' || accountFields.length > 0,
  });
  const missingSetup = checklist.items.filter((item) => !item.done);
  const setupLabel = (id: string) =>
    id === 'account'
      ? lang === 'ar' ? 'الحساب' : 'Account'
      : id === 'onboarding'
        ? lang === 'ar' ? 'التعريف الأولي' : 'Onboarding'
        : lang === 'ar' ? 'رسم حدود الحقل' : 'Draw field boundary';

  // The one decision, first. Derived only from real vitals; when the engine
  // has no honest data the decision says so and offers one action: retry.
  const ar = lang === 'ar';
  const urgency = decisionMeta?.urgency ?? null;
  const decisionTitle =
    telemetryStatus === 'loading'
      ? ar ? 'بنقرأ…' : 'Reading…'
      : !unifiedVitals
        ? ar ? 'مفيش قرار' : 'No decision'
        : decisionMeta?.depthMm === null
          ? ar ? 'قرار الري غير متاح' : 'Irrigation decision unavailable'
        : urgency === 'irrigate_soon'
          ? ar ? 'قرّب الري' : 'Irrigate soon'
          : urgency === 'plan_irrigation'
            ? ar ? 'جهّز للري' : 'Plan irrigation'
            : urgency === 'on_schedule'
              ? ar ? 'الري على معاده' : 'On schedule'
              : ar ? 'تقدير الري' : 'Irrigation estimate';

  return (
    <div
      dir={dirFor(lang)}
      className="min-h-screen bg-[#F8F5EE] text-[#243023] transition-colors pb-24 sm:pb-12 w-full max-w-full overflow-x-hidden font-sans select-none"
    >
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:start-2 focus:z-[6000] focus:bg-[#384536] focus:text-[#FAF7F2] focus:px-3 focus:py-2 focus:rounded-xl text-sm font-bold"
      >
        {d.skipToContent}
      </a>

      {/* Farm Selection Gateway */}
      {appStep === 'farm_setup' && (
        <FarmSetupGateway
          lang={lang}
          onSelectPreset={handleSelectPreset}
          onSelectCustom={handleSelectCustom}
        />
      )}

      {/* Top bar (round 10 declutter): logo + field picker + icon nav +
          ONE profile icon. Language/settings/account/usage live on
          /profile. The picker stays: it switches the field the map and
          every number below belong to, so it cannot move off-page.
          It flexes into whatever room is left so its name is never cut. */}
      <header className="sticky top-0 z-40 w-full border-b border-[#384536]/10 bg-[#F8F5EE]/85 backdrop-blur-2xl">
        <div className="mx-auto flex h-14 w-full max-w-[1400px] items-center gap-2 px-3 sm:h-16 sm:gap-3 sm:px-6">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => setActiveTab('radar')}
              className="flex min-h-11 min-w-11 items-center justify-center gap-2 shrink-0 group"
              aria-label="BlinkFarms"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/logo.png"
                alt=""
                className="w-8 h-8 sm:w-9 sm:h-9 rounded-full object-cover ring-1 ring-[#384536]/10 group-hover:scale-105 active:scale-95 transition-transform"
              />
              <span dir="ltr" className="text-sm sm:text-base font-extrabold tracking-tight text-[#243023] leading-none hidden sm:block [unicode-bidi:isolate]">
                BlinkFarms
              </span>
            </button>

            {/* Field picker: flex-1 + min-w-0, no fixed cap to clip against */}
            <div className="flex min-w-0 flex-1 items-center rounded-full bg-[#EDE6D9] p-1 sm:max-w-[400px]">
              <label htmlFor="field-picker" className="sr-only">
                {d.fieldLabel}
              </label>
              <select
                id="field-picker"
                value={
                  selectedPresetId === 'custom'
                    ? accountFieldId
                      ? `account:${accountFieldId}`
                      : 'custom'
                    : selectedPresetId
                }
                onChange={(e) => {
                  const value = e.target.value;
                  if (value === 'open_setup') {
                    setAppStep('farm_setup');
                  } else if (value.startsWith('account:')) {
                    const f = accountFields.find(
                      (x) => x.id === value.slice('account:'.length));
                    if (f) handleSelectAccountField(f);
                  } else if (value !== 'custom') {
                    const preset = DEMO_FIELDS.find((f) => f.id === value);
                    if (preset) handleSelectPreset(preset);
                  }
                }}
                title={displayFieldName}
                className="min-h-11 min-w-0 flex-1 cursor-pointer truncate bg-transparent px-2 text-[13px] font-bold text-[#243023] focus:outline-none [unicode-bidi:isolate]"
              >
                {selectedPresetId === 'custom' && !accountFieldId && (
                  <option value="custom" className="bg-[#FAF7F2] font-bold text-[#2F6E3E]">
                    {displayFieldName}
                  </option>
                )}
                {accountFields.map((f) => (
                  <option
                    key={f.id}
                    value={`account:${f.id}`}
                    className="bg-[#FAF7F2] font-bold text-[#2F6E3E]"
                  >
                    {f.name}
                  </option>
                ))}
                {DEMO_FIELDS.map((f) => (
                  <option key={f.id} value={f.id} className="bg-[#FAF7F2] text-[#243023]">
                    {lang === 'ar'
                      ? `${f.nameAr.replace(/^عينة توضيحية\s+/, '')} · عينة`
                      : `${f.nameEn.replace(/^Illustrative sample\s+/i, '')} · sample`}
                  </option>
                ))}
                <option value="open_setup" className="bg-[#FAF7F2] font-bold text-[#384536]">
                  {lang === 'ar' ? 'حقل آخر…' : 'Another field…'}
                </option>
              </select>
            </div>
          </div>

          {/* Desktop/Tablet 3 Navigation Tabs (original) */}
          <nav
            aria-label={d.mainNav}
            className="hidden shrink-0 items-center rounded-full bg-[#EDE6D9] p-1 text-xs font-bold md:flex"
          >
            {navButton('radar', d.tabRadar, <LightningIcon className="w-4 h-4" />)}
            {navButton('rotation', d.tabRotation, <RefreshIcon className="w-4 h-4" />)}
            <Link
              href="/chat"
              aria-label={lang === 'ar' ? 'المساعد' : 'Assistant'}
              title={lang === 'ar' ? 'المساعد' : 'Assistant'}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-full font-bold text-[#576855] transition hover:text-[#384536] active:scale-95"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/blink-ai-logo.png" alt="" className="w-5 h-5 rounded-full object-cover border border-[#384536]/30 shadow-sm" />
            </Link>
          </nav>

          {/* One profile icon: language/settings/account/usage on /profile */}
          <Link
            href="/profile"
            className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full bg-[#EDE6D9] text-[#243023] ring-1 ring-[#384536]/10 transition hover:bg-[#384536] hover:text-[#FAF7F2] active:scale-95"
            title={d.profile}
            aria-label={d.profile}
          >
            <UserIcon className="h-5 w-5" />
          </Link>
        </div>
      </header>

      {/* Map first, full-bleed; everything below flows in one column. */}
      <main id="main" className="w-full min-w-0">
        <h1 className="sr-only">{ar ? `حقلّك — ${displayFieldName}` : `Your field — ${displayFieldName}`}</h1>
        {activeTab === 'radar' && (
          <div className="animate-fadeIn">
            <FieldMap
              lat={currentLat}
              lon={currentLon}
              fieldName={displayFieldName}
              lang={lang}
              onLocationChange={handleLocationChange}
              onCustomPolygonChange={handleCustomPolygonChange}
              isShockActive={liveTelemetry?.isFlashDroughtAlert ?? false}
              polygonBoundary={activePolygonBoundary}
              boundaryProvenance={
                selectedPresetId === 'custom' ? 'user_drawn' : 'illustrative_sample'
              }
              onBoundaryClear={
                selectedPresetId === 'custom'
                  ? () => { void handleBoundaryClear(); }
                  : undefined
              }
              subParcels={
                selectedPresetId === 'custom'
                  ? undefined
                  : activePreset?.internalSubParcels
              }
            />

            <div className="mx-auto w-full max-w-5xl space-y-5 px-4 pb-16 pt-5 sm:px-6">
              {fieldNotice && (
                <Alert tone={fieldNotice.kind === 'error' ? 'danger' : 'success'}>
                  {fieldNotice.text}
                </Alert>
              )}
              {/* Setup still missing: one quiet line, no box. */}
              {!checklist.complete && !checklistDismissed && missingSetup.length > 0 && (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-bold text-[#576855]">
                  <InfoIcon className="h-4 w-4 shrink-0 text-[#B87314]" />
                  <span>{ar ? 'ناقصك:' : 'Missing:'}</span>
                  {missingSetup.map((item, i) => (
                    <span key={item.id}>
                      {i > 0 && ' · '}
                      <Link
                        href={item.href}
                        className="inline-flex min-h-11 items-center px-1 font-black text-[#2F6E3E] underline underline-offset-4"
                      >
                        {setupLabel(item.id)}
                      </Link>
                    </span>
                  ))}
                  <button
                    type="button"
                    className="ms-auto flex min-h-11 min-w-11 items-center justify-center px-2 font-black text-[#576855] underline underline-offset-4"
                    onClick={() => setChecklistDismissed(true)}
                  >
                    {ar ? 'إخفاء' : 'Hide'}
                  </button>
                </p>
              )}

              {/* r13 progressive: real fast weather numbers while the
                  full decision is still fetching — labelled partial,
                  no invented decision numbers among them. */}
              {telemetryStatus === 'loading' && fastMetrics && (
                <p
                  className="rounded-2xl border border-[#384536]/10 bg-white/60 px-4 py-3 text-xs font-bold text-[#576855]"
                  dir={ar ? 'rtl' : 'ltr'}
                  aria-live="polite"
                >
                  {[
                    fastMetrics.tempC !== null
                      ? ar
                        ? `الحرارة ${Math.round(fastMetrics.tempC)}°`
                        : `${Math.round(fastMetrics.tempC)}°C`
                      : null,
                    fastMetrics.et0MmDay !== null
                      ? ar
                        ? `بخر النهارده ${fastMetrics.et0MmDay.toFixed(1)} مم`
                        : `ET0 today ${fastMetrics.et0MmDay.toFixed(1)} mm`
                      : null,
                    fastMetrics.rhPct !== null
                      ? ar
                        ? `رطوبة ${Math.round(fastMetrics.rhPct)}٪`
                        : `humidity ${Math.round(fastMetrics.rhPct)}%`
                      : null,
                    fastMetrics.windKmH !== null
                      ? ar
                        ? `هوا ${Math.round(fastMetrics.windKmH)} كم/س`
                        : `wind ${Math.round(fastMetrics.windKmH)} km/h`
                      : null,
                    fastMetrics.rain24hMm !== null
                      ? ar
                        ? `مطر متوقع ${fastMetrics.rain24hMm.toFixed(1)} مم`
                        : `rain forecast ${fastMetrics.rain24hMm.toFixed(1)} mm`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  {' — '}
                  {ar
                    ? 'أرقام طقس سريعة، قرار الري لسه بيتحسب…'
                    : 'quick weather numbers — irrigation decision still computing…'}
                </p>
              )}
              {soilAutoRetryPending && telemetryStatus !== 'loading' && (
                <p
                  className="text-xs font-bold text-[#576855]"
                  dir={ar ? 'rtl' : 'ltr'}
                  aria-live="polite"
                >
                  {ar
                    ? 'لسه بنكمّل قراءة المصادر البطيئة — القرار هيتحدّث لوحده خلال ثواني.'
                    : 'Still reading the slow sources — the decision will update itself in a few seconds.'}
                </p>
              )}

              <FarmerMorningVitals
                telemetry={liveTelemetry}
                vitals={unifiedVitals}
                status={telemetryStatus}
                areaFeddan={currentAreaFeddan}
                lang={lang}
                headline={decisionTitle}
                depthWarning={decisionMeta?.depthWarning ?? false}
                netOnly={decisionMeta?.netOnly ?? false}
                rootDepthM={decisionMeta?.rootDepthM ?? null}
                et0MmDay={decisionMeta?.et0MmDay ?? null}
                etcMmDay={decisionMeta?.etcMmDay ?? null}
                kc={decisionMeta?.kc ?? null}
                depthUnavailable={decisionMeta?.depthUnavailable ?? null}
                ndviMeta={decisionMeta?.ndvi ?? null}
                esiUnavailable={decisionMeta?.esiUnavailable ?? null}
                urgencyEscalatedByEsi={decisionMeta?.urgencyEscalatedByEsi ?? false}
                cropNote={
                  selectedPresetId === 'custom'
                    ? fieldCropLabel(customCrop.cropId, ar)
                      ? `${fieldCropLabel(customCrop.cropId, ar)}${customCrop.plantingDate ? ` · ${fmtDisplayDate(customCrop.plantingDate, lang) ?? customCrop.plantingDate}` : ''}`
                      : null
                    : activePreset
                      ? `${fieldCropLabel(activePreset.assumedCropId, ar) ?? ''} · ${ar ? 'افتراض عينة' : 'sample assumption'}`
                      : null
                }
                depthRangeMm={decisionMeta?.depthRangeMm ?? null}
                volumeRangePerFeddanM3={decisionMeta?.volumeRangePerFeddanM3 ?? null}
                splitRemainderMm={decisionMeta?.splitRemainderMm ?? null}
                saturationWarning={decisionMeta?.saturationWarning ?? false}
                calibration={decisionMeta?.calibration ?? 'uncalibrated_model'}
                measurementAgeDays={decisionMeta?.measurementAgeDays ?? null}
                onOpenScienceModal={openScience}
                onRetry={retryTelemetry}
              />

              <FieldMeasurementEntry
                lang={lang}
                current={fieldMeasurement}
                storage={measurementStorage}
                onSave={saveFieldMeasurement}
                onClear={clearFieldMeasurement}
              />

              {selectedPresetId === 'custom' && !customCrop.cropId && telemetryStatus === 'ready' && (
                <p className="text-xs font-bold text-[#576855]">
                  <Link href="/fields" className="inline-flex min-h-11 items-center px-1 font-black text-[#2F6E3E] underline underline-offset-4">
                    {ar ? 'أضف محصول الحقل وتاريخ الزراعة' : 'Add the field crop and planting date'}
                  </Link>{' '}
                  {ar ? 'عشان قرار الري واحتياج المحصول للمية يتحسبوا.' : 'so irrigation and crop water demand can be computed.'}
                </p>
              )}

              {/* Data age, declared: a cached or stale copy says so with
                  its age instead of reading as a fresh live fetch. */}
              {telemetryStatus === 'ready' && decisionMeta?.generatedAtUtc && (
                <p className="text-[11px] font-bold text-[#7E907C]" dir={ar ? 'rtl' : 'ltr'}>
                  {(() => {
                    const ageSec = Math.max(
                      decisionMeta.cacheAgeSec,
                      Math.round(
                        (Date.now() - Date.parse(decisionMeta.generatedAtUtc)) / 1000
                      )
                    );
                    const ageText =
                      ageSec < 90
                        ? ar
                          ? 'من أقل من دقيقة'
                          : 'under a minute old'
                        : ar
                          ? `من ${Math.round(ageSec / 60)} دقيقة`
                          : `${Math.round(ageSec / 60)} min old`;
                    const parts = [
                      ar ? `القرار اتحسب ${ageText}` : `Decision computed ${ageText}`,
                    ];
                    if (decisionMeta.cacheStale)
                      parts.push(
                        ar
                          ? 'نسخة أقدم شوية وبنحدّثها دلوقتي'
                          : 'slightly older copy, refreshing now'
                      );
                    else if (decisionMeta.cacheHit)
                      parts.push(ar ? 'نسخة محفوظة معلنة' : 'declared cached copy');
                    if (decisionMeta.anySourceStale)
                      parts.push(
                        ar
                          ? 'وفيه مصدر اتقدم بنسخة قديمة عشان المصدر واقع'
                          : 'one source served stale while down'
                      );
                    return parts.join(' · ');
                  })()}
                </p>
              )}

              <LiveDataList lat={currentLat} lon={currentLon} lang={lang} polygon={activePolygonBoundary} />

              <footer className="flex items-start gap-2 border-t border-[#384536]/10 pt-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/logo.png" alt="" className="mt-0.5 h-5 w-5 shrink-0" />
                <p className="text-[11px] leading-relaxed text-[#7E907C]">{d.disclaimer}</p>
              </footer>
            </div>
          </div>
        )}

        {activeTab === 'rotation' && (
          <div className="mx-auto w-full max-w-7xl space-y-6 px-4 pb-16 pt-6 animate-fadeIn sm:px-6">
            {wizardOpen ? (
              <AgronomicWizard
                lang={lang}
                onComplete={handleWizardComplete}
                onCancel={() => setWizardOpen(false)}
                initialAnswers={wizardAnswers}
                lat={currentLat}
                lon={currentLon}
                fieldName={displayFieldName}
                polygonBoundary={activePolygonBoundary}
                initialAreaFeddan={currentAreaFeddan}
              />
            ) : (
              <div className="space-y-4">
                <RotationAssumptions
                  lang={lang}
                  inputs={rotationInputs}
                  overrides={inlineOverrides}
                  onOverride={handleInlineOverride}
                  onOpenWizard={() => setWizardOpen(true)}
                  hasWizardAnswers={wizardAnswers !== null}
                  currentCrop={
                    selectedPresetId === 'custom'
                      ? fieldCropLabel(customCrop.cropId, ar)
                        ? { label: fieldCropLabel(customCrop.cropId, ar)!, source: 'known' as const }
                        : null
                      : activePreset && fieldCropLabel(activePreset.assumedCropId, ar)
                        ? { label: fieldCropLabel(activePreset.assumedCropId, ar)!, source: 'sample' as const }
                        : null
                  }
                  areaFeddan={currentAreaFeddan}
                />
                {simulationStatus === 'loading' && (
                  <p role="status" aria-busy="true" className="flex items-center gap-2 text-xs font-bold text-[#576855]">
                    <RefreshIcon className="h-4 w-4 shrink-0 animate-spin" />
                    {d.rotationLoading}
                    {ar ? ' — المعروض تحت محاكاة محلية تقريبية لحد ما يوصل.' : ' — the local approximation below shows until it arrives.'}
                  </p>
                )}
                {simulationStatus === 'local' && (
                  <p role="status" className="text-xs font-bold leading-relaxed text-[#B87314]">
                    {d.rotationLocalSim}
                  </p>
                )}
                <CropRotationPlanner
                  strategies={strategies}
                  selectedStrategyId={selectedStrategyId}
                  onSelectStrategy={setSelectedStrategyId}
                  areaFeddan={currentAreaFeddan}
                  fieldName={displayFieldName}
                  lang={lang}
                  onOpenWizard={() => setWizardOpen(true)}
                  whatIfWaterCutPercent={whatIfWaterCutPercent}
                  setWhatIfWaterCutPercent={setWhatIfWaterCutPercent}
                  whatIfHeatwaveC={whatIfHeatwaveC}
                  setWhatIfHeatwaveC={setWhatIfHeatwaveC}
                  onOpenScienceModal={openScience}
                />
              </div>
            )}
          </div>
        )}
      </main>

      {/* Mobile Bottom Navigation Bar (original: Radar, Rotation, BlinkAI) */}
      <nav
        aria-label={d.mainNav}
        className="md:hidden fixed bottom-0 inset-x-0 z-[2000] bg-[#FAF7F2]/95 backdrop-blur-2xl border-t border-[#384536]/10 px-3 py-2 pb-5 flex items-stretch gap-1 shadow-2xl max-w-full overflow-hidden"
      >
        <button
          type="button"
          onClick={() => setActiveTab('radar')}
          aria-current={activeTab === 'radar' ? 'page' : undefined}
          className={`flex flex-1 min-w-0 min-h-11 flex-col items-center justify-center gap-1 text-[11px] font-bold py-1.5 px-2 rounded-2xl transition-all active:scale-95 ${
            activeTab === 'radar' ? 'text-[#384536] bg-[#384536]/10' : 'text-[#576855]'
          }`}
        >
          <LightningIcon className="w-5 h-5" />
          <span>{d.tabRadar}</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('rotation')}
          aria-current={activeTab === 'rotation' ? 'page' : undefined}
          className={`flex flex-1 min-w-0 min-h-11 flex-col items-center justify-center gap-1 text-[11px] font-bold py-1.5 px-2 rounded-2xl transition-all active:scale-95 ${
            activeTab === 'rotation' ? 'text-[#384536] bg-[#384536]/10' : 'text-[#576855]'
          }`}
        >
          <RefreshIcon className="w-5 h-5" />
          <span>{d.tabRotation}</span>
        </button>

        <Link
          href="/chat"
          className="flex flex-1 min-w-0 min-h-11 flex-col items-center justify-center gap-1 text-[11px] font-bold py-1.5 px-2 rounded-2xl transition-all active:scale-95 text-[#576855] hover:text-[#384536]"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/blink-ai-logo.png" alt="" className="w-5 h-5 rounded-full object-cover border border-[#384536]/30 shadow-sm" />
          <span dir="ltr" className="[unicode-bidi:isolate]">BlinkAI</span>
        </Link>
      </nav>

      {/* Details inspector (values, sources, equations) */}
      <NasaScienceLabModal
        isOpen={scienceModalConfig.isOpen}
        onClose={() => setScienceModalConfig((prev) => ({ ...prev, isOpen: false }))}
        initialTab={scienceModalConfig.tab}
        focusEquationId={scienceModalConfig.eqId}
        targetMetric={scienceModalConfig.targetMetric}
        lang={lang}
        telemetry={liveTelemetry}
        vitals={unifiedVitals}
        status={telemetryStatus}
      />
    </div>
  );
}
