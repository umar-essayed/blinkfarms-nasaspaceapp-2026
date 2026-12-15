// r12-states: deep-link `next` handling must restore the user's place
// after sign-in without ever becoming an open redirect.
// Run: node --test tests/states-session.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeNextPath } from '../src/lib/safeNext.ts';

test('same-site app paths are honored', () => {
  assert.equal(safeNextPath('/dashboard'), '/dashboard');
  assert.equal(safeNextPath('/chat'), '/chat');
  assert.equal(safeNextPath('/dashboard?tab=rotation'), '/dashboard?tab=rotation');
  assert.equal(safeNextPath('%2Ffields'), '/fields');
});

test('open-redirect shapes are rejected', () => {
  assert.equal(safeNextPath('//evil.example'), null);
  assert.equal(safeNextPath('https://evil.example'), null);
  assert.equal(safeNextPath('/\\evil.example'), null);
  assert.equal(safeNextPath('%2F%2Fevil.example'), null);
  assert.equal(safeNextPath('javascript:alert(1)'), null);
  assert.equal(safeNextPath('/dash board'), null);
});

test('empty and login-loop targets fall back', () => {
  assert.equal(safeNextPath(null), null);
  assert.equal(safeNextPath(undefined), null);
  assert.equal(safeNextPath(''), null);
  assert.equal(safeNextPath('/login'), null);
  assert.equal(safeNextPath('/login?next=%2Fdashboard'), null);
});
