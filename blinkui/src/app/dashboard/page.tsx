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
  TelemetryProvenanceInfo,
  UnifiedFarmVitals,
} from '@/lib/types';
import { DailyWeatherObservation } from '@/lib/provenanceTypes';
import {
  DEFAULT_PRIORITIES,
  DEMO_FIELDS,
  FieldPreset,
  UserPriorities,
  deriveFieldMemoryFromCoords,
} from '@/lib/fieldPresets';
import { buildUnifiedFarmVitals } from '@/lib/veloceRootEngine';
import { simulateRotationStrategies } from '@/lib/fieldShiftEngine';
import {
  fetchSimulationFromPython,
  fetchTelemetryFromPython,
} from '@/lib/pythonBridgeClient';
import { dirFor, t } from '@/lib/i18n';
import {
  readCustomField,
  readOnboarding,
  setupChecklist,
} from '@/lib/flow';
import { MobileNav, PageLoading } from '@/components/AppNav';
import { supabase } from '@/lib/supabaseClient';
import FarmSetupGateway from '@/components/FarmSetupGateway';
import AgronomicWizard, { WizardAnswers } from '@/components/AgronomicWizard';
import ProfileModal from '@/components/ProfileModal';
import { UserProfile } from '@/components/AuthGateway';
import CropRotationPlanner from '@/components/CropRotationPlanner';
import LiveDataList from '@/components/LiveDataList';
import NasaScienceLabModal from '@/components/NasaScienceLabModal';
import {
  LightningIcon,
  MapPinIcon,
  MessageCircleIcon,
  RefreshIcon,
  UserIcon,
} from '@/components/Icons';

