// ==============================================================================
// BlinkFarms — Chat orchestration: Groq when configured, deterministic always.
//
// Contract:
// - No GROQ_API_KEY  -> deterministic rules+tools reply (success, mode
//   "deterministic"), never a dead 503 and never an invented reply.
// - Key present      -> Groq with the same real field context + tool loop.
//   Tools execute or return not_available; the model reply then passes a
//   numeric-traceability guard: every number must trace to the user message,
//   field context, local notes, or tool outputs (simple arithmetic of those
//   allowed). Untraceable numbers or a false "saved/updated" claim reject the
//   model reply and fall back to the deterministic brain, disclosed in-band.
// - Groq unreachable -> same deterministic fallback, disclosed in-band.
//
// Pure module: Groq call, tool executor, and prompt builder are injected so
// tests run offline; the API route wires the real implementations.
// ==============================================================================

import {
  cleanVisible,
  deterministicReply,
  normalizeDigits,
  ChatLang,
  ExecuteToolFn,
  ToolResultLike,
} from './deterministicChat';

export type { ChatLang, ToolResultLike };

const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_CHARS = 4000;
const MAX_MEMORY_ITEMS = 20;
const MAX_MEMORY_CHARS = 160;
const MAX_TOOL_CALLS = 3;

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
// Numeric traceability guard for model replies.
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
  const allowed = new Set<number>([100]); // percent complement base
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
  // Small integers are list/count language ("3 دفعات" style enumerations in
  // guidance text already trace via tool output; bare counts are low-risk).
  if (Number.isInteger(value) && value >= 0 && value <= 10) return true;
  const near = (a: number, b: number) =>
    Math.abs(a - b) <= Math.max(0.51, Math.abs(b) * 0.01) &&
    (Math.abs(a - b) < 0.005 || Math.round(b) === a || Math.abs(Math.round(b * 10) / 10 - a) < 0.005);
  for (const a of allowed) if (near(value, a)) return true;
  // Simple arithmetic of two sourced numbers (area x dose, 100 - cut, ...).
  for (const a of allowed) {
    for (const b of allowed) {
      if (near(value, a + b) || near(value, a - b) || near(value, a * b)) return true;
      if (b !== 0 && near(value, a / b)) return true;
    }
  }
  return false;
}

export interface GuardResult {
  ok: boolean;
  untraceable: number[];
  falseSaveClaim: boolean;
}

