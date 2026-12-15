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
import { PageLoading } from '@/components/AppNav';
import { supabase } from '@/lib/supabaseClient';
import FarmSetupGateway from '@/components/FarmSetupGateway';
import AgronomicWizard, { WizardAnswers } from '@/components/AgronomicWizard';
import ProfileModal from '@/components/ProfileModal';
import { UserProfile } from '@/components/AuthGateway';
import CropRotationPlanner from '@/components/CropRotationPlanner';
import LiveDataList from '@/components/LiveDataList';
import FarmerMorningVitals from '@/components/FarmerMorningVitals';
import NasaScienceLabModal from '@/components/NasaScienceLabModal';
import { LightningIcon, RefreshIcon } from '@/components/Icons';

const SplitFieldMap = dynamic(() => import('@/components/SplitFieldMap'), {
  ssr: false,
  loading: () => (
    <div className="w-full aspect-[16/9] min-h-[220px] max-h-[520px] rounded-3xl bg-neutral-900 animate-pulse flex flex-col items-center justify-center text-xs font-semibold text-neutral-400 gap-2" role="status" aria-busy="true">
      <span className="text-3xl animate-spin" aria-hidden="true">🛰️</span>
      <span>تحميل خريطة الأقمار الصناعية...</span>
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
      className={`px-3 py-1.5 rounded-xl transition-all flex items-center gap-1.5 ${
        activeTab === tab
          ? 'bg-[#384536] text-[#FAF7F2] shadow-sm font-extrabold'
          : 'text-[#576855] hover:text-[#243023]'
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

      {/* Profile Modal */}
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

      {/* Ultra-Fluid Organic Top Bar: Logo + Field Picker + Nav + Profile (original) */}
      <header className="sticky top-0 z-40 bg-[#F8F5EE]/85 backdrop-blur-2xl border-b border-[#384536]/10 w-full transition-all">
        <div className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 h-14 sm:h-16 flex items-center justify-between gap-3">
          {/* Brand + Field Picker */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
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
                className="w-8 h-8 sm:w-9 sm:h-9 object-contain drop-shadow-sm group-hover:scale-105 active:scale-95 transition-transform"
              />
              <span className="text-sm sm:text-base font-extrabold tracking-tight text-[#243023] leading-none hidden sm:block">
                BlinkFarms
              </span>
            </button>

            {/* Field Dropdown / Switcher */}
            <div className="flex items-center bg-[#EDE6D9] p-1 rounded-2xl min-w-0 max-w-[170px] sm:max-w-[260px] lg:max-w-[340px] border border-[#384536]/10 shadow-sm">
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
                className="bg-transparent text-xs font-bold text-[#243023] px-2 py-1 focus:outline-none cursor-pointer truncate min-w-0 flex-1"
              >
                {selectedPresetId === 'custom' && (
                  <option value="custom" className="bg-[#FAF7F2] font-bold text-[#2F6E3E]">
                    📍 {displayFieldName}
                  </option>
                )}
                {DEMO_FIELDS.map((f) => (
                  <option key={f.id} value={f.id} className="bg-[#FAF7F2] text-[#243023]">
                    {(lang === 'ar' ? f.nameAr : f.nameEn) +
                      (lang === 'ar' ? ' · عينة' : ' · sample')}
                  </option>
                ))}
                <option value="open_setup" className="bg-[#FAF7F2] font-bold text-[#384536]">
                  {lang === 'ar' ? '➕ تحديد حقل آخر...' : '➕ Change Field...'}
                </option>
              </select>
              <button
                type="button"
                onClick={handleLocateMe}
                className="p-1 rounded-xl bg-white hover:bg-[#F2ECE1] text-[#384536] shadow-sm text-xs shrink-0 transition-colors"
                title={d.gpsLocate}
                aria-label={d.gpsLocate}
              >
                📍
              </button>
            </div>
          </div>

          {/* Desktop/Tablet 3 Navigation Tabs (original) */}
          <nav
            aria-label={d.mainNav}
            className="hidden md:flex items-center bg-[#EDE6D9] p-1 rounded-2xl text-xs font-bold shrink-0 border border-[#384536]/10 shadow-sm"
          >
            {navButton('radar', d.tabRadar, <LightningIcon className="w-4 h-4" />)}
            {navButton('rotation', d.tabRotation, <RefreshIcon className="w-4 h-4" />)}
            <Link
              href="/chat"
              className="px-3 py-1.5 rounded-xl transition-all flex items-center gap-1.5 text-[#576855] hover:text-[#384536] active:scale-95 font-bold"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/blink-ai-logo.png" alt="" className="w-4 h-4 rounded-full object-cover border border-[#384536]/30 shadow-sm" />
              <span>BlinkAI</span>
            </Link>
          </nav>

          {/* Right Controls: Profile Button + Language Switcher */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsProfileModalOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-2xl bg-[#EDE6D9] hover:bg-[#E4DBCB] text-[#243023] border border-[#384536]/10 text-xs font-bold transition-all active:scale-95 shadow-sm"
              title={d.profile}
            >
              <span className="text-sm" aria-hidden="true">👤</span>
              <span className="hidden sm:inline max-w-[120px] truncate">
                {currentUser?.name
                  ? currentUser.name.split(' ')[0]
                  : lang === 'ar'
                    ? 'حسابي'
                    : 'Profile'}
              </span>
            </button>

            <button
              type="button"
              onClick={toggleLang}
              className="px-3 py-1.5 rounded-2xl bg-[#384536] text-[#FAF7F2] hover:bg-[#253024] text-xs font-bold shadow-sm active:scale-95 transition-all"
            >
              {d.languageToggle}
            </button>
          </div>
        </div>

        {gpsError && (
          <p
            role="alert"
            className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pb-2 text-xs font-bold text-[#A8382B]"
          >
            {gpsError}
          </p>
        )}
      </header>

      {/* Main Flow Content (Edge-to-Edge Fluid Background) */}
      <main
        id="main"
        className="max-w-7xl xl:max-w-[1400px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 lg:pt-8 pb-16 w-full min-w-0"
      >
        {activeTab === 'radar' && (
          <div className="space-y-5 animate-fadeIn">
            {/* Honest setup checklist: slim strip, original pill colours.
                Not in the original — kept because setup state is real. */}
            {!checklist.complete && !checklistDismissed && missingSetup.length > 0 && (
              <p className="flex items-center gap-2 flex-wrap rounded-2xl bg-[#EDE6D9]/60 border border-[#384536]/10 px-4 py-2.5 text-xs font-bold text-[#576855]">
                <span>{ar ? 'ناقصك: ' : 'Still missing: '}</span>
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
                  className="ms-auto font-black text-[#7E907C] underline underline-offset-4"
                  onClick={() => setChecklistDismissed(true)}
                >
                  {ar ? 'إخفاء' : 'Hide'}
                </button>
              </p>
            )}

            {/* ROW 1: SATELLITE MAP (7 COLS) + CORE DECISIONS & RING (5 COLS) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
              <div className="w-full min-w-0 lg:col-span-7 xl:col-span-7">
                <SplitFieldMap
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
              </div>

              <div className="w-full min-w-0 lg:col-span-5 xl:col-span-5">
                <FarmerMorningVitals
                  telemetry={liveTelemetry}
                  vitals={unifiedVitals}
                  status={telemetryStatus}
                  areaFeddan={currentAreaFeddan}
                  lang={lang}
                  mode="side_decisions"
                  headline={decisionTitle}
                  onOpenScienceModal={openScience}
                  onRetry={retryTelemetry}
                />
              </div>
            </div>

            {/* ROW 2: DEEP SCIENCE GAUGES UNDER MAP (FULL WIDTH) */}
            <FarmerMorningVitals
              telemetry={liveTelemetry}
              vitals={unifiedVitals}
              status={telemetryStatus}
              areaFeddan={currentAreaFeddan}
              lang={lang}
              mode="bottom_gauges"
              onOpenScienceModal={openScience}
              onRetry={retryTelemetry}
            />

            {/* ROW 3: live numbers per source (honest addition, original banner shape) */}
            <LiveDataList lat={currentLat} lon={currentLon} lang={lang} />
          </div>
        )}

        {activeTab === 'rotation' && (
          <div className="space-y-6 animate-fadeIn">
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
              <div
                role="status"
                aria-busy="true"
                className="rounded-3xl bg-white border border-[#384536]/10 p-4 sm:p-5 shadow-[0_4px_24px_rgba(56,69,54,0.04)] space-y-2.5"
              >
                <p className="text-sm font-black text-[#243023]">{d.rotationLoading}</p>
                <div className="rounded-2xl bg-[#FAF7F2] border border-[#384536]/8 h-10 animate-pulse" />
                <div className="rounded-2xl bg-[#FAF7F2] border border-[#384536]/8 h-10 w-4/5 animate-pulse" />
              </div>
            ) : (
              <div className="space-y-4">
                {simulationStatus === 'local' && (
                  <p role="status" className="text-xs font-bold text-[#B87314] leading-relaxed">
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

        <footer className="mt-10 pt-5 border-t border-[#384536]/10 flex items-start gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="w-5 h-5 shrink-0 mt-0.5" />
          <p className="text-[11px] text-[#7E907C] leading-relaxed">{d.disclaimer}</p>
        </footer>
      </main>

      {/* Mobile Bottom Navigation Bar (original: Radar, Rotation, BlinkAI) */}
      <nav
        aria-label={d.mainNav}
        className="md:hidden fixed bottom-0 inset-x-0 z-[2000] bg-[#FAF7F2]/95 backdrop-blur-2xl border-t border-[#384536]/10 px-6 py-2 pb-5 flex items-center justify-around shadow-2xl max-w-full overflow-hidden"
      >
        <button
          type="button"
          onClick={() => setActiveTab('radar')}
          aria-current={activeTab === 'radar' ? 'page' : undefined}
          className={`flex flex-col items-center gap-1 text-[11px] font-bold py-1.5 px-4 rounded-2xl transition-all active:scale-95 ${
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
          className={`flex flex-col items-center gap-1 text-[11px] font-bold py-1.5 px-4 rounded-2xl transition-all active:scale-95 ${
            activeTab === 'rotation' ? 'text-[#384536] bg-[#384536]/10' : 'text-[#576855]'
          }`}
        >
          <RefreshIcon className="w-5 h-5" />
          <span>{d.tabRotation}</span>
        </button>

        <Link
          href="/chat"
          className="flex flex-col items-center gap-1 text-[11px] font-bold py-1.5 px-3 rounded-2xl transition-all active:scale-95 text-[#576855] hover:text-[#384536]"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/blink-ai-logo.png" alt="" className="w-5 h-5 rounded-full object-cover border border-[#384536]/30 shadow-sm" />
          <span>BlinkAI</span>
        </Link>
      </nav>

      {/* Full-Screen NASA Science Lab & Diagnostic Modal */}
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
