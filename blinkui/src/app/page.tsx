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
import FarmSetupGateway from '@/components/FarmSetupGateway';
import AgronomicWizard, { WizardAnswers } from '@/components/AgronomicWizard';
import ProfileModal from '@/components/ProfileModal';
import PwaInstallPrompt from '@/components/PwaInstallPrompt';
import { UserProfile } from '@/components/AuthGateway';
import { accountApi } from '@/lib/accountClient';
import FarmerMorningVitals from '@/components/FarmerMorningVitals';
import NasaWeatherCard from '@/components/NasaWeatherCard';
import DroughtThreatGauge from '@/components/DroughtThreatGauge';
import CropRotationPlanner from '@/components/CropRotationPlanner';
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
      className="bf-card w-full aspect-[16/10] min-h-[240px] max-h-[520px] flex flex-col items-center justify-center gap-2 p-4"
      role="status"
      aria-busy="true"
    >
      <div className="bf-skeleton h-8 w-40" />
      <span className="text-xs font-bold text-muted">جاري تحميل الخريطة…</span>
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
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [serverFieldId, setServerFieldId] = useState<string | null>(null);
  const [planSaveMsg, setPlanSaveMsg] = useState<string | null>(null);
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
  const [weatherObs, setWeatherObs] = useState<DailyWeatherObservation | null>(null);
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
    setWeatherObs(null);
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

    const seenStory = localStorage.getItem('blinkfarms_story_v3');
    accountApi.me().then(({ status, data }) => {
      if (status !== 200 || !data.user) {
        localStorage.removeItem('blinkfarms_auth_user');
        router.replace(seenStory ? '/login' : '/onboarding');
        return;
      }
      if (!data.user.onboardingCompleted) {
        router.replace('/onboarding');
        return;
      }
      setCurrentUser(data.user as UserProfile);
      localStorage.setItem('blinkfarms_auth_user', JSON.stringify(data.user));
      const field = data.fields?.[0];
      if (field) {
        // The owner's saved field (DB) wins over any local preset cache.
        setServerFieldId(field.id);
        setCurrentLat(field.latitude);
        setCurrentLon(field.longitude);
        setCurrentFieldName(field.name);
        if (field.areaFeddan) setCurrentAreaFeddan(field.areaFeddan);
        if (field.presetId) setSelectedPresetId(field.presetId);
        if (Array.isArray(field.polygon) && field.polygon.length >= 3) {
          setCustomPolygon(field.polygon as [number, number][]);
          setSelectedPresetId('custom');
        }
        if (field.wizard) {
          setWizardAnswers(field.wizard as WizardAnswers);
          setIsWizardCompleted(true);
        }
        if (field.priorities) setPriorities(field.priorities as UserPriorities);
        setAppStep('dashboard');
      } else {
        setAppStep('farm_setup');
      }
    }).catch(() => router.replace('/login'));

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
      setAppStep('farm_setup');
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
      // Step is decided by the server-field check above, not local cache.
    }
  }, [router]);

  // Engine telemetry for the current field only.
  useEffect(() => {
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

  // Save the active field to the owner's account (create once, then patch).
  const persistField = useCallback((patch: Record<string, unknown>) => {
    const run = serverFieldId
      ? accountApi.updateField(serverFieldId, patch)
      : accountApi.createField(patch);
    run.then(({ data }) => {
      if (data.field) setServerFieldId(data.field.id);
    }).catch(() => undefined);
  }, [serverFieldId]);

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
    persistField({
      name: lang === 'ar' ? preset.nameAr : preset.nameEn,
      latitude: preset.coordinates[0], longitude: preset.coordinates[1],
      areaFeddan: Math.round(preset.areaHa * 2.38), presetId: preset.id, polygon: null,
    });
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
    persistField({ name, latitude: lat, longitude: lon,
      areaFeddan: areaFeddan > 0 ? areaFeddan : null, presetId: null, polygon: null });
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
    persistField({ name: customName, latitude: Number(avgLat.toFixed(4)),
      longitude: Number(avgLon.toFixed(4)),
      areaFeddan: areaFeddan > 0 ? areaFeddan : null, presetId: null, polygon: coords });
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
    persistField({ name: currentFieldName, latitude: currentLat, longitude: currentLon,
      areaFeddan: answers.areaFeddan > 0 ? answers.areaFeddan : null,
      wizard: answers, priorities: updatedPriorities });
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
      className={`px-3 py-1.5 rounded-[10px] flex items-center gap-1.5 text-xs font-black border ${
        activeTab === tab
          ? 'bg-ink text-paper border-ink'
          : 'text-muted border-transparent hover:text-ink'
      }`}
    >
      {icon}
      <span>{label}</span>
    </button>
  );

  return (
    <div dir={dirFor(lang)} className="bf-ledger-bg min-h-screen w-full max-w-full overflow-x-hidden pb-24 md:pb-10">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:start-2 focus:z-[6000] focus:bg-ink focus:text-paper focus:px-3 focus:py-2 focus:rounded-lg text-sm font-bold"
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
          accountApi.logout().catch(() => undefined);
          localStorage.removeItem('blinkfarms_auth_user');
          setCurrentUser(null);
          setIsProfileModalOpen(false);
          router.push('/login');
        }}
        onOpenFarmSetup={() => setAppStep('farm_setup')}
      />

      <header className="sticky top-0 z-40 bg-paper/95 border-b-2 border-ink/15 w-full">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
          <button
            type="button"
            onClick={() => setActiveTab('radar')}
            className="flex items-center gap-2 shrink-0"
            aria-label="BlinkFarms"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.svg" alt="" className="w-9 h-9 rounded-[10px]" />
            <span className="text-start leading-none">
              <span className="block text-base font-black tracking-tight text-ink">
                BlinkFarms
              </span>
              <span className="hidden lg:block text-[10px] font-bold text-muted mt-0.5">
                {d.tagline}
              </span>
            </span>
          </button>

          <div className="order-3 lg:order-2 w-full lg:w-auto lg:flex-1 lg:max-w-md flex items-center gap-1.5 bg-paper-2 border-[1.5px] border-ink/20 rounded-[12px] p-1">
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
              className="bg-transparent text-[13px] font-black text-ink px-2 py-1.5 cursor-pointer truncate min-w-0 flex-1"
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
              className="shrink-0 w-8 h-8 rounded-[9px] bg-paper-card border border-ink/20 text-canal flex items-center justify-center"
            >
              <MapPinIcon className="w-4 h-4" />
            </button>
          </div>

          <nav
            aria-label={d.mainNav}
            className="order-2 lg:order-3 hidden md:flex items-center gap-1 bg-paper-2 border-[1.5px] border-ink/15 rounded-[12px] p-1 shrink-0 ms-auto lg:ms-0"
          >
            {navButton('radar', d.tabRadar, <LightningIcon className="w-4 h-4" />)}
            {navButton('rotation', d.tabRotation, <RefreshIcon className="w-4 h-4" />)}
            <Link
              href="/chat"
              className="px-3 py-1.5 rounded-[10px] flex items-center gap-1.5 text-xs font-black text-muted hover:text-ink"
            >
              <MessageCircleIcon className="w-4 h-4" />
              <span>{d.tabChat}</span>
            </Link>
          </nav>

          <div className="order-2 lg:order-4 flex items-center gap-2 shrink-0 ms-auto md:ms-0">
            <button
              type="button"
              onClick={() => setIsProfileModalOpen(true)}
              aria-label={d.profile}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-paper-2 border-[1.5px] border-ink/15 text-xs font-black text-ink"
            >
              <UserIcon className="w-4 h-4" size={16} />
              <span className="hidden sm:inline max-w-[90px] truncate">
                {currentUser?.name ? currentUser.name.split(' ')[0] : d.profile}
              </span>
            </button>
            <button
              type="button"
              onClick={toggleLang}
              className="px-3 py-1.5 rounded-[10px] bg-ink text-paper text-xs font-black shadow-stamp-sm"
            >
              {d.languageToggle}
            </button>
          </div>
        </div>
        {gpsError && (
          <p role="alert" className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 pb-2 text-xs font-bold text-clay">
            {gpsError}
          </p>
        )}
      </header>

      <main id="main" className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 pt-4 sm:pt-6 w-full min-w-0">
        <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
          <p className="text-[13px] font-bold text-muted">
            {d.fieldLabel}:{' '}
            <span className="text-ink font-black">{displayFieldName}</span>
            {selectedPresetId !== 'custom' && (
              <span className="ms-2 px-2 py-0.5 rounded-full bg-wheat-soft border border-wheat-fill/60 text-wheat text-[11px] font-black">
                {lang === 'ar' ? 'حقل عينة' : 'Sample field'}
              </span>
            )}
          </p>
          <PwaInstallPrompt lang={lang} />
        </div>

        {activeTab === 'radar' && (
          <div className="space-y-4 animate-fadeIn">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
              <div className="w-full min-w-0 lg:col-span-7">
                <SplitFieldMap
                  lat={currentLat}
                  lon={currentLon}
                  fieldName={displayFieldName}
                  lang={lang}
                  onLocationChange={handleLocationChange}
                  onCustomPolygonChange={handleCustomPolygonChange}
                  isShockActive={liveTelemetry?.isFlashDroughtAlert ?? false}
                  polygonBoundary={activePolygonBoundary}
                  subParcels={
                    selectedPresetId === 'custom'
                      ? undefined
                      : activePreset?.internalSubParcels
                  }
                />
              </div>
              <div className="w-full min-w-0 lg:col-span-5">
                <FarmerMorningVitals
                  telemetry={liveTelemetry}
                  vitals={unifiedVitals}
                  status={telemetryStatus}
                  areaFeddan={currentAreaFeddan}
                  lang={lang}
                  mode="side_decisions"
                  onOpenScienceModal={openScience}
                  onRetry={retryTelemetry}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              <div className="w-full min-w-0 lg:col-span-7">
                <NasaWeatherCard
                  lat={currentLat}
                  lon={currentLon}
                  lang={lang}
                  onObsLoaded={setWeatherObs}
                />
              </div>
              <div className="w-full min-w-0 lg:col-span-5">
                <DroughtThreatGauge
                  telemetry={liveTelemetry}
                  vitals={unifiedVitals}
                  status={telemetryStatus}
                  lang={lang}
                />
              </div>
            </div>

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
          </div>
        )}

        {activeTab === 'rotation' && (
          <div className="space-y-4 animate-fadeIn">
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
              <div className="bf-card p-5" role="status" aria-busy="true">
                <p className="text-sm font-black text-ink">{d.rotationLoading}</p>
                <div className="bf-skeleton h-10 w-full mt-3" />
                <div className="bf-skeleton h-10 w-4/5 mt-2" />
              </div>
            ) : (
              <div className="space-y-3">
                {simulationStatus === 'local' && (
                  <p
                    role="status"
                    className="bf-card border-wheat-fill px-4 py-3 text-[13px] font-bold text-wheat leading-relaxed"
                  >
                    {d.rotationLocalSim}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="min-h-11 rounded-2xl bg-ink px-4 text-sm font-bold text-paper transition active:scale-95"
                    onClick={async () => {
                      const strategy = strategies.find((x) => x.id === selectedStrategyId) || strategies[0];
                      if (!strategy) return;
                      const { status, data } = await accountApi.createPlan({
                        fieldId: serverFieldId,
                        title: `${displayFieldName} — ${selectedStrategyId}`,
                        strategy: selectedStrategyId,
                        plan: strategy,
                      }).catch(() => ({ status: 0, data: { success: false } }));
                      setPlanSaveMsg(status === 201 && data.success
                        ? (lang === 'ar' ? 'تم حفظ خطة الدورة في حسابك.' : 'Rotation plan saved to your account.')
                        : (lang === 'ar' ? 'تعذر حفظ الخطة — سجّل الدخول وحاول مرة أخرى.' : 'Could not save the plan — sign in and retry.'));
                    }}
                  >
                    {lang === 'ar' ? 'حفظ خطة الدورة في حسابي' : 'Save rotation plan to my account'}
                  </button>
                  {planSaveMsg && <span role="status" className="text-xs font-bold text-muted">{planSaveMsg}</span>}
                </div>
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

        <footer className="mt-8 pt-4 border-t-2 border-ink/10 flex items-start gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" className="w-5 h-5 rounded shrink-0 mt-0.5" />
          <p className="text-[11px] text-muted leading-relaxed">{d.disclaimer}</p>
        </footer>
      </main>

      <nav
        aria-label={d.mainNav}
        className="md:hidden fixed bottom-0 inset-x-0 z-[2000] bg-paper-card/97 border-t-2 border-ink/15 px-4 pt-2 pb-[max(0.6rem,env(safe-area-inset-bottom))] flex items-center justify-around"
      >
        <button
          type="button"
          onClick={() => setActiveTab('radar')}
          aria-current={activeTab === 'radar' ? 'page' : undefined}
          className={`flex flex-col items-center gap-0.5 text-[11px] font-black py-1.5 px-4 rounded-[10px] ${
            activeTab === 'radar' ? 'text-paper bg-ink' : 'text-muted'
          }`}
        >
          <LightningIcon className="w-5 h-5" size={20} />
          <span>{d.tabRadar}</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('rotation')}
          aria-current={activeTab === 'rotation' ? 'page' : undefined}
          className={`flex flex-col items-center gap-0.5 text-[11px] font-black py-1.5 px-4 rounded-[10px] ${
            activeTab === 'rotation' ? 'text-paper bg-ink' : 'text-muted'
          }`}
        >
          <RefreshIcon className="w-5 h-5" size={20} />
          <span>{d.tabRotation}</span>
        </button>
        <Link
          href="/chat"
          className="flex flex-col items-center gap-0.5 text-[11px] font-black py-1.5 px-4 rounded-[10px] text-muted"
        >
          <MessageCircleIcon className="w-5 h-5" size={20} />
          <span>{d.tabChat}</span>
        </Link>
      </nav>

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
