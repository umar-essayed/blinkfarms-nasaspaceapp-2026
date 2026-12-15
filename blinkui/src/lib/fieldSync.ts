// ==============================================================================
// BlinkFarms — field identity & sync contract (round 11)
//
// One field, one identity: the account record id. The device copy
// (localStorage, flow.ts) mirrors a server record and carries its id;
// name+polygon matching is legacy migration only, never identity.
//
// Boot rule (dashboard, chat, fields, map, profile all use it):
//   1. Device field tagged to the signed-in user → that field, refreshed
//      from its server record when the account list is reachable. If the
//      record is confirmed gone (deleted on another device) the device
//      copy + its wizard answers are cleaned — no ghost field.
//   2. Else the most recently updated account field → adopted (written
//      to the device slot when the slot is free or already ours).
//   3. Else a labelled sample — only when the account is CONFIRMED to
//      have no fields, or the list is unreachable (offline: sample is
//      labelled, never presented as the user's land).
// A device field tagged to ANOTHER user is never displayed, never
// overwritten and never erased by this session: the account field (if
// any) is shown in memory only and the slot stays theirs. An explicit
// sample selection is respected only while the user also has their own
// device field (deliberate switch); a leftover sample selection with no
// own field does not hide their account fields.
// Legacy untagged device fields: claimed when they match an account
// record or the account is confirmed empty; shown as-is while offline;
// never overwritten by adoption while unmatched.
//
// Saving a boundary is ONE step: server first (validation + derived
// area), then the device copy with the account id. A client-generated
// id makes retries idempotent — a lost response never duplicates.
// Deleting is server first, then device copy + wizard answers; server
// conversations/plans are unlinked (field_id → NULL) and retained.
// ==============================================================================

import { accountApi, type AccountField } from './accountClient';
import {
  calculatePolygonAreaFeddan,
  polygonCentroid,
  validatePolygonBoundary,
  type LatLon,
} from './fieldPresets';
import {
  clearCustomField,
  fieldOwnerKey,
  parseAccountRotationWizard,
  parseFieldCrop,
  readAuthProfile,
  readCustomAccountId,
  readCustomField,
  readCustomName,
  readFieldOwner,
  readSelectedPresetId,
  rotationWizardFieldKey,
  rotationWizardStorageKey,
  saveFieldSelection,
} from './flow';

export type { AccountField };

export interface DeviceFieldState {
  kind: 'none' | 'corrupt' | 'ok';
  /** Owner tag on the slot; null = legacy untagged / empty slot. */
  ownerTag: string | null;
  accountFieldId: string | null;
  name: string | null;
  polygon: LatLon[] | null;
  cropId: string | null;
  plantingDate: string | null;
  storedAreaFeddan: number | null;
}

export function readDeviceFieldState(): DeviceFieldState {
  const stored = readCustomField();
  const base = {
    ownerTag: readFieldOwner(),
    accountFieldId: readCustomAccountId(),
    name: readCustomName(),
  };
  if (stored.kind !== 'ok') {
    return {
      ...base, kind: stored.kind, polygon: null,
      cropId: null, plantingDate: null, storedAreaFeddan: null,
    };
  }
  return {
    ...base,
    kind: 'ok',
    name: stored.field.name,
    accountFieldId: stored.field.accountFieldId ?? base.accountFieldId,
    polygon: stored.field.polygon,
    cropId: stored.field.cropId,
    plantingDate: stored.field.plantingDate,
    storedAreaFeddan: stored.field.storedAreaFeddan,
  };
}

/** True while the device slot is tagged to a different user. */
export function deviceSlotIsOthers(): boolean {
  const tag = readFieldOwner();
  return tag !== null && tag !== currentOwnerKey();
}

export function currentOwnerKey(): string | null {
  return fieldOwnerKey(readAuthProfile());
}

export function accountPolygon(field: AccountField): LatLon[] | null {
  return Array.isArray(field.polygon) && field.polygon.length >= 3
    ? (field.polygon as LatLon[])
    : null;
}

