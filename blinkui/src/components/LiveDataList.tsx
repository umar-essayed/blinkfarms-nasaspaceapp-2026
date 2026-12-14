'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { Language } from '@/lib/types';

/**
 * Live numbers for the active field, one row per real source.
 * Wired to GET /api/live-data?lat&lon (proxy to the engine bundle).
 * Engine envelope per source: { source, status, data, provenance, error }
 * status: ok | degraded | no_data | unavailable | not_configured.
 * A source with no value shows its honest state — never an invented number.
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

const NAMES: Record<string, { ar: string; en: string }> = {
  open_meteo: { ar: 'الطقس دلوقتي', en: 'Weather now' },
  nasa_power: { ar: 'طقس ناسا اليومي', en: 'NASA daily weather' },
  sentinel2: { ar: 'خضرة المحصول — Sentinel-2', en: 'Crop greenness — Sentinel-2' },
  landsat: { ar: 'خضرة المحصول — Landsat', en: 'Crop greenness — Landsat' },
  modis_ndvi: { ar: 'خضرة المحصول — MODIS', en: 'Crop greenness — MODIS' },
  soilgrids: { ar: 'التربة', en: 'Soil' },
  earthdata: { ar: 'رطوبة التربة بالقمر — SMAP', en: 'Satellite soil moisture — SMAP' },
};

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

const fmt = (v: number, digits = 0) =>
  v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits });

/** A number + unit, always isolated LTR so RTL text never reorders it. */
function N({ children }: { children: React.ReactNode }) {
  return (
    <span dir="ltr" className="bf-num">
      {children}
    </span>
  );
}

/**
 * One headline value per source, or null when the source has none.
 * Arabic labels stay outside the LTR number spans — mixing them inside a
 * dir=ltr string is what scrambled the r3 readings.
 */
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
        <N>{fmt(temp)}°</N>
      ) : (
        <>
          <N>{fmt(temp)}°</N>
          <span className="text-sm font-bold text-[var(--bf-text-2)]">
            {' · '}
            {ar ? 'رطوبة تربة' : 'soil moisture'} <N>{fmt(moisture * 100)}%</N>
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
          {fmt(tMax)}° / {fmt(tMin)}°
        </N>
      ) : (
        <>
          <N>
            {fmt(tMax)}° / {fmt(tMin)}°
          </N>
          <span className="text-sm font-bold text-[var(--bf-text-2)]">
            {' · '}
            {ar ? 'مطر' : 'rain'} <N>{fmt(precip, 1)}</N> {ar ? 'مم' : 'mm'}
          </span>
        </>
      );
    }
    case 'sentinel2':
    case 'landsat': {
      const ndvi = num(data.ndvi);
      return ndvi === null ? null : <N>NDVI {fmt(ndvi, 2)}</N>;
    }
    case 'modis_ndvi': {
      const latest = (data.latest ?? null) as Record<string, unknown> | null;
      const ndvi = latest ? num(latest.ndvi) : null;
      return ndvi === null ? null : <N>NDVI {fmt(ndvi, 2)}</N>;
    }
    case 'soilgrids': {
      const props = (data.properties ?? {}) as Record<string, Record<string, unknown>>;
      const clay = props.clay?.depths as Record<string, Record<string, unknown>> | undefined;
      const mean = clay ? num(clay['0-5cm']?.mean) : null;
      return mean === null ? null : (
        <>
          <span className="text-sm font-bold text-[var(--bf-text-2)]">
            {ar ? 'طين' : 'clay'}{' '}
          </span>
          <N>{fmt(mean)}%</N>
        </>
      );
    }
    default:
      return null;
  }
}

function stateText(env: SourceEnvelope, ar: boolean): string {
  switch (env.status) {
    case 'not_configured':
      return ar ? 'غير مهيأ' : 'Not configured';
    case 'no_data':
      return ar ? 'لا بيانات هنا' : 'No data here';
    case 'unavailable':
      return ar ? 'المصدر مش بيرد' : 'Source not responding';
    case 'degraded':
      return ar ? 'بيانات ناقصة' : 'Incomplete data';
    default:
      return ar ? 'لا قيمة' : 'No value';
  }
}

