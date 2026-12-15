// Lost-response chat retry proof (r13) against a RUNNING BlinkFarms UI server.
//
// Simulates the real failure: the server stores the turn (question + reply)
// but the response never reaches the client, so the client retries with the
// SAME x-chat-turn-key (and the same conversation-create Idempotency-Key on
// the first turn, exactly like chat/page.tsx). The stored conversation must
// then hold exactly ONE user message and ONE assistant reply, and the retry
// must return the stored reply verbatim — never a recomputed second reply.
//
// Usage: BASE_URL=http://127.0.0.1:3113 node scripts/e2e-chat-lost-response.mjs
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:3000').replace(/\/$/, '');
let passed = 0;
function check(name, cond, extra = '') {
  if (!cond) throw new Error(`FAIL: ${name} ${extra}`);
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

function makeClient() {
  const cookies = new Map();
  async function call(method, path, body, extraHeaders = {}) {
    const headers = { 'Content-Type': 'application/json', Origin: BASE, ...extraHeaders };
    headers.Cookie = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    if (method !== 'GET') headers['x-csrf-token'] = cookies.get('blinkfarms_csrf') || '';
    const res = await fetch(`${BASE}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const line of res.headers.getSetCookie?.() || []) {
      const [pair] = line.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* html */ }
    return { status: res.status, data };
  }
  return { call };
}

const stamp = Date.now();
const a = makeClient();
let r = await a.call('POST', '/api/auth/register', {
  email: `e2e-lost-${stamp}@example.com`, password: 'lost-pass-123', name: 'مزارع الإثبات',
});
check('register', r.status === 201, `status=${r.status}`);

const question = 'يعني إيه NDVI؟';
const turnKey = `lost-turn-${stamp}-one`;
const createKey = `lost-create-${stamp}`;
const headers = { 'x-chat-turn-key': turnKey, 'Idempotency-Key': createKey };

// Attempt 1: server processes and stores the turn; the response is then
// "lost" — discarded without the client learning conversationId or reply.
const lost = await a.call('POST', '/api/chat',
  { message: question, conversationId: null, lang: 'ar', history: [], context: {} }, headers);
check('first attempt stored server-side (200 + reply)', lost.status === 200 && !!lost.data.reply,
  `status=${lost.status}`);
const storedConversationId = lost.data.conversationId;
const storedReply = lost.data.reply;

// Retry exactly like the UI retry bar: same text, same turn key, still no
// conversationId locally (it was in the lost response), same create key.
const retry = await a.call('POST', '/api/chat',
  { message: question, conversationId: null, lang: 'ar', history: [], context: {} }, headers);
check('retry returns 200', retry.status === 200, `status=${retry.status}`);
check('retry lands in the same conversation (no fork)',
  retry.data.conversationId === storedConversationId,
  `retry=${retry.data.conversationId} stored=${storedConversationId}`);
check('retry returns the stored reply verbatim (no recompute)',
  retry.data.reply === storedReply);

r = await a.call('GET', `/api/conversations/${storedConversationId}`);
const msgs = r.data.conversation?.messages || r.data.messages || [];
check('stored thread is exactly one user + one assistant message',
  msgs.length === 2 && msgs[0].role === 'user' && msgs[1].role === 'assistant',
  `count=${msgs.length} roles=${msgs.map((m) => m.role).join(',')}`);
check('stored assistant content equals the reply the retry showed',
  msgs[1]?.content === retry.data.reply);

// Second turn inside the known conversation, same lost-response pattern,
// plus a concurrent double-retry storm on the same turn key.
const q2 = 'وإيه ESI؟';
const turnKey2 = `lost-turn-${stamp}-two`;
const h2 = { 'x-chat-turn-key': turnKey2 };
const lost2 = await a.call('POST', '/api/chat',
  { message: q2, conversationId: storedConversationId, lang: 'ar', history: [], context: {} }, h2);
check('second turn stored (200 + reply)', lost2.status === 200 && !!lost2.data.reply);
const [retryA, retryB] = await Promise.all([
  a.call('POST', '/api/chat',
    { message: q2, conversationId: storedConversationId, lang: 'ar', history: [], context: {} }, h2),
  a.call('POST', '/api/chat',
    { message: q2, conversationId: storedConversationId, lang: 'ar', history: [], context: {} }, h2),
]);
check('concurrent retries both return the stored reply verbatim',
  retryA.data.reply === lost2.data.reply && retryB.data.reply === lost2.data.reply);
r = await a.call('GET', `/api/conversations/${storedConversationId}`);
const msgs2 = r.data.conversation?.messages || r.data.messages || [];
check('after storm: exactly 2 user + 2 assistant messages, alternating',
  msgs2.length === 4 && msgs2.map((m) => m.role).join(',') === 'user,assistant,user,assistant',
  `count=${msgs2.length} roles=${msgs2.map((m) => m.role).join(',')}`);

// Same turn key with different text is still a hard conflict.
const conflict = await a.call('POST', '/api/chat',
  { message: 'سؤال مختلف تمامًا', conversationId: storedConversationId, lang: 'ar', history: [], context: {} },
  h2);
check('same turn key + different text -> 409', conflict.status === 409,
  `status=${conflict.status}`);

console.log(`\nPASS ${passed}/${passed} lost-response chat checks`);
