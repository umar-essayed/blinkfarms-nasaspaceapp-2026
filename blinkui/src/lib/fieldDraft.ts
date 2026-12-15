// ==============================================================================
// BlinkFarms — first-field draft (resume after leaving mid-draw)
//
// Drawing a boundary on a phone gets interrupted: calls, lock screen,
// browser back, dead battery. The draft (tapped corners or the confirmed
// polygon, name, crop, planting date, map centre) is kept on THIS device
// only, tagged with its owner so a hand-over never shows one user's
// half-drawn field to another. It is cleared on successful save or when
// the user explicitly discards it. Nothing here is sent to the server.
// Corrupt drafts resolve to "no draft", never to invented points.
// ==============================================================================

import { fieldOwnerKey, isFieldCropId, parsePlantingDate, readAuthProfile } from './flow';

export const FIELD_DRAFT_KEY = 'blinkfarms_field_draft_v1';
/** A draft older than this is stale geography, not a resume. */
export const FIELD_DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface FieldDraft {
  /** Corners tapped so far, in order (may be < 3). */
  points: [number, number][];
  /** Boundary confirmed in the map bar, awaiting the final save. */
  polygon: [number, number][] | null;
  name: string;
  cropId: string | null;
  plantingDate: string | null;
  center: [number, number] | null;
  updatedAt: string;
}

function validPoint(pt: unknown): pt is [number, number] {
  return (
    Array.isArray(pt) &&
    Number.isFinite(pt[0]) &&
    Number.isFinite(pt[1]) &&
    (pt[0] as number) >= -90 &&
    (pt[0] as number) <= 90 &&
    (pt[1] as number) >= -180 &&
    (pt[1] as number) <= 180
  );
}

function validPoints(raw: unknown, min: number): [number, number][] | null {
  if (!Array.isArray(raw) || raw.length < min || raw.length > 64) return null;
  if (!raw.every(validPoint)) return null;
  return raw.map((pt) => [pt[0], pt[1]] as [number, number]);
}

/**
 * Parse a stored draft for `ownerKey`. Returns null for corrupt, stale,
 * empty, or another owner's draft — the caller then starts clean.
 */
export function parseFieldDraft(
  raw: string | null,
  ownerKey: string | null,
  now = new Date()
): FieldDraft | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    if (!p || typeof p !== 'object') return null;
    // Owner tag must match exactly; an untagged draft is not trusted
    // (it could be another user's on a shared device).
    if (!ownerKey || p.owner !== ownerKey) return null;
    const updatedAt = typeof p.updatedAt === 'string' ? p.updatedAt : null;
    if (!updatedAt) return null;
    const age = now.getTime() - new Date(updatedAt).getTime();
    if (!Number.isFinite(age) || age < 0 || age > FIELD_DRAFT_MAX_AGE_MS) return null;
    const points = validPoints(p.points, 0) ?? [];
    const polygon = validPoints(p.polygon, 3);
    const name = typeof p.name === 'string' ? p.name.slice(0, 60) : '';
    const cropId = isFieldCropId(p.cropId) ? p.cropId : null;
    const plantingDate = parsePlantingDate(p.plantingDate, now);
    const center = validPoint(p.center) ? ([p.center[0], p.center[1]] as [number, number]) : null;
    if (points.length === 0 && !polygon && !name && !cropId && !plantingDate) return null;
    return { points, polygon, name, cropId, plantingDate, center, updatedAt };
  } catch {
    return null;
  }
}

export function serializeFieldDraft(draft: FieldDraft, ownerKey: string): string {
  return JSON.stringify({ ...draft, owner: ownerKey });
}

// --- device storage (guarded: private mode degrades to no draft) -------------

export function readFieldDraft(): FieldDraft | null {
  try {
    return parseFieldDraft(localStorage.getItem(FIELD_DRAFT_KEY), fieldOwnerKey(readAuthProfile()));
  } catch {
    return null;
  }
}

export function writeFieldDraft(draft: Omit<FieldDraft, 'updatedAt'>): void {
  const ownerKey = fieldOwnerKey(readAuthProfile());
  if (!ownerKey) return;
  try {
    localStorage.setItem(
      FIELD_DRAFT_KEY,
      serializeFieldDraft({ ...draft, updatedAt: new Date().toISOString() }, ownerKey)
    );
  } catch {
    /* best-effort: the drawing still works for this visit */
  }
}

export function clearFieldDraft(): void {
  try {
    // Only the owner clears their own draft.
    if (readFieldDraft()) localStorage.removeItem(FIELD_DRAFT_KEY);
  } catch {
    /* ignore */
  }
}
