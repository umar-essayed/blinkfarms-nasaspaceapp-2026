'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { DailyWeatherObservation } from '@/lib/provenanceTypes';
import { fetchNasaPowerDaily } from '@/lib/nasaPowerAdapter';
import ProvenanceBadge from './ProvenanceBadge';
import { Language } from '@/lib/types';
import { fmtNum, t } from '@/lib/i18n';

interface NasaWeatherCardProps {
  lat: number;
  lon: number;
  lang: Language;
  /** Called with the observation, or null when cleared/failed. */
  onObsLoaded?: (obs: DailyWeatherObservation | null) => void;
}

export default function NasaWeatherCard({
  lat,
  lon,
  lang,
  onObsLoaded,
}: NasaWeatherCardProps) {
  const d = t(lang);
  const [obs, setObs] = useState<DailyWeatherObservation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showProvenance, setShowProvenance] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    // Field changed: previous field's weather must not linger.
    setObs(null);
    setLoading(true);
    setError(null);
    onObsLoaded?.(null);

    fetchNasaPowerDaily(lat, lon)
      .then((data) => {
        if (cancelled) return;
        setObs(data);
        setLoading(false);
        onObsLoaded?.(data);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'fetch failed');
        setLoading(false);
        onObsLoaded?.(null);
      });

    return () => {
      cancelled = true;
    };
    // onObsLoaded is a page callback; coords + retry drive refetching.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lat, lon, attempt]);

  const retry = useCallback(() => setAttempt((a) => a + 1), []);

  if (loading) {
    return (
      <div className="bf-card p-4 sm:p-5" role="status" aria-busy="true">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm font-black text-ink">{d.weatherTitle}</h3>
          <ProvenanceBadge state="LOADING" lang={lang} />
        </div>
        <p className="text-sm text-muted mt-2">{d.weatherLoading}</p>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="bf-skeleton h-20" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !obs) {
    return (
      <div className="bf-card p-4 sm:p-5" role="alert">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm font-black text-ink">{d.weatherTitle}</h3>
          <ProvenanceBadge state="UNAVAILABLE" lang={lang} />
        </div>
        <p className="text-sm font-bold text-clay mt-2">{d.weatherError}</p>
        <p className="text-sm text-muted mt-1 leading-relaxed">{d.errorNote}</p>
        <button
          type="button"
          onClick={retry}
          className="mt-3 px-4 py-2 rounded-[10px] bg-ink text-paper text-sm font-bold shadow-stamp-sm"
        >
          {d.retry}
        </button>
      </div>
    );
  }

  const rec = obs.t_air_mean_c;
  const isEstimated = rec.data_state === 'ESTIMATED';
  const windKmH = obs.wind_speed_ms.value * 3.6;

  const cell = (label: string, value: string, sub?: string) => (
    <div className="bf-panel p-3 min-w-0">
      <div className="bf-label">{label}</div>
      <div className="bf-num text-xl font-black text-ink mt-1">{value}</div>
      {sub && <div className="text-[11px] text-muted mt-0.5">{sub}</div>}
    </div>
  );

  return (
    <div className="bf-card p-4 sm:p-5 space-y-3">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <h3 className="text-sm font-black text-ink">{d.weatherTitle}</h3>
          <p className="text-[11px] text-muted bf-num mt-0.5">
            {lat.toFixed(3)}°, {lon.toFixed(3)}° · {d.observationDate}: {obs.date}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <ProvenanceBadge
            state={rec.data_state}
            source={rec.source_name}
            timestamp={obs.date}
            resolution={rec.spatial_resolution}
            lang={lang}
          />
          <button
            type="button"
            aria-expanded={showProvenance}
            onClick={() => setShowProvenance((v) => !v)}
            className="text-[11px] font-bold text-canal underline underline-offset-2"
          >
            {showProvenance ? d.hideProvenance : d.showProvenance}
          </button>
        </div>
      </div>

      {isEstimated && (
        <p className="bf-panel border-wheat-fill/70 bg-wheat-soft/60 px-3 py-2 text-[12px] font-bold text-wheat" role="status">
          {d.weatherEstimated}
          {rec.limitations ? ` — ${rec.limitations}` : ''}
        </p>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {cell(
          d.tempMean,
          `${fmtNum(rec.value, lang, 1)}°`,
          `${d.tempHighLow}: ${fmtNum(obs.t_air_max_c.value, lang, 1)}° / ${fmtNum(obs.t_air_min_c.value, lang, 1)}°`
        )}
        {cell(
          d.wind,
          `${fmtNum(windKmH, lang, 0)} ${lang === 'ar' ? 'كم/س' : 'km/h'}`,
          lang === 'ar' ? 'على ارتفاع ٢م (WS2M)' : 'At 2m (WS2M)'
        )}
        {cell(d.humidity, `${fmtNum(obs.rh_pct.value, lang, 0)}%`, 'RH2M')}
        {cell(
          d.solar,
          `${fmtNum(obs.solar_rad_wm2.value, lang, 0)} ${obs.solar_rad_wm2.unit}`,
          `${d.rain}: ${fmtNum(obs.precipitation_mm.value, lang, 1)} ${lang === 'ar' ? 'مم' : 'mm'}`
        )}
      </div>

      <p className="text-[11px] text-muted leading-relaxed">{d.weatherDelayedNote}</p>

      {showProvenance && (
        <dl className="bf-panel p-3 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-[12px]">
          <div>
            <dt className="bf-label">{d.source}</dt>
            <dd className="text-ink font-medium">
              {rec.source_name} — {rec.source_product}
            </dd>
          </div>
          <div>
            <dt className="bf-label">{d.observationDate}</dt>
            <dd className="text-ink font-medium bf-num">{rec.observation_time}</dd>
          </div>
          <div>
            <dt className="bf-label">{d.retrievedAt}</dt>
            <dd className="text-ink font-medium bf-num">{rec.retrieved_at}</dd>
          </div>
          <div>
            <dt className="bf-label">{lang === 'ar' ? 'الطريقة والحدود' : 'Method & limits'}</dt>
            <dd className="text-ink font-medium">
              {rec.processing_method}
              {rec.limitations ? ` — ${rec.limitations}` : ''}
            </dd>
          </div>
        </dl>
      )}
    </div>
  );
}
