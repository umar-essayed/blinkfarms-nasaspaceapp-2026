// Offline tests for the deterministic chat brain, Groq orchestration guard,
// and Whisper honesty contract. Run: npm run test:chat (compiles the pure
// TS modules to .test-dist first; no network, no keys, no Next server).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanVisible, deterministicReply, extractCrop } from '../.test-dist/deterministicChat.js';
import { runChat, guardModelReply } from '../.test-dist/chatOrchestrator.js';
import { transcribeAudio } from '../.test-dist/voiceTranscription.js';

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

test('deterministic: field update is a proposal, never claimed saved', async () => {
  const r = await det('غيّر مساحة الحقل إلى ٢٠ فدان');
  assert.equal(r.calls[0].name, 'update_field_parameters');
  assert.equal(r.calls[0].args.area_feddan, 20);
  assert.match(r.reply, /لم يتم تحديث أو حفظ/);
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
import { formatToolResult, fieldFacts } from '../.test-dist/deterministicChat.js';
import { extractNumbers } from '../.test-dist/chatOrchestrator.js';

test('formatToolResult: yield ratio shown as percent, NaN listed unavailable', () => {
  const out = formatToolResult({
    name: 'simulate_crop_scenario', labelAr: 'x', labelEn: 'x', status: 'success', input: {},
    output: { provenance: 'local_model_estimate', expectedYieldRatio: 0.85, topsisScore: NaN },
    summaryAr: 'تقدير محلي.', summaryEn: 'Local estimate.',
  }, 'ar');
  assert.match(out, /85%/);
  assert.doesNotMatch(out, /0\.85/);
  assert.match(out, /غير متاح من الأداة/);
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
