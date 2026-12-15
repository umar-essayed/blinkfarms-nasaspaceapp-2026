// First-field draft contract tests. Run: node --test tests/field-draft.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFieldDraft,
  serializeFieldDraft,
  FIELD_DRAFT_MAX_AGE_MS,
} from '../.test-dist/fieldDraft.js';

const NOW = new Date('2026-12-15T12:00:00Z');
const draft = {
  points: [[30.85, 31.05], [30.851, 31.052]],
  polygon: null,
  name: 'حقل البرسيم',
  cropId: 'clover_berseem',
  plantingDate: '2026-11-01',
  center: [30.85, 31.05],
  updatedAt: NOW.toISOString(),
};

test('own draft round-trips with points, name, crop, date', () => {
  const raw = serializeFieldDraft(draft, 'id:u1');
  assert.deepEqual(parseFieldDraft(raw, 'id:u1', NOW), draft);
});

test("another owner's draft is invisible, untagged is untrusted", () => {
  const raw = serializeFieldDraft(draft, 'id:u1');
  assert.equal(parseFieldDraft(raw, 'id:u2', NOW), null);
  assert.equal(parseFieldDraft(raw, null, NOW), null);
  const untagged = JSON.stringify(draft);
  assert.equal(parseFieldDraft(untagged, 'id:u1', NOW), null);
});

test('corrupt, stale, future, and empty drafts resolve to null', () => {
  assert.equal(parseFieldDraft('{broken', 'id:u1', NOW), null);
  assert.equal(parseFieldDraft(null, 'id:u1', NOW), null);
  const stale = serializeFieldDraft(
    { ...draft, updatedAt: new Date(NOW.getTime() - FIELD_DRAFT_MAX_AGE_MS - 1).toISOString() },
    'id:u1'
  );
  assert.equal(parseFieldDraft(stale, 'id:u1', NOW), null);
  const future = serializeFieldDraft(
    { ...draft, updatedAt: new Date(NOW.getTime() + 60_000).toISOString() },
    'id:u1'
  );
  assert.equal(parseFieldDraft(future, 'id:u1', NOW), null);
  const empty = serializeFieldDraft(
    { points: [], polygon: null, name: '', cropId: null, plantingDate: null, center: null, updatedAt: NOW.toISOString() },
    'id:u1'
  );
  assert.equal(parseFieldDraft(empty, 'id:u1', NOW), null);
});

test('bad coordinates and unknown crop/date are dropped, not invented', () => {
  const raw = serializeFieldDraft(
    { ...draft, points: [[999, 31.05]], polygon: [[30.85, 31.05]], cropId: 'not-a-crop', plantingDate: '2999-01-01' },
    'id:u1'
  );
  const parsed = parseFieldDraft(raw, 'id:u1', NOW);
  assert.deepEqual(parsed.points, []);
  assert.equal(parsed.polygon, null); // < 3 points is not a boundary
  assert.equal(parsed.cropId, null);
  assert.equal(parsed.plantingDate, null);
  assert.equal(parsed.name, 'حقل البرسيم');
});
