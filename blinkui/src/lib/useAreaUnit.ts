'use client';

// The display area unit for any component: device copy on mount, live
// updates when the picker or account sync changes it. Every area /
// per-area number renders through lib/units with this value.

import { useEffect, useState } from 'react';
import { AREA_UNIT_EVENT, isAreaUnit, readAreaUnit, type AreaUnit } from './units';
import { SETTINGS_EVENT } from './settingsClient';

export function useAreaUnit(): AreaUnit {
  const [unit, setUnit] = useState<AreaUnit>('feddan');
  useEffect(() => {
    setUnit(readAreaUnit());
    const onUnit = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      setUnit(isAreaUnit(detail) ? detail : readAreaUnit());
    };
    const onSettings = () => setUnit(readAreaUnit());
    window.addEventListener(AREA_UNIT_EVENT, onUnit);
    window.addEventListener(SETTINGS_EVENT, onSettings);
    return () => {
      window.removeEventListener(AREA_UNIT_EVENT, onUnit);
      window.removeEventListener(SETTINGS_EVENT, onSettings);
    };
  }, []);
  return unit;
}
