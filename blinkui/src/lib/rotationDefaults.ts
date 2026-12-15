// Value-first rotation inputs (r13).
//
// The rotation planner no longer sits behind the 5-step setup wizard: it
// renders immediately from what is already known about the field plus
// declared assumptions, and every assumption is editable inline. The
// wizard stays as the optional "refine" path and its saved answers keep
// working exactly as before.
//
// Honesty rules enforced here:
// - A value the user never stated is labelled an assumption/default,
//   never presented as their answer or a measurement.
// - Inline edits are the user's own stated values, kept on this device
//   per field; they never fabricate the rest of a wizard answer set.
// - Profit never enters ranking (weights keep profitWeight 0); profit
//   figures come only from the user's own economics inputs elsewhere.
import type { FieldMemoryState, UserPriorities } from './types';

export type RotationGoal = 'water' | 'profit' | 'soil' | 'resilience';

/** Structural shape of the wizard's saved answers (see AgronomicWizard). */
export interface RotationWizardAnswers {
  cropCategory: string;
  primaryPriority: RotationGoal;
  previousCrop: string;
  soilType: string;
  irrigationType: string;
  subsoilIssue: string;
  areaFeddan: number;
  marketTarget: 'local' | 'export';
}

/** Values the user stated inline on the planner, per field, device-local. */
export interface InlineRotationOverrides {
  goal?: RotationGoal;
  previousCrop?: string;
  irrigationType?: string;
  soilType?: string;
  subsoilIssue?: string;
  cropCategory?: string;
}

export type RotationInputSource = 'wizard' | 'inline' | 'assumption' | 'default';

export interface EffectiveRotationInput<T> {
  value: T;
  source: RotationInputSource;
}

export interface EffectiveRotationInputs {
  /** null goal = balanced default weights, not a user choice. */
  goal: EffectiveRotationInput<RotationGoal | null>;
  previousCrop: EffectiveRotationInput<string>;
  /** null = not stated; the regional carryover assumption stays in force. */
  irrigationType: EffectiveRotationInput<string | null>;
  /** null = not stated; engines fall back to their declared loam default. */
  soilType: EffectiveRotationInput<string | null>;
  subsoilIssue: EffectiveRotationInput<string>;
  cropCategory: EffectiveRotationInput<string>;
  /** True when any effective value is still an assumption/default. */
  hasAssumptions: boolean;
}

// Profit weight is always 0: catalog prices are unverified estimates (no
// source, no date), so profit is unavailable and never enters the rotation
// ranking. The 'profit' goal keeps its id for saved answers but ranks on
// its former non-financial shares, renormalised — and says so in the UI.
export const PRIORITY_WEIGHTS: Record<RotationGoal, UserPriorities> = {
  profit: { profitWeight: 0, waterWeight: 0.2 / 0.45, soilHealthWeight: 0.15 / 0.45, climateRiskWeight: 0.1 / 0.45 },
  water: { profitWeight: 0, waterWeight: 0.55 / 0.85, soilHealthWeight: 0.15 / 0.85, climateRiskWeight: 0.15 / 0.85 },
  soil: { profitWeight: 0, waterWeight: 0.2 / 0.85, soilHealthWeight: 0.55 / 0.85, climateRiskWeight: 0.1 / 0.85 },
  resilience: { profitWeight: 0, waterWeight: 0.25 / 0.85, soilHealthWeight: 0.15 / 0.85, climateRiskWeight: 0.45 / 0.85 },
};

// One option catalog shared by the wizard steps and the inline editors,
// so the two paths can never drift into different vocabularies.
export interface RotationOption { id: string; ar: string; en: string }

export const CROP_CATEGORY_OPTIONS: RotationOption[] = [
  { id: 'all', ar: 'الكل', en: 'All' },
  { id: 'cereals', ar: 'حبوب', en: 'Cereals' },
  { id: 'vegetables', ar: 'خضروات', en: 'Vegetables' },
  { id: 'fruits', ar: 'فاكهة وبساتين', en: 'Fruits & orchards' },
  { id: 'legumes', ar: 'بقوليات', en: 'Legumes' },
  { id: 'forages', ar: 'أعلاف', en: 'Forages' },
  { id: 'sugar_crops', ar: 'محاصيل سكرية', en: 'Sugar crops' },
  { id: 'oil_fiber', ar: 'زيتية وألياف', en: 'Oil & fiber' },
  { id: 'medicinal_aromatic', ar: 'طبية وعطرية', en: 'Medicinal & aromatic' },
];

