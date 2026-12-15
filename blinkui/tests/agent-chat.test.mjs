// Offline tests for the deterministic chat brain, Groq orchestration guard,
// and Whisper honesty contract. Run: npm run test:chat (compiles the pure
// TS modules to .test-dist first; no network, no keys, no Next server).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanVisible, deterministicReply, extractCrop } from '../.test-dist/ai/deterministicChat.js';
import { runChat, guardModelReply } from '../.test-dist/ai/chatOrchestrator.js';
import { transcribeAudio } from '../.test-dist/ai/voiceTranscription.js';

// Stub tool executor mimicking agentTools' honesty contract.
function stubTools(calls) {
  return async (name, args, ctx) => {
    calls.push({ name, args });
    const base = { name, labelAr: name, labelEn: name, input: args };
    if (name === 'get_smart_irrigation_prescription') {
      if (ctx.thetaCurrent === undefined) {
        return { ...base, status: 'not_available', output: { status: 'not_available', reason: 'no moisture inputs' },
          summaryAr: 'غير متاح: لا توجد قياسات رطوبة تربة حقيقية ممررة، فلا يمكن حساب جرعة ري صادقة.',
          summaryEn: 'Not available: no real soil-moisture inputs.' };
      }
      return { ...base, status: 'success', output: { provenance: 'python_engine_estimate', prescribedIrrigationMmToday: 12.5 },
        summaryAr: 'حسب محرك Python جرعة الري من قياسات الرطوبة الممررة (تقدير).', summaryEn: 'Dose computed.' };
    }
    if (name === 'query_ithmar_knowledge_base') {
      if (args.crop_name === 'طماطم') {
        return { ...base, status: 'not_available', output: { status: 'not_available' },
          summaryAr: 'غير متاح: لا توجد إرشادات داخلية لهذا المحصول.', summaryEn: 'Not available.' };
      }
      return { ...base, status: 'success',
        output: { provenance: 'internal_estimate_not_official', disclaimerAr: 'إرشادات داخلية تقديرية، ليست رسمية.',
          fertilizationScheduleAr: '75 وحدة أزوت على 3 دفعات.' },
        summaryAr: 'إرشادات داخلية تقديرية (ليست رسمية).', summaryEn: 'Internal estimate.' };
    }
    if (name === 'simulate_crop_scenario') {
      if (!args.salinity_level && !ctx.salinityRiskLevel) {
        return { ...base, status: 'not_available', output: { status: 'not_available' },
          summaryAr: 'غير متاح: مستوى ملوحة التربة غير معروف.', summaryEn: 'Not available: salinity unknown.' };
      }
      return { ...base, status: 'success',
        output: { provenance: 'local_model_estimate', expectedYieldRatio: 0.82, waterDemandM3Feddan: 2100 },
        summaryAr: 'تقدير محلي للمحصول.', summaryEn: 'Local estimate.' };
    }
    if (name === 'update_field_parameters') {
      return { ...base, status: 'not_available', output: { status: 'not_available', saved: false, proposedFields: { areaFeddan: args.area_feddan } },
        summaryAr: 'غير متاح: لم يتم تحديث أو حفظ أي بيانات.', summaryEn: 'Not available: nothing saved.' };
    }
    return { ...base, status: 'not_available', output: { status: 'not_available' },
      summaryAr: 'غير متاح.', summaryEn: 'Not available.' };
  };
}

const det = (message, ctx = {}, lang = 'ar') => {
  const calls = [];
  return deterministicReply({ message, lang, context: ctx, executeTool: stubTools(calls), disclosure: 'not_configured' })
    .then((r) => ({ ...r, calls }));
};

test('crop extraction: longest alias wins', () => {
  assert.equal(extractCrop('ازرع فول سوداني؟'), 'فول سوداني');
  assert.equal(extractCrop('ذرة رفيعة تنفع؟'), 'سورجم');
  assert.equal(extractCrop('تسميد القمح'), 'قمح');
  assert.equal(extractCrop('hello there'), null);
});

test('deterministic: field status lists real numbers and unavailable, no coords', async () => {
  const r = await det('حالة الحقل ايه؟', { fieldName: 'حقل أ', areaFeddan: 12, lat: 30.1, lon: 31.2, soilType: 'طينية' });
  assert.match(r.reply, /12/);
  assert.match(r.reply, /طينية/);
  assert.match(r.reply, /غير متاح/);
  assert.doesNotMatch(r.reply, /30\.1|31\.2/);
  assert.match(r.reply, /وضع حتمي/);
  assert.equal(r.calls.length, 0);
});

test('deterministic: irrigation without moisture data says unavailable, invents no dose', async () => {
  const r = await det('أروي قد ايه النهاردة؟', { areaFeddan: 5 });
  assert.equal(r.calls[0].name, 'get_smart_irrigation_prescription');
  assert.match(r.reply, /غير متاح/);
  assert.doesNotMatch(r.reply, /\d+(\.\d+)?\s*(ملم|mm)/);
});

test('deterministic: irrigation with moisture inputs formats tool number + source', async () => {
  const r = await det('جرعة الري كام؟', { thetaCurrent: 0.21, irrigationType: 'تنقيط' });
  assert.match(r.reply, /12\.5/);
  assert.match(r.reply, /المصدر:/);
});

test('deterministic: guidance carries internal-estimate disclaimer; unknown crop unavailable', async () => {
  const ok = await det('تسميد القمح ازاي؟');
  assert.equal(ok.calls[0].args.topic, 'fertilization_schedule');
  assert.match(ok.reply, /ليست رسمية/);
  assert.match(ok.reply, /75/);
  const missing = await det('تسميد الطماطم ازاي؟');
  assert.match(missing.reply, /غير متاح/);
});

