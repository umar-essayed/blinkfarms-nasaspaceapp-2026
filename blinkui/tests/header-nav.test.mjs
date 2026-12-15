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

test('dashboard header: shared AppHeader, no language button, no profile modal', () => {
  const s = read('src/app/dashboard/page.tsx');
  assert.ok(!s.includes('GlobeIcon'));
  assert.ok(!s.includes('toggleLang'));
  assert.ok(!s.includes('ProfileModal'));
  // Field picker stays (documented: it scopes the map + every number),
  // as context inside the shared bar.
  assert.ok(s.includes('id="field-picker"'));
});

test('chat header: shared AppHeader, no language button', () => {
  const s = read('src/app/chat/page.tsx');
  assert.ok(!s.includes('GlobeIcon'));
  assert.ok(!s.includes('toggleLang'));
});

test('one shared top bar on every app page (عمور 2026-12-15)', () => {
  // Dashboard used to hand-roll a 3-item pill nav (no Fields, BlinkAI
  // image icon, logo.png) and chat had no brand/section nav at all
  // (profile + X only). Every app page now renders the same AppHeader:
  // brand + 4-section pill nav + one profile icon.
  const pages = {
    'src/app/dashboard/page.tsx': /<AppHeader\s+active=\{activeTab === 'rotation' \? 'rotation' : 'dashboard'\}/,
    'src/app/chat/page.tsx': /<AppHeader\s+active="chat"/,
    'src/app/fields/page.tsx': /<AppHeader active="fields" lang=\{lang\} \/>/,
    'src/app/fields/new/page.tsx': /<AppHeader active="fields" lang=\{lang\} \/>/,
    'src/app/map/page.tsx': /<AppHeader active="fields" lang=\{lang\} \/>/,
    'src/app/profile/page.tsx': /<AppHeader active="profile" lang=\{lang\} \/>/,
  };
  for (const [f, re] of Object.entries(pages)) {
    const s = read(f);
    assert.match(s, re, `${f} renders the shared AppHeader`);
    assert.equal((s.match(/<AppHeader/g) || []).length, 1, `${f} renders it once`);
    assert.ok(!s.includes('<header'), `${f} does not hand-roll a header`);
    assert.ok(!/bf-header(-inner|-context)?["\s]/.test(s), `${f} does not hand-roll header classes`);
    assert.ok(!s.includes('bf-nav-pill') && !s.includes('bf-brand'),
      `${f} does not hand-roll nav/brand`);
    assert.ok(!s.includes('href="/profile"'), `${f} profile link lives in AppHeader only`);
  }
  const dash = read('src/app/dashboard/page.tsx');
  assert.match(dash, /onSection=\{\(section\) => \{/, 'dashboard tabs switch in-page');
  const chat = read('src/app/chat/page.tsx');
  assert.ok(!chat.includes('الرجوع للرادار'), 'chat X-back is gone; the nav covers it');
  assert.match(chat, /sticky=\{false\}/, 'chat header is a shell row, declared');
  assert.match(chat, /leading=\{/, 'chat sidebar toggle rides inside the shared bar');
  // Pre-account screens keep their marketing bar / none.
  for (const f of ['src/app/page.tsx', 'src/app/login/page.tsx', 'src/app/onboarding/page.tsx',
    'src/app/forgot-password/page.tsx', 'src/app/reset-password/page.tsx']) {
    assert.ok(!read(f).includes('AppHeader'), `${f} has no app top bar`);
  }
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

test('one shared mobile bottom nav on every app page (عمور 2026-12-15)', () => {
  // Dashboard used to hand-roll a 3-item bar (Field/Rotation/BlinkAI)
  // and chat had none; every app page now renders the same MobileNav.
  const pages = {
    'src/app/dashboard/page.tsx': /<MobileNav\s+active=\{activeTab === 'rotation' \? 'rotation' : 'dashboard'\}/,
    'src/app/chat/page.tsx': /<MobileNav active="chat" lang=\{lang\} \/>/,
    'src/app/fields/page.tsx': /<MobileNav active="fields" lang=\{lang\} \/>/,
    'src/app/fields/new/page.tsx': /<MobileNav active="fields" lang=\{lang\} \/>/,
    'src/app/map/page.tsx': /<MobileNav active="fields" lang=\{lang\} \/>/,
    'src/app/profile/page.tsx': /<MobileNav active="profile" lang=\{lang\} \/>/,
  };
  for (const [f, re] of Object.entries(pages)) {
    const s = read(f);
    assert.match(s, re, `${f} renders the shared MobileNav`);
    assert.equal((s.match(/<MobileNav/g) || []).length, 1, `${f} renders it once`);
    assert.ok(!s.includes('bf-bottomnav'), `${f} does not hand-roll the bar`);
  }
  const dash = read('src/app/dashboard/page.tsx');
  assert.ok(!dash.includes('Mobile Bottom Navigation Bar (original'),
    'dashboard custom 3-item bar is gone');
  // Chat reserves mobile space so the fixed bar never covers the composer.
  assert.match(read('src/app/chat/page.tsx'), /max-md:pb-24/);
  // Pre-account screens stay without a bottom nav.
  for (const f of ['src/app/page.tsx', 'src/app/login/page.tsx', 'src/app/onboarding/page.tsx',
    'src/app/forgot-password/page.tsx', 'src/app/reset-password/page.tsx']) {
    assert.ok(!read(f).includes('MobileNav'), `${f} has no bottom nav`);
  }
});
