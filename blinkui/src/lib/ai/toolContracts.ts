// ==============================================================================
// BlinkFarms — Agent tool contracts (r9 tools slice).
//
// Single source of truth for every tool exposed to the chat model:
// name, argument schema (types / enums / numeric bounds / string bounds),
// timeout, mutability and idempotency. executeAgentTool validates model
// supplied arguments against these contracts BEFORE any execution, so a
// weak/inventing model cannot smuggle unknown tools, unknown fields, wrong
// types, impossible numbers, URLs, or path-traversal strings into a tool.
//
// Pure module (no imports) so it is unit-testable offline like
// deterministicChat/chatOrchestrator. Full inventory: docs/TOOL_CONTRACTS.md.
// ==============================================================================

export type ToolDataStatus = 'ok' | 'degraded' | 'unavailable' | 'error';

export interface ToolErrorBody {
  code: string;
  message: string;
  retryable: boolean;
  details?: string[];
}

/** Structured error envelope used by every tool failure path. */
export function toolErrorBody(
  code: string,
  message: string,
  opts: { retryable?: boolean; details?: string[] } = {}
): ToolErrorBody {
  return {
    code,
    message,
    retryable: opts.retryable ?? false,
    ...(opts.details && opts.details.length ? { details: opts.details.slice(0, 12) } : {}),
  };
}

/**
 * Result meta attached to every tool output: data status, provenance,
 * generation time and units. `observationDate` is only set when the tool
 * actually observed something dated; it is never the generation time.
 */
export interface ToolMeta {
  dataStatus: ToolDataStatus;
  provenance: string;
  generatedAt: string;
  observationDate: string | null;
  units: Record<string, string>;
  contextSource?: 'client_supplied_unverified' | 'none';
  droppedContextFields?: string[];
}

export function toolMeta(
  dataStatus: ToolDataStatus,
  provenance: string,
  units: Record<string, string> = {},
  extra: Partial<ToolMeta> = {}
): ToolMeta {
  return {
    dataStatus,
    provenance,
    generatedAt: new Date().toISOString(),
    observationDate: null,
    units,
    ...extra,
  };
}

export type ArgSpec =
  | { type: 'string'; required?: boolean; enum?: readonly string[]; maxLength?: number; pattern?: RegExp }
  | { type: 'number'; required?: boolean; min: number; max: number }
  | { type: 'boolean'; required?: boolean };

export interface ToolContract {
  name: string;
  /** local = computed in-process; engine = Python engine call; proposal = no persistence. */
  kind: 'local' | 'engine' | 'proposal';
  /** All current tools are read-only or proposal-only; none mutate state. */
  mutating: false;
  /** Safe to retry: no side effects, same inputs give the same class of result. */
  idempotent: true;
  timeoutMs: number;
  args: Record<string, ArgSpec>;
}

const CROP_NAME: ArgSpec = { type: 'string', required: true, maxLength: 60 };
const WATER_CUT: ArgSpec = { type: 'number', min: 0, max: 100 };
const HEATWAVE: ArgSpec = { type: 'number', min: -5, max: 15 };