export const GOAL_OPTIONS: (RotationOption & { id: RotationGoal; descAr: string; descEn: string })[] = [
  { id: 'profit', ar: 'أعلى عائد — غير متاح', en: 'Top return — unavailable', descAr: 'يحتاج سعرك وتكلفتك ومحصولك؛ الترتيب بمياه/تربة/مخاطر', descEn: 'Needs your price/cost/yield; ranked on water/soil/risk' },
  { id: 'water', ar: 'توفير المياه', en: 'Save water', descAr: 'مياه أولًا', descEn: 'Water first' },
  { id: 'soil', ar: 'تحسين التربة', en: 'Soil improvement', descAr: 'تربة أولًا', descEn: 'Soil first' },
  { id: 'resilience', ar: 'صمود', en: 'Resilience', descAr: 'مخاطر أقل أولًا', descEn: 'Lower risk first' },
];

export const PREVIOUS_CROP_OPTIONS: RotationOption[] = [
  { id: 'berseem', ar: 'برسيم', en: 'Berseem / alfalfa' },
  { id: 'maize', ar: 'ذرة شامية', en: 'Maize' },
  { id: 'wheat', ar: 'قمح', en: 'Wheat' },
  { id: 'cotton', ar: 'قطن', en: 'Cotton' },
  { id: 'tomato', ar: 'طماطم / خضروات', en: 'Tomato / vegetables' },
  { id: 'fallow', ar: 'بور / راحة', en: 'Fallow / rest' },
  { id: 'other', ar: 'محصول آخر', en: 'Other crop' },
  { id: 'unknown', ar: 'لا أعرف', en: 'Not sure' },
];

export const IRRIGATION_OPTIONS: RotationOption[] = [
  { id: 'drip', ar: 'تنقيط', en: 'Drip' },
  { id: 'pivot', ar: 'محوري', en: 'Pivot' },
  { id: 'sprinkler', ar: 'رش ثابت', en: 'Sprinkler' },
  { id: 'flood', ar: 'غمر', en: 'Flood' },
  { id: 'other', ar: 'طريقة أخرى', en: 'Other' },
  { id: 'unknown', ar: 'لا أعرف', en: 'Not sure' },
];

export const SOIL_OPTIONS: RotationOption[] = [
  { id: 'clay_loam', ar: 'طميية', en: 'Loam' },
  { id: 'sandy', ar: 'رملية', en: 'Sandy' },
  { id: 'heavy_clay', ar: 'طينية ثقيلة', en: 'Heavy clay' },
  { id: 'calcareous', ar: 'كلسية', en: 'Calcareous' },
  { id: 'unknown', ar: 'لا أعرف', en: 'Not sure' },
];

export const SUBSOIL_OPTIONS: RotationOption[] = [
  { id: 'none', ar: 'سليم', en: 'None' },
  { id: 'hardpan', ar: 'طبقة صماء', en: 'Hardpan' },
  { id: 'salinity', ar: 'ملوحة', en: 'Salinity' },
  { id: 'unknown', ar: 'لا أعرف', en: 'Not sure' },
];

export function optionLabel(
  options: RotationOption[], id: string | null, ar: boolean,
): string | null {
  const found = options.find((o) => o.id === id);
  return found ? (ar ? found.ar : found.en) : null;
}

const GOAL_IDS = new Set<string>(GOAL_OPTIONS.map((o) => o.id));
const validId = (options: RotationOption[], v: unknown): string | undefined =>
  typeof v === 'string' && options.some((o) => o.id === v) ? v : undefined;

/** Parse a device-stored inline-overrides copy; anything invalid drops out. */
export function parseInlineOverrides(raw: string | null): InlineRotationOverrides {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: InlineRotationOverrides = {};
    if (typeof parsed.goal === 'string' && GOAL_IDS.has(parsed.goal)) {
      out.goal = parsed.goal as RotationGoal;
    }
    const previousCrop = validId(PREVIOUS_CROP_OPTIONS, parsed.previousCrop);
    if (previousCrop) out.previousCrop = previousCrop;
    const irrigationType = validId(IRRIGATION_OPTIONS, parsed.irrigationType);
    if (irrigationType) out.irrigationType = irrigationType;
    const soilType = validId(SOIL_OPTIONS, parsed.soilType);
    if (soilType) out.soilType = soilType;
    const subsoilIssue = validId(SUBSOIL_OPTIONS, parsed.subsoilIssue);
    if (subsoilIssue) out.subsoilIssue = subsoilIssue;
    const cropCategory = validId(CROP_CATEGORY_OPTIONS, parsed.cropCategory);
    if (cropCategory) out.cropCategory = cropCategory;
    return out;
  } catch {
    return {};
  }
}

export function inlineOverridesStorageKey(fieldKey: string): string {
  return `blinkfarms_rotation_inline:${fieldKey}`;
}

export function hasInlineOverrides(o: InlineRotationOverrides): boolean {
  return Object.keys(o).length > 0;
}