test('deterministic: crop trial needs salinity; Arabic digits/percent parsed', async () => {
  const noSal = await det('لو زرعت قمح وقللت المياه ٢٠٪؟');
  assert.match(noSal.reply, /غير متاح/);
  assert.equal(noSal.calls[0].args.water_availability_percent, 80);
  const ok = await det('لو زرعت قمح في ملوحة متوسطة؟');
  assert.equal(ok.calls[0].args.salinity_level, 'moderate');
  // r8: yield ratio is shown as a percent (82%), matching the summary.
  assert.match(ok.reply, /82%/);
  assert.doesNotMatch(ok.reply, /0\.82/);
  assert.match(ok.reply, /2,100/);
});

test('deterministic: what-if without a lever asks instead of simulating zeros', async () => {
  const r = await det('ماذا لو حصل تغيير؟');
  assert.equal(r.intent, 'what_if_clarify');
  assert.equal(r.calls.length, 0);
});

test('deterministic: field update asks confirmation first, executes nothing', async () => {
  const r = await det('غيّر مساحة الحقل إلى ٢٠ فدان');
  assert.equal(r.intent, 'update_confirm_request');
  assert.equal(r.calls.length, 0);
  assert.match(r.reply, /لسه ما اتحفظش حاجة/);
  assert.match(r.reply, /للتأكيد اكتب «أكد»/);
});

test('deterministic: unknown question is honest scope, no invented answer', async () => {
  const r = await det('ايه رأيك في البورصة؟');
  assert.equal(r.intent, 'unknown');
  assert.match(r.reply, /غير متاح/);
  assert.equal(r.calls.length, 0);
});

// --- Orchestration: missing key, Groq success, guard, fallback -------------

function deps(overrides = {}) {
  const calls = [];
  return {
    calls,
    groqApiKey: '',
    candidateModels: ['model-a', 'model-b'],
    groqChat: async () => { throw new Error('groqChat must not be called without a key'); },
    executeTool: stubTools(calls),
    buildSystemPrompt: () => 'system',
    ...overrides,
  };
}
const input = (message, ctx = {}) => ({ message, lang: 'ar', context: ctx, centralMemory: [] });

test('missing GROQ_API_KEY: deterministic success, Groq never called', async () => {
  const { status, body } = await runChat(deps(), input('حالة الحقل؟', { areaFeddan: 7 }));
  assert.equal(status, 200);
  assert.equal(body.success, true);
  assert.equal(body.mode, 'deterministic');
  assert.equal(body.reason, 'groq_not_configured');
  assert.equal(body.model, null);
  assert.match(body.reply, /7/);
});

test('with key: Groq reply with traceable numbers passes', async () => {
  const d = deps({
    groqApiKey: 'test-key',
    groqChat: async () => ({ choices: [{ message: { content: 'مساحة حقلك 12 فدان كما هو مسجل.' } }] }),
  });
  const { body } = await runChat(d, input('مساحتي كام؟', { areaFeddan: 12 }));
  assert.equal(body.mode, 'groq');
  assert.equal(body.model, 'model-a');
  assert.match(body.reply, /12/);
});

test('with key: invented number is rejected -> disclosed deterministic fallback', async () => {
  const d = deps({
    groqApiKey: 'test-key',
    groqChat: async () => ({ choices: [{ message: { content: 'اروِ 47 ملم اليوم وستوفر 9300 جنيه.' } }] }),
  });
  const { body } = await runChat(d, input('أروي قد ايه؟', { areaFeddan: 5 }));
  assert.equal(body.mode, 'deterministic_fallback');
  assert.equal(body.reason, 'groq_reply_rejected_untraceable_or_false_claim');
  assert.ok(body.untraceableNumbers.includes(47));
  assert.doesNotMatch(body.reply, /47|9300/);
  assert.match(body.reply, /غير متاح/);
});

test('with key: tool executes, its numbers trace, not_available is honored', async () => {
  let pass = 0;
  const d = deps({
    groqApiKey: 'test-key',
    groqChat: async () => {
      pass += 1;
      if (pass === 1) {
        return { choices: [{ message: { content: null, tool_calls: [
          { id: 't1', function: { name: 'get_smart_irrigation_prescription', arguments: '{}' } },
        ] } }] };
      }
      return { choices: [{ message: { content: 'جرعة الري غير متاحة لغياب قياسات الرطوبة.' } }] };
    },
  });
  const { body } = await runChat(d, input('أروي قد ايه؟', { areaFeddan: 5 }));
  assert.equal(body.mode, 'groq');
  assert.equal(body.invokedTools[0].status, 'not_available');
});

test('with key: Groq unreachable -> deterministic fallback, not a dead 503', async () => {
  const d = deps({ groqApiKey: 'test-key', groqChat: async () => null });
  const { status, body } = await runChat(d, input('حالة الحقل؟', { areaFeddan: 3 }));
  assert.equal(status, 200);
  assert.equal(body.mode, 'deterministic_fallback');
  assert.equal(body.reason, 'groq_unreachable');
  assert.match(body.reply, /تعذر الوصول لنموذج المحادثة/);
});

test('guard: false save claim after saved:false is rejected', () => {
  const g = guardModelReply({
    reply: 'تم حفظ مساحة الحقل بنجاح.',
    userMessage: 'غير المساحة',
    context: {},
    centralMemory: [],
    invokedTools: [{ name: 'update_field_parameters', status: 'not_available', output: { saved: false }, summaryAr: '', summaryEn: '' }],
  });
  assert.equal(g.ok, false);
  assert.equal(g.falseSaveClaim, true);
});

