'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Language } from '@/lib/types';
import { csrfHeaders } from '@/lib/accountClient';
import {
  buildNdviChart,
  ndviDateLabel,
  parseNdviSeriesPayload,
  type NdviSeriesData,
  type NdviSeriesPoint,
} from '@/lib/ndviSeries';
import { AlertTriangleIcon, LeafIcon, RefreshIcon } from './Icons';

/**
 * Season greenness curve (r14): collapsed by default so the map-first
 * dashboard stays clean; the series is fetched only when the farmer opens
 * it (a cold fetch costs bounded upstream reads, then the engine caches
 * a complete series for 6 h and declares the copy's age).
 *
 * Ownership: the client sends only the account field id; the server reads
 * the boundary from the signed-in user's stored record. Sample presets
 * have no account field, so they get an honest «draw your boundary» state
 * instead of a curve for land that is not the farmer's.
 *
 * Every dot is a real scene value (polygon sample mean, SCL-masked).
 * Cloud-excluded dates are counted and listed behind one expansion;
 * failed dates break the line — nothing is interpolated or filled.
 */

type LoadState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; data: NdviSeriesData }
  | { kind: 'error'; code: string };

const fmt2 = (v: number) => v.toFixed(2);

export default function NdviSeriesSection({
  lang,
  fieldId,
}: {
  lang: Language;
  /** Account field id when the farmer's own field is shown, else null. */
  fieldId: string | null;
}) {
  const ar = lang === 'ar';
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<LoadState>({ kind: 'idle' });
  const [selected, setSelected] = useState<NdviSeriesPoint | null>(null);
  const fetchedForRef = useRef<string | null>(null);

  // A different field is a different series: never show the old curve.
  useEffect(() => {
    fetchedForRef.current = null;
    setState({ kind: 'idle' });
    setSelected(null);
  }, [fieldId]);

  const load = useCallback(async () => {
    if (!fieldId) return;
    setState({ kind: 'loading' });
    try {
      const res = await fetch('/api/ndvi-series', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...csrfHeaders() },
        body: JSON.stringify({ fieldId }),
      });
      const payload = await res.json().catch(() => null);
      const data = res.ok ? parseNdviSeriesPayload(payload) : null;
      if (!data) {
        const code =
          payload && typeof payload === 'object' && typeof payload.error === 'string'
            ? payload.error
            : 'engine_unreachable';
        setState({ kind: 'error', code });
        return;
      }
      fetchedForRef.current = fieldId;
      setState({ kind: 'ready', data });
      const valid = data.points.filter((p) => p.ndvi !== null);
      setSelected(valid.length ? valid[valid.length - 1] : null);
    } catch {
      setState({ kind: 'error', code: 'engine_unreachable' });
    }
  }, [fieldId]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && fieldId && fetchedForRef.current !== fieldId &&
        state.kind !== 'loading') {
      void load();
    }
  };

  const data = state.kind === 'ready' ? state.data : null;
  const chart = useMemo(
    () => (data ? buildNdviChart(data, { rtl: ar }) : null),
    [data, ar]
  );
  const latestAlert = data && data.alerts.length ? data.alerts[data.alerts.length - 1] : null;
  const failedPoints = data ? data.points.filter((p) => p.failed) : [];

  const errorText = (code: string): string => {
    if (code === 'field_boundary_missing')
      return ar
        ? 'الحقل ده لسه من غير حدود محفوظة — ارسم حدوده على الخريطة الأول عشان نحسب خضرته عبر الموسم.'
        : 'This field has no saved boundary yet — draw it on the map first so its season greenness can be computed.';
    if (code === 'authentication_required')
      return ar ? 'سجّل دخولك عشان تشوف منحنى حقلك.' : 'Sign in to see your field curve.';
    if (code === 'rate_limited')
      return ar ? 'طلبات كتير ورا بعض — استنى دقيقة وحاول تاني.' : 'Too many requests — wait a minute and retry.';
    if (code === 'field_not_found')
      return ar ? 'الحقل ده مش موجود في حسابك.' : 'This field is not in your account.';
    return ar
      ? 'تعذر جلب مشاهد الموسم دلوقتي — المصدر واقع، لا أرقام مخترعة بداله.'
      : 'Season scenes could not be fetched right now — no invented numbers instead.';
  };

  return (
    <section dir={ar ? 'rtl' : 'ltr'} aria-label={ar ? 'خضرة الحقل عبر الموسم' : 'Field greenness over the season'}>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        className="flex min-h-11 w-full items-center gap-2 text-start text-sm font-black text-[#243023]"
      >
        <LeafIcon className="h-5 w-5 shrink-0 text-[#2F6E3E]" />
        <span>{ar ? 'خضرة الحقل عبر الموسم' : 'Field greenness over the season'}</span>
        <span className="text-xs font-bold text-[#7E907C]">NDVI</span>
        <span aria-hidden="true" className="ms-auto text-[#576855]">
          {open ? '▴' : '▾'}
        </span>
      </button>

      {open && (
        <div className="pb-2 pt-1">
          {!fieldId && (
            <p className="text-xs font-bold leading-relaxed text-[#576855]">
              {ar
                ? 'المنحنى بيتحسب لحدود حقل محفوظة في حسابك — حدّد حقلك وارسم حدوده على الخريطة، وبعدها هتشوف خضرته مشهد ورا مشهد.'
                : 'The curve is computed for a boundary saved in your account — set your field and draw its boundary on the map to see its greenness scene by scene.'}
            </p>
          )}

          {fieldId && state.kind === 'loading' && (
            <p role="status" aria-busy="true" className="flex items-center gap-2 text-xs font-bold text-[#576855]">
              <RefreshIcon className="h-4 w-4 shrink-0 animate-spin" />
              {ar
                ? 'بنجيب مشاهد الموسم ونحسب خضرة كل مشهد داخل حدود حقلك…'
                : 'Fetching season scenes and computing greenness inside your boundary…'}
            </p>
          )}

          {fieldId && state.kind === 'error' && (
            <div className="flex flex-wrap items-center gap-2">
              <p role="status" className="text-xs font-bold leading-relaxed text-[#B87314]">
                {errorText(state.code)}
              </p>
              <button
                type="button"
                onClick={() => void load()}
                className="inline-flex min-h-11 items-center px-1 text-xs font-black text-[#2F6E3E] underline underline-offset-4"
              >
                {ar ? 'حاول تاني' : 'Retry'}
              </button>
            </div>
          )}

          {data && data.validPoints === 0 && (
            <p role="status" className="text-xs font-bold leading-relaxed text-[#576855]">
              {ar
                ? `غير متاح: مفيش مشهد صالح لحقلك في آخر ${data.windowDaysBack ?? 180} يوم` +
                  (data.excludedCloud.length
                    ? ` — ${data.excludedCloud.length} تاريخ استُبعد بسبب الغيوم فوق ${data.cloudThresholdPct ?? 30}٪.`
                    : '.')
                : `Unavailable: no usable scene for your field in the last ${data.windowDaysBack ?? 180} days` +
                  (data.excludedCloud.length
                    ? ` — ${data.excludedCloud.length} date(s) excluded for cloud above ${data.cloudThresholdPct ?? 30}%.`
                    : '.')}
            </p>
          )}

          {data && chart && data.latest && (
            <>
              <p className="text-xs font-bold text-[#576855]">
                {ar ? 'آخر قراءة' : 'Latest'}{' '}
                <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums text-sm font-black text-[#243023]">
                  {fmt2(data.latest.ndvi)}
                </span>{' '}
                · {ndviDateLabel(data.latest.date, ar)}
                {data.seriesMean !== null && data.validPoints >= 3 && (
                  <>
                    {' · '}
                    {ar ? 'متوسط الموسم' : 'season mean'}{' '}
                    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                      {fmt2(data.seriesMean)}
                      {data.latestVsSeriesMean !== null &&
                        ` (${data.latestVsSeriesMean >= 0 ? '+' : ''}${fmt2(data.latestVsSeriesMean)})`}
                    </span>
                  </>
                )}
                {' · '}
                {ar
                  ? `${data.validPoints} مشهد صالح`
                  : `${data.validPoints} valid scene${data.validPoints === 1 ? '' : 's'}`}
              </p>

              <svg
                viewBox={`0 0 ${chart.width} ${chart.height}`}
                className="mt-1 w-full"
                role="img"
                aria-label={
                  ar
                    ? `منحنى خضرة الحقل: ${data.validPoints} مشهد، آخر قراءة ${fmt2(data.latest.ndvi)} بتاريخ ${data.latest.date}`
                    : `Field greenness curve: ${data.validPoints} scenes, latest ${fmt2(data.latest.ndvi)} on ${data.latest.date}`
                }
              >
                {chart.meanY !== null && (
                  <line
                    x1={8} x2={chart.width - 8} y1={chart.meanY} y2={chart.meanY}
                    stroke="#7E907C" strokeWidth="1" strokeDasharray="4 4"
                  />
                )}
                {chart.segments.map((seg, i) => (
                  <polyline
                    key={i}
                    points={seg}
                    fill="none"
                    stroke="#2F6E3E"
                    strokeWidth="2.5"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                ))}
                {chart.dots.map(({ point, x, y }) => (
                  <g key={point.date}>
                    <circle
                      cx={x} cy={y} r={selected?.date === point.date ? 5.5 : 4}
                      fill={point.lowCoverage ? '#B87314' : '#2F6E3E'}
                      stroke="#F8F5EE" strokeWidth="1.5"
                    />
                    <circle
                      cx={x} cy={y} r={15} fill="transparent"
                      className="cursor-pointer"
                      onClick={() => setSelected(point)}
                      onMouseEnter={() => setSelected(point)}
                    >
                      <title>{`${point.date} · NDVI ${point.ndvi !== null ? fmt2(point.ndvi) : '—'}`}</title>
                    </circle>
                  </g>
                ))}
                {/* Axis numbers are always LTR-isolated; under RTL they
                    clipped to «0.» in the live screenshot. */}
                <text x={8} y={10} fontSize="9" fill="#7E907C" textAnchor="start"
                  fontWeight="700" style={{ direction: 'ltr' }}>
                  {fmt2(chart.yMax)}
                </text>
                <text x={8} y={chart.height - 2} fontSize="9" fill="#7E907C"
                  textAnchor="start" fontWeight="700" style={{ direction: 'ltr' }}>
                  {fmt2(chart.yMin)}
                </text>
              </svg>
              <div className="flex justify-between text-[11px] font-bold text-[#7E907C]">
                <span>{ndviDateLabel(data.points[0].date, ar)}</span>
                <span>{ndviDateLabel(data.points[data.points.length - 1].date, ar)}</span>
              </div>

              {selected && selected.ndvi !== null && (
                <p aria-live="polite" className="mt-1 text-xs font-bold text-[#243023]">
                  {ndviDateLabel(selected.date, ar)} · NDVI{' '}
                  <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                    {fmt2(selected.ndvi)}
                  </span>
                  {selected.cloudCoverPct !== null && (
                    <>
                      {' · '}
                      {ar ? 'غيوم المشهد' : 'scene cloud'}{' '}
                      <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                        {Math.round(selected.cloudCoverPct)}%
                      </span>
                    </>
                  )}
                  {selected.samplesValid !== null && selected.samplesRequested !== null && (
                    <>
                      {' · '}
                      {ar
                        ? `${selected.samplesValid}/${selected.samplesRequested} عينة صالحة`
                        : `${selected.samplesValid}/${selected.samplesRequested} valid samples`}
                    </>
                  )}
                  {selected.lowCoverage && (
                    <span className="text-[#B87314]">
                      {' · '}
                      {ar ? 'تغطية عينات قليلة — القراءة أضعف' : 'low sample coverage — weaker reading'}
                    </span>
                  )}
                </p>
              )}

              {latestAlert && (
                <p role="alert" className="mt-2 flex items-start gap-2 rounded-2xl border border-[#B87314]/30 bg-[#B87314]/10 px-3 py-2 text-xs font-bold leading-relaxed text-[#7A4A0E]">
                  <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>
                    {ar
                      ? `انخفاض مفاجئ في الخضرة: من ${fmt2(latestAlert.fromNdvi)} (${ndviDateLabel(latestAlert.fromDate, ar)}) لـ${fmt2(latestAlert.toNdvi)} (${ndviDateLabel(latestAlert.toDate, ar)}) — افحص الحقل بنفسك. الصورة وحدها متقولش السبب.`
                      : `Sudden greenness drop: ${fmt2(latestAlert.fromNdvi)} (${ndviDateLabel(latestAlert.fromDate, ar)}) to ${fmt2(latestAlert.toNdvi)} (${ndviDateLabel(latestAlert.toDate, ar)}) — inspect the field yourself. The image alone does not say why.`}
                    {data.alerts.length > 1 &&
                      (ar
                        ? ` (${data.alerts.length} انخفاضات بالعتبة دي في الموسم)`
                        : ` (${data.alerts.length} such drops this season)`)}
                  </span>
                </p>
              )}

              <details className="group mt-1">
                <summary className="flex min-h-11 cursor-pointer list-none items-center text-xs font-black text-[#576855] [&::-webkit-details-marker]:hidden">
                  {ar ? 'إزاي اتحسبت؟ وإيه المستبعد؟' : 'How was this computed? What was excluded?'}
                </summary>
                <div className="space-y-1 pb-1 text-[11px] font-bold leading-relaxed text-[#7E907C]">
                  <p>
                    {ar
                      ? `كل نقطة متوسط عينات (لحد ${data.samplesPerSceneMax ?? 9}) داخل حدود حقلك من مشهد قمر بصري 10م، بعد استبعاد العينات الغائمة. التواريخ الناقصة مش بتتعبّى ولا بتتخمّن.`
                      : `Each point is a sample mean (up to ${data.samplesPerSceneMax ?? 9} samples) inside your boundary from a 10 m optical satellite scene, cloudy samples masked out. Missing dates are never filled or guessed.`}
                  </p>
                  {data.excludedCloud.length > 0 && (
                    <p>
                      {ar
                        ? `${data.excludedCloud.length} تاريخ استُبعد لأن غيوم المشهد فوق ${data.cloudThresholdPct ?? 30}٪: `
                        : `${data.excludedCloud.length} date(s) excluded for scene cloud above ${data.cloudThresholdPct ?? 30}%: `}
                      {data.excludedCloud
                        .map((e) => `${ndviDateLabel(e.date, ar)}${e.cloudCoverPct !== null ? ` (${Math.round(e.cloudCoverPct)}٪)` : ''}`)
                        .join(' · ')}
                    </p>
                  )}
                  {failedPoints.length > 0 && (
                    <p>
                      {ar
                        ? `${failedPoints.length} تاريخ من غير قيمة (الخط بيقف عنده): `
                        : `${failedPoints.length} date(s) without a value (the line breaks there): `}
                      {failedPoints.map((p) => ndviDateLabel(p.date, ar)).join(' · ')}
                    </p>
                  )}
                  {data.thinnedOutDates !== null && data.thinnedOutDates > 0 && (
                    <p>
                      {ar
                        ? `فيه ${data.thinnedOutDates} تاريخ صالح إضافي متقراش عشان المنحنى يفضل خفيف — النقاط موزعة بالتساوي على الموسم.`
                        : `${data.thinnedOutDates} more valid date(s) were not read to keep the curve light — points are spread evenly across the season.`}
                    </p>
                  )}
                  <p>
                    {ar
                      ? 'مفيش مقارنة بمتوسط المنطقة ولا بالموسم اللي فات — لا مصدر حقيقي لها هنا، فمش هنخترع خط أساس. المقارنة الوحيدة بمتوسط حقلك نفسه في الموسم ده.'
                      : 'No comparison against a regional average or last season — there is no real source for one here, so no baseline is invented. The only comparison is your own field mean this season.'}
                  </p>
                  {data.cacheHit && data.cacheAgeSec !== null && (
                    <p>
                      {ar
                        ? `نسخة محفوظة معلنة من ${Math.max(1, Math.round(data.cacheAgeSec / 60))} دقيقة.`
                        : `Declared cached copy, ${Math.max(1, Math.round(data.cacheAgeSec / 60))} min old.`}
                    </p>
                  )}
                </div>
              </details>
            </>
          )}
        </div>
      )}
    </section>
  );
}
