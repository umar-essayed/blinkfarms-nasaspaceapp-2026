// Multi-field overview (r14): one map + a quick comparison for every
// account field, built only from the same live decision the dashboard
// shows for one field. This module is pure (no React, no Leaflet) so the
// classification, priority order, bounded fetching and paging rules are
// unit-tested without a browser.
//
// Honesty rules (same as the dashboard):
// - A field's status comes from its real decision. Depth unavailable =>
//   status unavailable with the classified reason for THAT field, even
//   if an urgency hint exists (the dashboard says «قرار الري غير متاح»
//   in exactly that case; the map must not contradict it).
// - One field failing never fails the rest: fetching is settled per
//   field, and the failure reason travels with that field only.
// - Nothing is invented: missing NDVI/depth/date stay null and render
//   as «غير متاح» with a reason.
// - Performance is declared, not hoped for: decisions are fetched in
//   pages of OVERVIEW_PAGE_SIZE with at most OVERVIEW_CONCURRENCY in
//   flight; every copy still rides the declared-TTL decision cache
//   (client + server), and its age/stale state is carried through.

import { mapLiveDecision } from './liveDecision';
import type { LiveDecisionResponse } from './pythonBridgeClient';

/** Fields assessed per page; the rest wait behind a declared button. */
export const OVERVIEW_PAGE_SIZE = 12;
/** Max decision requests in flight at once from the overview. */
export const OVERVIEW_CONCURRENCY = 3;
/** Boundaries drawn on the map; beyond this the map says so out loud. */
export const OVERVIEW_MAX_DRAWN = 100;

export type FieldStatus =
  | 'irrigate_soon'
  | 'plan_irrigation'
  | 'on_schedule'
  | 'estimate'
  | 'unavailable'
  | 'pending';

export type UnavailableReason =
  | 'no_crop'
  | 'soil_source'
  | 'conflict'
  | 'engine'
  | 'no_location'
  | 'other';

export interface FieldSummary {
  status: FieldStatus;
  /** Why, when status is unavailable; null otherwise. */
  reason: UnavailableReason | null;
  /** Net irrigation depth (mm) from the engine, or null. */
  depthMm: number | null;
  ndvi: {
    value: number;
    basis: 'polygon_mean' | 'point' | 'point_fallback' | 'caller_supplied';
    ageDays: number | null;
    /** Scene date/time exactly as the engine sent it, or null. */
    sceneAt: string | null;
  } | null;
  /** When the engine generated this decision (ISO), or null. */
  generatedAtUtc: string | null;
  /** Declared cache state of this copy (age seconds + stale flag). */
  cacheAgeSec: number;
  cacheStale: boolean;
}

export const PENDING_SUMMARY: FieldSummary = {
  status: 'pending',
  reason: null,
  depthMm: null,
  ndvi: null,
  generatedAtUtc: null,
  cacheAgeSec: 0,
  cacheStale: false,
};

export function unavailableSummary(reason: UnavailableReason): FieldSummary {
  return { ...PENDING_SUMMARY, status: 'unavailable', reason };
}

/**
 * Summarize one field's live decision for the map/list. `res` is the raw
 * engine response (via /api/decision); a null/unusable response is an
 * honest unavailable, never a guessed status.
 */
export function summarizeDecision(
  res: LiveDecisionResponse | null | undefined,
  opts: { lat: number; lon: number; areaFeddan: number; fieldName: string }
): FieldSummary {
  if (!res) return unavailableSummary('engine');
  const mapped = mapLiveDecision(res, opts);
  if (!mapped) return unavailableSummary('engine');
  const depthMm = mapped.vitals.irrigationPrescription.depthMm;
  const sceneAt =
    typeof res.recommendations?.esi?.ndvi_scene_datetime === 'string'
      ? res.recommendations.esi.ndvi_scene_datetime
      : null;
  const base = {
    depthMm,
    ndvi: mapped.ndvi
      ? {
          value: mapped.ndvi.value,
          basis: mapped.ndvi.basis,
          ageDays: mapped.ndvi.ageDays,
          sceneAt,
        }
      : null,
    generatedAtUtc: mapped.generatedAtUtc,
    cacheAgeSec: mapped.cacheAgeSec,
    cacheStale: mapped.cacheStale,
  };
  if (depthMm === null) {
    return {
      ...base,
      status: 'unavailable',
      reason: mapped.depthUnavailable ?? 'other',
    };
  }
  return {
    ...base,
    status: mapped.urgency ?? 'estimate',
    reason: null,
  };
}

