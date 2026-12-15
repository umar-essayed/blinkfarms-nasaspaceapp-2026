// Deterministic chat-title tests (derive / manual rename / legacy repair /
// owner-scoped persistence across a simulated reload and account switch).
// Run: node --test tests/chat-title.test.mjs
// (Node >= 22.6 strips the erasable types in the imported .ts modules.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAutoTitle,
  cleanManualTitle,
  deriveChatTitle,
  displayChatTitle,
  resolveSessionTitle,
  CHAT_TITLE_MAX_CHARS,
  CHAT_TITLE_MAX_WORDS,
} from '../src/lib/chatTitle.ts';
import {
  chatStorageKeys,
  ownerLangKey,
  resolvePreferredLang,
} from '../src/lib/chatScope.ts';

test('empty / punctuation / numbers-only / link-only -> null (placeholder stays)', () => {
  for (const input of ['', '   ', null, undefined, 42, '؟؟؟', '...', '12345', '٥٠٠',
    'https://example.com/field?id=3', 'www.example.com/x']) {
    assert.equal(deriveChatTitle(input), null, JSON.stringify(input));
  }
});

test('greeting-only -> null, in both languages', () => {
  for (const input of ['السلام عليكم', 'صباح الخير', 'أهلاً وسهلاً', 'إزيك؟',
    'hello', 'Hi!', 'good morning', 'hey']) {
    assert.equal(deriveChatTitle(input), null, input);
  }
});

test('Arabic: greeting stripped, question kept, trailing ؟ dropped', () => {
  assert.equal(
    deriveChatTitle('السلام عليكم ورحمة الله وبركاته، أروي القمح النهاردة ولا أستنى؟'),
    'أروي القمح النهاردة ولا أستنى'
  );
  assert.equal(
    deriveChatTitle('أهلاً وسهلاً، إيه أفضل محصول بعد القمح؟'),
    'إيه أفضل محصول بعد القمح'
  );
  assert.equal(deriveChatTitle('لو سمحت، أرش النهاردة ولا لأ؟'), 'أرش النهاردة ولا لأ');
  assert.equal(
    deriveChatTitle('إزيك؟ عامل إيه؟ أرش النهاردة ولا الرياح عالية؟'),
    'أرش النهاردة ولا الرياح عالية'
  );
});

test('English: greeting/filler stripped, first letter capitalized', () => {
  assert.equal(deriveChatTitle('hey, should I spray today?'), 'Should I spray today');
  assert.equal(
    deriveChatTitle('can you tell me when to irrigate wheat'),
    'Tell me when to irrigate wheat'
  );
});

test('long message: word-boundary cut within word/char caps, no ellipsis stored', () => {
  const ar = deriveChatTitle(
    'إيه أفضل محصول أزرعه بعد القمح في الأرض الطينية عندي في طنطا في الموسم الجاي؟'
  );
  assert.ok(ar.split(' ').length <= CHAT_TITLE_MAX_WORDS, ar);
  assert.ok(Array.from(ar).length <= CHAT_TITLE_MAX_CHARS, ar);
  assert.ok(!ar.includes('...') && !ar.includes('…'), ar);
  const en = deriveChatTitle(
    'How much water does wheat need per feddan in January on clay soil near Tanta?'
  );
  assert.ok(en.split(' ').length <= CHAT_TITLE_MAX_WORDS, en);
  assert.ok(Array.from(en).length <= CHAT_TITLE_MAX_CHARS, en);
  // One giant word is hard-cut, never left to break the layout.
  const giant = deriveChatTitle('x'.repeat(200));
  assert.equal(Array.from(giant).length, CHAT_TITLE_MAX_CHARS);
});

test('numbers: Arabic-Indic digits become Western; numbers alone never name a chat', () => {
  assert.equal(
    deriveChatTitle('عندي ٥ فدان قمح، أزرع إيه بعدها؟'),
    'عندي 5 فدان قمح أزرع إيه بعدها'
  );
  assert.equal(deriveChatTitle('٥٠٠'), null);
});

test('links and markdown are removed, the words around them survive', () => {
  assert.equal(
    deriveChatTitle('شوف https://x.com/a أروي إمتى؟'),
    'شوف أروي إمتى'
  );
  assert.equal(deriveChatTitle('**أروي** النهاردة؟'), 'أروي النهاردة');
});

test('first substantial sentence wins; bidi controls never reach the title', () => {
  assert.equal(
    deriveChatTitle('أروي النهاردة؟ وكمية المياه قد إيه للفدان؟'),
    'أروي النهاردة'
  );
  const spoofed = deriveChatTitle('\u202Eأروي القمح\u202C النهاردة؟');
  assert.equal(spoofed, 'أروي القمح النهاردة');
  assert.ok(!/[\u202A-\u202E\u2066-\u2069]/.test(spoofed));
});

