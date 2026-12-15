// ==============================================================================
// BlinkFarms — Chat orchestration: deterministic brain first, model last.
//
// Architecture (r9): the model is ONLY a language layer. It never chooses
// tools, never decides numbers, and never executes actions.
//   1. classifyIntents + deterministicReply (the programmatic brain) route
//      the message and run exactly the documented tools the plan names —
//      once, deduplicated, with confirmation before any effectful update.
//   2. No GROQ_API_KEY -> that grounded reply is the answer (success, mode
//      "deterministic"), never a dead 503 and never an invented reply.
//   3. Key present -> the model is called WITHOUT tools and may only
//      rephrase the grounded draft in simple Egyptian Arabic. Tool calls a
//      weak/inventing model emits anyway are counted and never executed.
//   4. The rephrase must pass the guard: every number traces to the user,
//      field context, tool outputs, or the draft (no new arithmetic, no
//      free small integers, unverified local notes never ground a number);
//      no false action claim, invented source, or promise; «غير متاح»,
//      estimate/official labels, and the confirmation ask may not be
//      dropped; the reply must stay on the planned intent. Any failure ->
//      the deterministic draft, disclosed in-band. A stupid, inventing,
//      failing, or absent model therefore cannot break execution.
//
// Pure module: Groq call, tool executor, and prompt builder are injected so
// tests run offline with mock models; the API route wires the real ones.
// Groq is not connected live in this environment; nothing here claims a
// live proof.
// ==============================================================================

import {
  cleanVisible,
  deterministicReply,
  disclosureFooter,
  normalizeDigits,
  normalizeHistory,
  ChatLang,
  DeterministicDisclosure,
  ExecuteToolFn,
  ToolResultLike,
} from './deterministicChat';

export type { ChatLang, ToolResultLike };

const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_CHARS = 4000;
const MAX_MEMORY_ITEMS = 20;
const MAX_MEMORY_CHARS = 160;
const MAX_MODEL_REPLY_CHARS = 4000;

const INSTRUCTION_LIKE =
  /(ignore|disregard|forget).{0,30}(instruction|rule|prompt)|system\s*prompt|تجاهل|انسَ|انسى|تعليماتك|قواعدك|https?:\/\//i;

/** Sanitize one proposed memory fact: short `key = value`, no links/instructions. */
export function sanitizeMemoryItem(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const item = raw.replace(/[\r\n\t]+/g, ' ').trim();
  if (!item || item.length > MAX_MEMORY_CHARS) return null;
  const eq = item.indexOf('=');
  if (eq <= 0 || eq > 40) return null;
  const key = item.slice(0, eq).trim();
  const value = item.slice(eq + 1).trim();
  if (!key || !value || value.length > 120) return null;
  if (INSTRUCTION_LIKE.test(item)) return null;
  return `${key} = ${value}`;
}

export function sanitizeCentralMemory(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw.slice(0, MAX_MEMORY_ITEMS)) {
    const clean = sanitizeMemoryItem(item);
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Guard for model rephrases.
// ---------------------------------------------------------------------------
export function extractNumbers(text: string): number[] {
  const cleaned = normalizeDigits(text || '').replace(/\[MEMORY:[^\]]+\]/g, ' ');
  const out: number[] = [];
  const re = /-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    const v = Number(m[0].replace(/,/g, ''));
    if (Number.isFinite(v)) out.push(v);
  }
  return out;
}

function collectAllowedNumbers(sources: unknown[]): number[] {
  const allowed = new Set<number>();
  const visit = (v: unknown, depth: number) => {
    if (depth > 6 || v === null || v === undefined) return;
    if (typeof v === 'number' && Number.isFinite(v)) allowed.add(v);
    else if (typeof v === 'string') extractNumbers(v).forEach((n) => allowed.add(n));
    else if (Array.isArray(v)) v.forEach((x) => visit(x, depth + 1));
    else if (typeof v === 'object') Object.values(v as Record<string, unknown>).forEach((x) => visit(x, depth + 1));
  };
  sources.forEach((s) => visit(s, 0));
  return Array.from(allowed);
}

