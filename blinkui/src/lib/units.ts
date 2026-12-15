// Area display unit — the ONE source of truth for conversion + formatting.
//
// Stored values everywhere stay in feddan (fields.area_feddan, polygon
// geometry, engine contracts); this module only converts for display and
// converts user input back. Every surface (dashboard, chat, fields,
// profile, rotation, analytics, map) formats through here, so the same
// field can never show two different areas on two pages.
//
// The preference itself is an account setting (see lib/settings.ts):
// synced to the DB when signed in, device localStorage as the fallback
// and the signed-out store. Conversion uses the same FEDDAN_M2 the
// geometry uses, so a converted number can never disagree with the
// stored one. 1 feddan = 4200.83 m² = 0.420083 ha.

import { FEDDAN_M2, HECTARE_M2 } from './fieldPresets';

export type AreaUnit = 'feddan' | 'hectare' | 'sqm';

export const AREA_UNITS: AreaUnit[] = ['feddan', 'hectare', 'sqm'];
export const AREA_UNIT_KEY = 'blinkfarms_area_unit';
/** Fired on window whenever the device copy changes (sync or picker). */
export const AREA_UNIT_EVENT = 'blinkfarms:area-unit';

export function isAreaUnit(v: unknown): v is AreaUnit {
  return v === 'feddan' || v === 'hectare' || v === 'sqm';
}

/** Square metres in one display unit. */
export function unitSquareMeters(unit: AreaUnit): number {
  if (unit === 'feddan') return FEDDAN_M2;
  if (unit === 'hectare') return HECTARE_M2;
  return 1;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

/** Corrupt/unknown stored value resolves to feddan, never a guess. */
export function readAreaUnit(storage: StorageLike | null = browserStorage()): AreaUnit {
  try {
    const raw = storage?.getItem(AREA_UNIT_KEY);
    return isAreaUnit(raw) ? raw : 'feddan';
  } catch {
    return 'feddan';
  }
}

export function writeAreaUnit(
  unit: AreaUnit,
  storage: StorageLike | null = browserStorage()
): AreaUnit {
  try {
    storage?.setItem(AREA_UNIT_KEY, unit);
  } catch {
    /* applies for this visit; persistence is best-effort */
  }
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(AREA_UNIT_EVENT, { detail: unit }));
    }
  } catch {
    /* non-browser caller */
  }
  return unit;
}

const finiteOrNull = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/** Convert a feddan area into the display unit. Null stays null. */
export function convertAreaFeddan(
  areaFeddan: number | null | undefined,
  unit: AreaUnit
): number | null {
  const v = finiteOrNull(areaFeddan);
  if (v === null) return null;
  return (v * FEDDAN_M2) / unitSquareMeters(unit);
}

/** Convert a user-entered area in the display unit back to feddan. */
export function convertAreaToFeddan(
  value: number | null | undefined,
  unit: AreaUnit
): number | null {
  const v = finiteOrNull(value);
  if (v === null) return null;
  return (v * unitSquareMeters(unit)) / FEDDAN_M2;
}

/**
 * Convert a per-area quantity (m³/feddan, EGP/feddan, bags/feddan,
 * kg N/ha …) between area bases. Per-hectare is 10000/4200.83 ≈ 2.3805×
 * per-feddan; per-m² is per-feddan / 4200.83.
 */
export function convertPerArea(
  value: number | null | undefined,
  from: AreaUnit,
  to: AreaUnit
): number | null {
  const v = finiteOrNull(value);
  if (v === null) return null;
  if (from === to) return v;
  return (v * unitSquareMeters(to)) / unitSquareMeters(from);
}

/** Shorthand: a per-feddan quantity shown per display unit. */
export function convertPerFeddan(
  value: number | null | undefined,
  unit: AreaUnit
): number | null {
  return convertPerArea(value, 'feddan', unit);
}

export function areaUnitLabel(unit: AreaUnit, ar: boolean): string {
  if (unit === 'feddan') return ar ? 'فدان' : 'feddan';
  if (unit === 'hectare') return ar ? 'هكتار' : 'hectare';
  return ar ? 'م²' : 'm²';
}

/** "م³/هكتار" / "m³/hectare" — numerator over the display unit. */
export function perAreaLabel(numeratorAr: string, numeratorEn: string, unit: AreaUnit, ar: boolean): string {
  return `${ar ? numeratorAr : numeratorEn}/${areaUnitLabel(unit, ar)}`;
}

/**
 * Western digits always. Precision follows magnitude: m² areas are large
 * (no decimals, thousands separators), feddan/hectare keep 2 decimals so
 * small fields do not collapse to 0.
 */
export function formatAreaValue(areaFeddan: number | null | undefined, unit: AreaUnit): string | null {
  const value = convertAreaFeddan(areaFeddan, unit);
  if (value === null) return null;
  if (unit === 'sqm') {
    return Math.round(value).toLocaleString('en-US');
  }
  return value.toFixed(2);
}

export function formatArea(
  areaFeddan: number | null | undefined,
  unit: AreaUnit,
  ar: boolean
): string | null {
  const value = formatAreaValue(areaFeddan, unit);
  return value === null ? null : `${value} ${areaUnitLabel(unit, ar)}`;
}

/**
 * Magnitude-aware quantity formatting for per-area values, whose scale
 * swings wildly by unit (500 m³/feddan = 1,190 m³/hectare = 0.119
 * m³/m²; 3 bags/feddan = 0.0007 bags/m²). Never collapses a real
 * value to 0 and never invents precision the source did not have
 * beyond 3 significant decimals.
 */
export function formatQuantity(value: number | null | undefined): string | null {
  const v = finiteOrNull(value);
  if (v === null) return null;
  const abs = Math.abs(v);
  if (abs === 0) return '0';
  if (abs >= 100) return Math.round(v).toLocaleString('en-US');
  if (abs >= 10) return trimZeros(v.toFixed(1));
  if (abs >= 1) return trimZeros(v.toFixed(2));
  if (abs >= 0.01) return trimZeros(v.toFixed(3));
  // Tiny per-m² rates: 3 significant figures, plain decimal notation.
  const decimals = Math.min(10, Math.ceil(-Math.log10(abs)) + 2);
  return trimZeros(v.toFixed(decimals));
}

function trimZeros(s: string): string {
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}

/** Formatted per-area value only: formatPerAreaValue(500, 'hectare') = "1,190". */
export function formatPerAreaValue(
  valuePerFeddan: number | null | undefined,
  unit: AreaUnit
): string | null {
  return formatQuantity(convertPerFeddan(valuePerFeddan, unit));
}

/** "1,190 م³/هكتار" from a per-feddan source value. Null stays null. */
export function formatPerArea(
  valuePerFeddan: number | null | undefined,
  unit: AreaUnit,
  ar: boolean,
  numeratorAr: string,
  numeratorEn: string
): string | null {
  const value = formatPerAreaValue(valuePerFeddan, unit);
  return value === null ? null : `${value} ${perAreaLabel(numeratorAr, numeratorEn, unit, ar)}`;
}

/**
 * Input-field seed for an area the user will edit in the display unit.
 * Enough precision that an untouched value round-trips to the same
 * feddan (hectare 4dp, m² integer, feddan 2dp as before).
 */
export function areaInputValue(areaFeddan: number | null | undefined, unit: AreaUnit): string {
  const v = convertAreaFeddan(areaFeddan, unit);
  if (v === null || v <= 0) return '';
  if (unit === 'sqm') return String(Math.round(v));
  if (unit === 'hectare') return String(Number(v.toFixed(4)));
  return String(Number(v.toFixed(2)));
}