/** One colour + label per status; the only status encoding on the map. */
export const STATUS_META: Record<
  FieldStatus,
  { color: string; labelAr: string; labelEn: string }
> = {
  irrigate_soon: { color: '#B3402A', labelAr: 'قرّب الري', labelEn: 'Irrigate soon' },
  plan_irrigation: { color: '#B97A12', labelAr: 'جهّز للري', labelEn: 'Plan irrigation' },
  on_schedule: { color: '#2F6E3E', labelAr: 'على معاده', labelEn: 'On schedule' },
  estimate: { color: '#5C7A5E', labelAr: 'تقدير ري', labelEn: 'Irrigation estimate' },
  unavailable: { color: '#8A8A7A', labelAr: 'غير متاح', labelEn: 'Unavailable' },
  pending: { color: '#C9BFA6', labelAr: 'لسه ما اتقيّمش', labelEn: 'Not assessed yet' },
};

export function reasonLabel(reason: UnavailableReason, ar: boolean): string {
  switch (reason) {
    case 'no_crop':
      return ar ? 'المحصول مش مُدخل' : 'No crop entered';
    case 'soil_source':
      return ar ? 'مصدر التربة مش بيرد' : 'Soil source not responding';
    case 'conflict':
      return ar ? 'المصادر متعارضة' : 'Sources disagree';
    case 'engine':
      return ar ? 'خدمة القرار مش بترد' : 'Decision service not responding';
    case 'no_location':
      return ar ? 'مفيش موقع صالح للحقل' : 'No valid field location';
    default:
      return ar ? 'بيانات ناقصة' : 'Missing data';
  }
}

/**
 * Priority: closest to irrigation first. Unavailable sits after
 * plan_irrigation (it needs attention, but it is not a known irrigation
 * need) and before on_schedule. Ties: deeper dose first, then name —
 * fully deterministic, no invented score.
 */
const STATUS_RANK: Record<FieldStatus, number> = {
  irrigate_soon: 0,
  plan_irrigation: 1,
  estimate: 2,
  unavailable: 3,
  on_schedule: 4,
  pending: 5,
};

export function compareByPriority(
  a: { name: string; summary: FieldSummary },
  b: { name: string; summary: FieldSummary }
): number {
  const rank = STATUS_RANK[a.summary.status] - STATUS_RANK[b.summary.status];
  if (rank !== 0) return rank;
  const depth = (b.summary.depthMm ?? -1) - (a.summary.depthMm ?? -1);
  if (depth !== 0) return depth;
  return a.name.localeCompare(b.name);
}

/**
 * Run `fn` over items with at most `limit` in flight. Never rejects as a
 * whole: each item settles on its own and `onSettled` fires as results
 * land (so the map colours field by field instead of waiting for all).
 */
export async function runBounded<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  onSettled?: (
    index: number,
    result: { ok: true; value: R } | { ok: false; error: unknown }
  ) => void
): Promise<Array<{ ok: true; value: R } | { ok: false; error: unknown }>> {
  const results: Array<
    { ok: true; value: R } | { ok: false; error: unknown }
  > = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      try {
        const value = await fn(items[index], index);
        results[index] = { ok: true, value };
      } catch (error) {
        results[index] = { ok: false, error };
      }
      onSettled?.(index, results[index]);
    }
  };
  const workers = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workers }, worker));
  return results;
}

/** Next page slice to assess: [start, end) indexes into the field list. */
export function nextPageRange(
  total: number,
  assessed: number,
  pageSize: number = OVERVIEW_PAGE_SIZE
): { start: number; end: number; remaining: number } {
  const start = Math.min(Math.max(0, assessed), total);
  const end = Math.min(total, start + Math.max(1, pageSize));
  return { start, end, remaining: total - end };
}

export interface LatLonBounds {
  south: number;
  west: number;
  north: number;
  east: number;
  /** True when fields are far apart: dots + row-tap fly-to carry it. */
  wide: boolean;
}

/** Bounds over every drawn point; null when there is nothing to frame. */
export function boundsOf(points: readonly (readonly [number, number])[]): LatLonBounds | null {
  let south = Infinity;
  let west = Infinity;
  let north = -Infinity;
  let east = -Infinity;
  for (const [lat, lon] of points) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    south = Math.min(south, lat);
    north = Math.max(north, lat);
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  if (!Number.isFinite(south)) return null;
  return {
    south,
    west,
    north,
    east,
    // ~55 km: past this a fitted view makes each boundary a speck, so
    // the UI leans on the always-visible status dots + tap-to-fly rows
    // and says the fields are far apart instead of pretending otherwise.
    wide: north - south > 0.5 || east - west > 0.5,
  };
}
