// Place-search parsing (OpenStreetMap Nominatim via /api/geocode).
// Pure and testable: only real returned places with valid coordinates
// survive; nothing is invented when the service fails or finds nothing.

export interface PlaceResult {
  name: string;
  detail: string;
  lat: number;
  lon: number;
}

export function parsePlaceResults(raw: unknown, limit = 5): PlaceResult[] {
  if (!Array.isArray(raw)) return [];
  const out: PlaceResult[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const lat = Number(r.lat);
    const lon = Number(r.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    const display = typeof r.display_name === 'string' ? r.display_name.trim() : '';
    const name =
      (typeof r.name === 'string' && r.name.trim()) ||
      display.split(',')[0]?.trim() ||
      '';
    if (!name) continue;
    out.push({ name, detail: display, lat, lon });
    if (out.length >= limit) break;
  }
  return out;
}

/** A query worth sending: 2–80 chars after trimming. */
export function validPlaceQuery(raw: string | null): string | null {
  const q = (raw ?? '').trim().replace(/\s+/g, ' ');
  return q.length >= 2 && q.length <= 80 ? q : null;
}
