'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { Language } from '@/lib/types';
import { conceptTooltip } from '@/lib/gis';
import {
  AlertTriangleIcon,
  DropletsIcon,
  LayersIcon,
  LeafIcon,
  RefreshIcon,
  SatelliteIcon,
  SunIcon,
  ThermometerIcon,
} from './Icons';

/**
 * Live numbers per source, collapsed by default: one summary row
 * (icon + «المصادر» + how many answered), fluid icon rows inside.
 * Wired to GET /api/live-data?lat&lon (proxy to the engine bundle).
 * Engine envelope per source: { source, status, data, provenance, error }
 * status: ok | degraded | no_data | unavailable | not_configured.
 * Source names are descriptive; raw engine ids never reach the UI.
 * A source with no value shows icon + «غير متاح» — never a fake number.
 */

type SourceStatus = 'ok' | 'degraded' | 'no_data' | 'unavailable' | 'not_configured';

interface SourceEnvelope {
  source: string;
  status: SourceStatus;
  data: Record<string, unknown> | null;
  provenance?: {
    source_name?: string;
    observation_time?: string | null;
    observation_age_days?: number | null;
    degraded_reasons?: string[];
  };
  error?: string | null;
}

type BundleState =
  | { kind: 'loading' }
  | { kind: 'ready'; sources: SourceEnvelope[] }
  | { kind: 'not_configured' }
  | { kind: 'unavailable' };

const ORDER = [
  'open_meteo',
  'nasa_power',
  'sentinel2',
  'landsat',
  'modis_ndvi',
  'soilgrids',
  'earthdata',
];

/** Descriptive names only — a word or two, no agency or mission names. */
const NAMES: Record<string, { ar: string; en: string }> = {
  open_meteo: { ar: 'الطقس', en: 'Weather' },
  nasa_power: { ar: 'طقس تاريخي', en: 'Historical weather' },
  sentinel2: { ar: 'خضرة المحصول', en: 'Crop greenness' },
  landsat: { ar: 'خضرة المحصول', en: 'Crop greenness' },
  modis_ndvi: { ar: 'خضرة المحصول', en: 'Crop greenness' },
  soilgrids: { ar: 'التربة', en: 'Soil' },
  earthdata: { ar: 'رطوبة تربة', en: 'Soil moisture' },
};

const ICONS: Record<string, React.ReactNode> = {
  open_meteo: <SunIcon className="h-5 w-5" />,
  nasa_power: <ThermometerIcon className="h-5 w-5" />,
  sentinel2: <LeafIcon className="h-5 w-5" />,
  landsat: <LeafIcon className="h-5 w-5" />,
  modis_ndvi: <LeafIcon className="h-5 w-5" />,
  soilgrids: <LayersIcon className="h-5 w-5" />,
  earthdata: <DropletsIcon className="h-5 w-5" />,
};

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

const fmt = (v: number, digits = 0) =>
  v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });

/** A number + unit, always isolated LTR so RTL text never reorders it. */
function N({ children }: { children: React.ReactNode }) {
  return (
    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
      {children}
    </span>
  );
}