/** Most recently updated account field (list order is not trusted). */
export function newestAccountField(fields: AccountField[]): AccountField | null {
  if (!fields.length) return null;
  return [...fields].sort((a, b) =>
    String(b.updatedAt).localeCompare(String(a.updatedAt)) ||
    String(b.createdAt).localeCompare(String(a.createdAt)))[0];
}

export type BootDecision =
  | {
      kind: 'device';
      device: DeviceFieldState;
      /** Server record for this device field, when confirmed/linked. */
      accountField: AccountField | null;
      /** Rewrite the device copy from the server record / claim legacy. */
      refreshDevice: boolean;
    }
  | {
      kind: 'account';
      field: AccountField;
      /** False when the device slot belongs to someone else (or holds an
       *  unmatched legacy field): show in memory, never overwrite. */
      writeDevice: boolean;
      clearGhost: boolean;
    }
  | {
      kind: 'sample';
      presetId: string | null;
      clearGhost: boolean;
      /** True only when the account list answered with zero fields. */
      confirmedNoFields: boolean;
    }
  | { kind: 'none'; clearGhost: boolean; confirmedNoFields: boolean };

export function resolveBootField(input: {
  device: DeviceFieldState;
  selectedPresetId: string | null;
  ownerKey: string | null;
  /** null = unknown (offline / timeout / 401): never treated as empty. */
  accountFields: AccountField[] | null;
  /** Dashboard falls back to a labelled sample; chat to no field. */
  allowSampleFallback: boolean;
}): BootDecision {
  const { device, selectedPresetId, ownerKey, accountFields } = input;
  const known = accountFields !== null;
  const newest = known ? newestAccountField(accountFields) : null;
  const confirmedNoFields = known && accountFields.length === 0;
  const explicitSample =
    selectedPresetId !== null && selectedPresetId !== 'custom'
      ? selectedPresetId
      : null;

  const relation: 'own' | 'other' | 'legacy' | 'empty' =
    device.kind === 'none' && !device.accountFieldId && !device.ownerTag
      ? 'empty'
      : device.ownerTag === null
        ? 'legacy'
        : ownerKey !== null && device.ownerTag === ownerKey
          ? 'own'
          : 'other';

  const fallback = (clearGhost: boolean): BootDecision => {
    if (explicitSample || input.allowSampleFallback) {
      return {
        kind: 'sample',
        presetId: explicitSample,
        clearGhost,
        confirmedNoFields,
      };
    }
    return { kind: 'none', clearGhost, confirmedNoFields };
  };
  const adoptNewest = (writeDevice: boolean, clearGhost: boolean): BootDecision =>
    newest
      ? { kind: 'account', field: newest, writeDevice, clearGhost }
      : fallback(clearGhost);

  // Another user's slot: invisible, untouchable. Their sample selection
  // does not bind this user either when this account has real fields.
  if (relation === 'other') {
    if (newest) return { kind: 'account', field: newest, writeDevice: false, clearGhost: false };
    return fallback(false);
  }

  // Corrupt device data (ours/legacy): clean it, then account/sample.
  if (device.kind === 'corrupt') {
    return adoptNewest(true, true);
  }

  const hasDeviceField = device.kind === 'ok' || device.accountFieldId !== null;

  if (hasDeviceField && relation === 'own') {
    // Deliberate sample switch while own field exists: respect it.
    if (explicitSample) {
      return { kind: 'sample', presetId: explicitSample, clearGhost: false, confirmedNoFields };
    }
    if (known && device.accountFieldId) {
      const match = accountFields.find((f) => f.id === device.accountFieldId);
      if (!match) {
        // Deleted on another device: ghost cleanup, then next field.
        return adoptNewest(true, true);
      }
      return { kind: 'device', device, accountField: match, refreshDevice: true };
    }
    if (known && !device.accountFieldId && device.polygon) {
      // Legacy device-only copy: link by exact boundary once, then the
      // id is identity forever after.
      const match = accountFields.find((f) => {
        const p = accountPolygon(f);
        return p !== null && JSON.stringify(p) === JSON.stringify(device.polygon);
      });
      if (match) {
        return { kind: 'device', device, accountField: match, refreshDevice: true };
      }
      // Genuinely device-only: keep showing it; next save/wizard syncs it.
      return { kind: 'device', device, accountField: null, refreshDevice: false };
    }
    // Offline/unknown: the owned device copy is the best truth available.
    return { kind: 'device', device, accountField: null, refreshDevice: false };
  }

  if (hasDeviceField && relation === 'legacy') {
    if (known && device.polygon) {
      const match = accountFields.find((f) => {
        const p = accountPolygon(f);
        return p !== null && JSON.stringify(p) === JSON.stringify(device.polygon);
      });
      if (match) {
        if (explicitSample) {
          return { kind: 'sample', presetId: explicitSample, clearGhost: false, confirmedNoFields };
        }
        // Claim + link the legacy copy to its server record.
        return { kind: 'device', device, accountField: match, refreshDevice: true };
      }
    }
    if (confirmedNoFields) {
      // Nobody else's account field exists to contradict it: claim it.
      if (explicitSample) {
        return { kind: 'sample', presetId: explicitSample, clearGhost: false, confirmedNoFields };
      }
      return { kind: 'device', device, accountField: null, refreshDevice: true };
    }
    if (!known) {
      // Offline legacy behaviour: show it (it predates owner tagging).
      if (explicitSample) {
        return { kind: 'sample', presetId: explicitSample, clearGhost: false, confirmedNoFields };
      }
      return { kind: 'device', device, accountField: null, refreshDevice: false };
    }
    // Account has fields, legacy copy matches none: it may be another
    // user's pre-tagging field. Show the account field in memory and
    // leave the legacy copy untouched.
    return adoptNewest(false, false);
  }

  // No device field: account wins over any leftover sample selection.
  if (newest) return { kind: 'account', field: newest, writeDevice: true, clearGhost: false };
  return fallback(false);
}

