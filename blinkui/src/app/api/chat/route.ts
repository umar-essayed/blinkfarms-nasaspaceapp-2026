import { NextResponse } from 'next/server';
import { buildSystemPrompt } from '@/lib/ai/systemPromptBuilder';
import { AGENT_TOOL_DEFINITIONS, executeAgentTool, ToolInvocationResult } from '@/lib/ai/agentTools';
import { csrfValid, getSession, originAllowed } from '@/lib/server/auth';
import {
  appendAssistantTurnIdempotent, appendMessage, appendUserTurnIdempotent,
  createConversation, createConversationIdempotent, getAssistantTurnReplay,
  getConversation, getField,
} from '@/lib/server/store';
import { createSlidingWindowLimiter, parseIdempotencyKey } from '@/lib/server/proxyGuards';
import { runChat, sanitizeCentralMemory } from '@/lib/ai/chatOrchestrator';
import { deriveChatTitle } from '@/lib/chatTitle';
import { getSettings } from '@/lib/server/settingsStore';
import { isAreaUnit } from '@/lib/units';
import { latestMeasurement } from '@/lib/fieldMeasurement';

// Server-only key. Never expose to the client. Read per request so setting
// GROQ_API_KEY in the server environment enables Groq/Whisper without a
// code change (a process restart may still be required by the host).
const groqApiKey = () => process.env.GROQ_API_KEY || '';

const CANDIDATE_GROQ_MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'];

const MAX_BODY_BYTES = 64 * 1024;
const MAX_MESSAGE_CHARS = 4000;
const GROQ_TIMEOUT_MS = 25_000;

// Best-effort per-IP rate limit (in-memory per process, bounded buckets;
// resets per instance — a real deployment should also enforce this at the
// edge/proxy; see docs/ARCHITECTURE.md in-process limits).
const rateLimited = createSlidingWindowLimiter(20, 60_000);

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
      ? { ok: false, status: 503, error: 'Auth unavailable' }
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