// --- Whisper ----------------------------------------------------------------

const audio = () => new Blob(['fake-audio'], { type: 'audio/webm' });

test('whisper missing key: explicit not_available, no fake transcript, fetch untouched', async () => {
  let fetched = false;
  const { status, body } = await transcribeAudio(
    { groqApiKey: '', fetchFn: async () => { fetched = true; } },
    { file: audio(), ext: 'webm', language: 'ar' }
  );
  assert.equal(status, 503);
  assert.equal(body.code, 'transcription_not_available');
  assert.equal(body.text, null);
  assert.match(body.error, /غير متاح/);
  assert.equal(fetched, false);
});

test('whisper with key: returns cleaned transcript + model', async () => {
  const { status, body } = await transcribeAudio(
    { groqApiKey: 'test-key', fetchFn: async () => ({ ok: true, json: async () => ({ text: '[موسيقى] أروي القمح امتى؟' }) }) },
    { file: audio(), ext: 'webm', language: 'ar' }
  );
  assert.equal(status, 200);
  assert.equal(body.mode, 'groq_whisper');
  assert.equal(body.model, 'whisper-large-v3-turbo');
  assert.equal(body.text, 'أروي القمح امتى؟');
});

test('whisper with key: all models fail -> 502, no empty success', async () => {
  const { status, body } = await transcribeAudio(
    { groqApiKey: 'test-key', fetchFn: async () => ({ ok: false, status: 500 }) },
    { file: audio(), ext: 'webm', language: 'en' }
  );
  assert.equal(status, 502);
  assert.equal(body.code, 'transcription_failed');
  assert.equal(body.text, null);
});

// --- Bidi / numeral system ---------------------------------------------------
const LRI = '\u2066', RLI = '\u2067', PDI = '\u2069';

test('cleanVisible: Latin/number/unit runs isolated inside Arabic', () => {
  assert.equal(
    cleanVisible('الملوحة 1.2 dS/m بتاريخ 2026-12-10', 'ar'),
    `الملوحة ${LRI}1.2 dS/m${PDI} بتاريخ ${LRI}2026-12-10${PDI}`
  );
  assert.equal(
    cleanVisible('درجة الحقل 85/100 والحرارة +2°C', 'ar'),
    `درجة الحقل ${LRI}85/100${PDI} والحرارة ${LRI}+2°C${PDI}`
  );
  assert.equal(
    cleanVisible('الإحداثيات 30.04, 31.24 والساعة 13:37', 'ar'),
    `الإحداثيات ${LRI}30.04, 31.24${PDI} والساعة ${LRI}13:37${PDI}`
  );
});

test('cleanVisible: Arabic run isolated inside English', () => {
  assert.equal(
    cleanVisible('Crop قمح قمح needs water', 'en'),
    `Crop ${RLI}قمح قمح${PDI} needs water`
  );
});

test('cleanVisible: one numeral system, no emoji, agency names gone', () => {
  const out = cleanVisible('💧 نقص مياه ٢٠٪ من NASA POWER ⚠️', 'ar');
  assert.equal(out, `نقص مياه ${LRI}20%${PDI} من طقس تاريخي`);
  assert.doesNotMatch(out, /[٠-٩٪]|NASA|ناسا/);
});

test('cleanVisible: idempotent and markdown links/code untouched', () => {
  const once = cleanVisible('راجع [الدليل](https://example.com/a1) وقيمة NDVI', 'ar');
  assert.equal(cleanVisible(once, 'ar'), once);
  assert.match(once, /\[الدليل\]\(https:\/\/example\.com\/a1\)/);
  assert.equal(cleanVisible('{"ndvi": 0.62}', 'ar', { isolate: false }), '{"ndvi": 0.62}');
});

test('deterministic replies carry no emoji', async () => {
  const r = await det('سلام');
  assert.doesNotMatch(r.reply, /[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF]/);
});

// --- r8 number-consistency regressions ---
import { formatToolResult, fieldFacts } from '../.test-dist/ai/deterministicChat.js';
import { extractNumbers } from '../.test-dist/ai/chatOrchestrator.js';

test('formatToolResult: yield ratio shown as percent, NaN listed unavailable', () => {
  const out = formatToolResult({
    name: 'simulate_crop_scenario', labelAr: 'x', labelEn: 'x', status: 'success', input: {},
    output: { provenance: 'local_model_estimate', expectedYieldRatio: 0.85, topsisScore: NaN },
    summaryAr: 'تقدير محلي.', summaryEn: 'Local estimate.',
  }, 'ar');
  assert.match(out, /85%/);
  assert.doesNotMatch(out, /0\.85/);
  assert.match(out, /غير متاح:/);
  assert.doesNotMatch(out, /NaN/);
});

test('formatToolResult: degraded irrigation depth is labelled', () => {
  const out = formatToolResult({
    name: 'fetch_nasa_drought_telemetry', labelAr: 'x', labelEn: 'x', status: 'success', input: {},
    output: { provenance: 'python_engine', prescribedIrrigationMmToday: 128.6, irrigationDepthDegraded: true },
    summaryAr: 'عمق الري تقدير متدهور.', summaryEn: 'Degraded.',
  }, 'ar');
  assert.match(out, /تقدير متدهور/);
  assert.match(out, /128\.6/);
});

test('fieldFacts: out-of-range values are unavailable, not facts', () => {
  const { available, unavailable } = fieldFacts(
    { areaFeddan: -5, ecSalinity: -1, thetaCurrent: 2, currentNDVI: 7, currentESI: 1.4 }, 'ar');
  assert.equal(available.length, 0);
  assert.ok(unavailable.length >= 5);
});

