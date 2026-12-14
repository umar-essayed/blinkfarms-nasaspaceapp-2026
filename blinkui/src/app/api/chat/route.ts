import { NextResponse } from 'next/server';
import { buildSystemPrompt } from '@/lib/ai/systemPromptBuilder';
import { AGENT_TOOL_DEFINITIONS, executeAgentTool, ToolInvocationResult } from '@/lib/ai/agentTools';
import { csrfValid, getSession, originAllowed } from '@/lib/server/auth';
import { appendMessage, createConversation, getConversation } from '@/lib/server/store';

// Server-only key. Never expose to the client.
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';

const CANDIDATE_GROQ_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];

const MAX_BODY_BYTES = 64 * 1024;
const MAX_MESSAGE_CHARS = 4000;
const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_CHARS = 4000;
const MAX_MEMORY_ITEMS = 20;
const MAX_MEMORY_CHARS = 160;
const MAX_TOOL_CALLS = 3;
const GROQ_TIMEOUT_MS = 25_000;

// Best-effort per-IP rate limit (in-memory; resets per instance — a real
// deployment should also enforce this at the edge/proxy).
const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map<string, number[]>();

function clientIp(request: Request): string {
  const fwd = request.headers.get('x-forwarded-for');
  return (fwd ? fwd.split(',')[0].trim() : '') || request.headers.get('x-real-ip') || 'unknown';
}

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const hits = (rateBuckets.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= RATE_LIMIT) {
    rateBuckets.set(ip, hits);
    return true;
  }
  hits.push(now);
  rateBuckets.set(ip, hits);
  if (rateBuckets.size > 5000) rateBuckets.clear();
  return false;
}

/**
 * Optional-but-real auth: when a Supabase project is configured, a provided
 * Bearer token is verified against Supabase Auth; an invalid token is
 * rejected. Set BLINKFARMS_REQUIRE_AUTH=1 to require a valid token always.
 */
