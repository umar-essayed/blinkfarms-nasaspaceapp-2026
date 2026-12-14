// Journey-flow contract tests. Run: node --test tests/flow.test.mjs
// (Node >= 22.6 strips the erasable types in src/lib/flow.ts.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOnboarding,
  safeNextPath,
  routeAfterAuth,
  goalRoute,
  setupChecklist,
} from '../src/lib/flow.ts';

test('corrupt onboarding state resolves to not_started, never invented', () => {
  assert.equal(parseOnboarding('{broken', false).status, 'not_started');
  assert.equal(parseOnboarding('{"status":"done","step":99,"goal":"x"}', false).step, 2);
  assert.equal(parseOnboarding('{"status":"done","goal":"x"}', false).goal, null);
});

test('legacy story viewers are migrated to done without a fake goal', () => {
  const s = parseOnboarding(null, true);
  assert.equal(s.status, 'done');
  assert.equal(s.goal, null);
});

test('safeNextPath rejects open redirects and auth loops', () => {
  assert.equal(safeNextPath('//evil.example'), null);
  assert.equal(safeNextPath('https://evil.example'), null);
  assert.equal(safeNextPath('/\\evil'), null);
  assert.equal(safeNextPath('/login?next=/chat'), null);
  assert.equal(safeNextPath('/chat'), '/chat');
  assert.equal(safeNextPath(null), null);
});

test('routeAfterAuth: unfinished onboarding first, skipped never re-traps', () => {
  const base = { step: 0, goal: null, updatedAt: null };
  assert.equal(routeAfterAuth({ ...base, status: 'not_started' }, '/chat'), '/onboarding');
  assert.equal(routeAfterAuth({ ...base, status: 'in_progress' }, null), '/onboarding');
  assert.equal(routeAfterAuth({ ...base, status: 'skipped' }, '/chat'), '/chat');
  assert.equal(routeAfterAuth({ ...base, status: 'done' }, null), '/dashboard');
  assert.equal(routeAfterAuth({ ...base, status: 'done' }, '//evil.example'), '/dashboard');
});

test('goalRoute maps each goal to its first screen', () => {
  assert.equal(goalRoute('rotation'), '/dashboard?tab=rotation');
  assert.equal(goalRoute('chat'), '/chat');
  assert.equal(goalRoute('irrigation'), '/dashboard');
  assert.equal(goalRoute(null), '/dashboard');
});

test('setupChecklist counts only real completion', () => {
  const c = setupChecklist({
    hasAccount: true,
    onboarding: { status: 'skipped', step: 1, goal: null, updatedAt: null },
    hasCustomField: false,
  });
  assert.equal(c.doneCount, 1);
  assert.equal(c.complete, false);
  assert.equal(c.items[2].href, '/fields/new');
});