export const TOOL_CONTRACTS: Record<string, ToolContract> = {
  simulate_crop_scenario: {
    name: 'simulate_crop_scenario', kind: 'local', mutating: false, idempotent: true, timeoutMs: 2_000,
    args: {
      crop_name: CROP_NAME,
      salinity_level: { type: 'string', enum: ['low', 'normal', 'moderate', 'severe'] },
      water_availability_percent: { type: 'number', min: 0, max: 100 },
    },
  },
  run_topsis_rotation_optimizer: {
    name: 'run_topsis_rotation_optimizer', kind: 'engine', mutating: false, idempotent: true, timeoutMs: 15_000,
    args: {
      primary_goal: { type: 'string', required: true, enum: ['balanced', 'water_saving', 'profit', 'soil_health'] },
      water_cut_percent: WATER_CUT,
      heatwave_c: HEATWAVE,
    },
  },
  fetch_nasa_drought_telemetry: {
    name: 'fetch_nasa_drought_telemetry', kind: 'engine', mutating: false, idempotent: true, timeoutMs: 15_000,
    args: { include_14day_forecast: { type: 'boolean' } },
  },
  query_ithmar_knowledge_base: {
    name: 'query_ithmar_knowledge_base', kind: 'local', mutating: false, idempotent: true, timeoutMs: 2_000,
    args: {
      crop_name: CROP_NAME,
      topic: {
        type: 'string', required: true,
        enum: ['planting_window', 'fertilization_schedule', 'pests_and_diseases', 'economic_roi', 'all'],
      },
    },
  },
  update_field_parameters: {
    name: 'update_field_parameters', kind: 'proposal', mutating: false, idempotent: true, timeoutMs: 2_000,
    args: {
      area_feddan: { type: 'number', min: 0.01, max: 1_000_000 },
      irrigation_type: {
        type: 'string',
        enum: ['تنقيط', 'غمر', 'رش', 'بيفوت', 'Drip', 'Flood', 'Sprinkler', 'Center Pivot'],
      },
      previous_crop: { type: 'string', maxLength: 60 },
      soil_type: { type: 'string', maxLength: 60 },
    },
  },
  explain_crop_decision_xai: {
    name: 'explain_crop_decision_xai', kind: 'engine', mutating: false, idempotent: true, timeoutMs: 8_000,
    args: { crop_name: CROP_NAME },
  },
  simulate_what_if_scenario: {
    name: 'simulate_what_if_scenario', kind: 'engine', mutating: false, idempotent: true, timeoutMs: 8_000,
    args: {
      water_cut_percent: WATER_CUT,
      heatwave_c: HEATWAVE,
      alternate_crop: { type: 'string', maxLength: 60 },
    },
  },
  get_smart_irrigation_prescription: {
    name: 'get_smart_irrigation_prescription', kind: 'engine', mutating: false, idempotent: true, timeoutMs: 8_000,
    args: {
      irrigation_type: {
        type: 'string',
        enum: ['drip', 'flood', 'sprinkler', 'pivot', 'تنقيط', 'غمر', 'رش', 'بيفوت',
          'Drip', 'Flood', 'Sprinkler', 'Center Pivot'],
      },
    },
  },
  compute_field_intelligence_score: {
    name: 'compute_field_intelligence_score', kind: 'engine', mutating: false, idempotent: true, timeoutMs: 8_000,
    args: {},
  },
  fetch_5year_field_history: {
    name: 'fetch_5year_field_history', kind: 'engine', mutating: false, idempotent: true, timeoutMs: 12_000,
    args: {},
  },
};

export const KNOWN_TOOL_NAMES = Object.keys(TOOL_CONTRACTS);

const CONTROL_OR_URL = /[\u0000-\u001f\u007f]|https?:\/\/|www\./i;
const TRAVERSAL = /(^|[\s/\\])\.\.([/\\]|$)|[\\]/;

export type ToolCallValidation =
  | { ok: true; contract: ToolContract; args: Record<string, unknown> }
  | { ok: false; error: ToolErrorBody };

/**
 * Validate a model-proposed tool call. Unknown tool, non-object args,
 * unknown fields, missing required fields, wrong types (no silent coercion
 * of "50" to 50 or "true" to true), out-of-range numbers, over-long or
 * URL/traversal-bearing strings are all rejected; nothing executes.
 */
export function validateToolCall(toolName: unknown, rawArgs: unknown): ToolCallValidation {
  if (typeof toolName !== 'string' || !Object.prototype.hasOwnProperty.call(TOOL_CONTRACTS, toolName)) {
    return {
      ok: false,
      error: toolErrorBody('unknown_tool',
        `Unknown tool "${typeof toolName === 'string' ? toolName.slice(0, 64) : typeof toolName}". ` +
        `Known tools: ${KNOWN_TOOL_NAMES.join(', ')}. Nothing was executed.`),
    };
  }
  const contract = TOOL_CONTRACTS[toolName];
  if (rawArgs === undefined || rawArgs === null) rawArgs = {};
  if (typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return { ok: false, error: toolErrorBody('invalid_arguments', 'Tool arguments must be a JSON object.') };
  }
  const input = rawArgs as Record<string, unknown>;
  const details: string[] = [];
  const args: Record<string, unknown> = {};

  for (const key of Object.keys(input)) {
    if (!Object.prototype.hasOwnProperty.call(contract.args, key)) {
      details.push(`unknown field "${key.slice(0, 64)}" is not in the ${toolName} schema`);
    }
  }
  for (const [key, spec] of Object.entries(contract.args)) {
    const value = input[key];
    if (value === undefined || value === null) {
      if (spec.required) details.push(`"${key}" is required`);
      continue;
    }
    if (spec.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        details.push(`"${key}" must be a finite number, got ${typeof value}`);
      } else if (value < spec.min || value > spec.max) {
        details.push(`"${key}"=${value} is outside the allowed range [${spec.min}, ${spec.max}]`);
      } else {
        args[key] = value;
      }
    } else if (spec.type === 'boolean') {
      if (typeof value !== 'boolean') details.push(`"${key}" must be a boolean, got ${typeof value}`);
      else args[key] = value;
    } else {
      if (typeof value !== 'string') {
        details.push(`"${key}" must be a string, got ${typeof value}`);
        continue;
      }
      const trimmed = value.trim();
      if (!trimmed) {
        if (spec.required) details.push(`"${key}" must not be empty`);
        continue;
      }
      if (trimmed.length > (spec.maxLength ?? 160)) {
        details.push(`"${key}" exceeds ${spec.maxLength ?? 160} characters`);
      } else if (CONTROL_OR_URL.test(trimmed) || TRAVERSAL.test(trimmed)) {
        details.push(`"${key}" contains a URL, control character, or path separator and was rejected`);
      } else if (spec.enum && !spec.enum.includes(trimmed)) {
        details.push(`"${key}" must be one of: ${spec.enum.join(', ')}`);
      } else if (spec.pattern && !spec.pattern.test(trimmed)) {
        details.push(`"${key}" has an invalid format`);
      } else {
        args[key] = trimmed;
      }
    }
  }
  if (details.length) {
    return {
      ok: false,
      error: toolErrorBody('invalid_arguments',
        `Invalid arguments for ${toolName}; nothing was executed.`, { details }),
    };
  }
  return { ok: true, contract, args };
}

