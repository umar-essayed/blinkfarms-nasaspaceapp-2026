// ==============================================================================
// BlinkFarms — NDVI season series contract (r14)
//
// Pure parsing + chart geometry for the engine's /api/v1/ndvi-series
// envelope. Defensive by design: anything malformed is dropped to null /
// unavailable, never repaired into a plausible number. Failed dates stay
// in the list with their reason; cloud-excluded dates stay announced.
// No interpolation anywhere: the chart line connects measured points only
// and breaks across failed dates instead of bridging them.
// ==============================================================================

export interface NdviSeriesPoint {
  date: string; // YYYY-MM-DD (scene date, UTC)
  ndvi: number | null;
  cloudCoverPct: number | null;
  coveragePct: number | null;
  samplesValid: number | null;
  samplesRequested: number | null;
  lowCoverage: boolean;
  failed: boolean;
  reason: string | null;
}

export interface NdviDropAlert {
  fromDate: string;
  toDate: string;
  fromNdvi: number;
  toNdvi: number;
  drop: number;
  gapDays: number;
}

export interface NdviSeriesData {
  status: 'ok' | 'degraded' | 'no_data' | 'unavailable';
  points: NdviSeriesPoint[];
  excludedCloud: { date: string; cloudCoverPct: number | null }[];
  alerts: NdviDropAlert[];
  validPoints: number;
  failedPoints: number;
  eligibleDates: number | null;
  thinnedOutDates: number | null;
  latest: { date: string; ndvi: number } | null;
  seriesMean: number | null;
  latestVsSeriesMean: number | null;
  cloudThresholdPct: number | null;
  windowDaysBack: number | null;
  samplesPerSceneMax: number | null;
  cacheHit: boolean;
  cacheAgeSec: number | null;
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0 ? v : null;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseNdviSeriesPayload(payload: unknown): NdviSeriesData | null {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload as Record<string, unknown>;
  const statusRaw = str(root.status);
  const status =
    statusRaw === 'ok' || statusRaw === 'degraded' ||
    statusRaw === 'no_data' || statusRaw === 'unavailable'
      ? statusRaw
      : null;
  if (!status) return null;
  const data = (root.data ?? {}) as Record<string, unknown>;
  const summary = (data.summary ?? {}) as Record<string, unknown>;
  const method = (data.method ?? {}) as Record<string, unknown>;
  const provenance = (root.provenance ?? {}) as Record<string, unknown>;

  const points: NdviSeriesPoint[] = [];
  if (Array.isArray(data.points)) {
    for (const raw of data.points) {
      if (!raw || typeof raw !== 'object') continue;
      const p = raw as Record<string, unknown>;
      const date = str(p.date);
      if (!date || !DATE_RE.test(date)) continue;
      const ndvi = num(p.ndvi);
      points.push({
        date,
        ndvi: ndvi !== null && ndvi >= -1 && ndvi <= 1 ? ndvi : null,
        cloudCoverPct: num(p.cloud_cover_pct),
        coveragePct: num(p.coverage_pct),
        samplesValid: num(p.samples_valid),
        samplesRequested: num(p.samples_requested),
        lowCoverage: p.low_coverage === true,
        failed: ndvi === null,
        reason: str(p.reason),
      });
    }
  }
  points.sort((a, b) => a.date.localeCompare(b.date));

  const excludedCloud: NdviSeriesData['excludedCloud'] = [];
  if (Array.isArray(data.excluded_cloud)) {
    for (const raw of data.excluded_cloud) {
      if (!raw || typeof raw !== 'object') continue;
      const e = raw as Record<string, unknown>;
      const date = str(e.date);
      if (date && DATE_RE.test(date)) {
        excludedCloud.push({ date, cloudCoverPct: num(e.cloud_cover_pct) });
      }
    }
  }
  excludedCloud.sort((a, b) => a.date.localeCompare(b.date));

  const alerts: NdviDropAlert[] = [];
  if (Array.isArray(data.alerts)) {
    for (const raw of data.alerts) {
      if (!raw || typeof raw !== 'object') continue;
      const a = raw as Record<string, unknown>;
      const fromDate = str(a.from_date);
      const toDate = str(a.to_date);
      const fromNdvi = num(a.from_ndvi);
      const toNdvi = num(a.to_ndvi);
      const drop = num(a.drop);
      const gapDays = num(a.gap_days);
      if (fromDate && toDate && fromNdvi !== null && toNdvi !== null &&
          drop !== null && gapDays !== null) {
        alerts.push({ fromDate, toDate, fromNdvi, toNdvi, drop, gapDays });
      }
    }
  }

  const valid = points.filter((p) => p.ndvi !== null);
  const latestRaw = (summary.latest ?? {}) as Record<string, unknown>;
  const latestDate = str(latestRaw.date);
  const latestNdvi = num(latestRaw.ndvi);
  return {
    status,
    points,
    excludedCloud,
    alerts,
    validPoints: valid.length,
    failedPoints: points.length - valid.length,
    eligibleDates: num(summary.eligible_dates),
    thinnedOutDates: num(summary.thinned_out_dates),
    latest:
      latestDate && latestNdvi !== null
        ? { date: latestDate, ndvi: latestNdvi }
        : valid.length
          ? { date: valid[valid.length - 1].date, ndvi: valid[valid.length - 1].ndvi as number }
          : null,
    seriesMean: num(summary.series_mean),
    latestVsSeriesMean: num(summary.latest_vs_series_mean),
    cloudThresholdPct: num(method.cloud_threshold_pct),
    windowDaysBack: num(method.window_days_back),
    samplesPerSceneMax: num(method.samples_per_scene_max),
    cacheHit: provenance.cache_hit === true,
    cacheAgeSec: num(provenance.cache_age_sec),
  };
}

// --- Chart geometry (hand-rolled SVG, no chart library) ----------------------

export interface ChartPoint {
  point: NdviSeriesPoint;
  x: number;
  y: number;
}

export interface NdviChart {
  width: number;
  height: number;
  /** Polyline segments; a failed date breaks the line (no bridging). */
  segments: string[];
  dots: ChartPoint[];
  yMin: number;
  yMax: number;
  /** Y of the own-series mean line, when a mean exists. */
  meanY: number | null;
}

/**
 * Map valid points into an SVG viewport. X is real time (scene dates),
 * mirrored for RTL so the season flows right-to-left in Arabic. Y domain
 * is the data range padded, floored at 0 when all values are positive —
 * never a truncated axis that exaggerates small moves without saying so:
 * yMin/yMax are returned so the UI can label them.
 */
export function buildNdviChart(
  data: NdviSeriesData,
  opts: { width?: number; height?: number; rtl?: boolean } = {}
): NdviChart | null {
  const width = opts.width ?? 320;
  const height = opts.height ?? 132;
  const padX = 14;
  const padTop = 12;
  const padBottom = 10;
  const valid = data.points.filter((p) => p.ndvi !== null);
  if (valid.length === 0) return null;
  const times = data.points.map((p) => Date.parse(`${p.date}T00:00:00Z`));
  const tMin = Math.min(...times);
  const tMax = Math.max(...times);
  const values = valid.map((p) => p.ndvi as number);
  let yMin = Math.min(...values);
  let yMax = Math.max(...values);
  if (data.seriesMean !== null) {
    yMin = Math.min(yMin, data.seriesMean);
    yMax = Math.max(yMax, data.seriesMean);
  }
  const span = Math.max(yMax - yMin, 0.08);
  yMin = Math.max(-1, yMin - span * 0.18);
  yMax = Math.min(1, yMax + span * 0.18);
  if (yMin > 0 && yMin < 0.05) yMin = 0;

  const xFor = (t: number) => {
    const frac = tMax === tMin ? 0.5 : (t - tMin) / (tMax - tMin);
    const x = padX + frac * (width - padX * 2);
    return opts.rtl ? width - x : x;
  };
  const yFor = (v: number) =>
    padTop + (1 - (v - yMin) / (yMax - yMin)) * (height - padTop - padBottom);

  const dots: ChartPoint[] = [];
  const segments: string[] = [];
  let current: string[] = [];
  data.points.forEach((p, i) => {
    if (p.ndvi === null) {
      if (current.length > 1) segments.push(current.join(' '));
      current = [];
      return;
    }
    const x = Math.round(xFor(times[i]) * 10) / 10;
    const y = Math.round(yFor(p.ndvi) * 10) / 10;
    dots.push({ point: p, x, y });
    current.push(`${x},${y}`);
  });
  if (current.length > 1) segments.push(current.join(' '));

  return {
    width,
    height,
    segments,
    dots,
    yMin: Math.round(yMin * 100) / 100,
    yMax: Math.round(yMax * 100) / 100,
    meanY:
      data.seriesMean !== null && valid.length >= 3
        ? Math.round(yFor(data.seriesMean) * 10) / 10
        : null,
  };
}

/** Short bilingual scene-date label, e.g. «13 ديسمبر» / "13 Dec". */
export function ndviDateLabel(date: string, ar: boolean): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat(ar ? 'ar-EG' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(parsed);
}