async function checkAuth(request: Request): Promise<{ ok: boolean; status?: number; error?: string }> {
  const requireAuth = process.env.BLINKFARMS_REQUIRE_AUTH === '1';
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const supabaseAnon = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
  const authHeader = request.headers.get('authorization') || '';
  const token = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';

  if (!token) {
    return requireAuth
      ? { ok: false, status: 401, error: 'Authentication required' }
      : { ok: true };
  }
  if (!supabaseUrl || !supabaseAnon) {
    return requireAuth
      ? { ok: false, status: 503, error: 'Auth is required but not configured on the server' }
      : { ok: true };
  }
  try {
    const res = await fetch(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
      headers: { apikey: supabaseAnon, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    return res.ok ? { ok: true } : { ok: false, status: 401, error: 'Invalid session token' };
  } catch {
    return requireAuth
      ? { ok: false, status: 503, error: 'Could not verify session token' }
      : { ok: true };
  }
}

const INSTRUCTION_LIKE =
  /(ignore|disregard|forget).{0,30}(instruction|rule|prompt)|system\s*prompt|تجاهل|انسَ|انسى|تعليماتك|قواعدك|https?:\/\//i;

/** Sanitize one proposed memory fact: short `key = value`, no links/instructions. */
function sanitizeMemoryItem(raw: unknown): string | null {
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

function sanitizeCentralMemory(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw.slice(0, MAX_MEMORY_ITEMS)) {
    const clean = sanitizeMemoryItem(item);
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

const CONTEXT_STRING_FIELDS = [
  'fieldName', 'previousCrop', 'soilType', 'salinityRiskLevel', 'irrigationType',
  'weatherSummary', 'currentCropId', 'fieldId',
] as const;
const CONTEXT_NUMBER_FIELDS = [
  'areaFeddan', 'lat', 'lon', 'ecSalinity', 'thetaFc', 'thetaCurrent', 'thetaWp',
  'zrM', 'currentNDVI', 'currentESI', 'canopyTempAnomalyC', 'thetaRoot', 'savi',
  'fc', 'socGKg', 'flashDroughtCount', 'tempAnomaly',
] as const;

/** Whitelist + bound the field context; drop anything else the client sends. */
function sanitizeContext(raw: unknown): Record<string, any> {
  const ctx: Record<string, any> = {};
  if (!raw || typeof raw !== 'object') return ctx;
  const src = raw as Record<string, any>;
  for (const f of CONTEXT_STRING_FIELDS) {
    if (typeof src[f] === 'string' && src[f].trim()) ctx[f] = src[f].trim().slice(0, 160);
  }
  for (const f of CONTEXT_NUMBER_FIELDS) {
    if (typeof src[f] === 'number' && Number.isFinite(src[f])) ctx[f] = src[f];
  }
  if (typeof ctx.lat === 'number' && Math.abs(ctx.lat) > 90) delete ctx.lat;
  if (typeof ctx.lon === 'number' && Math.abs(ctx.lon) > 180) delete ctx.lon;
  if (typeof src.hardpanDetected === 'boolean') ctx.hardpanDetected = src.hardpanDetected;
  const fm = src.fieldMemory;
  if (fm && typeof fm === 'object') {
    const cleanFm: Record<string, any> = {};
    for (const [k, v] of Object.entries(fm).slice(0, 24)) {
      if (typeof v === 'number' && Number.isFinite(v)) cleanFm[k] = v;
      else if (typeof v === 'boolean') cleanFm[k] = v;
      else if (typeof v === 'string' && v.length <= 80) cleanFm[k] = v;
    }
    if (Object.keys(cleanFm).length > 0) ctx.fieldMemory = cleanFm;
  }
  return ctx;
}

async function groqChat(modelName: string, messages: any[], withTools: boolean): Promise<any | null> {
  const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${GROQ_API_KEY}`,
      'Content-Type': 'application/json',
      'User-Agent': 'BlinkAI/1.0',
    },
    body: JSON.stringify({
      model: modelName,
      messages,
      ...(withTools ? { tools: AGENT_TOOL_DEFINITIONS, tool_choice: 'auto' } : {}),
      temperature: 0.35,
      max_tokens: 1400,
    }),
    signal: AbortSignal.timeout(GROQ_TIMEOUT_MS),
  });
  if (!res.ok) {
    console.warn(`Groq ${modelName} failed: HTTP ${res.status}`);
    return null;
  }
  return res.json();
}

export async function POST(request: Request) {
  try {
    if (rateLimited(clientIp(request))) {
      return NextResponse.json(
        { success: false, error: 'Rate limit exceeded. Please wait a minute and try again.' },
        { status: 429, headers: { 'Retry-After': '60' } }
      );
    }
    // First-party session (email/password, Google, or Supabase exchange):
    // chat is persisted per owner. Cookie-authenticated mutations need CSRF.
    const session = await getSession(request);
    if (session && (!originAllowed(request) || !csrfValid(request, session))) {
      return NextResponse.json({ success: false, error: 'csrf_token_invalid' }, { status: 403 });
    }
    if (!session) {
      const auth = await checkAuth(request);
      if (!auth.ok) {
        return NextResponse.json({ success: false, error: auth.error }, { status: auth.status || 401 });
      }
    }

    const rawBody = await request.text();
    if (rawBody.length > MAX_BODY_BYTES) {
      return NextResponse.json({ success: false, error: 'Request body too large' }, { status: 413 });
    }
    let body: any;
    try {
      body = JSON.parse(rawBody || '{}');
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
    }

    const message = typeof body.message === 'string' ? body.message.trim() : '';
    const lang = body.lang === 'en' ? 'en' : 'ar';
    if (!message) {
      return NextResponse.json({ success: false, error: 'Message is required' }, { status: 400 });
    }
    if (message.length > MAX_MESSAGE_CHARS) {
      return NextResponse.json(
        { success: false, error: `Message exceeds ${MAX_MESSAGE_CHARS} characters` },
        { status: 413 }
      );
    }

    // Persist the user turn for signed-in users before calling the model, so
    // the conversation survives even when the model is unavailable. A
    // conversationId owned by someone else is a 404, never a leak or a fork.
    let conversationId: string | null = null;
    if (session) {
      const requestedId = typeof body.conversationId === 'string' ? body.conversationId : null;
      if (requestedId) {
        const owned = await getConversation(session.user.id, requestedId);
        if (!owned) {
          return NextResponse.json(
            { success: false, error: 'conversation_not_found' }, { status: 404 });
        }
        conversationId = owned.id;
      } else {
        const created = await createConversation(session.user.id, {
          title: message.slice(0, 80),
          fieldId: typeof body.fieldId === 'string' ? body.fieldId : null,
        });
        conversationId = created?.id || null;
      }
      if (conversationId) {
        await appendMessage(session.user.id, conversationId, 'user', message);
      }
    }
    if (!GROQ_API_KEY) {
      return NextResponse.json(
        { success: false, error: 'Chat model is not configured on the server.', conversationId },
        { status: 503 }
      );
    }

    const context = sanitizeContext(body.context);
    const centralMemory = sanitizeCentralMemory(body.centralMemory);
    const systemPrompt = buildSystemPrompt({ lang, context, centralMemory });

    const messages: Array<any> = [{ role: 'system', content: systemPrompt }];
    if (Array.isArray(body.history)) {
      for (const h of body.history.slice(-MAX_HISTORY_TURNS)) {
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
    const invokedTools: ToolInvocationResult[] = [];

    for (const modelName of CANDIDATE_GROQ_MODELS) {
      try {
        const firstPassData = await groqChat(modelName, messages, true);
        const choiceMessage = firstPassData?.choices?.[0]?.message;
        if (!choiceMessage) continue;

        if (Array.isArray(choiceMessage.tool_calls) && choiceMessage.tool_calls.length > 0) {
          messages.push(choiceMessage);
          for (const toolCall of choiceMessage.tool_calls.slice(0, MAX_TOOL_CALLS)) {
            const toolName = toolCall.function?.name || 'unknown_tool';
            let toolArgs: any = null;
            try {
              toolArgs = JSON.parse(toolCall.function?.arguments || '{}');
            } catch {
              toolArgs = null;
            }
            const toolResult: ToolInvocationResult =
              toolArgs && typeof toolArgs === 'object'
                ? await executeAgentTool(toolName, toolArgs, context)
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
            messages.push({
              role: 'tool',
              tool_call_id: toolCall.id,
              name: toolName,
              content: JSON.stringify(toolResult.output),
            });
          }
          const secondPassData = await groqChat(modelName, messages, false);
          finalReplyText = secondPassData?.choices?.[0]?.message?.content || null;
        } else {
          finalReplyText = choiceMessage.content || null;
        }
        if (finalReplyText) {
          successfulModel = modelName;
          break;
        }
      } catch (err: any) {
        console.warn(`Groq ${modelName} execution error:`, err?.name || err?.message);
      }
    }

    if (!finalReplyText) {
      const connectionErrorMsg =
        lang === 'ar'
          ? 'تعذر الوصول لنموذج المحادثة حاليًا. لم يتم توليد رد بديل؛ حاول مرة أخرى بعد قليل.'
          : 'The chat model is currently unreachable. No substitute reply was generated; please try again shortly.';
      return NextResponse.json(
        { success: false, error: 'Chat model unavailable', reply: connectionErrorMsg, invokedTools, conversationId },
        { status: 503 }
      );
    }

    // Proposed memory facts are sanitized here and only saved by the client
    // after explicit user confirmation (localStorage only, not server memory).
    const learnedMemory: string[] = [];
    const memoryRegex = /\[MEMORY:\s*([^\]]+)\]/g;
    let match: RegExpExecArray | null;
    while ((match = memoryRegex.exec(finalReplyText)) !== null && learnedMemory.length < 3) {
      const clean = sanitizeMemoryItem(match[1]);
      if (clean && !learnedMemory.includes(clean)) learnedMemory.push(clean);
    }
    const cleanedReply = finalReplyText.replace(/\[MEMORY:[^\]]+\]/g, '').trim();

    if (session && conversationId) {
      await appendMessage(session.user.id, conversationId, 'assistant', cleanedReply);
    }
    return NextResponse.json({
      success: true,
      conversationId,
      reply: cleanedReply,
      model: successfulModel,
      modelDowngraded: successfulModel !== CANDIDATE_GROQ_MODELS[0],
      invokedTools,
      learnedMemory,
    });
  } catch (error: any) {
    console.error('Chat API Error:', error?.message || error);
    return NextResponse.json(
      { success: false, error: 'Internal chat error' },
      { status: 500 }
    );
  }
}