test('extractNumbers: sign is part of the number', () => {
  assert.deepEqual(extractNumbers('خسارة -450 جنيه وربح 450'), [-450, 450]);
});

// --- r9: deterministic intent routing (brain) -------------------------------
import { classifyIntents } from '../.test-dist/ai/deterministicChat.js';
import { buildSystemPrompt } from '../.test-dist/ai/systemPromptBuilder.js';

const detH = (message, history, ctx = {}) => {
  const calls = [];
  return deterministicReply({ message, lang: 'ar', context: ctx, executeTool: stubTools(calls), disclosure: 'not_configured', history })
    .then((r) => ({ ...r, calls }));
};

test('r9 defect: irrigation question with امتى/ميعاد never becomes planting date', async () => {
  for (const m of ['أروي القمح امتى؟', 'ميعاد ري القمح؟', 'امتى أروي؟', 'جرعة الري كام؟']) {
    const plan = classifyIntents(m);
    assert.equal(plan[0].kind, 'irrigation', m);
    assert.equal(plan[0].tool, 'get_smart_irrigation_prescription', m);
    assert.ok(!plan.some((p) => p.topic === 'planting_window'), m);
  }
  const planting = classifyIntents('امتى أزرع القمح؟');
  assert.equal(planting[0].topic, 'planting_window');
});

test('r9: bare امتى / bare crop clarify with zero tool calls', async () => {
  for (const m of ['امتى؟', 'قمح', 'القمح امتى؟']) {
    const r = await det(m);
    assert.equal(r.intent, 'clarify', m);
    assert.equal(r.calls.length, 0, m);
    assert.match(r.reply, /[؟?]/);
  }
});

test('r9: multi-intent runs each planned tool once, in message order', async () => {
  const r = await det('أروي القمح امتى وتسميده ازاي؟', { thetaCurrent: 0.21 });
  assert.deepEqual(r.intents, ['irrigation', 'guidance']);
  assert.deepEqual(r.calls.map((c) => c.name), ['get_smart_irrigation_prescription', 'query_ithmar_knowledge_base']);
  assert.match(r.reply, /12\.5/);
  assert.match(r.reply, /75/);
  const dup = await det('أروي قد ايه؟ وأروي قد ايه؟', { thetaCurrent: 0.21 });
  assert.equal(dup.calls.length, 1);
});

test('r9: follow-ups inherit crop/topic from history', async () => {
  const history = [
    { role: 'user', content: 'امتى أزرع القمح؟' },
    { role: 'assistant', content: 'إرشادات داخلية تقديرية.' },
  ];
  const fert = await detH('والتسميد؟', history);
  assert.equal(fert.calls[0].name, 'query_ithmar_knowledge_base');
  assert.equal(fert.calls[0].args.crop_name, 'قمح');
  assert.equal(fert.calls[0].args.topic, 'fertilization_schedule');
  const when = await detH('وامتى؟', [
    { role: 'user', content: 'أروي القمح قد ايه؟' },
    { role: 'assistant', content: 'غير متاح.' },
  ]);
  assert.equal(when.intent, 'irrigation');
  const why = await detH('ليه؟', history);
  assert.equal(why.intent, 'explain_crop');
  assert.equal(why.calls[0].args.crop_name, 'قمح');
});

test('r9: cancellation executes nothing, even with action words', async () => {
  for (const m of ['لأ بلاش تغير المساحة', 'الغي التحديث', 'بلاش']) {
    const r = await det(m);
    assert.equal(r.intent, 'cancel', m);
    assert.equal(r.calls.length, 0, m);
    assert.match(r.reply, /ما نفذتش حاجة/);
  }
});

test('r9: confirmation flow — propose, confirm executes proposal, cancel drops it', async () => {
  const propose = await det('غيّر مساحة الحقل إلى 20 فدان');
  assert.equal(propose.calls.length, 0);
  const history = [
    { role: 'user', content: 'غيّر مساحة الحقل إلى 20 فدان' },
    { role: 'assistant', content: propose.reply },
  ];
  const confirmed = await detH('أكد', history);
  assert.equal(confirmed.intent, 'update_field');
  assert.equal(confirmed.calls[0].name, 'update_field_parameters');
  assert.equal(confirmed.calls[0].args.area_feddan, 20);
  assert.match(confirmed.reply, /لم يتم تحديث أو حفظ/);
  const cancelled = await detH('بلاش', history);
  assert.equal(cancelled.intent, 'cancel');
  assert.equal(cancelled.calls.length, 0);
  const stray = await det('تمام');
  assert.equal(stray.intent, 'confirm_none');
  assert.equal(stray.calls.length, 0);
});

test('r9: concept explanation needs no tool and no field number', async () => {
  const r = await det('يعني ايه NDVI؟');
  assert.equal(r.intent, 'concept');
  assert.equal(r.calls.length, 0);
  assert.match(r.reply, /مؤشر خضرة/);
  assert.match(r.reply, /مش قياس/);
  const ec = await det('يعني ايه ملوحة؟');
  assert.equal(ec.intent, 'concept');
  assert.equal(ec.calls.length, 0);
});

test('r9: guidance without crop clarifies; with history crop it runs', async () => {
  const noCrop = await det('التسميد ازاي؟');
  assert.equal(noCrop.intent, 'guidance_clarify');
  assert.equal(noCrop.calls.length, 0);
});

// --- r9: model is language layer only (mock models) --------------------------