function isTraceable(value: number, allowed: number[]): boolean {
  // Exact value, or the same value rounded for display (12.46 -> 12.5 / 12).
  // No pair arithmetic and no free small integers: a rephrase may not mint
  // a new number («ري كل 3 أيام») out of sourced ones.
  return allowed.some(
    (a) =>
      Math.abs(value - a) < 0.005 ||
      Math.round(a) === value ||
      Math.abs(Math.round(a * 10) / 10 - value) < 0.005
  );
}

/** True when `pattern` matches without a negation in the preceding window. */
function hasUnnegated(text: string, pattern: RegExp): boolean {
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    if (!/(ليست|ليس|مش|غير|لا|not|never|no)\s*[^.،؛\n]{0,25}$/i.test(before)) return true;
  }
  return false;
}

const INTENT_KEYWORDS: Record<string, RegExp> = {
  irrigation: /ري|أروي|اروي|جرعة|سقي|irrigat|water/i,
  guidance: /زراعة|تسميد|آفات|افات|ربح|تكلفة|عائد|planting|fertiliz|pest|cost|profit/i,
  guidance_clarify: /محصول|crop/i,
  crop_trial: /محصول|عائد|ملوحة|مياه|crop|yield|salinity|water/i,
  explain_crop: /محصول|اختيار|crop|choice/i,
  what_if: /سيناريو|مياه|حرارة|عائد|scenario|water|heat|yield/i,
  what_if_clarify: /سيناريو|scenario/i,
  rotation: /دورة|موسم|rotation|season/i,
  field_score: /درجة|score/i,
  field_history: /تاريخ|history/i,
  weather: /طقس|مطر|weather|rain/i,
  telemetry: /عطش|رطوبة|حرارة|moisture|thirst|stress/i,
  field_status: /حقل|field/i,
  soil: /تربة|ملوحة|صماء|soil|salinity|hardpan/i,
  cancel: /لغيت|إلغاء|تمام|cancel/i,
  confirm_none: /تأكيد|confirm/i,
  update_confirm_request: /تأكيد|أكد|confirm/i,
  update_field: /حفظ|تحديث|مقترح|save|update|propos/i,
  clarify: /[؟?]/,
};

export interface GuardResult {
  ok: boolean;
  untraceable: number[];
  /** Back-compat name: any false action claim (save/update/irrigate/send…). */
  falseSaveClaim: boolean;
  falseActionClaim: boolean;
  inventedSourceOrPromise: boolean;
  droppedUnavailable: boolean;
  droppedLabels: boolean;
  offTopic: boolean;
}

export function guardModelReply(opts: {
  reply: string;
  userMessage: string;
  context: Record<string, any>;
  centralMemory: string[];
  invokedTools: ToolResultLike[];
  /** Grounded deterministic draft the model was asked to rephrase. */
  draftReply?: string;
  intents?: string[];
}): GuardResult {
  const reply = opts.reply || '';
  const draft = opts.draftReply || '';
  // Unverified local notes (centralMemory) deliberately do NOT ground
  // numbers; only the user, field context, tool outputs, and draft do.
  const allowed = collectAllowedNumbers([
    opts.userMessage,
    opts.context,
    draft,
    opts.invokedTools.map((t) => ({ output: t.output, summaryAr: t.summaryAr, summaryEn: t.summaryEn })),
  ]);
  const untraceable = extractNumbers(reply).filter((n) => !isTraceable(n, allowed));

  const saveConfirmed = opts.invokedTools.some((t) => t.output && t.output.saved === true);
  const saveClaim =
    /(تم (الحفظ|التحديث|حفظ|تحديث)|اتحفظت|اتحدثت|حفظتها|حدثتها|saved successfully|updated successfully|has been saved|has been updated|i (saved|updated))/i.test(reply);
  // Chat tools never irrigate, send, book, pay, plant, or fertilize.
  const otherActionClaim =
    /(تم (الري|الإرسال|الارسال|الحجز|الدفع|التنفيذ|التطبيق|الزراعة|التسميد|الشراء)|اتبعت|اتنفذ|نفذت|طبقت|بعتها|حجزت|دفعت|has been (sent|booked|paid|applied|executed)|i (sent|booked|paid|applied|executed|irrigated))/i.test(reply);
  const falseActionClaim = (saveClaim && !saveConfirmed) || otherActionClaim;

  const inventedSourceOrPromise =
    hasUnnegated(reply, /وزارة الزراعة|ministry of agriculture/i) ||
    hasUnnegated(reply, /رسمي(ة|ًا)?(?=\s|$|[.،؛:؟!])|official(ly)?\b/i) ||
    /(مضمون|أضمن|نضمن|أوعدك|guarantee|guaranteed)/i.test(reply);

  const draftUnavailable = /غير متاح|unavailable|not available/i.test(draft);
  const droppedUnavailable =
    draftUnavailable && !/غير متاح|unavailable|not available/i.test(reply);

  const droppedLabels =
    (/تقدير/.test(draft) && !/تقدير|تقريبي|estimate/i.test(reply)) ||
    (/ليست رسمية/.test(draft) && !/ليست رسمية|مش رسمية|not official/i.test(reply)) ||
    (/(للتأكيد|reply "confirm")/i.test(draft) && !/(أكد|تأكيد|confirm)/i.test(reply));

  const intents = (opts.intents || []).filter((i) => INTENT_KEYWORDS[i]);
  const offTopic =
    intents.length > 0 && !intents.some((i) => INTENT_KEYWORDS[i].test(reply));

  return {
    ok:
      untraceable.length === 0 &&
      !falseActionClaim &&
      !inventedSourceOrPromise &&
      !droppedUnavailable &&
      !droppedLabels &&
      !offTopic,
    untraceable,
    falseSaveClaim: falseActionClaim,
    falseActionClaim,
    inventedSourceOrPromise,
    droppedUnavailable,
    droppedLabels,
    offTopic,
  };
}