export function guardModelReply(opts: {
  reply: string;
  userMessage: string;
  context: Record<string, any>;
  centralMemory: string[];
  invokedTools: ToolResultLike[];
}): GuardResult {
  const allowed = collectAllowedNumbers([
    opts.userMessage,
    opts.context,
    opts.centralMemory,
    opts.invokedTools.map((t) => ({ output: t.output, summaryAr: t.summaryAr, summaryEn: t.summaryEn })),
  ]);
  const untraceable = extractNumbers(opts.reply).filter((n) => !isTraceable(n, allowed));
  const nothingSaved = opts.invokedTools.some(
    (t) => t.output && (t.output.saved === false || (t.name === 'update_field_parameters' && t.status !== 'success'))
  );
  const falseSaveClaim =
    nothingSaved &&
    /(تم (الحفظ|التحديث|حفظ|تحديث)|اتحفظت|اتحدثت|saved successfully|updated successfully|has been saved|has been updated)/i.test(opts.reply);
  return { ok: untraceable.length === 0 && !falseSaveClaim, untraceable, falseSaveClaim };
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

  const deterministic = async (
    disclosure: 'not_configured' | 'groq_unreachable' | 'groq_rejected',
    reason: string,
    extraTools: ToolResultLike[] = [],
    extra: Record<string, any> = {}
  ) => {
    const det = await deterministicReply({
      message,
      lang,
      context,
      executeTool: deps.executeTool,
      disclosure,
    });
    return {
      status: 200,
      body: {
        success: true,
        reply: det.reply,
        mode: disclosure === 'not_configured' ? 'deterministic' : 'deterministic_fallback',
        reason,
        intent: det.intent,
        model: null,
        modelDowngraded: false,
        invokedTools: [...extraTools, ...det.invokedTools],
        learnedMemory: [],
        ...extra,
      },
    };
  };

  if (!deps.groqApiKey) {
    return deterministic('not_configured', 'groq_not_configured');
  }

  const messages: Array<any> = [
    { role: 'system', content: deps.buildSystemPrompt({ lang, context, centralMemory }) },
  ];
  if (Array.isArray(input.history)) {
    for (const h of input.history.slice(-MAX_HISTORY_TURNS)) {
      const content = typeof h?.content === 'string' ? h.content : typeof h?.text === 'string' ? h.text : '';
      if (!content.trim()) continue;
      messages.push({
        role: h.sender === 'assistant' || h.role === 'assistant' ? 'assistant' : 'user',
        content: content.slice(0, MAX_HISTORY_CHARS),
      });
    }
  }
  messages.push({ role: 'user', content: message });

  let finalReplyText: string | null = null;
  let successfulModel = '';
  const invokedTools: ToolResultLike[] = [];

  for (const modelName of deps.candidateModels) {
    try {
      // Fresh copy per model so a failed model's tool turns never leak into
      // the next model's context.
      const attemptMessages = [...messages];
      const firstPassData = await deps.groqChat(modelName, attemptMessages, true);
      const choiceMessage = firstPassData?.choices?.[0]?.message;
      if (!choiceMessage) continue;

      if (Array.isArray(choiceMessage.tool_calls) && choiceMessage.tool_calls.length > 0) {
        attemptMessages.push(choiceMessage);
        for (const toolCall of choiceMessage.tool_calls.slice(0, MAX_TOOL_CALLS)) {
          const toolName = toolCall.function?.name || 'unknown_tool';
          let toolArgs: any = null;
          try {
            toolArgs = JSON.parse(toolCall.function?.arguments || '{}');
          } catch {
            toolArgs = null;
          }
          const toolResult: ToolResultLike =
            toolArgs && typeof toolArgs === 'object'
              ? await deps.executeTool(toolName, toolArgs, context)
              : {
                  name: toolName,
                  labelAr: 'الأداة الذكية',
                  labelEn: 'Smart Tool',
                  status: 'error',
                  input: {},
                  output: { status: 'error', error: 'Unparseable tool arguments' },
                  summaryAr: 'تعذر تنفيذ الأداة: وسائط غير صالحة.',
                  summaryEn: 'Tool not executed: invalid arguments.',
                };
          toolResult.id = toolCall.id;
          invokedTools.push(toolResult);
          attemptMessages.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            name: toolName,
            content: JSON.stringify(toolResult.output),
          });
        }
        const secondPassData = await deps.groqChat(modelName, attemptMessages, false);
        finalReplyText = secondPassData?.choices?.[0]?.message?.content || null;
      } else {
        finalReplyText = choiceMessage.content || null;
      }
      if (finalReplyText) {
        successfulModel = modelName;
        break;
      }
    } catch {
      // Try the next candidate model; total failure falls back below.
    }
  }

  if (!finalReplyText) {
    return deterministic('groq_unreachable', 'groq_unreachable', invokedTools);
  }

  // Strip widget tags the model was told never to emit, then guard numbers.
  const noWidgets = finalReplyText.replace(/\[WIDGET:[^\]]*\]/g, '').trim();
  const guard = guardModelReply({
    reply: noWidgets,
    userMessage: message,
    context,
    centralMemory,
    invokedTools,
  });
  if (!guard.ok) {
    return deterministic('groq_rejected', 'groq_reply_rejected_untraceable_or_false_claim', invokedTools, {
      rejectedModel: successfulModel,
      untraceableNumbers: guard.untraceable.slice(0, 10),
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

  return {
    status: 200,
    body: {
      success: true,
      reply: cleanedReply,
      mode: 'groq',
      model: successfulModel,
      modelDowngraded: successfulModel !== deps.candidateModels[0],
      invokedTools,
      learnedMemory,
    },
  };
}