test('r9 mock stupid model: tool hallucination is blocked, brain tool runs once', async () => {
  const d = deps({
    groqApiKey: 'test-key',
    groqChat: async (model, messages, withTools) => {
      assert.equal(withTools, false);
      return { choices: [{ message: { content: null, tool_calls: [
        { id: 'x', function: { name: 'delete_everything', arguments: '{}' } },
        { id: 'y', function: { name: 'query_ithmar_knowledge_base', arguments: '{"crop_name":"قمح","topic":"planting_window"}' } },
      ] } }] };
    },
  });
  const { body } = await runChat(d, input('أروي القمح امتى؟', { areaFeddan: 5 }));
  assert.equal(body.mode, 'deterministic_fallback');
  assert.equal(body.blockedToolCalls, 4); // 2 per candidate model, none executed
  assert.deepEqual(d.calls.map((c) => c.name), ['get_smart_irrigation_prescription']);
  assert.match(body.reply, /غير متاح/);
});

test('r9 mock inventing model: small-int schedule + official source + promise rejected', async () => {
  const d = deps({
    groqApiKey: 'test-key',
    groqChat: async () => ({ choices: [{ message: { content: 'اروِ كل 3 أيام، دي توصية رسمية من وزارة الزراعة ومضمونة.' } }] }),
  });
  const { body } = await runChat(d, input('أروي قد ايه؟', { areaFeddan: 5 }));
  assert.equal(body.mode, 'deterministic_fallback');
  assert.equal(body.guard.inventedSourceOrPromise, true);
  assert.doesNotMatch(body.reply, /وزارة|مضمون/);
});

test('r9 mock inventing model: dropping غير متاح / estimate label rejected', async () => {
  const dropUnavailable = deps({
    groqApiKey: 'test-key',
    groqChat: async () => ({ choices: [{ message: { content: 'الري تمام، متقلقش.' } }] }),
  });
  const a = await runChat(dropUnavailable, input('أروي قد ايه؟', { areaFeddan: 5 }));
  assert.equal(a.body.mode, 'deterministic_fallback');
  assert.equal(a.body.guard.droppedUnavailable, true);
  const dropLabel = deps({
    groqApiKey: 'test-key',
    groqChat: async () => ({ choices: [{ message: { content: 'تسميد القمح: 75 وحدة أزوت على 3 دفعات.' } }] }),
  });
  const b = await runChat(dropLabel, input('تسميد القمح ازاي؟'));
  assert.equal(b.body.mode, 'deterministic_fallback');
  assert.equal(b.body.guard.droppedLabels, true);
});

test('r9 mock failing/absent model: deterministic answer stands', async () => {
  const failing = deps({ groqApiKey: 'test-key', groqChat: async () => { throw new Error('down'); } });
  const a = await runChat(failing, input('تسميد القمح ازاي؟'));
  assert.equal(a.body.mode, 'deterministic_fallback');
  assert.match(a.body.reply, /75/);
  const absent = await runChat(deps(), input('تسميد القمح ازاي؟'));
  assert.equal(absent.body.mode, 'deterministic');
  assert.match(absent.body.reply, /75/);
});

test('r9 mock good rephrase: passes, tools from brain only, downgrade disclosed', async () => {
  let n = 0;
  const d = deps({
    groqApiKey: 'test-key',
    groqChat: async () => {
      n += 1;
      if (n === 1) return null;
      return { choices: [{ message: { content: 'جرعة الري المحسوبة 12.5 مم، وده تقدير المحرك مش قياس.' } }] };
    },
  });
  const { body } = await runChat(d, input('جرعة الري كام؟', { thetaCurrent: 0.21 }));
  assert.equal(body.mode, 'groq');
  assert.equal(body.model, 'model-b');
  assert.equal(body.modelDowngraded, true);
  assert.deepEqual(d.calls.map((c) => c.name), ['get_smart_irrigation_prescription']);
});

test('r9: model cannot confirm an update the user never confirmed', async () => {
  const d = deps({
    groqApiKey: 'test-key',
    groqChat: async () => ({ choices: [{ message: { content: 'تم تحديث مساحة الحقل إلى 20 فدان.' } }] }),
  });
  const { body } = await runChat(d, input('غيّر مساحة الحقل إلى 20 فدان'));
  assert.equal(body.mode, 'deterministic_fallback');
  assert.equal(body.guard.falseActionClaim, true);
  assert.equal(d.calls.length, 0);
  assert.match(body.reply, /للتأكيد/);
});

test('r9 guard: unverified local notes never ground a number', () => {
  const g = guardModelReply({
    reply: 'مساحتك 999 فدان.',
    userMessage: 'مساحتي كام؟',
    context: {},
    centralMemory: ['المساحة = 999 فدان'],
    invokedTools: [],
  });
  assert.equal(g.ok, false);
  assert.ok(g.untraceable.includes(999));
});

test('r9 system prompt: taxonomy, no invented source/promise/action, no banned names', () => {
  const ar = buildSystemPrompt({ lang: 'ar', context: { areaFeddan: 12 }, centralMemory: [] });
  for (const s of ['قياس', 'نموذج', 'تقدير', 'غير متاح', 'طبقة لغة فقط', 'تأكيد', 'سؤال ري يفضل سؤال ري']) {
    assert.match(ar, new RegExp(s));
  }
  assert.doesNotMatch(ar, /NASA|ناسا|Space Apps|Challenge/i);
  const en = buildSystemPrompt({ lang: 'en', context: {}, centralMemory: [] });
  assert.match(en, /language layer only/);
  assert.doesNotMatch(en, /NASA|Space Apps|Challenge/i);
});

