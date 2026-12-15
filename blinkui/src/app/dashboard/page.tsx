'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
  type LiveUrgency,
} from '@/lib/pythonBridgeClient';
import { mapLiveDecision } from '@/lib/liveDecision';
import { dirFor, t } from '@/lib/i18n';
import {
  fieldCropLabel,
  parseStoredRotationWizard,
  readCustomField,
  readOnboarding,
  rotationWizardFieldKey,
  rotationWizardStorageKey,
  setupChecklist,
} from '@/lib/flow';
import { accountApi } from '@/lib/accountClient';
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
import { PageLoading } from '@/components/AppNav';
import FarmSetupGateway from '@/components/FarmSetupGateway';
import AgronomicWizard, { WizardAnswers } from '@/components/AgronomicWizard';
import { UserProfile } from '@/components/AuthGateway';
import CropRotationPlanner from '@/components/CropRotationPlanner';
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

  const [isWizardCompleted, setIsWizardCompleted] = useState(false);
  const [wizardAnswers, setWizardAnswers] = useState<WizardAnswers | null>(null);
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

  // Restore session / journey state.
  useEffect(() => {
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

    // Wizard answers belong to one field identity, never global: a field
    // switch must not apply another field's answers/priorities. Legacy
    // global answers (pre-scoping) are migrated to the current field once.
    const bootPresetId = localStorage.getItem('blinkfarms_selected_preset');
    const bootCustom = readCustomField();
    const bootFieldKey = rotationWizardFieldKey({
      presetId: bootPresetId,
      name: bootCustom.kind === 'ok' ? bootCustom.field.name : null,
      polygon: bootCustom.kind === 'ok' ? bootCustom.field.polygon : null,
    });
    const scopedWizard = parseStoredRotationWizard(
      localStorage.getItem(rotationWizardStorageKey(bootFieldKey)));
    const savedArea = localStorage.getItem('blinkfarms_area_feddan');

    if (scopedWizard) {
      const parsed = scopedWizard.answers as unknown as WizardAnswers;
      setWizardAnswers(parsed);
      setIsWizardCompleted(true);
      if (parsed.areaFeddan > 0) setCurrentAreaFeddan(parsed.areaFeddan);
      if (scopedWizard.overrides) {
        setCustomMemoryOverrides(scopedWizard.overrides as Partial<FieldMemoryState>);
      }
      if (scopedWizard.priorities) {
        setPriorities(scopedWizard.priorities as unknown as UserPriorities);
      }
    } else {
      const savedWizard = localStorage.getItem('blinkfarms_wizard_answers');
      const savedCompleted = localStorage.getItem('blinkfarms_wizard_completed');
      const savedOverrides = localStorage.getItem('blinkfarms_field_memory_overrides');
      const savedPriorities = localStorage.getItem('blinkfarms_priorities');
      if (savedCompleted === 'true' && savedWizard) {
        try {
          const parsed = JSON.parse(savedWizard);
          setWizardAnswers(parsed);
          setIsWizardCompleted(true);
          if (parsed.areaFeddan > 0) setCurrentAreaFeddan(parsed.areaFeddan);
          localStorage.setItem(rotationWizardStorageKey(bootFieldKey), JSON.stringify({
            answers: parsed,
            priorities: savedPriorities ? JSON.parse(savedPriorities) : null,
            overrides: savedOverrides ? JSON.parse(savedOverrides) : null,
          }));
        } catch {
          /* corrupted local state: wizard will re-run */
        }
      }
      if (savedOverrides) {
        try {
          setCustomMemoryOverrides(JSON.parse(savedOverrides));
        } catch {
          /* ignore */
        }
      }
      if (savedPriorities) {
        try {
          setPriorities(JSON.parse(savedPriorities));
        } catch {
          /* ignore */
        }
      }
    }
    if (savedArea) {
      const area = Number(savedArea);
      if (Number.isFinite(area) && area > 0) setCurrentAreaFeddan(area);
    }

    const savedPresetId = localStorage.getItem('blinkfarms_selected_preset');
    if (!savedPresetId) {
      // No setup modal on entry: land on the dashboard (labelled sample
      // field); farm setup opens only when the user asks for it.
      setAppStep('dashboard');
    } else {
      setSelectedPresetId(savedPresetId);
      const matched = DEMO_FIELDS.find((p) => p.id === savedPresetId);
      if (matched) {
        setCurrentLat(matched.coordinates[0]);
        setCurrentLon(matched.coordinates[1]);
        setCurrentFieldName(effectiveLang === 'en' ? matched.nameEn : matched.nameAr);
        setCurrentAreaFeddan(Number(calculatePolygonAreaFeddan(matched.polygonBoundary).toFixed(2)));
      } else if (savedPresetId === 'custom') {
        const savedCustomPoly = localStorage.getItem('blinkfarms_custom_polygon');
        if (savedCustomPoly) {
          try {
            const poly = JSON.parse(savedCustomPoly);
            if (Array.isArray(poly) && poly.length >= 3) {
              setCustomPolygon(poly);
              // Analytics must run at the drawn field, not the default
              // map-start point: a field drawn anywhere else in Egypt
              // previously got Tanta weather/soil/decision numbers.
              const centre = polygonCentroid(poly);
              if (centre) {
                setCurrentLat(centre[0]);
                setCurrentLon(centre[1]);
              }
            }
          } catch {
            /* ignore */
          }
        }
        const storedField = readCustomField();
        if (storedField.kind === 'ok') {
          setCustomCrop({
            cropId: storedField.field.cropId,
            plantingDate: storedField.field.plantingDate,
          });
        }
        const savedCustomName = localStorage.getItem('blinkfarms_custom_name');
        if (savedCustomName) setCurrentFieldName(savedCustomName);
        const savedCustomArea = Number(localStorage.getItem('blinkfarms_custom_area'));
        if (Number.isFinite(savedCustomArea) && savedCustomArea > 0) {
          setCurrentAreaFeddan(savedCustomArea);
        }
      }
      setAppStep('dashboard');
    }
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
  useEffect(() => {
    if (!bootReady) return;
    // Wait for this field's measurement load (account lookup is fast;
    // a corrected field must not flash the uncalibrated decision).
    if (measurementLoadedFor !== measurementFieldKey) return;
    let cancelled = false;
    setTelemetryStatus('loading');
    (async () => {
      try {
        const res = await fetchLiveDecisionFromPython({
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
        });
        if (cancelled) return;
        const mapped = mapLiveDecision(res, {
          lat: currentLat,
          lon: currentLon,
          areaFeddan: currentAreaFeddan,
          fieldName: currentFieldName,
        });
        if (!mapped) {
          setLiveTelemetry(null);
          setServerVitals(null);
          setDecisionMeta(null);
          setTelemetryStatus('error');
          return;
        }
        if (!mapped.hasAnyMetric) {
          // Engine answered with literally no honest metric: empty state.
          // A missing irrigation depth alone must NOT wipe the numbers
          // that do exist (temperature, humidity, ET0, spray, REW).
          setLiveTelemetry(null);
          setServerVitals(null);
          setDecisionMeta(null);
          setTelemetryStatus('empty');
          return;
        }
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
      } catch {
        if (cancelled) return;
        setLiveTelemetry(null);
        setServerVitals(null);
        setDecisionMeta(null);
        setTelemetryStatus('error');
      }
    })();
    return () => {
      cancelled = true;
    };
    // fieldMeasurement identity: a saved/cleared reading recomputes the
    // decision (cache key carries its fingerprint, so no stale copy).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentLat, currentLon, currentFieldName, currentAreaFeddan, retryNonce, bootReady, selectedPresetId, customCrop, activePreset, activePolygonBoundary, measurementLoadedFor, measurementFieldKey, measurementFingerprint(fieldMeasurement)]);

  const unifiedVitals = liveTelemetry ? serverVitals : null;

  const fieldMemory = useMemo<FieldMemoryState>(() => {
    const base = deriveFieldMemoryFromCoords(currentLat, currentLon);
    if (customMemoryOverrides) return { ...base, ...customMemoryOverrides };
    if (wizardAnswers) {
      return {
        ...base,
        previousCropId: wizardAnswers.previousCrop,
        hardpanDetected: wizardAnswers.subsoilIssue === 'hardpan',
        salinityRiskLevel:
          wizardAnswers.subsoilIssue === 'salinity' ? 'moderate' : 'normal',
        carryoverWaterFraction:
          wizardAnswers.irrigationType === 'drip'
            ? 0.7
            : wizardAnswers.irrigationType === 'pivot'
              ? 0.6
              : 0.45,
        soilErrorIndex:
          wizardAnswers.subsoilIssue === 'hardpan'
            ? 1.45
            : wizardAnswers.subsoilIssue === 'salinity'
              ? 1.3
              : 0.85,
      };
    }
    return base;
  }, [currentLat, currentLon, wizardAnswers, customMemoryOverrides]);

  // Local rotation simulation exists only as a labelled fallback.
  const localStrategies = useMemo(
    () =>
      simulateRotationStrategies(
        fieldMemory,
        priorities,
        currentLat,
        currentLon,
        whatIfWaterCutPercent,
        whatIfHeatwaveC
      ),
    [fieldMemory, priorities, currentLat, currentLon, whatIfWaterCutPercent, whatIfHeatwaveC]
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
          priorities,
          fieldMemory,
          whatIfWaterCutPercent,
          whatIfHeatwaveC,
          areaFeddan: currentAreaFeddan,
          polygonBoundary: activePolygonBoundary,
          subParcels:
            selectedPresetId === 'custom' ? undefined : activePreset?.internalSubParcels,
          lang,
          allowedCategories:
            wizardAnswers?.cropCategory && wizardAnswers.cropCategory !== 'all'
              ? [wizardAnswers.cropCategory]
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
    priorities,
    currentLat,
    currentLon,
    whatIfWaterCutPercent,
    whatIfHeatwaveC,
    currentAreaFeddan,
    activePolygonBoundary,
    activePreset,
    selectedPresetId,
    lang,
    wizardAnswers,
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
      setIsWizardCompleted(true);
      setCustomMemoryOverrides(
        (scoped.overrides as Partial<FieldMemoryState> | null) ?? null);
      if (scoped.priorities) {
        setPriorities(scoped.priorities as unknown as UserPriorities);
      }
    } else {
      setWizardAnswers(null);
      setIsWizardCompleted(false);
      setCustomMemoryOverrides(null);
      setPriorities(DEFAULT_PRIORITIES);
    }
  };

  const handleSelectPreset = (preset: FieldPreset) => {
    clearFieldData();
    loadWizardForField(rotationWizardFieldKey({ presetId: preset.id }));
    setCustomCrop({ cropId: null, plantingDate: null });
    setSelectedPresetId(preset.id);
    setCustomPolygon(null);
    localStorage.setItem('blinkfarms_selected_preset', preset.id);
    // Selecting a sample must not delete the user's drawn boundary:
    // it stays stored and reopenable from /fields.
    setCurrentLat(preset.coordinates[0]);
    setCurrentLon(preset.coordinates[1]);
    setCurrentFieldName(lang === 'ar' ? preset.nameAr : preset.nameEn);
    setCurrentAreaFeddan(Number(calculatePolygonAreaFeddan(preset.polygonBoundary).toFixed(2)));
    setAppStep('dashboard');
  };

  const handleSelectCustom = (
    lat: number,
    lon: number,
    name: string,
    areaFeddan: number
  ) => {
    if (!validCoords(lat, lon)) return;
    clearFieldData();
    loadWizardForField(rotationWizardFieldKey({ name, polygon: null }));
    setCustomCrop({ cropId: null, plantingDate: null });
    setSelectedPresetId('custom');
    localStorage.setItem('blinkfarms_selected_preset', 'custom');
    setCurrentLat(lat);
    setCurrentLon(lon);
    setCurrentFieldName(name);
    if (areaFeddan > 0) setCurrentAreaFeddan(areaFeddan);
    // A point is not a boundary: no invented square around the location.
    // Boundaries exist only when the user draws them on the map.
    setCustomPolygon(null);
    localStorage.removeItem('blinkfarms_custom_polygon');
    setAppStep('dashboard');
  };

  const handleLocationChange = (newLat: number, newLon: number, customName?: string) => {
    if (!validCoords(newLat, newLon)) return;
    clearFieldData();
    loadWizardForField(rotationWizardFieldKey({ name: customName ?? null, polygon: null }));
    setCustomCrop({ cropId: null, plantingDate: null });
    localStorage.removeItem('blinkfarms_custom_crop');
    localStorage.removeItem('blinkfarms_custom_planting_date');
    setSelectedPresetId('custom');
    setCurrentLat(newLat);
    setCurrentLon(newLon);
    // Moving the point invalidates any previously drawn boundary.
    setCustomPolygon(null);
    localStorage.removeItem('blinkfarms_custom_polygon');
    setCurrentFieldName(
      customName ||
        (lang === 'ar'
          ? `حقل (${newLat.toFixed(2)}°، ${newLon.toFixed(2)}°)`
          : `Field (${newLat.toFixed(2)}°, ${newLon.toFixed(2)}°)`)
    );
  };

  const handleCustomPolygonChange = (
    coords: [number, number][],
    areaFeddan: number
  ) => {
    if (!coords.length || !coords.every(([la, lo]) => validCoords(la, lo))) return;
    clearFieldData();
    loadWizardForField(rotationWizardFieldKey({
      name: localStorage.getItem('blinkfarms_custom_name'), polygon: coords,
    }));
    // A newly drawn parcel is a new field identity: the previous field's
    // crop/planting date must not silently drive its ETc.
    setCustomCrop({ cropId: null, plantingDate: null });
    localStorage.removeItem('blinkfarms_custom_crop');
    localStorage.removeItem('blinkfarms_custom_planting_date');
    setSelectedPresetId('custom');
    setCustomPolygon(coords);
    localStorage.setItem('blinkfarms_selected_preset', 'custom');
    localStorage.setItem('blinkfarms_custom_polygon', JSON.stringify(coords));
    localStorage.setItem('blinkfarms_custom_saved_at', new Date().toISOString());
    if (areaFeddan > 0) {
      setCurrentAreaFeddan(areaFeddan);
      localStorage.setItem('blinkfarms_custom_area', String(areaFeddan));
    }
    const avgLat = coords.reduce((acc, c) => acc + c[0], 0) / coords.length;
    const avgLon = coords.reduce((acc, c) => acc + c[1], 0) / coords.length;
    setCurrentLat(Number(avgLat.toFixed(4)));
    setCurrentLon(Number(avgLon.toFixed(4)));
    // No area baked into the name: it would go stale when the display
    // unit changes. Area renders live in the chosen unit elsewhere.
    const customName = lang === 'ar' ? 'قطعة محددة' : 'Custom parcel';
    setCurrentFieldName(customName);
    localStorage.setItem('blinkfarms_custom_name', customName);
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
    setIsWizardCompleted(true);
    // Device copy keyed by this field's identity (legacy keys kept for
    // older screens, but boot restore reads the scoped copy first).
    const custom = readCustomField();
    const fieldKey = rotationWizardFieldKey({
      presetId: selectedPresetId,
      name: custom.kind === 'ok' ? custom.field.name : currentFieldName,
      polygon: custom.kind === 'ok' ? custom.field.polygon : activePolygonBoundary ?? null,
    });
    localStorage.setItem(rotationWizardStorageKey(fieldKey), JSON.stringify({
      answers, priorities: updatedPriorities, overrides: updatedMemory,
    }));
    localStorage.setItem('blinkfarms_wizard_answers', JSON.stringify(answers));
    localStorage.setItem('blinkfarms_wizard_completed', 'true');
    localStorage.setItem(
      'blinkfarms_field_memory_overrides',
      JSON.stringify(updatedMemory)
    );
    localStorage.setItem('blinkfarms_priorities', JSON.stringify(updatedPriorities));
    localStorage.setItem('blinkfarms_area_feddan', String(answers.areaFeddan));

    // Account copy: if this field exists as a server record, store the
    // answers on it (wizard.rotationWizard + priorities), merging with
    // what is already there (e.g. current crop / planting date). No
    // matching record (sample field, device-only field, offline) stays
    // honestly local-only; a matched record whose save fails is an error,
    // never a faked success.
    let fields: Awaited<ReturnType<typeof accountApi.listFields>>['data']['fields'];
    try {
      const { status, data } = await accountApi.listFields();
      if (status !== 200) return;
      fields = data.fields;
    } catch {
      return; // offline: local copy above is the record, labelled as such
    }
    const match = (fields || []).find((f) =>
      selectedPresetId !== 'custom'
        ? f.presetId === selectedPresetId
        : custom.kind === 'ok' &&
          f.name === custom.field.name &&
          Array.isArray(f.polygon) &&
          JSON.stringify(f.polygon) === JSON.stringify(custom.field.polygon));
    if (!match) return;
    const wizard = {
      ...(match.wizard && typeof match.wizard === 'object' ? match.wizard : {}),
      rotationWizard: answers,
    };
    const { status } = await accountApi.updateField(match.id, {
      wizard,
      priorities: updatedPriorities,
    });
    if (status !== 200) {
      throw new Error(
        lang === 'ar'
          ? 'اتحفظ على الجهاز بس، وفشل الحفظ في سجل الحقل بالحساب'
          : 'Saved on this device only; saving to the account field record failed');
    }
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
    hasCustomField: readCustomField().kind === 'ok',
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
              className="flex items-center gap-2 shrink-0 focus:outline-none group"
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
                value={selectedPresetId}
                onChange={(e) => {
                  if (e.target.value === 'open_setup') {
                    setAppStep('farm_setup');
                  } else {
                    const p = DEMO_FIELDS.find((f) => f.id === e.target.value);
                    if (p) handleSelectPreset(p);
                  }
                }}
                title={displayFieldName}
                className="min-h-11 min-w-0 flex-1 cursor-pointer truncate bg-transparent px-2 text-[13px] font-bold text-[#243023] focus:outline-none [unicode-bidi:isolate]"
              >
                {selectedPresetId === 'custom' && (
                  <option value="custom" className="bg-[#FAF7F2] font-bold text-[#2F6E3E]">
                    {displayFieldName}
                  </option>
                )}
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
              onBoundaryClear={() => {
                clearFieldData();
                setCustomPolygon(null);
                localStorage.removeItem('blinkfarms_custom_polygon');
                localStorage.removeItem('blinkfarms_custom_saved_at');
              }}
              subParcels={
                selectedPresetId === 'custom'
                  ? undefined
                  : activePreset?.internalSubParcels
              }
            />

            <div className="mx-auto w-full max-w-5xl space-y-5 px-4 pb-16 pt-5 sm:px-6">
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
                        className="font-black text-[#2F6E3E] underline underline-offset-4"
                      >
                        {setupLabel(item.id)}
                      </Link>
                    </span>
                  ))}
                  <button
                    type="button"
                    className="ms-auto flex min-h-11 items-center font-black text-[#7E907C] underline underline-offset-4"
                    onClick={() => setChecklistDismissed(true)}
                  >
                    {ar ? 'إخفاء' : 'Hide'}
                  </button>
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
                      ? `${fieldCropLabel(customCrop.cropId, ar)}${customCrop.plantingDate ? ` · ${customCrop.plantingDate}` : ''}`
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
                  <Link href="/fields" className="font-black text-[#2F6E3E] underline underline-offset-4">
                    {ar ? 'أضف محصول الحقل وتاريخ الزراعة' : 'Add the field crop and planting date'}
                  </Link>{' '}
                  {ar ? 'عشان قرار الري وETc يتحسبوا.' : 'so irrigation and ETc can be computed.'}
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
                    if (decisionMeta.cacheHit)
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
            {!isWizardCompleted ? (
              <AgronomicWizard
                lang={lang}
                onComplete={handleWizardComplete}
                initialAnswers={wizardAnswers}
                lat={currentLat}
                lon={currentLon}
                fieldName={displayFieldName}
                polygonBoundary={activePolygonBoundary}
              />
            ) : simulationStatus === 'loading' ? (
              <div role="status" aria-busy="true" className="flex items-center gap-2.5 py-4">
                <RefreshIcon className="h-5 w-5 shrink-0 animate-spin text-[#576855]" />
                <p className="text-sm font-black text-[#243023]">{d.rotationLoading}</p>
              </div>
            ) : (
              <div className="space-y-4">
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
                  onOpenWizard={() => {
                    setIsWizardCompleted(false);
                    localStorage.setItem('blinkfarms_wizard_completed', 'false');
                  }}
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
