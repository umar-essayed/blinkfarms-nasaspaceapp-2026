import { NextResponse } from 'next/server';
import type { MoistureLayerData, NdviLayerData } from '@/lib/gis';
import { apiErrorBody, createRateLimiter } from '@/lib/server/proxyGuards';
import { requireProxySession } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/gis/layers?layer=ndvi|moisture&lat=<lat>&lon=<lon>
 *
 * Analytical map layers, fetched server-side from keyless public sources
 * (same sources/method as the engine's live-data module):
 * - ndvi: latest low-cloud Sentinel-2 L2A scene over the point via Earth
 *   Search STAC; point NDVI from the actual B04/B08 COG pixels via TiTiler
 *   with scale/offset applied. The raster tiles themselves go through
 *   /api/tiles/ndvi with the returned scene id.
 * - moisture: Open-Meteo modelled soil-moisture point value by depth band.
 *   A weather-model grid value, labelled as such — never a field probe.
 *
 * Failures return status 'unavailable' with a reason; nothing is estimated
 * from crop type, cloud cover, or neighbouring values. In-memory cache:
 * NDVI 6 h, moisture 30 min (declared here, per process).
 */

const UA = 'BlinkFarms/1.0 (field map layers)';
const cache = new Map<string, { expiresAt: number; body: unknown }>();

function cacheGet(key: string): unknown | null {
  const hit = cache.get(key);
  if (!hit || hit.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return hit.body;
}

const MAX_CACHE_ENTRIES = 200;
function cacheSet(key: string, body: unknown, ttlSec: number): void {
  // Bounded per-process cache: evict expired, then oldest-inserted — never
  // clear()-all (one burst would cold-start every other point's layer).
  if (!cache.has(key) && cache.size >= MAX_CACHE_ENTRIES) {
    const t = Date.now();
    cache.forEach((v, k) => { if (v.expiresAt <= t) cache.delete(k); });
    while (cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  cache.delete(key);
  cache.set(key, { expiresAt: Date.now() + ttlSec * 1000, body });
}

async function fetchJson(url: string, init: RequestInit, timeoutMs: number): Promise<any> {
  const res = await fetch(url, {
    ...init,
    headers: { 'User-Agent': UA, Accept: 'application/json', ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
    cache: 'no-store',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const SCL_BAD: Record<number, string> = {
  0: 'no data',
  1: 'saturated',
  3: 'cloud shadow',
  6: 'water',
  8: 'cloud',
  9: 'cloud',
  10: 'thin cirrus',
  11: 'snow/ice',
};

async function titilerPoint(cogUrl: string, lat: number, lon: number): Promise<number | null> {
  const params = new URLSearchParams({ url: cogUrl });
  const data = await fetchJson(
    `https://titiler.xyz/cog/point/${lon},${lat}?${params.toString()}`,
    {},
    15_000,
  );
  const value = Array.isArray(data?.values) ? data.values[0] : null;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

async function ndviLayer(lat: number, lon: number): Promise<NdviLayerData> {
  const source = 'Sentinel-2 L2A · Earth Search STAC · TiTiler';
  const end = new Date();
  const start = new Date(end.getTime() - 45 * 24 * 3600 * 1000);
  const fmt = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');
  let payload: any;
  try {
    payload = await fetchJson(
      'https://earth-search.aws.element84.com/v1/search',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          collections: ['sentinel-2-l2a'],
          intersects: { type: 'Point', coordinates: [lon, lat] },
          datetime: `${fmt(start)}/${fmt(end)}`,
          limit: 10,
          sortby: [{ field: 'properties.datetime', direction: 'desc' }],
        }),
      },
      15_000,
    );
  } catch {
    return { status: 'unavailable', reason: 'scene_search_failed', resolutionM: 10, source };
  }
  const features: any[] = Array.isArray(payload?.features) ? payload.features : [];
  if (features.length === 0) {
    return { status: 'unavailable', reason: 'no_scene_45d', resolutionM: 10, source };
  }
  // Most recent scene under 30% cloud; otherwise most recent, flagged by
  // its real cloud number in the UI.
  const chosen =
    features.find(
      (f) =>
        typeof f?.properties?.['eo:cloud_cover'] === 'number' &&
        f.properties['eo:cloud_cover'] <= 30,
    ) ?? features[0];
  const props = chosen.properties ?? {};
  const assets = chosen.assets ?? {};
  const sceneDate: string | undefined = props.datetime;
  const ageDays = sceneDate
    ? Math.max(0, Math.floor((Date.now() - Date.parse(sceneDate)) / 86_400_000))
    : undefined;

  // Point NDVI from the real pixels. Earth Search COGs have the BOA offset
  // already applied (earthsearch:boa_offset_applied), so reflectance is
  // DN * 0.0001; only scenes without that flag need the -0.1 offset.
  let pointNdvi: number | null = null;
  let pointNote: string | undefined;
  const redHref = assets.red?.href;
  const nirHref = assets.nir?.href;
  if (typeof redHref === 'string' && typeof nirHref === 'string') {
    try {
      const [redDn, nirDn] = await Promise.all([
        titilerPoint(redHref, lat, lon),
        titilerPoint(nirHref, lat, lon),
      ]);
      if (redDn === null || nirDn === null || redDn === 0 || nirDn === 0) {
        pointNote = 'nodata_pixel';
      } else {
        const offset = props['earthsearch:boa_offset_applied'] === true ? 0 : -0.1;
        const red = redDn * 0.0001 + offset;
        const nir = nirDn * 0.0001 + offset;
        if (red < 0 || nir < 0 || nir + red <= 0) {
          pointNote = 'negative_reflectance';
        } else {
          const value = (nir - red) / (nir + red);
          pointNdvi = value >= -1 && value <= 1 ? Math.round(value * 1000) / 1000 : null;
          if (pointNdvi === null) pointNote = 'out_of_range';
        }
      }
      const sclHref = assets.scl?.href;
      if (pointNdvi !== null && typeof sclHref === 'string') {
        const scl = await titilerPoint(sclHref, lat, lon).catch(() => null);
        if (scl !== null && SCL_BAD[Math.trunc(scl)]) {
          pointNote = `pixel_${SCL_BAD[Math.trunc(scl)].replace(/\s/g, '_')}`;
        }
      }
    } catch {
      pointNote = 'point_read_failed';
    }
  } else {
    pointNote = 'no_red_nir_assets';
  }

  return {
    status: 'ok',
    item: chosen.id,
    sceneDate,
    ageDays,
    cloudCoverPct:
      typeof props['eo:cloud_cover'] === 'number' ? props['eo:cloud_cover'] : null,
    platform: typeof props.platform === 'string' ? props.platform : null,
    pointNdvi,
    pointNote,
    resolutionM: 10,
    source,
  };
}

const MOISTURE_BANDS: [string, string][] = [
  ['soil_moisture_0_to_1cm', '0-1'],
  ['soil_moisture_1_to_3cm', '1-3'],
  ['soil_moisture_3_to_9cm', '3-9'],
  ['soil_moisture_9_to_27cm', '9-27'],
  ['soil_moisture_27_to_81cm', '27-81'],
];

async function moistureLayer(lat: number, lon: number): Promise<MoistureLayerData> {
  const source = 'Open-Meteo forecast model (point value)';
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    hourly: MOISTURE_BANDS.map(([key]) => key).join(','),
    forecast_days: '2',
    timezone: 'UTC',
  });
  let data: any;
  try {
    data = await fetchJson(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, {}, 12_000);
  } catch {
    return { status: 'unavailable', reason: 'model_unreachable', source };
  }
  const times: string[] = data?.hourly?.time ?? [];
  if (times.length === 0) return { status: 'unavailable', reason: 'no_model_data', source };
  // Nearest hour to now (times are UTC, no offset suffix).
  const now = Date.now();
  let idx = 0;
  let best = Infinity;
  times.forEach((t, i) => {
    const diff = Math.abs(Date.parse(`${t}Z`) - now);
    if (diff < best) {
      best = diff;
      idx = i;
    }
  });
  const layers = MOISTURE_BANDS.flatMap(([key, depth]) => {
    const value = data.hourly?.[key]?.[idx];
    return typeof value === 'number' && Number.isFinite(value) ? [{ depth, value }] : [];
  });
  if (layers.length === 0) return { status: 'unavailable', reason: 'no_model_data', source };
  return {
    status: 'ok',
    layers,
    observedAt: `${times[idx]}Z`,
    gridLat: typeof data.latitude === 'number' ? data.latitude : undefined,
    gridLon: typeof data.longitude === 'number' ? data.longitude : undefined,
    source,
  };
}

const isRateLimited = createRateLimiter(60);

export async function GET(request: Request) {
  if (isRateLimited(request)) {
    return NextResponse.json(
      {
        ...apiErrorBody('rate_limited', 'Too many requests — retry in a minute.'),
        status: 'unavailable',
        errorDetail: { code: 'rate_limited', message: 'Too many requests — retry in a minute.', retryable: true },
      },
      { status: 429 },
    );
  }
  const gate = await requireProxySession(request, false);
  if (!gate.ok) {
    return NextResponse.json(
      {
        ...apiErrorBody(gate.error, gate.message),
        status: 'unavailable',
        errorDetail: { code: gate.error, message: gate.message, retryable: false },
      },
      { status: gate.status },
    );
  }
  const { searchParams } = new URL(request.url);
  const layer = searchParams.get('layer');
  const latRaw = searchParams.get('lat');
  const lonRaw = searchParams.get('lon');
  // Missing coordinates are invalid, never 0,0 (Number(null) === 0 would
  // silently fetch layers for the Gulf of Guinea).
  const lat = latRaw === null || latRaw.trim() === '' ? NaN : Number(latRaw);
  const lon = lonRaw === null || lonRaw.trim() === '' ? NaN : Number(lonRaw);
  if (
    (layer !== 'ndvi' && layer !== 'moisture') ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return NextResponse.json(
      {
        ...apiErrorBody('invalid_params', 'layer must be ndvi|moisture and lat/lon must be valid coordinates.'),
        status: 'unavailable',
        errorDetail: { code: 'invalid_params', message: 'layer must be ndvi|moisture and lat/lon must be valid coordinates.', retryable: false },
      },
      { status: 400 },
    );
  }
  const key = `${layer}:${lat.toFixed(4)}:${lon.toFixed(4)}`;
  const hit = cacheGet(key);
  if (hit) return NextResponse.json(hit);
  const body = layer === 'ndvi' ? await ndviLayer(lat, lon) : await moistureLayer(lat, lon);
  // Only cache successes; a transient failure must not stick for hours.
  if (body.status === 'ok') cacheSet(key, body, layer === 'ndvi' ? 6 * 3600 : 30 * 60);
  return NextResponse.json(body);
}
