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
    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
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
          <span className="text-[11px] font-sans font-bold text-[#576855]">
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
          <span className="text-[11px] font-sans font-bold text-[#576855]">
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
          <span className="text-[11px] font-sans font-bold text-[#576855]">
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
      className="mt-3 px-4 py-2 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all"
    >
      {ar ? 'حاول تاني' : 'Retry'}
    </button>
  );

  return (
    <section
      aria-label={ar ? 'أرقام الحقل اللايف' : 'Live field numbers'}
      className="rounded-3xl bg-white border border-[#384536]/10 p-4 sm:p-5 lg:p-6 shadow-[0_4px_24px_rgba(56,69,54,0.04)] space-y-4 font-sans select-none"
    >
      {/* Banner header, same slot as the original bottom-gauges banner */}
      <div className="flex items-center justify-between gap-2 flex-wrap pb-3 border-b border-[#384536]/8">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-base" aria-hidden="true">🛰️</span>
          <h2 className="text-sm font-black text-[#243023]">
            {ar ? 'أرقام الحقل بمصادرها' : 'Field numbers, with sources'}
          </h2>
        </div>
        <span className="text-[10px] font-bold text-[#576855] bg-[#EDE6D9] px-2.5 py-0.5 rounded-full">
          {ar ? 'كل رقم بمصدره وعمر رصده' : 'Every number sourced and dated'}
        </span>
      </div>

      {state.kind === 'loading' && (
        <div role="status" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="bg-[#FAF7F2] p-3.5 rounded-2xl border border-[#384536]/8 h-[76px] animate-pulse"
            />
          ))}
          <p className="text-xs font-bold text-[#576855] sm:col-span-2 lg:col-span-3">
            {ar ? 'بنقرأ المصادر…' : 'Reading sources…'}
          </p>
        </div>
      )}

      {state.kind === 'not_configured' && (
        <div role="status">
          <p className="text-xs font-bold text-[#576855]">
            {ar
              ? 'محرك البيانات مش مهيأ على السيرفر — مفيش أرقام تتعرض.'
              : 'The data engine is not configured on the server — no numbers to show.'}
          </p>
          {retry}
        </div>
      )}

      {state.kind === 'unavailable' && (
        <div role="status">
          <p className="text-xs font-bold text-[#576855]">
            {ar ? 'المحرك مش بيرد دلوقتي.' : 'The engine is not responding.'}
          </p>
          {retry}
        </div>
      )}

      {state.kind === 'ready' && (
        <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
          {state.sources.map((env) => {
            const value = headline(env, ar);
            const name = NAMES[env.source]?.[ar ? 'ar' : 'en'] ?? env.provenance?.source_name ?? env.source;
            const incomplete = env.status !== 'ok';
            return (
              <li
                key={env.source}
                className="bg-[#FAF7F2] p-3.5 rounded-2xl border border-[#384536]/8 space-y-1.5 min-w-0 hover:border-[#384536]/20 transition-all"
              >
                <div className="flex justify-between items-start gap-2">
                  <span className="text-xs font-bold text-[#576855] min-w-0">
                    <bdi>{name}</bdi>
                  </span>
                  {value ? (
                    <span className="font-mono text-[#243023] font-black text-base shrink-0">
                      {value}
                    </span>
                  ) : (
                    <span className="text-xs font-black text-[#B87314] shrink-0">
                      {stateText(env, ar)}
                    </span>
                  )}
                </div>
                <p className="text-[10px] text-[#7E907C] font-medium leading-snug">
                  <span dir="ltr" className="[unicode-bidi:isolate]">
                    {env.provenance?.source_name ?? env.source}
                  </span>
                  {' · '}
                  {ageText(env, ar)}
                  {incomplete && value ? ` · ${stateText(env, ar)}` : ''}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
