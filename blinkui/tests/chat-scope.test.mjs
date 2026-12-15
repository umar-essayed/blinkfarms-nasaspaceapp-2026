// Chat isolation contract tests (owner + field scoping, composer keys).
// Run: node --test tests/chat-scope.test.mjs
// (Node >= 22.6 strips the erasable types in src/lib/chatScope.ts.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAT_LEGACY_KEYS,
  accountFieldKey,
  chatStorageKeys,
  clearChatLocalData,
  customFieldKey,
  notesForField,
  ownerScopeKey,
  parseFieldSnapshot,
  parseMemoryNotes,
  readScopedClaimingLegacy,
  sessionForField,
  shouldSendOnEnter,
} from '../src/lib/chatScope.ts';

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    keys: () => [...map.keys()],
  };
}

test('owner scope: id wins, email normalized, no identity -> null', () => {
  assert.equal(ownerScopeKey({ id: 'u1', email: 'A@B.com' }), 'id:u1');
  assert.equal(ownerScopeKey({ email: ' A@B.com ' }), 'email:a@b.com');
  assert.equal(ownerScopeKey({ name: 'x' }), null);
  assert.equal(ownerScopeKey(null), null);
});

test('two owners never share a storage key', () => {
  const a = chatStorageKeys('id:a');
  const b = chatStorageKeys('id:b');
  for (const k of Object.keys(a)) assert.notEqual(a[k], b[k]);
});

test('legacy data is claimed once, then gone for the next owner', () => {
  const storage = fakeStorage({ [CHAT_LEGACY_KEYS.sessions]: '[{"id":"s1"}]' });
  const a = chatStorageKeys('id:a').sessions;
  const b = chatStorageKeys('id:b').sessions;
  assert.equal(readScopedClaimingLegacy(storage, a, CHAT_LEGACY_KEYS.sessions), '[{"id":"s1"}]');
  assert.equal(storage.getItem(CHAT_LEGACY_KEYS.sessions), null);
  // Second owner on the same device sees nothing of the first owner's chats.
  assert.equal(readScopedClaimingLegacy(storage, b, CHAT_LEGACY_KEYS.sessions), null);
});

test('logout clears scoped + legacy chat data and context keys, keeps other keys', () => {
  const owner = 'id:a';
  const storage = fakeStorage({
    ...Object.fromEntries(Object.values(chatStorageKeys(owner)).map((k) => [k, 'x'])),
    ...Object.fromEntries(Object.values(CHAT_LEGACY_KEYS).map((k) => [k, 'x'])),
    blinkfarms_wizard_answers: '{}',
    blinkfarms_field_memory_overrides: '{}',
    blinkfarms_custom_polygon: '[[1,2]]',
    blinkfarms_lang: 'ar',
  });
  clearChatLocalData(storage, owner);
  assert.deepEqual(storage.keys().sort(), ['blinkfarms_custom_polygon', 'blinkfarms_lang']);
});

test('field identity: same boundary+name same key, different field different key', () => {
  const poly = [[30, 31], [30.1, 31], [30.1, 31.1]];
  assert.equal(customFieldKey('أ', poly), customFieldKey('أ', poly));
  assert.notEqual(customFieldKey('أ', poly), customFieldKey('ب', poly));
  assert.notEqual(accountFieldKey('1'), accountFieldKey('2'));
});

test('sessionForField returns only that field\u2019s latest session', () => {
  const sessions = [
    { id: 's1', fieldKey: 'account:1', updatedAt: '2026-01-01' },
    { id: 's2', fieldKey: 'account:2', updatedAt: '2026-01-03' },
    { id: 's3', fieldKey: 'account:1', updatedAt: '2026-01-02' },
  ];
  assert.equal(sessionForField(sessions, 'account:1').id, 's3');
  assert.equal(sessionForField(sessions, 'account:2').id, 's2');
  assert.equal(sessionForField(sessions, 'none'), null);
});

test('notes travel only with their own field; legacy untagged never sent', () => {
  const notes = parseMemoryNotes(JSON.stringify([
    'الملوحة = عالية',
    { text: 'الري = تنقيط', fieldKey: 'account:1' },
    { text: 'التربة = طينية', fieldKey: 'account:2' },
    { broken: true },
  ]));
  assert.equal(notes.length, 3);
  assert.deepEqual(notesForField(notes, 'account:1'), ['الري = تنقيط']);
  assert.deepEqual(notesForField(notes, 'account:2'), ['التربة = طينية']);
  assert.deepEqual(notesForField(notes, 'none'), []);
  assert.deepEqual(parseMemoryNotes('{broken'), []);
});

test('snapshot validation: malformed degrades to no-field, never invented', () => {
  assert.equal(parseFieldSnapshot(null).source, 'none');
  assert.equal(parseFieldSnapshot({ source: 'account' }).source, 'none');
  const ok = parseFieldSnapshot({
    key: 'account:1', source: 'account', name: 'حقل', areaFeddan: 3,
    lat: 999, lon: 31, cropId: 'wheat', plantingDate: '15/11/2026',
    accountFieldId: '1', wizard: { soilType: 'طينية', evil: 'x' },
  });
  assert.equal(ok.lat, null);
  assert.equal(ok.plantingDate, null);
  assert.equal(ok.cropId, 'wheat');
  assert.equal(ok.wizard.soilType, 'طينية');
  assert.equal(ok.wizard.evil, undefined);
});

test('composer: Enter sends, Shift+Enter newline, IME composition never sends', () => {
  assert.equal(shouldSendOnEnter({ key: 'Enter' }), true);
  assert.equal(shouldSendOnEnter({ key: 'Enter', shiftKey: true }), false);
  assert.equal(shouldSendOnEnter({ key: 'Enter', isComposing: true }), false);
  assert.equal(shouldSendOnEnter({ key: 'Enter', keyCode: 229 }), false);
  assert.equal(shouldSendOnEnter({ key: 'a' }), false);
});
