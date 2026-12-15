// ==============================================================================
// BlinkFarms — client-side vitals derivation (no synthetic telemetry).
//
// Rules enforced here:
// - There is NO local fallback telemetry. If the engine did not return
//   values, callers get `null`/an explicit unavailable error, never a
//   plausible-looking constant (the old ESI 0.84 / NDVI 0.81 / 88mm /
//   fixed-date generator is deleted).
// - Derived numbers are only unit conversions or arithmetic on values
//   that were actually returned, and unknowns stay `null`.
// - No lead-time, spray-clock, or savings claims are produced here.
// ==============================================================================

import {
  FlashDroughtTelemetry,
  UnifiedFarmVitals,
  Language,
  FieldPreset,
} from './types';
import { DailyWeatherObservation } from './provenanceTypes';
import { DEMO_FIELDS, deriveFieldMemoryFromCoords } from './fieldPresets';
import { fetchTelemetryFromPython } from './pythonBridgeClient';

export { DEMO_FIELDS, deriveFieldMemoryFromCoords };
export type { FieldPreset };

export class TelemetryUnavailableError extends Error {
  readonly code = 'TELEMETRY_UNAVAILABLE';
  constructor(message = 'Field telemetry is unavailable: no engine response.') {
    super(message);
    this.name = 'TelemetryUnavailableError';
  }
}

/**
 * @deprecated Kept only so legacy callers fail loudly instead of receiving
 * invented numbers. There is no synchronous local telemetry source.
 * Use fetchTelemetryFromPython and handle its failure as "unavailable".
 */
export function generateFieldTelemetry(
  _lat: number,
  _lon: number,
  _fieldId: string,
  _nameAr: string,
  _nameEn: string,
  _simulateShock: boolean = false
): FlashDroughtTelemetry {
  throw new TelemetryUnavailableError(
    'Local synthetic telemetry was removed. Fetch from the engine or show unavailable.'
  );
}

/** Authoritative telemetry loader: engine response or a thrown error. */
export async function getLiveFieldTelemetry(
  lat: number,
  lon: number,
  simulateShock: boolean = false,
  fieldNameAr?: string,
  fieldNameEn?: string
): Promise<FlashDroughtTelemetry> {
  const res = await fetchTelemetryFromPython({
    lat,
    lon,
    simulateShock,
    fieldNameAr,
    fieldNameEn,
  });
  if (!res.success || !res.telemetry) {
    throw new TelemetryUnavailableError(
      res.error || 'Engine returned no telemetry for this field.'
    );
  }
  return res.telemetry;
}

const FEDDAN_M2 = 4200.83; // 1 feddan = 4200.83 m² (unit definition)

/**
 * Build display vitals strictly from returned telemetry + an optional
 * weather observation record. Returns null when telemetry is absent.
 * Weather-derived fields are null unless the weather record is a real
 * observation (LIVE/HISTORICAL); an ESTIMATED record is not used to
 * declare spray safety.
 */