// ---------------------------------------------------------------------------
// Field context: client-supplied and therefore unverified. Impossible values
// are dropped (treated as unavailable, named in droppedContextFields) rather
// than clamped into a different field or fed to the engine.
// ---------------------------------------------------------------------------
export const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const CONTEXT_NUMBER_RANGES: Record<string, [number, number]> = {
  lat: [-90, 90],
  lon: [-180, 180],
  areaFeddan: [0.01, 1_000_000],
  ecSalinity: [0, 30],
  thetaFc: [0.01, 1],
  thetaCurrent: [0, 1],
  thetaWp: [0, 1],
  thetaRoot: [0, 1],
  zrM: [0.05, 3],
  currentNDVI: [-1, 1],
  currentESI: [0, 1],
  canopyTempAnomalyC: [-30, 30],
  savi: [-1, 1],
  fc: [0, 1],
  socGKg: [0, 200],
  flashDroughtCount: [0, 100],
  tempAnomaly: [-30, 30],
};
const CONTEXT_STRING_FIELDS = [
  'fieldName', 'previousCrop', 'soilType', 'salinityRiskLevel',
  'irrigationType', 'currentCropId',
] as const;

export function sanitizeToolContext(raw: unknown): {
  context: Record<string, any>;
  dropped: string[];
} {
  const context: Record<string, any> = {};
  const dropped: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { context, dropped };
  const src = raw as Record<string, any>;

  for (const [key, [min, max]] of Object.entries(CONTEXT_NUMBER_RANGES)) {
    const v = src[key];
    if (v === undefined || v === null) continue;
    if (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max) context[key] = v;
    else dropped.push(key);
  }
  for (const key of CONTEXT_STRING_FIELDS) {
    const v = src[key];
    if (v === undefined || v === null) continue;
    if (typeof v === 'string' && v.trim() && v.trim().length <= 160 &&
        !CONTROL_OR_URL.test(v) && !TRAVERSAL.test(v)) {
      context[key] = v.trim();
    } else {
      dropped.push(key);
    }
  }
  // fieldId is an ownership-bearing identifier: only a safe id survives, and
  // the chat route additionally verifies it belongs to the signed-in user
  // before it reaches a tool (see docs/TOOL_CONTRACTS.md).
  if (src.fieldId !== undefined && src.fieldId !== null) {
    if (typeof src.fieldId === 'string' && SAFE_ID_PATTERN.test(src.fieldId)) {
      context.fieldId = src.fieldId;
    } else {
      dropped.push('fieldId');
    }
  }
  // Display area unit (enum only; conversion lives in lib/units).
  if (src.areaUnit !== undefined && src.areaUnit !== null) {
    if (src.areaUnit === 'feddan' || src.areaUnit === 'hectare' || src.areaUnit === 'sqm') {
      context.areaUnit = src.areaUnit;
    } else {
      dropped.push('areaUnit');
    }
  }
  // Field boundary [lat, lon] pairs (r11 integration): enables polygon-mean
  // NDVI for ESI in the telemetry tool. Strictly validated, never repaired:
  // a malformed ring is dropped whole (named), not silently point-sampled
  // as if it were the boundary. The chat route fills this from the owned
  // account field server-side; a client copy is unverified like the rest.
  if (src.polygonBoundary !== undefined && src.polygonBoundary !== null) {
    const ring = src.polygonBoundary;
    const ok = Array.isArray(ring) && ring.length >= 3 && ring.length <= 500 &&
      ring.every((pt) => Array.isArray(pt) && pt.length === 2 &&
        typeof pt[0] === 'number' && Number.isFinite(pt[0]) && Math.abs(pt[0]) <= 90 &&
        typeof pt[1] === 'number' && Number.isFinite(pt[1]) && Math.abs(pt[1]) <= 180);
    if (ok) context.polygonBoundary = (ring as number[][]).map((pt) => [pt[0], pt[1]]);
    else dropped.push('polygonBoundary');
  }
  // Dated field measurement (r11): bounds mirror lib/fieldMeasurement and
  // the engine — impossible/future/undated readings are dropped, never
  // clipped into a plausible correction. Kept inline: this module is pure.
  if (src.fieldMeasurement !== undefined && src.fieldMeasurement !== null) {
    const m = src.fieldMeasurement as Record<string, unknown>;
    const iso = (v: unknown): v is string =>
      typeof v === 'string' && v.length >= 10 && v.length <= 40 &&
      !Number.isNaN(Date.parse(v)) && Date.parse(v) <= Date.now();
    const clean: Record<string, unknown> = {
      enteredAt: iso(m?.enteredAt) ? m.enteredAt : new Date().toISOString(),
    };
    let valid = !!m && typeof m === 'object' && !Array.isArray(m);
    if (valid && m.thetaM3m3 !== undefined && m.thetaM3m3 !== null) {
      if (typeof m.thetaM3m3 === 'number' && m.thetaM3m3 > 0 && m.thetaM3m3 <= 0.65 &&
          iso(m.thetaMeasuredAt)) {
        clean.thetaM3m3 = m.thetaM3m3; clean.thetaMeasuredAt = m.thetaMeasuredAt;
      } else valid = false;
    }
    if (valid && m.irrigationDepthMm !== undefined && m.irrigationDepthMm !== null) {
      if (typeof m.irrigationDepthMm === 'number' && m.irrigationDepthMm > 0 &&
          m.irrigationDepthMm <= 300 && iso(m.irrigationAt)) {
        clean.irrigationDepthMm = m.irrigationDepthMm; clean.irrigationAt = m.irrigationAt;
      } else valid = false;
    }
    if (valid && (clean.thetaM3m3 !== undefined || clean.irrigationDepthMm !== undefined)) {
      context.fieldMeasurement = clean;
    } else dropped.push('fieldMeasurement');
  }
  // Planting date (ISO, not future): enables Kc stage in the live decision.
  if (src.plantingDate !== undefined && src.plantingDate !== null) {
    const v = src.plantingDate;
    const today = new Date().toISOString().slice(0, 10);
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
        v >= '1990-01-01' && v <= today &&
        new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v) {
      context.plantingDate = v;
    } else dropped.push('plantingDate');
  }
  if (src.hardpanDetected !== undefined && src.hardpanDetected !== null) {
    if (typeof src.hardpanDetected === 'boolean') context.hardpanDetected = src.hardpanDetected;
    else dropped.push('hardpanDetected');
  }
  const fm = src.fieldMemory;
  if (fm !== undefined && fm !== null) {
    if (typeof fm === 'object' && !Array.isArray(fm)) {
      const clean: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(fm).slice(0, 24)) {
        if (!SAFE_ID_PATTERN.test(k)) continue;
        if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e7) clean[k] = v;
        else if (typeof v === 'boolean') clean[k] = v;
        else if (typeof v === 'string' && v.length <= 80 && !CONTROL_OR_URL.test(v)) clean[k] = v;
      }
      if (Object.keys(clean).length) context.fieldMemory = clean;
      else dropped.push('fieldMemory');
    } else {
      dropped.push('fieldMemory');
    }
  }
  return { context, dropped };
}

/** Race a promise against a hard deadline; rejects with a coded error. */
export async function withToolTimeout<T>(promise: Promise<T>, timeoutMs: number, toolName: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`Tool ${toolName} timed out after ${timeoutMs}ms; no result was substituted.`);
      (err as any).code = 'tool_timeout';
      (err as any).retryable = true;
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Map any thrown value to the unified structured error body (no stack, no secrets). */
export function errorBodyFromThrown(err: unknown): ToolErrorBody {
  const e = err as any;
  const raw = typeof e?.message === 'string' ? e.message : String(err ?? 'unknown error');
  // Never echo credentials or connection strings that an upstream error may carry.
  const message = raw
    .replace(/(api[_-]?key|authorization|bearer|password|secret|token)\s*[:=]?\s*\S+/gi, '$1=[redacted]')
    .slice(0, 300);
  const code = typeof e?.code === 'string' && /^[a-z0-9_]{1,48}$/.test(e.code)
    ? e.code
    : /timed out|timeout|abort/i.test(raw) ? 'tool_timeout' : 'tool_execution_failed';
  return toolErrorBody(code, message, {
    retryable: e?.retryable === true || code === 'tool_timeout',
  });
}