test('deterministic: field status shows current crop + planting date from context', async () => {
  const r = await det('حالة الحقل', {
    fieldName: 'حقل أ', areaFeddan: 3, currentCropId: 'wheat', plantingDate: '2026-11-15',
  });
  assert.match(r.reply, /قمح/);
  assert.match(r.reply, /2026-11-15/);
  assert.ok(!/المحصول الحالي/.test(r.reply.split('غير متاح:')[1] || ''));
});

test('deterministic: irrigation asks one-line clarification when crop/date missing', async () => {
  const r = await det('أروي النهاردة؟', { fieldName: 'حقل أ' });
  assert.match(r.reply, /ناقص من حقلّك: المحصول الحالي · تاريخ الزراعة/);
  const full = await det('أروي النهاردة؟', { currentCropId: 'wheat', plantingDate: '2026-11-15' });
  assert.ok(!/ناقص من حقلّك/.test(full.reply));
});

test('deterministic: two fields, same question, context never mixes', async () => {
  const a = await det('حالة الحقل', { fieldName: 'حقل القمح', currentCropId: 'wheat', plantingDate: '2026-11-15' });
  const b = await det('حالة الحقل', { fieldName: 'حقل الذرة', currentCropId: 'maize', plantingDate: '2026-06-01' });
  assert.match(a.reply, /حقل القمح/);
  assert.ok(!/ذرة|2026-06-01/.test(a.reply));
  assert.match(b.reply, /حقل الذرة/);
  assert.ok(!/قمح|2026-11-15/.test(b.reply));
});

// --- r10: field-status display format (values unchanged) -------------------

const R10_CTX = {
  fieldName: 'حقل القمح', areaFeddan: 12.5, lat: 30.1, lon: 31.2,
  currentCropId: 'wheat', plantingDate: '2026-11-15', previousCrop: 'برسيم',
  soilType: 'طينية', salinityRiskLevel: 'متوسطة', ecSalinity: 1.8,
  irrigationType: 'تنقيط', hardpanDetected: false,
  weatherSummary: 'مشمس 28 درجة', thetaCurrent: 0.24,
  currentNDVI: 0.62, currentESI: 0.71, canopyTempAnomalyC: 1.4,
};
// Every number the pre-r10 template printed for R10_CTX (dap excluded:
// it depends on the run date, checked by shape instead).
const R10_NUMBERS = ['12.5', '2026-11-15', '1.8', '28', '0.24', '0.62', '0.71', '1.4'];

test('r10 field status ar: grouped short lines, same numbers, no coords', async () => {
  const r = await det('حالة الحقل', R10_CTX);
  for (const n of R10_NUMBERS) assert.ok(r.reply.includes(n), `missing ${n}`);
  assert.doesNotMatch(r.reply, /30\.1|31\.2/);
  for (const h of ['**الحقل**', '**المحصول**', '**التربة والري**', '**الطقس والمؤشرات**']) {
    assert.ok(r.reply.includes(h), `missing heading ${h}`);
  }
  assert.match(r.reply, /منذ \S+ يوم/);
  assert.match(r.reply, /غير مشتبه بها/);
  assert.ok(!r.reply.includes('غير متاح:'), 'nothing unavailable in full ctx');
  for (const line of r.reply.split('\n')) {
    assert.ok(line.length <= 70, `dense line (${line.length}): ${line}`);
  }
});

test('r10 field status en: grouped short lines, same numbers', async () => {
  const r = await deterministicReply({
    message: 'field status', lang: 'en', context: R10_CTX,
    executeTool: async () => { throw new Error('no tool'); }, disclosure: 'none',
  });
  for (const n of R10_NUMBERS) assert.ok(r.reply.includes(n), `missing ${n}`);
  for (const h of ['**Field**', '**Crop**', '**Soil & irrigation**', '**Weather & indices**']) {
    assert.ok(r.reply.includes(h), `missing heading ${h}`);
  }
  assert.match(r.reply, /days ago/);
  assert.match(r.reply, /not suspected/);
  for (const line of r.reply.split('\n')) {
    assert.ok(line.length <= 70, `dense line (${line.length}): ${line}`);
  }
});

test('r10 field status sparse: unavailable grouped in short lines', async () => {
  const r = await det('حالة الحقل', { fieldName: 'حقل أ', areaFeddan: 3 });
  assert.ok(r.reply.includes('3'));
  const tail = r.reply.split('غير متاح:')[1] || '';
  const groupLines = tail.split('\n').filter((l) => l.startsWith('- '));
  assert.ok(groupLines.length >= 4 && groupLines.length <= 10, `group lines: ${groupLines.length}`);
  for (const label of ['المحصول الحالي', 'تاريخ الزراعة', 'نوع التربة', 'نظام الري', 'NDVI']) {
    assert.ok(tail.includes(label), `missing unavailable ${label}`);
  }
  for (const line of r.reply.split('\n')) {
    assert.ok(line.length <= 70, `dense line (${line.length}): ${line}`);
  }
});

// --- r11: area unit everywhere in chat -------------------------------------
const stripIso = (t) => t.replace(/[\u2066-\u2069]/g, '');
test('r11 field status: area in chosen unit, no feddan leak', async () => {
  const ha = await det('حالة الحقل', { fieldName: 'حقل أ', areaFeddan: 10, areaUnit: 'hectare' });
  assert.ok(stripIso(ha.reply).includes('4.20 هكتار'), ha.reply);
  assert.ok(!ha.reply.includes('فدان'), ha.reply);
  const sqm = await det('حالة الحقل', { fieldName: 'حقل أ', areaFeddan: 10, areaUnit: 'sqm' });
  assert.ok(stripIso(sqm.reply).includes('42,008 م²'), sqm.reply);
  const fed = await det('حالة الحقل', { fieldName: 'حقل أ', areaFeddan: 10 });
  assert.ok(stripIso(fed.reply).includes('10.00 فدان'), fed.reply);
  const bad = await det('حالة الحقل', { fieldName: 'حقل أ', areaFeddan: 10, areaUnit: 'acre' });
  assert.ok(stripIso(bad.reply).includes('10.00 فدان'), bad.reply);
});