export function buildUnifiedFarmVitals(
  telemetry: FlashDroughtTelemetry | null,
  weatherObs: DailyWeatherObservation | null,
  areaFeddan: number,
  lang: Language = 'ar'
): UnifiedFarmVitals | null {
  if (!telemetry) return null;
  void lang;

  const weatherIsObserved =
    weatherObs !== null &&
    (weatherObs.t_air_mean_c.data_state === 'LIVE' ||
      weatherObs.t_air_mean_c.data_state === 'HISTORICAL');

  const ambientAirC = weatherIsObserved
    ? weatherObs.t_air_mean_c.value
    : telemetry.airTempC;
  const ambientMaxC = weatherIsObserved ? weatherObs.t_air_max_c.value : null;
  const ambientMinC = weatherIsObserved ? weatherObs.t_air_min_c.value : null;
  const canopyTempC = telemetry.canopyTempC;
  const deltaTC = telemetry.canopyTempAnomalyC;

  const thermodynamicState: UnifiedFarmVitals['temperature']['thermodynamicState'] =
    telemetry.isFlashDroughtAlert || deltaTC > 2.0
      ? 'fever_shutdown'
      : deltaTC > 0.5
        ? 'mild_warming'
        : 'cooling_efficiently';

  const tempSummaryAr =
    thermodynamicState === 'fever_shutdown'
      ? `المحرك رافع تنبيه إجهاد، وفارق حرارة المجموع الخضري المحسوب +${deltaTC.toFixed(1)}°م.`
      : thermodynamicState === 'mild_warming'
        ? `فارق حرارة محسوب +${deltaTC.toFixed(1)}°م فوق المرجع — يستحق المتابعة.`
        : `فارق حرارة محسوب ${deltaTC.toFixed(1)}°م، والمحرك مش رافع تنبيه.`;
  const tempSummaryEn =
    thermodynamicState === 'fever_shutdown'
      ? `Engine stress alert is active; modelled canopy difference is +${deltaTC.toFixed(1)}°C.`
      : thermodynamicState === 'mild_warming'
        ? `Modelled canopy difference is +${deltaTC.toFixed(1)}°C above reference — worth watching.`
        : `Modelled canopy difference is ${deltaTC.toFixed(1)}°C and no engine alert is active.`;

  const subsoilStatus: UnifiedFarmVitals['hydrology']['subsoilStatus'] =
    telemetry.isFlashDroughtAlert || telemetry.currentESI < 0.45
      ? 'deficit_deep_irrigation_needed'
      : telemetry.currentESI > 0.75
        ? 'abundant'
        : 'adequate';

  const hydroSummaryAr =
    subsoilStatus === 'deficit_deep_irrigation_needed'
      ? 'مؤشر الإجهاد المحسوب منخفض؛ راجع رطوبة التربة فعليًا قبل قرار ري كبير.'
      : subsoilStatus === 'abundant'
        ? 'مؤشر الإجهاد المحسوب مرتفع نسبيًا (تقدير نموذج، مش قياس تربة).'
        : 'مؤشر الإجهاد المحسوب في نطاق متوسط (تقدير نموذج، مش قياس تربة).';
  const hydroSummaryEn =
    subsoilStatus === 'deficit_deep_irrigation_needed'
      ? 'Modelled stress index is low; verify soil moisture in the field before a large irrigation.'
      : subsoilStatus === 'abundant'
        ? 'Modelled stress index is relatively high (model estimate, not a soil measurement).'
        : 'Modelled stress index is mid-range (model estimate, not a soil measurement).';

  const depthMm = telemetry.prescribedIrrigationMm;
  const volumePerFeddanM3 = Math.round((depthMm / 1000) * FEDDAN_M2);
  const volumeTotalFieldM3 =
    areaFeddan > 0 ? Math.round(volumePerFeddanM3 * areaFeddan) : 0;

  const urgencyLevel: UnifiedFarmVitals['irrigationPrescription']['urgencyLevel'] =
    telemetry.isFlashDroughtAlert
      ? 'emergency_quenching'
      : depthMm > 25
        ? 'early_deficit_replenish'
        : 'routine_maintenance';

  // Spray safety only from an observed weather record.
  const windSpeedKmH = weatherIsObserved
    ? Math.round(weatherObs.wind_speed_ms.value * 3.6)
    : null;
  const relativeHumidityPct = weatherIsObserved
    ? Math.round(weatherObs.rh_pct.value)
    : null;
  const rainMm = weatherIsObserved ? weatherObs.precipitation_mm.value : null;
  const isSafeToSpray =
    windSpeedKmH === null || rainMm === null
      ? null
      : windSpeedKmH <= 15 && rainMm < 0.2 && ambientAirC <= 34;

  const fungalSporeRisk: UnifiedFarmVitals['sprayWindow']['fungalSporeRisk'] =
    relativeHumidityPct === null
      ? 'unknown'
      : relativeHumidityPct > 75
        ? 'high'
        : relativeHumidityPct > 55
          ? 'moderate'
          : 'low';

  const threatLevel: 1 | 2 | 3 = telemetry.isFlashDroughtAlert
    ? 3
    : telemetry.currentESI < 0.6
      ? 2
      : 1;

  return {
    fieldId: telemetry.fieldId,
    fieldNameAr: telemetry.fieldNameAr,
    fieldNameEn: telemetry.fieldNameEn,
    coordinates: telemetry.coordinates,
    areaFeddan,
    lastUpdatedIso:
      telemetry.provenance?.nasa_observation_date || telemetry.currentDate,
    provenance: telemetry.provenance,
    dataStatus: telemetry.dataStatus,
    temperature: {
      ambientAirC,
      ambientMaxC,
      ambientMinC,
      canopyTempC,
      deltaTC,
      thermodynamicState,
      summaryAr: tempSummaryAr,
      summaryEn: tempSummaryEn,
    },
    hydrology: {
      evaporativeStressIndex: telemetry.currentESI,
      deltaESI7d: telemetry.deltaESI7d,
      rootZoneMoistureMm: telemetry.rootZoneMoistureMm,
      // Percent needs a field-capacity denominator the contract does not
      // carry; the engine may supply it in its own unifiedVitals.
      rootZoneMoisturePercent: null,
      subsoilStatus,
      summaryAr: hydroSummaryAr,
      summaryEn: hydroSummaryEn,
    },
    irrigationPrescription: {
      depthMm,
      volumePerFeddanM3,
      volumeTotalFieldM3,
      urgencyLevel,
      optimalWindowAr: 'غير محسوب — يحتاج تنبؤًا ساعيًا غير متاح حاليًا',
      optimalWindowEn: 'Not computed — needs an hourly forecast',
      summaryAr: `عمق الري المرجع من المحرك: ${depthMm.toFixed(1)} مم (${volumePerFeddanM3.toLocaleString('ar-EG-u-nu-latn')} م³/فدان بالتحويل).`,
      summaryEn: `Engine irrigation depth: ${depthMm.toFixed(1)} mm (${volumePerFeddanM3.toLocaleString('en-US')} m³/feddan by conversion).`,
    },
    sprayWindow: {
      isSafeToSpray,
      windSpeedKmH,
      relativeHumidityPct,
      rainMm,
      fungalSporeRisk,
      verdictAr:
        isSafeToSpray === null
          ? 'غير محسوبة — لا يوجد سجل طقس مرصود كافٍ.'
          : isSafeToSpray
            ? 'الرياح والمطر والحرارة المرصودة ضمن حدود الرش المستخدمة هنا.'
            : 'الظروف المرصودة خارج حدود الرش المستخدمة هنا.',
      verdictEn:
        isSafeToSpray === null
          ? 'Not computed — no sufficient observed weather record.'
          : isSafeToSpray
            ? 'Observed wind, rain, and temperature are within the spray limits used here.'
            : 'Observed conditions are outside the spray limits used here.',
      recommendedTimeSlotAr: 'غير محسوب — يحتاج تنبؤًا ساعيًا',
      recommendedTimeSlotEn: 'Not computed — needs an hourly forecast',
    },
    flashDroughtThreat: {
      level: threatLevel,
      isAlert: threatLevel === 3,
      daysToIrreversibleBrowning: null,
      currentNDVI: telemetry.currentNDVI,
      warningNarrativeAr:
        threatLevel === 3
          ? 'المحرك رافع تنبيه إجهاد بناءً على مؤشراته المحسوبة. لا يوجد زمن سبق (lead time) مثبت ميدانيًا لهذا التنبيه.'
          : threatLevel === 2
            ? 'مؤشر الإجهاد المحسوب منخفض نسبيًا؛ المتابعة والتحقق الميداني أهم من أي رقم سبق غير مثبت.'
            : 'المحرك مش رافع تنبيه إجهاد حاليًا بناءً على مؤشراته المحسوبة.',
      warningNarrativeEn:
        threatLevel === 3
          ? 'The engine is raising a stress alert from its modelled indicators. No field-validated lead time exists for this alert.'
          : threatLevel === 2
            ? 'The modelled stress index is relatively low; field checking matters more than any unvalidated lead-time figure.'
            : 'The engine is not raising a stress alert from its modelled indicators right now.',
    },
  };
}