/** Fetch account fields; null = unknown (never read as "no fields"). */
export async function fetchAccountFields(
  timeoutMs = 6000
): Promise<AccountField[] | null> {
  try {
    const result = await Promise.race([
      accountApi.listFields(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!result || result.status !== 200 || !Array.isArray(result.data.fields)) {
      return null;
    }
    return result.data.fields;
  } catch {
    return null;
  }
}

// --- device-copy writes ------------------------------------------------------

function writeWizardAnswersForField(field: AccountField): void {
  try {
    const accountKey = rotationWizardStorageKey(
      rotationWizardFieldKey({ accountFieldId: field.id }));
    const fromServer = parseAccountRotationWizard(field.wizard);
    if (fromServer) {
      localStorage.setItem(accountKey, JSON.stringify({
        answers: fromServer,
        priorities: field.priorities ?? null,
        overrides: null,
      }));
      return;
    }
    // Migrate legacy name+polygon answers onto the id key once.
    if (!localStorage.getItem(accountKey)) {
      const legacyKey = rotationWizardStorageKey(rotationWizardFieldKey({
        name: field.name, polygon: field.polygon,
      }));
      const legacy = localStorage.getItem(legacyKey);
      if (legacy) localStorage.setItem(accountKey, legacy);
    }
  } catch {
    /* wizard device copy is best-effort; server record is the truth */
  }
}

/**
 * Mirror an account field into the device slot. Returns false when the
 * slot belongs to another user (nothing written).
 */
export function adoptAccountFieldToDevice(field: AccountField): boolean {
  const polygon = accountPolygon(field);
  const { cropId, plantingDate } = parseFieldCrop(field.wizard);
  const ok = saveFieldSelection({
    name: field.name,
    polygon,
    areaFeddan:
      field.areaFeddan ??
      (polygon ? Number(calculatePolygonAreaFeddan(polygon).toFixed(2)) : null),
    cropId,
    plantingDate,
    accountFieldId: field.id,
  });
  if (ok) writeWizardAnswersForField(field);
  return ok;
}

/** Remove wizard answers for a field identity (account + legacy keys). */
export function clearWizardAnswersForField(input: {
  accountFieldId?: string | null;
  name?: string | null;
  polygon?: unknown;
  presetId?: string | null;
}): void {
  try {
    localStorage.removeItem(rotationWizardStorageKey(
      rotationWizardFieldKey({ accountFieldId: input.accountFieldId })));
    localStorage.removeItem(rotationWizardStorageKey(rotationWizardFieldKey({
      presetId: input.presetId, name: input.name, polygon: input.polygon,
    })));
  } catch {
    /* ignore */
  }
}

/** Erase the device copy and its wizard answers (own/legacy slot only). */
export function clearDeviceFieldAndWizard(device?: DeviceFieldState): boolean {
  const state = device ?? readDeviceFieldState();
  const cleared = clearCustomField();
  if (cleared) {
    clearWizardAnswersForField({
      accountFieldId: state.accountFieldId,
      name: state.name,
      polygon: state.polygon,
    });
  }
  return cleared;
}

/**
 * Apply a boot decision's storage side effects: ghost cleanup, adoption,
 * server refresh / legacy claim. Page state is the caller's job.
 */
export function applyBootDecision(decision: BootDecision): void {
  if (decision.kind === 'account') {
    if (decision.clearGhost) clearDeviceFieldAndWizard();
    if (decision.writeDevice) adoptAccountFieldToDevice(decision.field);
    return;
  }
  if (decision.kind === 'device') {
    if (!decision.refreshDevice) return;
    if (decision.accountField) {
      adoptAccountFieldToDevice(decision.accountField);
    } else if (decision.device.polygon) {
      // Claim a legacy copy for the signed-in user (owner tag only;
      // contents unchanged).
      saveFieldSelection({
        name: decision.device.name || 'حقلّي',
        polygon: decision.device.polygon,
        areaFeddan: decision.device.storedAreaFeddan,
        cropId: decision.device.cropId,
        plantingDate: decision.device.plantingDate,
        accountFieldId: decision.device.accountFieldId,
      });
    }
    return;
  }
  if (decision.clearGhost) clearDeviceFieldAndWizard();
}

/** One-call boot: read device + account, resolve, apply side effects. */
export async function bootFieldSelection(input: {
  allowSampleFallback: boolean;
}): Promise<{ decision: BootDecision; accountFields: AccountField[] | null }> {
  const device = readDeviceFieldState();
  const accountFields = await fetchAccountFields();
  const decision = resolveBootField({
    device,
    selectedPresetId: readSelectedPresetId(),
    ownerKey: currentOwnerKey(),
    accountFields,
    allowSampleFallback: input.allowSampleFallback,
  });
  applyBootDecision(decision);
  return { decision, accountFields };
}

// --- saving a boundary: server first, then device ----------------------------

export class FieldSaveError extends Error {
  code: string;
  status: number;
  constructor(code: string, status = 0) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export function fieldSaveErrorMessage(err: unknown, ar: boolean): string {
  const code = err instanceof FieldSaveError ? err.code : 'network';
  if (code === 'self_intersecting' || code === 'invalid_polygon') {
    return ar
      ? 'الحدود متقاطعة مع نفسها — عدّل النقط وحاول تاني. ما اتحفظش حاجة.'
      : 'The boundary crosses itself — fix the points and retry. Nothing was saved.';
  }
  if (code === 'field_not_found') {
    return ar
      ? 'الحقل ده ما بقاش موجود في حسابك — ما اتحفظش حاجة.'
      : 'This field no longer exists in your account — nothing was saved.';
  }
  return ar
    ? 'ما اتحفظش — جرّب تاني. الرسم لسه قدامك.'
    : 'Not saved — retry. Your drawing is still here.';
}

/** Client-generated id: one per save intent, reused across retries. */
export function newClientFieldId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `field-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  }
}

/**
 * Save a drawn boundary in one step. Existing account field → PATCH by
 * id (wizard blob untouched unless explicitly passed, so crop/date and
 * rotation answers survive a boundary edit). New field → POST with the
 * caller's client id, so a retry after a lost response returns the same
 * record instead of a duplicate. Only after the server confirms (with
 * its derived area) is the device copy written. Throws FieldSaveError;
 * on throw nothing was written on the device.
 */
export async function saveBoundaryToAccount(input: {
  polygon: LatLon[];
  name: string;
  accountFieldId?: string | null;
  clientFieldId?: string;
  cropId?: string | null;
  plantingDate?: string | null;
  /** Full wizard blob to store; omit on boundary edit to keep server's. */
  wizard?: Record<string, unknown>;
}): Promise<AccountField> {
  const validation = validatePolygonBoundary(input.polygon);
  if (!validation.valid) {
    throw new FieldSaveError(
      validation.error === 'self_intersecting' ? 'self_intersecting' : 'invalid_polygon');
  }
  const ring = validation.ring;
  const centre = polygonCentroid(ring);
  const latitude = centre ? centre[0] : ring[0][0];
  const longitude = centre ? centre[1] : ring[0][1];

  let field: AccountField | undefined;
  if (input.accountFieldId) {
    const { status, data } = await accountApi.updateField(input.accountFieldId, {
      name: input.name,
      latitude,
      longitude,
      polygon: ring,
      ...(input.wizard !== undefined ? { wizard: input.wizard } : {}),
    }).catch(() => { throw new FieldSaveError('network'); });
    if (status === 404) throw new FieldSaveError('field_not_found', 404);
    if (status !== 200 || !data.field) {
      throw new FieldSaveError(data.error || 'save_failed', status);
    }
    field = data.field;
  } else {
    const { status, data } = await accountApi.createField({
      id: input.clientFieldId || newClientFieldId(),
      name: input.name,
      latitude,
      longitude,
      polygon: ring,
      wizard: input.wizard ?? {
        currentCropId: input.cropId ?? null,
        plantingDate: input.plantingDate ?? null,
      },
    }).catch(() => { throw new FieldSaveError('network'); });
    if (status !== 201 && status !== 200) {
      throw new FieldSaveError(data.error || 'save_failed', status);
    }
    field = data.field;
  }
  if (!field) throw new FieldSaveError('save_failed');
  adoptAccountFieldToDevice(field);
  return field;
}

// --- deleting: server first, then device -------------------------------------

/**
 * Delete a field everywhere. Server first (owner-scoped; conversations
 * and plans are unlinked and retained server-side). 404 means it is
 * already gone — cleanup still runs so no ghost remains. Only after the
 * server confirms are the device copy (when it mirrors this field) and
 * the wizard answers erased. Throws FieldSaveError when the server
 * delete fails; then nothing local is touched.
 */
export async function deleteFieldEverywhere(field: {
  id: string;
  name: string;
  polygon?: unknown;
}): Promise<{ unlinkedConversations: number; unlinkedPlans: number }> {
  const { status, data } = await accountApi.deleteField(field.id)
    .catch(() => { throw new FieldSaveError('network'); });
  if (status !== 200 && status !== 404) {
    throw new FieldSaveError(data.error || 'delete_failed', status);
  }
  const device = readDeviceFieldState();
  const deviceMirrors =
    device.accountFieldId === field.id ||
    (device.kind === 'ok' &&
      device.name === field.name &&
      Array.isArray(field.polygon) &&
      JSON.stringify(device.polygon) === JSON.stringify(field.polygon));
  if (deviceMirrors) clearDeviceFieldAndWizard(device);
  clearWizardAnswersForField({
    accountFieldId: field.id, name: field.name, polygon: field.polygon,
  });
  return {
    unlinkedConversations: data.unlinkedConversations ?? 0,
    unlinkedPlans: data.unlinkedPlans ?? 0,
  };
}