test('r11 tool numbers: per-feddan water demand converts to per-hectare', async () => {
  const r = await det('ينفع أزرع قمح في ملوحة متوسطة؟', { areaUnit: 'hectare' });
  // stub waterDemandM3Feddan = 2100 -> 2100 * 10000/4200.83 = 4,999 m³/ha
  assert.ok(stripIso(r.reply).includes('4,999'), r.reply);
  assert.ok(r.reply.includes('م³/هكتار'), r.reply);
  assert.ok(!r.reply.includes('م³/فدان'), r.reply);
});

test('r11 formatToolResult: catalog money never renders; yield range + prose factor note', () => {
  const tool = {
    name: 'query_ithmar_knowledge_base', labelAr: 'x', labelEn: 'x', input: {},
    status: 'success',
    output: {
      provenance: 'internal_estimate_not_official',
      fertilizationScheduleAr: '150 كجم سوبر فوسفات + يوريا 46% على 3 دفعات.',
      expectedYieldPerFeddan: '5 - 7 إردب / فدان (600 - 850 كجم بذور ممتازة)',
      economicsEgpEstimate: {
        avgCostPerFeddanEgp: 11000,
        netProfitPerFeddanEgp: 45000,
      },
    },
    summaryAr: 'إرشادات داخلية تقديرية (ليست رسمية).', summaryEn: 'Internal estimate.',
  };
  const ha = stripIso(formatToolResult(tool, 'ar', 'hectare'));
  // Catalog cost/profit estimates are blocked at render (r11 econ-perf):
  // profit exists only from user-entered inputs.
  assert.ok(!ha.includes('107,122'), ha);
  assert.ok(!ha.includes('26,185'), ha);
  assert.ok(!ha.includes('avgCostPerFeddanEgp'), ha);
  assert.ok(ha.includes('11.9 - 16.7 إردب / هكتار'), ha);
  assert.ok(ha.includes('1,428 - 2,023 كجم بذور ممتازة/هكتار'), ha);
  assert.ok(ha.includes('150 كجم سوبر فوسفات + يوريا 46%'), ha); // prose verbatim
  assert.ok(ha.includes('اضرب في 2.38'), ha);
  const fed = stripIso(formatToolResult(tool, 'ar', 'feddan'));
  assert.ok(!fed.includes('45,000'), fed);
  assert.ok(fed.includes('5 - 7 إردب / فدان'), fed);
  assert.ok(!fed.includes('اضرب في'), fed);
});

