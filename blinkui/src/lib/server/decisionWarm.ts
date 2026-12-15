// Server-side decision warm-up (r13).
//
// Why: the cold decision waits on external sources (measured 2026-12-15:
// weather 1.1-1.8 s typical, soil map 8.7-12.5 s when it answers). The
// r11 warm on field creation used only lat/lon/area, so its cache key
// never matched the dashboard's key (crop + planting date + polygon +
// measurement fingerprint) and the first dashboard open still paid the
// full cold cost. This helper warms with the exact parameters the
// dashboard will ask for, fire-and-forget: the cached copy carries its
// declared age/TTL when served, and a warm failure changes nothing the
// user sees (the dashboard fetch then does the cold call itself).
import { parseFieldCrop } from '@/lib/flow';
import { latestMeasurement } from '@/lib/fieldMeasurement';
import { fetchLiveDecisionFromPython } from '@/lib/pythonBridgeClient';

export interface WarmableField {
  latitude: number;
  longitude: number;
  areaFeddan?: number | null;
  polygon?: unknown;
  wizard?: unknown;
}

function validPolygon(raw: unknown): [number, number][] | undefined {
  if (!Array.isArray(raw) || raw.length < 3 || raw.length > 500) return undefined;
  const points: [number, number][] = [];
  for (const pair of raw) {
    if (
      !Array.isArray(pair) || pair.length !== 2 ||
      typeof pair[0] !== 'number' || !Number.isFinite(pair[0]) ||
      typeof pair[1] !== 'number' || !Number.isFinite(pair[1])
    ) {
      return undefined;
    }
    points.push([pair[0], pair[1]]);
  }
  return points;
}

/** Exact dashboard decision parameters for an account field record. */
export function decisionParamsForField(field: WarmableField) {
  const { cropId, plantingDate } = parseFieldCrop(field.wizard);
  const wizard =
    field.wizard && typeof field.wizard === 'object'
      ? (field.wizard as Record<string, unknown>)
      : null;
  return {
    lat: field.latitude,
    lon: field.longitude,
    areaFeddan: field.areaFeddan ?? undefined,
    cropId: cropId ?? undefined,
    plantingDate: plantingDate ?? undefined,
    polygonBoundary: validPolygon(field.polygon),
    fieldMeasurement: latestMeasurement(wizard?.fieldMeasurements),
  };
}

/** Fire-and-forget warm; never throws, never blocks the caller. */
export function warmFieldDecision(field: WarmableField | null | undefined): void {
  if (!field) return;
  if (!Number.isFinite(field.latitude) || !Number.isFinite(field.longitude)) return;
  void fetchLiveDecisionFromPython(decisionParamsForField(field)).catch(
    () => undefined
  );
}
