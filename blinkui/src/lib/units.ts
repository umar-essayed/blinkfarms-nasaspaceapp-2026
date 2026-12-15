// Area display unit preference (feddan / hectare / m²).
//
// Stored values everywhere stay in feddan (fields.area_feddan, polygon
// geometry); this module only converts for display. The preference lives
// in localStorage on this device — it is not synced to the account, and
// the UI says so. Conversion uses the same FEDDAN_M2 the geometry uses,
// so a converted number can never disagree with the stored one.

import { FEDDAN_M2, HECTARE_M2 } from './fieldPresets';

export type AreaUnit = 'feddan' | 'hectare' | 'sqm';

export const AREA_UNITS: AreaUnit[] = ['feddan', 'hectare', 'sqm'];
export const AREA_UNIT_KEY = 'blinkfarms_area_unit';

export function isAreaUnit(v: unknown): v is AreaUnit {
  return v === 'feddan' || v === 'hectare' || v === 'sqm';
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
  return unit;
}

/** Convert a feddan area into the display unit. Null stays null. */
export function convertAreaFeddan(
  areaFeddan: number | null | undefined,
  unit: AreaUnit
): number | null {
  if (areaFeddan === null || areaFeddan === undefined || !Number.isFinite(areaFeddan)) {
    return null;
  }
  if (unit === 'feddan') return areaFeddan;
  const sqm = areaFeddan * FEDDAN_M2;
  return unit === 'sqm' ? sqm : sqm / HECTARE_M2;
}

export function areaUnitLabel(unit: AreaUnit, ar: boolean): string {
  if (unit === 'feddan') return ar ? 'فدان' : 'feddan';
  if (unit === 'hectare') return ar ? 'هكتار' : 'hectare';
  return ar ? 'م²' : 'm²';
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