test('r11 update area: stated in hectare, confirmed in hectare, stored feddan', async () => {
  const ask = await det('غير المساحة إلى 8.4 هكتار', { areaUnit: 'hectare' });
  assert.ok(ask.reply.includes('هكتار'), ask.reply);
  assert.equal(ask.calls.length, 0);
  const history = [
    { role: 'user', content: 'غير المساحة إلى 8.4 هكتار' },
    { role: 'assistant', content: ask.reply },
  ];
  const calls = [];
  const done = await deterministicReply({
    message: 'أكد', lang: 'ar', context: { areaUnit: 'hectare' },
    executeTool: stubTools(calls), disclosure: 'none', history,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'update_field_parameters');
  // 8.4 ha = 19.996 feddan (display rounding only)
  assert.ok(Math.abs(calls[0].args.area_feddan - 19.996) < 0.01, JSON.stringify(calls[0].args));
  assert.ok(done.reply.includes('غير متاح'), done.reply);
});

test('r11 system prompt: area fact + unit rule in chosen unit', () => {
  const prompt = buildSystemPrompt({
    lang: 'ar',
    context: { fieldName: 'حقل أ', areaFeddan: 10, areaUnit: 'hectare' },
  });
  assert.ok(prompt.includes('المساحة (هكتار): 4.20 هكتار'), prompt);
  assert.ok(prompt.includes('وحدة المساحة المختارة: هكتار'), prompt);
  assert.ok(!prompt.includes('المساحة (فدان)'), prompt);
});

test('formatToolResult r11: depth range + calibration + NDVI basis labelled ar/en', () => {
  const tool = {
    name: 'fetch_nasa_drought_telemetry', labelAr: 'x', labelEn: 'x',
    status: 'success', input: {},
    output: {
      provenance: 'python_engine',
      prescribedIrrigationMmToday: 42,
      irrigationDepthRangeLowMm: 30,
      irrigationDepthRangeHighMm: 55,
      irrigationCalibration: 'uncalibrated_model',
      currentNDVI: 0.62,
      ndviBasis: 'polygon_mean',
      ndviCoveragePercent: 87,
    },
    summaryAr: 'جرعة اليوم المحسوبة 42 مم، ومجال حساسية معلن 30–55 مم.',
    summaryEn: 'Computed dose today 42 mm, declared sensitivity range 30–55 mm.',
  };
  const ar = formatToolResult(tool, 'ar');
  assert.match(ar, /مجال حساسية/);
  assert.match(ar, /نموذج غير معاير ميدانيًا/);
  assert.match(ar, /متوسط عينات داخل حدود الحقل/);
  assert.doesNotMatch(ar, /uncalibrated_model|polygon_mean/);
  const en = formatToolResult(tool, 'en');
  assert.match(en, /sensitivity range/);
  assert.match(en, /uncalibrated model/);
  assert.match(en, /sample mean inside the field boundary/);
});

// --- r12 chat UX -------------------------------------------------------------
import { humanizeToolDetails, classifyIntents as classifyR12 } from '../.test-dist/ai/deterministicChat.js';

test('r12: natural field-status phrasings understood ar/en', async () => {
  const ctx = { fieldName: 'حقل طنطا', areaFeddan: 5, currentCropId: 'wheat', plantingDate: '2026-11-20', soilType: 'clay', irrigationType: 'flood', previousCrop: 'maize' };
  const ar = await det('إيه حالة حقلّي دلوقتي؟', ctx);
  assert.equal(ar.intent, 'field_status');
  assert.match(ar.reply, /حقل طنطا/);
  assert.match(ar.reply, /طينية/);
  assert.match(ar.reply, /غمر/);
  assert.doesNotMatch(ar.reply, /clay|flood|maize/);
  const en = await det('How is my field doing?', ctx, 'en');
  assert.equal(en.intent, 'field_status');
  assert.match(en.reply, /Wheat/);
});

test('r12: quick-prompt rotation + compaction how-to + market price routing', async () => {
  assert.equal(classifyR12('إيه بدائل الدورة بعد محصولي؟')[0].kind, 'rotation');
  assert.equal(classifyR12('Rotation after my crop?')[0].kind, 'rotation');
  const fix = await det('إزاي أعالج انضغاط باطن التربة؟', { soilType: 'clay' });
  assert.equal(fix.intent, 'concept');
  assert.match(fix.reply, /افحص عمق/);
  assert.equal(fix.calls.length, 0);
  const price = await det('سعر الطماطم النهاردة كام؟');
  assert.equal(price.intent, 'market');
  assert.match(price.reply, /أسعار السوق غير متصلة/);
  assert.equal(price.calls.length, 0);
});

test('r12: irrigation with coordinates runs live field data, not theta calculator', async () => {
  const withCoords = classifyR12('أروي النهاردة ولا لأ؟', [], { lat: 30.85, lon: 31.05, areaFeddan: 5 });
  assert.equal(withCoords[0].kind, 'irrigation');
  assert.equal(withCoords[0].tool, 'fetch_nasa_drought_telemetry');
  const noCoords = classifyR12('أروي النهاردة ولا لأ؟', [], { areaFeddan: 5 });
  assert.equal(noCoords[0].tool, 'get_smart_irrigation_prescription');
  const withTheta = classifyR12('أروي النهاردة؟', [], { lat: 30.85, lon: 31.05, thetaCurrent: 0.21 });
  assert.equal(withTheta[0].tool, 'get_smart_irrigation_prescription');
});

test('r12: no internal runtime name in visible text', () => {
  assert.doesNotMatch(cleanVisible('بيانات الحقل من محرك Python وصلت', 'ar'), /Python/);
  assert.doesNotMatch(cleanVisible('Field Telemetry (Python engine)', 'en'), /Python/);
});

test('r12: telemetry reply is capped and decision-first', () => {
  const out = formatToolResult({
    name: 'fetch_nasa_drought_telemetry', labelAr: 'x', labelEn: 'x', status: 'success', input: {},
    output: {
      provenance: 'python_engine', observationDate: null, rootZoneMoistureMm: null,
      prescribedIrrigationMmToday: null, irrigationDepthRangeLowMm: null,
      irrigationDepthRangeHighMm: null, irrigationCalibration: 'uncalibrated_model',
      measurementAgeDays: null, splitRemainderMm: null, saturationWarning: false,
      irrigationDepthDegraded: false, evaporativeStressIndex: null,
      esiUnavailableReason: 'other', currentNDVI: 0.575, ndviBasis: 'point',
      ndviCoveragePercent: null, ndviAgeDays: 2,
    },
    summaryAr: 'بيانات حقلّك الحية: جرعة ري اليوم غير متاحة دلوقتي. المعايرة: نموذج غير معاير ميدانيًا.',
    summaryEn: 'x',
  }, 'ar');
  assert.match(out, /0\.575/);
  assert.doesNotMatch(out, /سبب غير مصنف|باقي الجرعة|عمر القياس الميداني|تغطية عينات/);
  assert.ok(out.split('\n').filter(Boolean).length <= 7, out);
});

test('r12: badge details are human rows, never raw JSON/codes', () => {
  const rows = humanizeToolDetails({
    name: 'get_smart_irrigation_prescription', labelAr: 'x', labelEn: 'x',
    status: 'not_available', input: {},
    output: {
      status: 'not_available', reason: 'No real soil-moisture inputs',
      error: { code: 'not_available', message: 'No real soil-moisture inputs', retryable: false },
      meta: { generatedAt: '2026-12-15T16:45:05.843Z', contextSource: 'client_supplied_unverified' },
    },
    summaryAr: 'غير متاح', summaryEn: 'x',
  }, 'ar');
  assert.deepEqual(rows, []);
  const ok = humanizeToolDetails({
    name: 'fetch_nasa_drought_telemetry', labelAr: 'x', labelEn: 'x',
    status: 'success', input: {},
    output: { currentNDVI: 0.575, ndviAgeDays: 2, evaporativeStressIndex: null, meta: {} },
    summaryAr: 'x', summaryEn: 'x',
  }, 'ar');
  assert.ok(ok.some((r) => /NDVI/.test(r.label) && r.value === '0.575'));
  assert.ok(ok.some((r) => /غير متاح/.test(r.value)));
  assert.doesNotMatch(JSON.stringify(ok), /generatedAt|client_supplied|not_available/);
});