test('placeholder is display-only and follows the current language', () => {
  assert.equal(displayChatTitle('', 'ar'), 'محادثة جديدة');
  assert.equal(displayChatTitle('', 'en'), 'New chat');
  // A placeholder stored by the old build never leaks across languages.
  assert.equal(displayChatTitle('محادثة جديدة', 'en'), 'New chat');
  assert.equal(displayChatTitle('New chat', 'ar'), 'محادثة جديدة');
  assert.equal(displayChatTitle('ري القمح', 'en'), 'ري القمح');
});

test('auto title: greeting first, real question names it; then it is stable', () => {
  let s = { title: '', titleSource: 'auto' };
  s = applyAutoTitle(s, 'السلام عليكم');
  assert.equal(s.title, '');
  s = applyAutoTitle(s, 'أروي القمح النهاردة؟');
  assert.equal(s.title, 'أروي القمح النهاردة');
  s = applyAutoTitle(s, 'وإيه عن التسميد؟');
  assert.equal(s.title, 'أروي القمح النهاردة');
});

test('manual title is never overwritten by auto-naming', () => {
  const s = { title: 'حقل طنطا', titleSource: 'manual' };
  assert.equal(applyAutoTitle(s, 'أروي إمتى؟').title, 'حقل طنطا');
  assert.equal(cleanManualTitle('  ري   القمح  '), 'ري القمح');
  assert.equal(cleanManualTitle('   '), null);
  assert.equal(cleanManualTitle('؟؟؟'), null);
  assert.ok(Array.from(cleanManualTitle('كلمة '.repeat(40))).length <= 80);
});

test('legacy sessions: crude/greeting titles re-derived, manual trusted', () => {
  const legacy = {
    title: 'السلام عليكم',
    messages: [
      { sender: 'assistant', content: 'أهلاً بك! كيف أساعدك اليوم؟' },
      { sender: 'user', content: 'السلام عليكم' },
      { sender: 'assistant', content: 'وعليكم السلام' },
      { sender: 'user', content: 'أرش البطاطس النهاردة؟' },
    ],
  };
  assert.deepEqual(resolveSessionTitle(legacy),
    { title: 'أرش البطاطس النهاردة', titleSource: 'auto' });
  assert.deepEqual(
    resolveSessionTitle({ title: 'محادثة جديدة', messages: [] }),
    { title: '', titleSource: 'auto' }
  );
  assert.deepEqual(
    resolveSessionTitle({ title: 'اسمي', titleSource: 'manual', messages: legacy.messages }),
    { title: 'اسمي', titleSource: 'manual' }
  );
  assert.deepEqual(
    resolveSessionTitle({ title: 'ري القمح', titleSource: 'auto', messages: legacy.messages }),
    { title: 'ري القمح', titleSource: 'auto' }
  );
});

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('reload + account switch: title persists for its owner, invisible to another', () => {
  const storage = fakeStorage();
  const ownerA = 'id:a';
  const ownerB = 'id:b';
  // Owner A names a chat (auto, then manual rename) and persists it.
  let session = { id: 's1', title: '', titleSource: 'auto', fieldKey: 'account:f1', messages: [] };
  session = applyAutoTitle(session, 'السلام عليكم، أروي القمح النهاردة؟');
  session = { ...session, title: cleanManualTitle('ري قمح طنطا'), titleSource: 'manual' };
  storage.setItem(chatStorageKeys(ownerA).sessions, JSON.stringify([session]));
  storage.setItem(ownerLangKey(ownerA), 'en');

  // Simulated reload for A: same storage, fresh parse + title resolution.
  const reloadedA = JSON.parse(storage.getItem(chatStorageKeys(ownerA).sessions))
    .map((x) => ({ ...x, ...resolveSessionTitle(x) }));
  assert.equal(reloadedA[0].title, 'ري قمح طنطا');
  assert.equal(reloadedA[0].titleSource, 'manual');
  assert.equal(resolvePreferredLang(storage.getItem(ownerLangKey(ownerA)), 'ar'), 'en');

  // Account B on the same device: no sessions, device language fallback.
  assert.equal(storage.getItem(chatStorageKeys(ownerB).sessions), null);
  assert.equal(resolvePreferredLang(storage.getItem(ownerLangKey(ownerB)), 'ar'), 'ar');
  assert.equal(resolvePreferredLang(null, 'en'), 'en');
  assert.equal(resolvePreferredLang('bogus', null), 'ar');
});