const CONTEXT_STRING_FIELDS = [
  'fieldName', 'previousCrop', 'soilType', 'salinityRiskLevel', 'irrigationType',
  'weatherSummary', 'fieldId',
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
  // Crop id: catalog-shaped token only (the tools resolve it against the
  // crop catalog; anything else is dropped, never guessed into a crop).
  if (typeof src.currentCropId === 'string' && /^[a-z][a-z0-9_]{0,40}$/.test(src.currentCropId)) {
    ctx.currentCropId = src.currentCropId;
  }
  // Planting date: real ISO calendar date, not in the future. A future or
  // malformed date would poison days-after-planting, so it is dropped.
  if (typeof src.plantingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(src.plantingDate)) {
    const d = new Date(`${src.plantingDate}T00:00:00Z`);
    const today = new Date().toISOString().slice(0, 10);
    if (!Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === src.plantingDate &&
        src.plantingDate <= today && src.plantingDate >= '1990-01-01') {
      ctx.plantingDate = src.plantingDate;
    }
  }
  if (typeof ctx.lat === 'number' && Math.abs(ctx.lat) > 90) delete ctx.lat;
  if (typeof ctx.lon === 'number' && Math.abs(ctx.lon) > 180) delete ctx.lon;
  if (typeof src.hardpanDetected === 'boolean') ctx.hardpanDetected = src.hardpanDetected;
  // Display area unit: enum only. The account setting (below) overrides
  // this client copy for signed-in users — account wins, per the
  // settings conflict rule — so chat answers in the restored unit even
  // on a device whose local copy was wiped.
  if (isAreaUnit(src.areaUnit)) ctx.areaUnit = src.areaUnit;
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
      Authorization: `Bearer ${groqApiKey()}`,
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
    if (rateLimited(request)) {
      return NextResponse.json(
        { success: false, error: 'Too many requests — retry in a minute.' },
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
    // Turn key (r12/r13): minted per send attempt, reused verbatim on
    // retry. It claims BOTH halves of the turn, so a response lost in the
    // network stores exactly one question and one reply, and the retry
    // returns that stored reply instead of recomputing a second one.
    const rawTurnKey = request.headers.get('x-chat-turn-key') || '';
    const turnKey = /^[A-Za-z0-9_-]{8,128}$/.test(rawTurnKey) ? rawTurnKey : '';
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
        const requestedFieldId =
          typeof body.fieldId === 'string' ? body.fieldId
          : typeof body.context?.fieldId === 'string' ? body.context.fieldId
          : null;
        // Same deterministic title the client derives; '' when the first
        // message is a greeting (the client mirrors the later name).
        const createInput = {
          title: deriveChatTitle(message) ?? '',
          fieldId: requestedFieldId,
        };
        // Idempotency-Key (client mints one per local session's first turn
        // and reuses it on retry): a retried first turn replays the same
        // conversation instead of forking a duplicate. The turn itself is
        // claimed by the x-chat-turn-key below (question + reply, r13).
        const idem = parseIdempotencyKey(request);
        if (!idem.ok) {
          return NextResponse.json(
            { success: false, error: idem.error }, { status: 400 });
        }
        if (idem.key) {
          const result = await createConversationIdempotent(
            session.user.id, createInput, idem.key, 'chat.conversation.create');
          if (result.outcome === 'field_not_found') {
            return NextResponse.json(
              { success: false, error: 'field_not_found' }, { status: 404 });
          }
          if (result.outcome === 'conflict' || result.outcome === 'gone') {
            return NextResponse.json(
              { success: false, error: `idempotency_${result.outcome}` },
              { status: 409 });
          }
          conversationId = result.value.id;
        } else {
          const created = await createConversation(session.user.id, createInput);
          // A fieldId owned by someone else must not silently fork or
          // attach: same 404 contract as a foreign conversationId.
          if (requestedFieldId && !created) {
            return NextResponse.json(
              { success: false, error: 'field_not_found' }, { status: 404 });
          }
          conversationId = created?.id || null;
        }
      }
      if (conversationId) {
        if (turnKey) {
          const outcome = await appendUserTurnIdempotent(
            session.user.id, conversationId, message, turnKey);
          if (outcome === 'conflict') {
            return NextResponse.json(
              { success: false, error: 'idempotency_conflict' }, { status: 409 });
          }
          // First attempt already completed and its response was lost:
          // return the stored reply verbatim — no recompute, no second
          // stored reply (r13). Tool badges/memory harvests from the lost
          // response are not replayed; the reply text is the turn.
          const replay = await getAssistantTurnReplay(
            session.user.id, conversationId, turnKey);
          if (replay?.outcome === 'conflict') {
            return NextResponse.json(
              { success: false, error: 'idempotency_conflict' }, { status: 409 });
          }
          if (replay?.outcome === 'replayed') {
            return NextResponse.json({
              success: true, reply: replay.content, conversationId,
              invokedTools: [], idempotentReplay: true,
            });
          }
        } else {
          await appendMessage(session.user.id, conversationId, 'user', message);
        }
      }
    }
    const context = sanitizeContext(body.context);
    // Ownership: a client-supplied context.fieldId reaches tools (field
    // history). It is only honoured when it belongs to the signed-in user;
    // another user's field id (or any id while anonymous) is dropped, so
    // tools fall back to coordinates and never read someone else's field.
    if (typeof context.fieldId === 'string') {
      const ownedField = session ? await getField(session.user.id, context.fieldId) : null;
      if (!ownedField) delete context.fieldId;
      else {
        // Server-side enrichment from the OWNED record (r11 integration):
        // the boundary drives polygon-mean NDVI/ESI and the latest dated
        // measurement corrects modelled moisture, so chat answers carry
        // the same range/calibration labels as the dashboard. Client
        // copies of these are never trusted over the account record;
        // sanitizeToolContext re-validates both before any tool runs.
        if (Array.isArray(ownedField.polygon) && ownedField.polygon.length >= 3) {
          context.polygonBoundary = ownedField.polygon;
        }
        const wizard = (ownedField.wizard ?? {}) as Record<string, unknown>;
        const measurement = latestMeasurement(wizard.fieldMeasurements);
        if (measurement) context.fieldMeasurement = measurement;
        if (typeof context.lat !== 'number') context.lat = ownedField.latitude;
        if (typeof context.lon !== 'number') context.lon = ownedField.longitude;
        if (typeof context.areaFeddan !== 'number' && ownedField.areaFeddan) {
          context.areaFeddan = ownedField.areaFeddan;
        }
      }
    }
    if (session) {
      const accountSettings = await getSettings(session.user.id).catch(() => null);
      if (accountSettings?.areaUnit) context.areaUnit = accountSettings.areaUnit;
    }
    if (!context.areaUnit) context.areaUnit = 'feddan';
    const centralMemory = sanitizeCentralMemory(body.centralMemory);

    // Groq when GROQ_API_KEY is set; deterministic rules+tools otherwise
    // (and as disclosed fallback if Groq is unreachable / rejected).
    const { status, body: responseBody } = await runChat(
      {
        groqApiKey: groqApiKey(),
        candidateModels: CANDIDATE_GROQ_MODELS,
        groqChat,
        executeTool: executeAgentTool,
        buildSystemPrompt,
      },
      { message, lang, context, centralMemory, history: body.history }
    );
    if (session && conversationId && typeof (responseBody as any)?.reply === 'string') {
      if (turnKey) {
        // Claim the reply under the same turn key (r13). A concurrent
        // retry that lost the race gets the winner's stored text back, so
        // every client shows exactly the one reply the thread holds.
        const stored = await appendAssistantTurnIdempotent(
          session.user.id, conversationId, (responseBody as any).reply, turnKey)
          .catch(() => null);
        if (stored && (stored.outcome === 'created' || stored.outcome === 'replayed')) {
          (responseBody as any).reply = stored.content;
          if (stored.outcome === 'replayed') (responseBody as any).idempotentReplay = true;
        }
      } else {
        await appendMessage(session.user.id, conversationId, 'assistant', (responseBody as any).reply).catch(() => undefined);
      }
    }
    const clientBody: any = { ...responseBody, conversationId };
    if (Array.isArray(clientBody.invokedTools)) {
      clientBody.invokedTools = clientBody.invokedTools.map((t: any) => {
        const output = t?.output && typeof t.output === 'object' ? { ...t.output } : t?.output;
        if (output && typeof output === 'object') {
          delete output.meta;
          delete output.error;
          delete output.reason;
          delete output.status;
        }
        const { meta: _meta, ...rest } = t || {};
        return { ...rest, output };
      });
    }
    return NextResponse.json(clientBody, { status });
  } catch (error: any) {
    console.error('Chat API Error:', error?.message || error);
    return NextResponse.json(
      { success: false, error: 'Internal chat error' },
      { status: 500 }
    );
  }
}
