// Browser client for scouting pins (r14). Same session/CSRF contract as
// accountClient; kept in its own module so the slice touches no shared
// client file. Creation carries an Idempotency-Key per (payload) attempt:
// a double-tap or a retry after a lost response replays the first pin.
import { csrfHeaders } from './accountClient';
import {
  SCOUTING_PHOTO_MAX_BYTES,
  type ScoutingPin,
} from './scoutingPins';

export type { ScoutingPin };

interface PinResponse {
  success: boolean;
  pin?: ScoutingPin;
  pins?: ScoutingPin[];
  error?: string;
  distanceToFieldM?: number;
  idempotentReplay?: boolean;
}

async function api(
  path: string, init: RequestInit = {}
): Promise<{ status: number; data: PinResponse }> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...csrfHeaders(), ...(init.headers || {}) },
  });
  const data = (await res.json().catch(() => ({}))) as PinResponse;
  return { status: res.status, data };
}

const pendingCreate = new Map<string, { fingerprint: string; key: string }>();

function idempotencyHeaders(scope: string, payload: unknown): Record<string, string> {
  const fingerprint = JSON.stringify(payload);
  const pending = pendingCreate.get(scope);
  if (pending && pending.fingerprint === fingerprint) {
    return { 'Idempotency-Key': pending.key };
  }
  const key = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `k-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  pendingCreate.set(scope, { fingerprint, key });
  return { 'Idempotency-Key': key };
}

const pinsPath = (fieldId: string) =>
  `/api/fields/${encodeURIComponent(fieldId)}/scouting-pins`;
const pinPath = (fieldId: string, pinId: string) =>
  `${pinsPath(fieldId)}/${encodeURIComponent(pinId)}`;

export interface ScoutingPinDraft {
  latitude: number;
  longitude: number;
  note: string;
  /** YYYY-MM-DD from the date input, or null for "now". */
  observedAt: string | null;
}

export const scoutingApi = {
  list: (fieldId: string) => api(pinsPath(fieldId)),
  create: async (fieldId: string, draft: ScoutingPinDraft) => {
    const scope = `scouting_pin.create:${fieldId}`;
    const result = await api(pinsPath(fieldId), {
      method: 'POST',
      headers: idempotencyHeaders(scope, draft),
      body: JSON.stringify(draft),
    });
    if (result.status >= 200 && result.status < 300) pendingCreate.delete(scope);
    return result;
  },
  update: (
    fieldId: string, pinId: string,
    patch: Partial<{ note: string; observedAt: string }>,
  ) => api(pinPath(fieldId, pinId), { method: 'PATCH', body: JSON.stringify(patch) }),
  remove: (fieldId: string, pinId: string) =>
    api(pinPath(fieldId, pinId), { method: 'DELETE' }),
  uploadPhoto: async (fieldId: string, pinId: string, file: Blob) => {
    const form = new FormData();
    form.append('file', file, 'photo.jpg');
    const res = await fetch(`${pinPath(fieldId, pinId)}/photo`, {
      method: 'POST',
      headers: { ...csrfHeaders() },
      body: form,
    });
    const data = (await res.json().catch(() => ({}))) as PinResponse;
    return { status: res.status, data };
  },
  removePhoto: (fieldId: string, pinId: string) =>
    api(`${pinPath(fieldId, pinId)}/photo`, { method: 'DELETE' }),
  photoUrl: (fieldId: string, pin: ScoutingPin) =>
    `${pinPath(fieldId, pin.id)}/photo?v=${encodeURIComponent(pin.photoUpdatedAt || '')}`,
};

/**
 * Downscale a phone photo before upload: max 1280px on the long side,
 * JPEG. A 12MP original becomes a few hundred KB — under the server cap
 * and kind to a rural connection. If the browser cannot decode the file
 * (e.g. HEIC on some Androids), the original is returned only when it is
 * already an allowed type under the cap; otherwise the caller shows the
 * honest error instead of uploading something the server will reject.
 */
export async function preparePhotoForUpload(file: File): Promise<Blob | null> {
  const allowedOriginal = () =>
    ['image/jpeg', 'image/png', 'image/webp'].includes(file.type) &&
    file.size <= SCOUTING_PHOTO_MAX_BYTES
      ? file
      : null;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.type === 'image/jpeg' && file.size <= SCOUTING_PHOTO_MAX_BYTES) {
      bitmap.close();
      return file;
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return allowedOriginal();
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.82));
    if (blob && blob.size <= SCOUTING_PHOTO_MAX_BYTES) return blob;
    return allowedOriginal();
  } catch {
    return allowedOriginal();
  }
}