const SplitFieldMap = dynamic(() => import('@/components/SplitFieldMap'), {
  ssr: false,
  loading: () => (
    <div
      className="bf-card w-full aspect-[16/10] min-h-[240px] max-h-[520px] flex flex-col items-center justify-center gap-2"
      style={{ borderRadius: 24 }}
      role="status"
      aria-busy="true"
    >
      <div className="bf-skeleton h-8 w-40" />
      <span className="text-xs font-bold text-[var(--bf-text-2)]">جاري تحميل الخريطة…</span>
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
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);

  const [currentLat, setCurrentLat] = useState(30.85);
  const [currentLon, setCurrentLon] = useState(31.05);
  const [currentFieldName, setCurrentFieldName] =
    useState('دلتا النيل (طنطا / الغربية)');
  const [selectedPresetId, setSelectedPresetId] = useState('nile_delta');
  const [currentAreaFeddan, setCurrentAreaFeddan] = useState(15);
  const [customPolygon, setCustomPolygon] = useState<[number, number][] | null>(null);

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
  const [weatherObs] = useState<DailyWeatherObservation | null>(null);
  const [liveTelemetry, setLiveTelemetry] = useState<FlashDroughtTelemetry | null>(null);
  const [serverVitals, setServerVitals] = useState<UnifiedFarmVitals | null>(null);
  const [liveStrategies, setLiveStrategies] = useState<RotationStrategy[] | null>(null);
  const [telemetryStatus, setTelemetryStatus] =
    useState<DataAvailabilityStatus>('loading');
  const [simulationStatus, setSimulationStatus] = useState<SimulationStatus>('loading');
  const [retryNonce, setRetryNonce] = useState(0);

  /** Changing field wipes every trace of the previous field's data. */
  const clearFieldData = useCallback(() => {
    setLiveTelemetry(null);
    setServerVitals(null);
    setLiveStrategies(null);
    setTelemetryStatus('loading');
    setSimulationStatus('loading');
    setScienceModalConfig((prev) => ({ ...prev, isOpen: false }));
  }, []);

  const retryTelemetry = useCallback(() => {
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

    const savedWizard = localStorage.getItem('blinkfarms_wizard_answers');
    const savedCompleted = localStorage.getItem('blinkfarms_wizard_completed');
    const savedOverrides = localStorage.getItem('blinkfarms_field_memory_overrides');
    const savedPriorities = localStorage.getItem('blinkfarms_priorities');
    const savedArea = localStorage.getItem('blinkfarms_area_feddan');

    if (savedCompleted === 'true' && savedWizard) {
      try {
        const parsed = JSON.parse(savedWizard);
        setWizardAnswers(parsed);
        setIsWizardCompleted(true);
        if (parsed.areaFeddan > 0) setCurrentAreaFeddan(parsed.areaFeddan);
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
        setCurrentAreaFeddan(Math.round(matched.areaHa * 2.38));
      } else if (savedPresetId === 'custom') {
        const savedCustomPoly = localStorage.getItem('blinkfarms_custom_polygon');
        if (savedCustomPoly) {
          try {
            const poly = JSON.parse(savedCustomPoly);
            if (Array.isArray(poly) && poly.length >= 3) setCustomPolygon(poly);
          } catch {
            /* ignore */
          }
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
  }, [router]);

  // Engine telemetry for the current field only.
  useEffect(() => {
    if (!bootReady) return;
    let cancelled = false;
    setTelemetryStatus('loading');
    (async () => {
      try {
        const res = await fetchTelemetryFromPython({
          lat: currentLat,
          lon: currentLon,
          fieldNameAr: currentFieldName,
          fieldNameEn: currentFieldName,
          areaFeddan: currentAreaFeddan,
          polygonBoundary: activePolygonBoundary,
          subParcels:
            selectedPresetId === 'custom' ? undefined : activePreset?.internalSubParcels,
          lang,
        });
        if (cancelled) return;
        const provenance = res.provenance as TelemetryProvenanceInfo | undefined;
        const degraded =
          provenance?.is_degraded === true ||
          /FALLBACK|SYNTHETIC/i.test(provenance?.data_source || '');
        if (!res.success || !res.telemetry) {
          setLiveTelemetry(null);
          setServerVitals(null);
          setTelemetryStatus('error');
          return;
        }
        if (degraded) {
          // Synthetic fallback numbers are withheld, not displayed.
          setLiveTelemetry(null);
          setServerVitals(null);
          setTelemetryStatus('degraded');
          return;
        }
        const telemetry: FlashDroughtTelemetry = {
          ...res.telemetry,
          provenance,
          dataStatus: 'ready',
        };
        setLiveTelemetry(telemetry);
        if (res.unifiedVitals) {
          // Strip unvalidated claims the server contract still carries.
          setServerVitals({
            ...res.unifiedVitals,
            provenance,
            dataStatus: 'ready',
            irrigationPrescription: {
              ...res.unifiedVitals.irrigationPrescription,
              optimalWindowAr: 'غير محسوب — يحتاج تنبؤًا ساعيًا غير متاح حاليًا',
              optimalWindowEn: 'Not computed — needs an hourly forecast',
            },
            sprayWindow: {
              ...res.unifiedVitals.sprayWindow,
              recommendedTimeSlotAr: 'غير محسوب — يحتاج تنبؤًا ساعيًا',
              recommendedTimeSlotEn: 'Not computed — needs an hourly forecast',
            },
            flashDroughtThreat: {
              ...res.unifiedVitals.flashDroughtThreat,
              daysToIrreversibleBrowning: null,
            },
          });
        } else {
          setServerVitals(null);
        }
        setTelemetryStatus('ready');
      } catch {
        if (cancelled) return;
        setLiveTelemetry(null);
        setServerVitals(null);
        setTelemetryStatus('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    currentLat,
    currentLon,
    currentFieldName,
    currentAreaFeddan,
    activePolygonBoundary,
    activePreset,
    selectedPresetId,
    lang,
    retryNonce,
    bootReady,
  ]);

  const unifiedVitals = useMemo<UnifiedFarmVitals | null>(() => {
    if (!liveTelemetry) return null;
    return (
      serverVitals ??
      buildUnifiedFarmVitals(liveTelemetry, weatherObs, currentAreaFeddan, lang)
    );
  }, [liveTelemetry, serverVitals, weatherObs, currentAreaFeddan, lang]);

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

  const toggleLang = () => {
    const nextLang: Language = lang === 'ar' ? 'en' : 'ar';
    setLang(nextLang);
    localStorage.setItem('blinkfarms_lang', nextLang);
    document.documentElement.lang = nextLang;
    document.documentElement.dir = dirFor(nextLang);
    if (selectedPresetId !== 'custom' && activePreset) {
      setCurrentFieldName(nextLang === 'ar' ? activePreset.nameAr : activePreset.nameEn);
    }
  };

  const validCoords = (lat: number, lon: number) =>
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180;

  const handleSelectPreset = (preset: FieldPreset) => {
    clearFieldData();
    setSelectedPresetId(preset.id);
    setCustomPolygon(null);
    localStorage.setItem('blinkfarms_selected_preset', preset.id);
    localStorage.removeItem('blinkfarms_custom_polygon');
    setCurrentLat(preset.coordinates[0]);
    setCurrentLon(preset.coordinates[1]);
    setCurrentFieldName(lang === 'ar' ? preset.nameAr : preset.nameEn);
    setCurrentAreaFeddan(Math.round(preset.areaHa * 2.38));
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
    const customName =
      lang === 'ar' ? `قطعة محددة (${areaFeddan} فدان)` : `Custom parcel (${areaFeddan} fed)`;
    setCurrentFieldName(customName);
    localStorage.setItem('blinkfarms_custom_name', customName);
  };

  const handleLocateMe = () => {
    setGpsError(null);
    if (!navigator.geolocation) {
      setGpsError(
        lang === 'ar' ? 'المتصفح لا يدعم تحديد الموقع.' : 'Geolocation is not supported here.'
      );
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        handleLocationChange(
          pos.coords.latitude,
          pos.coords.longitude,
          lang === 'ar' ? 'موقعي (GPS)' : 'My GPS location'
        ),
      () =>
        setGpsError(
          lang === 'ar'
            ? 'تعذر تحديد موقعك — راجع إذن الموقع أو اختر الحقل من الخريطة.'
            : 'Could not get your location — check permission or pick the field on the map.'
        )
    );
  };

  const handleWizardComplete = (
    answers: WizardAnswers,
    updatedPriorities: UserPriorities,
    updatedMemory: Partial<FieldMemoryState>
  ) => {
    setWizardAnswers(answers);
    setPriorities(updatedPriorities);
    setCustomMemoryOverrides(updatedMemory);
    if (answers.areaFeddan > 0) setCurrentAreaFeddan(answers.areaFeddan);
    setIsWizardCompleted(true);
    localStorage.setItem('blinkfarms_wizard_answers', JSON.stringify(answers));
    localStorage.setItem('blinkfarms_wizard_completed', 'true');
    localStorage.setItem(
      'blinkfarms_field_memory_overrides',
      JSON.stringify(updatedMemory)
    );
    localStorage.setItem('blinkfarms_priorities', JSON.stringify(updatedPriorities));
    localStorage.setItem('blinkfarms_area_feddan', String(answers.areaFeddan));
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
      className={`min-h-11 px-4 py-2 flex items-center gap-1.5 text-sm font-black rounded-[14px] transition-colors ${
        activeTab === tab
          ? 'bg-[#384536] text-[#F8F5EE]'
          : 'text-[var(--bf-text-2)] hover:bg-[#EFDFC8]/60 hover:text-[var(--bf-text)]'
      }`}
    >
      {icon}
      <span>{label}</span>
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
  const urgency = unifiedVitals?.irrigationPrescription.urgencyLevel;
  const decisionTitle =
    telemetryStatus === 'loading'
      ? ar ? 'بنقرأ بيانات الحقل…' : 'Reading field data…'
      : !unifiedVitals
        ? ar ? 'مفيش قرار النهاردة' : 'No decision today'
        : urgency === 'emergency_quenching'
          ? ar ? 'اسقِ دلوقتي' : 'Irrigate now'
          : urgency === 'early_deficit_replenish'
            ? ar ? 'قرّب معاد الري' : 'Bring irrigation forward'
            : ar ? 'الري على معاده' : 'Irrigation is on schedule';
  const decisionLine: React.ReactNode =
    telemetryStatus === 'loading' ? (
      <bdi>{displayFieldName}</bdi>
    ) : !unifiedVitals ? (
      telemetryStatus === 'degraded'
        ? ar ? 'البيانات اللي وصلت ناقصة، فمش هنخترع رقم.' : 'The data that arrived is incomplete, so no invented number.'
        : ar ? 'المحرك مش بيرد، فمش هنخترع رقم.' : 'The engine is not responding, so no invented number.'
    ) : (
      <>
        <bdi>{displayFieldName}</bdi>
        {selectedPresetId !== 'custom' ? (ar ? ' · حقل عينة' : ' · sample field') : ''}
        {' · '}
        <span dir="ltr" className="bf-num">{currentAreaFeddan}</span>{' '}
        {ar ? 'فدان' : 'feddan'}
      </>
    );
  const statusPill =
    telemetryStatus === 'ready'
      ? ar ? 'بيانات حقيقية' : 'Real data'
      : telemetryStatus === 'loading'
        ? ar ? 'بيتحمّل' : 'Loading'
        : telemetryStatus === 'degraded'
          ? ar ? 'بيانات ناقصة' : 'Incomplete data'
          : ar ? 'المحرك مش بيرد' : 'Engine down';

  return (
    <div
      dir={dirFor(lang)}
      className="min-h-screen w-full max-w-full overflow-x-hidden bg-[#F8F5EE] text-[#243023] pb-24 md:pb-10"
      style={{ fontFamily: "'Cairo', sans-serif" }}
    >
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:start-2 focus:z-[6000] focus:bg-[var(--bf-primary)] focus:text-white focus:px-3 focus:py-2 text-sm font-bold"
      >
        {d.skipToContent}
      </a>

      {appStep === 'farm_setup' && (
        <FarmSetupGateway
          lang={lang}
          onSelectPreset={handleSelectPreset}
          onSelectCustom={handleSelectCustom}
        />
      )}

      <ProfileModal
        isOpen={isProfileModalOpen}
        onClose={() => setIsProfileModalOpen(false)}
        user={currentUser}
        lang={lang}
        farmAcreage={currentAreaFeddan > 0 ? currentAreaFeddan : null}
        fieldName={displayFieldName}
        dataStatus={telemetryStatus}
        onLogout={() => {
          void supabase?.auth.signOut().catch(() => undefined);
          localStorage.removeItem('blinkfarms_auth_user');
          setCurrentUser(null);
          setIsProfileModalOpen(false);
          router.push('/');
        }}
        onOpenFarmSetup={() => setAppStep('farm_setup')}
      />

      <header className="sticky top-0 z-40 bg-[#F8F5EE]/85 backdrop-blur-xl border-b border-[rgba(56,69,54,0.12)] w-full">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setActiveTab('radar')}
            className="flex items-center gap-2 shrink-0 py-2"
            aria-label="BlinkFarms"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="" className="w-8 h-8 shrink-0" />
            <span className="hidden sm:block text-base font-black tracking-tight">
              BlinkFarms
            </span>
          </button>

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
            className="bg-[#EFDFC8]/50 hover:bg-[#EFDFC8]/80 transition-colors rounded-[14px] text-[13px] font-black px-3 py-2.5 cursor-pointer truncate min-w-0 flex-1"
          >
            {selectedPresetId === 'custom' && (
              <option value="custom">{displayFieldName}</option>
            )}
            {DEMO_FIELDS.map((f) => (
              <option key={f.id} value={f.id}>
                {(lang === 'ar' ? f.nameAr : f.nameEn) +
                  (lang === 'ar' ? ' · عينة' : ' · sample')}
              </option>
            ))}
            <option value="open_setup">+ {d.changeField}</option>
          </select>

          <button
            type="button"
            onClick={handleLocateMe}
            aria-label={d.gpsLocate}
            title={d.gpsLocate}
            className="shrink-0 w-11 h-11 rounded-[14px] text-[#2F6E3E] hover:bg-[#EFDFC8]/60 transition-colors flex items-center justify-center"
          >
            <MapPinIcon className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => setIsProfileModalOpen(true)}
            aria-label={d.profile}
            className="shrink-0 w-11 h-11 rounded-[14px] hover:bg-[#EFDFC8]/60 transition-colors flex items-center justify-center"
          >
            <UserIcon className="w-5 h-5" size={20} />
          </button>
          <button
            type="button"
            onClick={toggleLang}
            className="shrink-0 min-h-11 px-3 py-2 rounded-[14px] hover:bg-[#EFDFC8]/60 transition-colors text-[13px] font-black text-[#384536]"
          >
            {d.languageToggle}
          </button>
        </div>

        <nav
          aria-label={d.mainNav}
          className="max-w-4xl mx-auto px-4 sm:px-6 pb-3 hidden md:flex items-center gap-1.5"
        >
          {navButton('radar', d.tabRadar, <LightningIcon className="w-4 h-4" />)}
          {navButton('rotation', d.tabRotation, <RefreshIcon className="w-4 h-4" />)}
          <Link
            href="/chat"
            className="min-h-11 px-4 py-2 flex items-center gap-1.5 text-sm font-black rounded-[14px] text-[var(--bf-text-2)] hover:bg-[#EFDFC8]/60 hover:text-[var(--bf-text)] transition-colors"
          >
            <MessageCircleIcon className="w-4 h-4" />
            <span>{d.tabChat}</span>
          </Link>
          <Link href="/fields" className="min-h-11 px-4 py-2 flex items-center text-sm font-black rounded-[14px] text-[var(--bf-text-2)] hover:bg-[#EFDFC8]/60 hover:text-[var(--bf-text)] transition-colors">
            {lang === 'ar' ? 'حقولي' : 'Fields'}
          </Link>
          <Link href="/settings" className="min-h-11 px-4 py-2 flex items-center text-sm font-black rounded-[14px] text-[var(--bf-text-2)] hover:bg-[#EFDFC8]/60 hover:text-[var(--bf-text)] transition-colors">
            {lang === 'ar' ? 'الإعدادات' : 'Settings'}
          </Link>
        </nav>

        {gpsError && (
          <p role="alert" className="max-w-4xl mx-auto px-4 sm:px-6 pb-2 text-xs font-bold text-[#A8382B]">
            {gpsError}
          </p>
        )}
      </header>

      <main id="main" className="max-w-4xl mx-auto px-4 sm:px-6 pt-6 sm:pt-8 w-full min-w-0">
        {activeTab === 'radar' && (
          <div className="animate-fadeIn">
            {/* The decision is the hero: forest-deep surface, cream type —
                the original design's one dramatic moment. */}
            <section
              aria-label={ar ? 'قرار النهاردة' : "Today's decision"}
              className="rounded-[28px] bg-[#253024] text-[#F8F5EE] px-6 py-7 sm:px-9 sm:py-9 shadow-[0_16px_40px_-16px_rgba(37,48,36,0.45)]"
            >
              <p
                className={`text-[13px] font-black ${
                  telemetryStatus === 'ready' ? 'text-[#EFDFC8]' : 'text-[#E8B36A]'
                }`}
              >
                {statusPill}
              </p>
              <h1 className="mt-2 text-4xl sm:text-5xl font-black leading-tight">
                {decisionTitle}
              </h1>
              <p className="mt-3 text-sm font-bold text-[#EFDFC8]/85">{decisionLine}</p>

              {unifiedVitals ? (
                <p className="mt-6 flex items-baseline gap-3 flex-wrap">
                  <span dir="ltr" className="bf-num text-6xl sm:text-7xl font-black leading-none">
                    {Math.round(unifiedVitals.irrigationPrescription.volumeTotalFieldM3).toLocaleString('en-US')}
                  </span>
                  <span className="text-base font-black text-[#EFDFC8]/85">
                    {ar ? 'م³ مية للرية' : 'm³ of water this irrigation'}
                  </span>
                </p>
              ) : telemetryStatus !== 'loading' ? (
                <button
                  type="button"
                  onClick={retryTelemetry}
                  className="mt-6 min-h-11 px-6 rounded-[14px] bg-[#EFDFC8] text-[#253024] text-sm font-black hover:bg-[#F8F5EE] transition-colors"
                >
                  {ar ? 'حاول تاني' : 'Retry'}
                </button>
              ) : null}
            </section>

            {!checklist.complete && !checklistDismissed && missingSetup.length > 0 && (
              <p className="bf-card mt-5 px-5 py-4 text-[13px] font-bold text-[var(--bf-text-2)]" style={{ borderRadius: 20 }}>
                {ar ? 'ناقصك: ' : 'Still missing: '}
                {missingSetup.map((item, i) => (
                  <span key={item.id}>
                    {i > 0 && ' · '}
                    <Link href={item.href} className="font-black text-[#2F6E3E] underline underline-offset-4">
                      {setupLabel(item.id)}
                    </Link>
                  </span>
                ))}
                <button
                  type="button"
                  className="ms-3 font-black text-[var(--bf-text-3)] underline underline-offset-4 min-h-11"
                  onClick={() => setChecklistDismissed(true)}
                >
                  {ar ? 'إخفاء' : 'Hide'}
                </button>
              </p>
            )}

            <div className="mt-6">
              <LiveDataList lat={currentLat} lon={currentLon} lang={lang} />
            </div>

            <div className="mt-6 w-full min-w-0 rounded-[24px] overflow-hidden border border-[rgba(56,69,54,0.12)] shadow-[0_4px_20px_-2px_rgba(56,69,54,0.08)]">
              <SplitFieldMap
                lat={currentLat}
                lon={currentLon}
                fieldName={displayFieldName}
                lang={lang}
                onLocationChange={handleLocationChange}
                onCustomPolygonChange={handleCustomPolygonChange}
                isShockActive={liveTelemetry?.isFlashDroughtAlert ?? false}
                polygonBoundary={activePolygonBoundary}
                boundaryProvenance={selectedPresetId === 'custom' ? 'user_drawn' : 'illustrative_sample'}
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
            </div>

            <button
              type="button"
              onClick={() => openScience('diagnostic')}
              className="bf-btn bf-btn-secondary mt-6 text-[13px]"
            >
              {ar ? 'ليه القرار ده؟ التفاصيل العلمية' : 'Why this decision? Science details'}
            </button>
          </div>
        )}

        {activeTab === 'rotation' && (
          <div className="animate-fadeIn">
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
              <div role="status" aria-busy="true" className="bf-card p-6" style={{ borderRadius: 24 }}>
                <p className="text-sm font-black">{d.rotationLoading}</p>
                <div className="bf-skeleton h-10 w-full mt-3" />
                <div className="bf-skeleton h-10 w-4/5 mt-2" />
              </div>
            ) : (
              <div>
                {simulationStatus === 'local' && (
                  <p role="status" className="mb-4 text-[13px] font-bold text-[#B87314] leading-relaxed">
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

        <footer className="mt-10 pt-5 border-t border-[rgba(56,69,54,0.12)] flex items-start gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="w-5 h-5 shrink-0 mt-0.5" />
          <p className="text-[11px] text-[var(--bf-text-3)] leading-relaxed">{d.disclaimer}</p>
        </footer>
      </main>

      <MobileNav
        active={activeTab === 'rotation' ? 'rotation' : 'dashboard'}
        lang={lang}
        onSection={(s) => {
          setActiveTab(s === 'rotation' ? 'rotation' : 'radar');
          return true;
        }}
      />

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
