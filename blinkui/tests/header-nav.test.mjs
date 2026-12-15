// Header/nav contract (r10 declutter). Source-level counts: the header
// keeps brand + 4 icon nav sections + ONE profile link; language,
// settings, account and usage live on /profile. Pre-account screens
// (landing/login/onboarding) keep their language toggle on purpose —
// there is no profile to move it to yet.
// Run: node --test tests/header-nav.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, '..', rel), 'utf8');

test('AppNav: nav order is the 4 main sections, no settings/language in header', () => {
  const s = read('src/components/AppNav.tsx');
  assert.match(s, /const ORDER: AppSection\[\] = \['dashboard', 'fields', 'rotation', 'chat'\];/);
  assert.ok(!s.includes('GlobeIcon'), 'language icon must leave the header');
  assert.ok(!s.includes('onToggleLang'), 'header takes no language toggle');
  assert.equal((s.match(/href="\/profile"/g) || []).length, 1, 'exactly one profile link');
  assert.match(s, /profile: \{ ar: 'حسابي', en: 'Profile', href: '\/profile' \}/);
});

test('dashboard header: one profile link, no language button, no profile modal', () => {
  const s = read('src/app/dashboard/page.tsx');
  assert.equal((s.match(/href="\/profile"/g) || []).length, 1);
  assert.ok(!s.includes('GlobeIcon'));
  assert.ok(!s.includes('toggleLang'));
  assert.ok(!s.includes('ProfileModal'));
  // Field picker stays (documented: it scopes the map + every number).
  assert.ok(s.includes('id="field-picker"'));
});

test('chat header: one profile link, no language button', () => {
  const s = read('src/app/chat/page.tsx');
  assert.equal((s.match(/href="\/profile"/g) || []).length, 1);
  assert.ok(!s.includes('GlobeIcon'));
  assert.ok(!s.includes('toggleLang'));
});

test('pre-account screens keep the language toggle (no profile yet)', () => {
  for (const f of ['src/app/page.tsx', 'src/app/login/page.tsx', 'src/app/onboarding/page.tsx']) {
    assert.ok(read(f).includes('toggleLang'), `${f} keeps language toggle`);
  }
});

test('/settings is gone: no page, no links, permanent redirect to /profile', () => {
  for (const f of ['src/components/AppNav.tsx', 'src/app/dashboard/page.tsx', 'src/app/chat/page.tsx', 'src/app/profile/page.tsx']) {
    assert.ok(!read(f).includes('href="/settings"'), `${f} must not link /settings`);
    assert.ok(!read(f).includes("href: '/settings'"), `${f} must not route /settings`);
  }
  assert.ok(!read('src/components/AppNav.tsx').includes("'settings'"),
    'AppNav has no settings section');
  // The old route must not render an independent page: it is a 308
  // (permanent: true) redirect in next.config.mjs and the page file
  // does not exist.
  const config = read('next.config.mjs');
  assert.match(config, /source: '\/settings', destination: '\/profile', permanent: true/);
  assert.throws(() => read('src/app/settings/page.tsx'));
});