/** One headline value per source, or null when the source has none. */
function headline(env: SourceEnvelope, ar: boolean): React.ReactNode | null {
  const data = env.data;
  if (!data) return null;
  switch (env.source) {
    case 'open_meteo': {
      const current = (data.current ?? {}) as Record<string, unknown>;
      const temp = num(current.temperature_2m);
      if (temp === null) return null;
      const soil = (data.soil_moisture_now_m3_m3 ?? {}) as Record<string, unknown>;
      const moisture = num(soil['soil_moisture_9_to_27cm']);
      return moisture === null ? (
        <N>{fmt(temp)}°C</N>
      ) : (
        <>
          <N>{fmt(temp)}°C</N>
          <span className="text-[11px] font-bold text-[#7E907C]">
            {' · '}
            {ar ? 'رطوبة' : 'moisture'} <N>{fmt(moisture * 100)}%</N>
          </span>
        </>
      );
    }
    case 'nasa_power': {
      const tMax = num(data.t_max);
      const tMin = num(data.t_min);
      if (tMax === null || tMin === null) return null;
      const precip = num(data.precip_mm);
      return precip === null ? (
        <N>
          {fmt(tMax)}°C / {fmt(tMin)}°C
        </N>
      ) : (
        <>
          <N>
            {fmt(tMax)}°C / {fmt(tMin)}°C
          </N>
          <span className="text-[11px] font-bold text-[#7E907C]">
            {' · '}
            {ar ? 'مطر' : 'rain'} <N>{fmt(precip, 1)}</N> {ar ? 'مم' : 'mm'}
          </span>
        </>
      );
    }
    case 'sentinel2':
    case 'landsat': {
      const ndvi = num(data.ndvi);
      return ndvi === null ? null : (
        <span dir="ltr" className="[unicode-bidi:isolate]" title={conceptTooltip('ndvi', ar)}>
          <span className="text-[11px] font-bold text-[#7E907C]">{ar ? 'خضرة NDVI ' : 'NDVI '}</span>
          <N>{fmt(ndvi, 2)}</N>
        </span>
      );
    }
    case 'modis_ndvi': {
      const latest = (data.latest ?? null) as Record<string, unknown> | null;
      const ndvi = latest ? num(latest.ndvi) : null;
      return ndvi === null ? null : (
        <span dir="ltr" className="[unicode-bidi:isolate]" title={conceptTooltip('ndvi', ar)}>
          <span className="text-[11px] font-bold text-[#7E907C]">{ar ? 'خضرة NDVI ' : 'NDVI '}</span>
          <N>{fmt(ndvi, 2)}</N>
        </span>
      );
    }
    case 'soilgrids': {
      const props = (data.properties ?? {}) as Record<string, Record<string, unknown>>;
      const clay = props.clay?.depths as Record<string, Record<string, unknown>> | undefined;
      const mean = clay ? num(clay['0-5cm']?.mean) : null;
      return mean === null ? null : (
        <>
          <span className="text-[11px] font-bold text-[#7E907C]">{ar ? 'طين' : 'clay'} </span>
          <N>{fmt(mean)}%</N>
        </>
      );
    }
    default:
      return null;
  }
}

/** Short data age: «النهاردة» / «منذ 3 أيام» (Western digits), or nothing known. */
function ageText(env: SourceEnvelope, ar: boolean): React.ReactNode {
  if (env.source === 'soilgrids') return ar ? 'خريطة ثابتة' : 'Static map';
  const age = env.provenance?.observation_age_days;
  if (age === null || age === undefined) return ar ? 'بدون تاريخ' : 'No date';
  if (age <= 0) return ar ? 'النهاردة' : 'Today';
  if (!ar) return age === 1 ? '1 day ago' : <><N>{age}</N> days ago</>;
  if (age === 1) return 'منذ يوم';
  if (age === 2) return 'منذ يومين';
  // Arabic counted-noun grammar: 3-10 أيام, 11+ يومًا.
  return (
    <>
      منذ <N>{age}</N> {age <= 10 ? 'أيام' : 'يومًا'}
    </>
  );
}