function ageText(env: SourceEnvelope, ar: boolean): React.ReactNode {
  if (env.source === 'soilgrids') return ar ? 'خريطة تربة ثابتة' : 'Static soil map';
  const age = env.provenance?.observation_age_days;
  if (age === null || age === undefined) return ar ? 'بدون تاريخ رصد' : 'No observation date';
  if (age <= 0) return ar ? 'رصد النهاردة' : 'Observed today';
  if (age === 1)
    return ar ? 'رصد من يوم' : (
      <>
        Observed <N>1</N> day ago
      </>
    );
  return ar ? (
    <>
      رصد من <N>{age}</N> يوم
    </>
  ) : (
    <>
      Observed <N>{age}</N> days ago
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

  const load = useCallback(async (signal: AbortSignal) => {
    setState({ kind: 'loading' });
    try {
      const res = await fetch(`/api/live-data?lat=${lat}&lon=${lon}`, { signal });
      const body = await res.json().catch(() => null);
      if (signal.aborted) return;
      if (body?.sources && typeof body.sources === 'object') {
        const sources = ORDER.map((id) => body.sources[id] as SourceEnvelope | undefined)
          .filter((s): s is SourceEnvelope => Boolean(s));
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
  }, [lat, lon]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, nonce]);

  const retry = (
    <button
      type="button"
      onClick={() => setNonce((n) => n + 1)}
      className="bf-btn bf-btn-primary mt-3"
    >
      {ar ? 'حاول تاني' : 'Retry'}
    </button>
  );

  return (
    <section
      aria-label={ar ? 'أرقام الحقل اللايف' : 'Live field numbers'}
      className="bf-card px-5 py-5 sm:px-7 sm:py-6"
      style={{ borderRadius: 24 }}
    >
      <h2 className="text-lg font-black text-[#243023]">
        {ar ? 'أرقام الحقل' : 'Field numbers'}
      </h2>

      {state.kind === 'loading' && (
        <div role="status" className="pt-4 space-y-3">
          <div className="bf-skeleton h-5 w-2/3" />
          <div className="bf-skeleton h-5 w-1/2" />
          <p className="text-sm font-bold text-[var(--bf-text-2)]">
            {ar ? 'بنقرأ المصادر…' : 'Reading sources…'}
          </p>
        </div>
      )}

      {state.kind === 'not_configured' && (
        <div role="status" className="pt-3">
          <p className="text-sm font-bold text-[var(--bf-text-2)]">
            {ar
              ? 'محرك البيانات مش مهيأ على السيرفر — مفيش أرقام تتعرض.'
              : 'The data engine is not configured on the server — no numbers to show.'}
          </p>
          {retry}
        </div>
      )}

      {state.kind === 'unavailable' && (
        <div role="status" className="pt-3">
          <p className="text-sm font-bold text-[var(--bf-text-2)]">
            {ar ? 'المحرك مش بيرد دلوقتي.' : 'The engine is not responding.'}
          </p>
          {retry}
        </div>
      )}

      {state.kind === 'ready' && (
        <ul className="mt-2 divide-y divide-[rgba(56,69,54,0.12)]">
          {state.sources.map((env) => {
            const value = headline(env, ar);
            const name = NAMES[env.source]?.[ar ? 'ar' : 'en'] ?? env.provenance?.source_name ?? env.source;
            const incomplete = env.status !== 'ok';
            return (
              <li key={env.source} className="flex items-baseline justify-between gap-4 py-4">
                <div className="min-w-0">
                  <p className="text-[15px] font-black text-[#243023]">
                    <bdi>{name}</bdi>
                  </p>
                  <p className="mt-1 text-xs font-bold text-[var(--bf-text-3)]">
                    <span dir="ltr" className="bf-num">
                      {env.provenance?.source_name ?? env.source}
                    </span>
                    {' · '}
                    {ageText(env, ar)}
                    {incomplete && value ? ` · ${stateText(env, ar)}` : ''}
                  </p>
                </div>
                {value ? (
                  <p className="shrink-0 text-xl font-black text-[#2F6E3E]">{value}</p>
                ) : (
                  <p className="shrink-0 text-sm font-black text-[#B87314]">
                    {stateText(env, ar)}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