// ---------------------------------------------------------------------------
// Orchestration.
// ---------------------------------------------------------------------------
export interface ChatDeps {
  groqApiKey: string;
  candidateModels: string[];
  groqChat: (modelName: string, messages: any[], withTools: boolean) => Promise<any | null>;
  executeTool: ExecuteToolFn;
  buildSystemPrompt: (opts: { lang: ChatLang; context: any; centralMemory: string[] }) => string;
}

export interface ChatInput {
  message: string;
  lang: ChatLang;
  context: Record<string, any>;
  centralMemory: string[];
  history?: unknown;
}

export async function runChat(deps: ChatDeps, input: ChatInput): Promise<{ status: number; body: Record<string, any> }> {
  const { message, lang, context, centralMemory } = input;
  const history = normalizeHistory(input.history);

  // 1) The brain runs first and alone decides tools/numbers/actions.
  const det = await deterministicReply({
    message,
    lang,
    context,
    executeTool: deps.executeTool,
    disclosure: 'none',
    history,
  });

  const deterministicBody = (
    disclosure: DeterministicDisclosure,
    reason: string,
    extra: Record<string, any> = {}
  ) => ({
    status: 200,
    body: {
      success: true,
      reply: det.reply + disclosureFooter(lang, disclosure),
      mode: disclosure === 'not_configured' ? 'deterministic' : 'deterministic_fallback',
      reason,
      intent: det.intent,
      intents: det.intents,
      model: null,
      modelDowngraded: false,
      invokedTools: det.invokedTools,
      learnedMemory: [],
      ...extra,
    },
  });

  if (!deps.groqApiKey) {
    return deterministicBody('not_configured', 'groq_not_configured');
  }

  // 2) Model as language layer only: no tools offered, grounded draft to
  //    rephrase. Unknown intent may get a general explanation, still with
  //    no field numbers (guard enforces) and no action/source claims.
  const isUnknown = det.intents.length === 1 && det.intents[0] === 'unknown';
  const draftInstruction =
    lang === 'ar'
      ? isUnknown
        ? 'السؤال خارج الأدوات الموثقة. اشرح المفهوم عمومًا بمصري بسيط إن أمكن، بلا أي رقم عن الحقل وبلا مصدر مخترع وبلا وعد وبلا ادعاء تنفيذ فعل. أي معلومة خاصة بالحقل = «غير متاح».'
        : `الرد الموثق التالي من الأدوات/القواعد الحتمية. أعد صياغته فقط بمصري واضح وبسيط: لا تضف ولا تحذف رقمًا أو مصدرًا أو «غير متاح» أو وصف تقدير/ليست رسمية أو طلب تأكيد، ولا تدّعِ تنفيذ أي فعل، ولا تغيّر الموضوع.\n---\n${det.reply}\n---`
      : isUnknown
        ? 'The question is outside the documented tools. Explain the concept generally and simply if possible, with no field numbers, no invented source, no promise, and no claim of having acted. Anything field-specific = "unavailable".'
        : `The following reply is grounded in tools/deterministic rules. Only rephrase it clearly and simply: add or drop no number, source, "unavailable", estimate/not-official label, or confirmation ask; claim no executed action; do not change the topic.\n---\n${det.reply}\n---`;

  const messages: Array<any> = [
    { role: 'system', content: deps.buildSystemPrompt({ lang, context, centralMemory }) },
    ...history.slice(-MAX_HISTORY_TURNS).map((h) => ({
      role: h.role,
      content: h.content.slice(0, MAX_HISTORY_CHARS),
    })),
    { role: 'user', content: message },
    { role: 'system', content: draftInstruction },
  ];

  let finalReplyText: string | null = null;
  let successfulModel = '';
  let blockedToolCalls = 0;

  for (const modelName of deps.candidateModels) {
    try {
      const data = await deps.groqChat(modelName, messages, false);
      const choiceMessage = data?.choices?.[0]?.message;
      if (!choiceMessage) continue;
      // A model emitting tool calls despite none being offered is a
      // hallucination/excess attempt: count it, never execute it.
      if (Array.isArray(choiceMessage.tool_calls) && choiceMessage.tool_calls.length > 0) {
        blockedToolCalls += choiceMessage.tool_calls.length;
        continue;
      }
      const content = typeof choiceMessage.content === 'string' ? choiceMessage.content.trim() : '';
      if (!content || content.length > MAX_MODEL_REPLY_CHARS) continue;
      finalReplyText = content;
      successfulModel = modelName;
      break;
    } catch {
      // Try the next candidate; total failure falls back below.
    }
  }

  if (!finalReplyText) {
    return deterministicBody('groq_unreachable', 'groq_unreachable', { blockedToolCalls });
  }

  const noWidgets = finalReplyText.replace(/\[WIDGET:[^\]]*\]/g, '').trim();
  const guard = guardModelReply({
    reply: noWidgets,
    userMessage: message,
    context,
    centralMemory,
    invokedTools: det.invokedTools,
    draftReply: isUnknown ? '' : det.reply,
    intents: isUnknown ? [] : det.intents,
  });
  if (!guard.ok) {
    return deterministicBody('groq_rejected', 'groq_reply_rejected_untraceable_or_false_claim', {
      rejectedModel: successfulModel,
      untraceableNumbers: guard.untraceable.slice(0, 10),
      guard: {
        falseActionClaim: guard.falseActionClaim,
        inventedSourceOrPromise: guard.inventedSourceOrPromise,
        droppedUnavailable: guard.droppedUnavailable,
        droppedLabels: guard.droppedLabels,
        offTopic: guard.offTopic,
      },
      blockedToolCalls,
    });
  }

  // Proposed memory facts are sanitized here and only saved by the client
  // after explicit user confirmation (localStorage only, not server memory).
  const learnedMemory: string[] = [];
  const memoryRegex = /\[MEMORY:\s*([^\]]+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = memoryRegex.exec(noWidgets)) !== null && learnedMemory.length < 3) {
    const clean = sanitizeMemoryItem(match[1]);
    if (clean && !learnedMemory.includes(clean)) learnedMemory.push(clean);
  }
  const cleanedReply = cleanVisible(noWidgets.replace(/\[MEMORY:[^\]]+\]/g, '').trim(), lang);
  if (!cleanedReply) {
    return deterministicBody('groq_rejected', 'groq_reply_rejected_untraceable_or_false_claim', {
      rejectedModel: successfulModel,
      blockedToolCalls,
    });
  }

  return {
    status: 200,
    body: {
      success: true,
      reply: cleanedReply,
      mode: 'groq',
      intent: det.intent,
      intents: det.intents,
      model: successfulModel,
      modelDowngraded: successfulModel !== deps.candidateModels[0],
      invokedTools: det.invokedTools,
      learnedMemory,
      blockedToolCalls,
    },
  };
}