/**
 * Resolve what actually drives the recommendation, with provenance.
 * Precedence: inline edit (latest user statement) > saved wizard answers
 * > declared assumption/default. `baseMemory` is the regional/sample
 * assumption memory derived from coordinates — its previous-crop and
 * subsoil values are assumptions and are labelled as such.
 */
export function resolveRotationInputs(input: {
  wizardAnswers: RotationWizardAnswers | null;
  overrides: InlineRotationOverrides;
  baseMemory: FieldMemoryState;
}): EffectiveRotationInputs {
  const { wizardAnswers: w, overrides: o, baseMemory } = input;
  const pick = <T,>(
    inline: T | undefined, wizard: T | undefined, fallback: EffectiveRotationInput<T>,
  ): EffectiveRotationInput<T> =>
    inline !== undefined
      ? { value: inline, source: 'inline' }
      : wizard !== undefined
        ? { value: wizard, source: 'wizard' }
        : fallback;

  const goal = pick<RotationGoal | null>(
    o.goal, w?.primaryPriority, { value: null, source: 'default' });
  const previousCrop = pick<string>(
    o.previousCrop, w?.previousCrop,
    { value: baseMemory.previousCropId, source: 'assumption' });
  const irrigationType = pick<string | null>(
    o.irrigationType, w?.irrigationType, { value: null, source: 'assumption' });
  const soilType = pick<string | null>(
    o.soilType, w?.soilType, { value: null, source: 'assumption' });
  const assumedSubsoil = baseMemory.hardpanDetected
    ? 'hardpan'
    : baseMemory.salinityRiskLevel !== 'normal' ? 'salinity' : 'none';
  const subsoilIssue = pick<string>(
    o.subsoilIssue, w?.subsoilIssue, { value: assumedSubsoil, source: 'assumption' });
  const cropCategory = pick<string>(
    o.cropCategory, w?.cropCategory, { value: 'all', source: 'default' });

  const all = [goal, previousCrop, irrigationType, soilType, subsoilIssue, cropCategory];
  return {
    goal, previousCrop, irrigationType, soilType, subsoilIssue, cropCategory,
    hasAssumptions: all.some((i) => i.source === 'assumption' || i.source === 'default'),
  };
}

/**
 * Ranking weights for the effective goal. A user-stated goal (inline or
 * wizard) maps through PRIORITY_WEIGHTS; no stated goal keeps the
 * caller's balanced defaults — never an invented preference.
 */
export function prioritiesForInputs(
  inputs: EffectiveRotationInputs, fallback: UserPriorities,
): UserPriorities {
  return inputs.goal.value ? PRIORITY_WEIGHTS[inputs.goal.value] : fallback;
}

/**
 * Field-memory patch from user-stated values only. Assumption-sourced
 * values add nothing: the base regional/sample memory already carries
 * them and stays labelled. 'unknown' previous crop clears the assumed
 * predecessor instead of silently keeping it.
 */
export function memoryPatchForInputs(
  inputs: EffectiveRotationInputs,
): Partial<FieldMemoryState> {
  const patch: Partial<FieldMemoryState> = {};
  const userStated = (s: RotationInputSource) => s === 'inline' || s === 'wizard';

  if (userStated(inputs.previousCrop.source)) {
    patch.previousCropId = inputs.previousCrop.value;
  }
  if (userStated(inputs.subsoilIssue.source)) {
    if (inputs.subsoilIssue.value === 'hardpan') {
      patch.hardpanDetected = true;
      patch.soilErrorIndex = 1.45;
    } else if (inputs.subsoilIssue.value === 'salinity') {
      patch.salinityRiskLevel = 'moderate';
      patch.soilErrorIndex = 1.3;
    } else if (inputs.subsoilIssue.value === 'none') {
      patch.hardpanDetected = false;
      patch.salinityRiskLevel = 'normal';
      patch.soilErrorIndex = 0.85;
    }
    // 'unknown' states nothing: base assumption stays, chip says so.
  }
  if (userStated(inputs.irrigationType.source)) {
    if (inputs.irrigationType.value === 'drip') patch.carryoverWaterFraction = 0.7;
    else if (inputs.irrigationType.value === 'pivot') patch.carryoverWaterFraction = 0.6;
    else if (inputs.irrigationType.value === 'sprinkler' || inputs.irrigationType.value === 'flood') {
      patch.carryoverWaterFraction = 0.45;
    }
    // 'other'/'unknown': no invented efficiency.
  }
  if (userStated(inputs.soilType.source) && inputs.soilType.value
      && inputs.soilType.value !== 'unknown') {
    patch.soilType = inputs.soilType.value;
  }
  return patch;
}