export default function LiveDataList({
  lat,
  lon,
  lang,
}: {
  lat: number;
  lon: number;
  lang: Language;
}) {
  const ar = lang === 'ar';
  const [state, setState] = useState<BundleState>({ kind: 'loading' });
  const [nonce, setNonce] = useState(0);

  const load = useCallback(
    async (signal: AbortSignal) => {
      setState({ kind: 'loading' });
      try {
        const res = await fetch(`/api/live-data?lat=${lat}&lon=${lon}`, { signal });
        const body = await res.json().catch(() => null);
        if (signal.aborted) return;
        if (body?.sources && typeof body.sources === 'object') {
          const sources = ORDER.map((id) => body.sources[id] as SourceEnvelope | undefined).filter(
            (s): s is SourceEnvelope => Boolean(s)
          );
          setState(sources.length ? { kind: 'ready', sources } : { kind: 'unavailable' });
          return;
        }
        setState(
          body?.status === 'not_configured' || res.status === 503
            ? { kind: 'not_configured' }
            : { kind: 'unavailable' }
        );
      } catch {
        if (!signal.aborted) setState({ kind: 'unavailable' });
      }
    },
    [lat, lon]
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, nonce]);

  const okCount =
    state.kind === 'ready'
      ? state.sources.filter((s) => headline(s, ar) !== null).length
      : null;

  const quietRow = (word: string, withRetry: boolean) => (
    <div className="flex items-center gap-2.5 py-2" role="status">
      <AlertTriangleIcon className="h-5 w-5 shrink-0 text-[#B87314]" />
      <span className="flex-1 text-sm font-bold text-[#576855]">{word}</span>
      {withRetry && (
        <button
          type="button"
          onClick={() => setNonce((n) => n + 1)}
          aria-label={ar ? 'حاول تاني' : 'Retry'}
          title={ar ? 'حاول تاني' : 'Retry'}
          className="flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[#384536] text-[#FAF7F2] shadow-sm transition active:scale-95"
        >
          <RefreshIcon className="h-5 w-5" />
        </button>
      )}
    </div>
  );

  return (
    <section aria-label={ar ? 'المصادر' : 'Sources'} className="w-full font-sans select-none">
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-black text-[#243023] [&::-webkit-details-marker]:hidden">
          <SatelliteIcon className="h-5 w-5 text-[#576855]" />
          {ar ? 'المصادر' : 'Sources'}
          <span className="ms-auto text-xs font-bold text-[#7E907C]">
            {state.kind === 'loading' ? (
              <RefreshIcon className="h-4 w-4 animate-spin" />
            ) : okCount !== null ? (
              <N>
                {okCount}/{(state as { sources: SourceEnvelope[] }).sources.length}
              </N>
            ) : (
              ar ? 'غير متاح' : 'Unavailable'
            )}
          </span>
        </summary>

        {state.kind === 'loading' && (
          <div className="flex items-center gap-2.5 py-2" role="status" aria-busy="true">
            <RefreshIcon className="h-5 w-5 animate-spin text-[#576855]" />
            <span className="text-sm font-bold text-[#576855]">
              {ar ? 'بنقرأ…' : 'Reading…'}
            </span>
          </div>
        )}

        {state.kind === 'not_configured' &&
          quietRow(ar ? 'غير مهيأ' : 'Not configured', true)}
        {state.kind === 'unavailable' && quietRow(ar ? 'غير متاح' : 'Unavailable', true)}

        {state.kind === 'ready' && (
          <ul className="divide-y divide-[#384536]/8">
            {state.sources.map((env) => {
              const value = headline(env, ar);
              const name = NAMES[env.source]?.[ar ? 'ar' : 'en'] ?? (ar ? 'مصدر آخر' : 'Other source');
              return (
                <li key={env.source} className="flex min-h-[52px] items-center gap-3 py-2">
                  <span className="shrink-0 text-[#576855]">
                    {ICONS[env.source] ?? <SatelliteIcon className="h-5 w-5" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold text-[#243023]">{name}</span>
                    <span className="block text-[11px] font-medium text-[#7E907C]">
                      {ageText(env, ar)}
                      {value !== null && env.status !== 'ok'
                        ? ` · ${ar ? 'ناقصة' : 'incomplete'}`
                        : ''}
                    </span>
                  </span>
                  {value !== null ? (
                    <span className="shrink-0 text-base font-black text-[#243023]">{value}</span>
                  ) : (
                    <span className="flex shrink-0 items-center gap-1 text-xs font-bold text-[#B87314]">
                      <AlertTriangleIcon className="h-4 w-4" />
                      {ar ? 'غير متاح' : 'Unavailable'}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </details>
    </section>
  );
}
