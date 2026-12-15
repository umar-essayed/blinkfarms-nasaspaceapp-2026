'use client';

// Shared app chrome: ONE top bar for every app page (sticky cream,
// logo + name, icon-only segmented pill nav on md+, ONE profile icon)
// and a mobile bottom nav. Round 10 declutter: language / settings /
// account / usage live on /profile, not in the header (round 11:
// /settings itself is gone — a permanent redirect to /profile in
// next.config.mjs). عمور 2026-12-15: dashboard and chat used to
// hand-roll their own top bars (dashboard: 3-item nav, no Fields,
// BlinkAI image icon; chat: no brand, no section nav at all) — both
// now render this same AppHeader. The only page-specific pieces ride
// inside the shared bar as slots: `context` (dashboard field picker /
// chat title+field, they scope what is below) and `leading` (chat
// sidebar toggle). No page may hand-roll a header (header-nav test).
// Active state is passed explicitly by each page (no route guessing).

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Language } from '@/lib/types';
import { readAuthProfile, readLang, writeLang, type AuthProfile } from '@/lib/flow';
import { ownerLangKey, ownerScopeKey } from '@/lib/chatScope';
import { syncAccountSettings, updateSetting } from '@/lib/settingsClient';
import { restoreSessionProfile } from '@/lib/sessionRestore';
import {
  LayersIcon,
  LightningIcon,
  MessageCircleIcon,
  RefreshIcon,
  UserIcon,
} from '@/components/Icons';

export type AppSection = 'dashboard' | 'fields' | 'rotation' | 'chat' | 'profile';

const LABELS: Record<AppSection, { ar: string; en: string; href: string }> = {
  dashboard: { ar: 'الحقل', en: 'Field', href: '/dashboard' },
  fields: { ar: 'حقولي', en: 'Fields', href: '/fields' },
  rotation: { ar: 'الدورة', en: 'Rotation', href: '/dashboard?tab=rotation' },
  chat: { ar: 'المساعد', en: 'Assistant', href: '/chat' },
  profile: { ar: 'حسابي', en: 'Profile', href: '/profile' },
};

/* Pill-nav icons are w-4 like the original header tabs; the mobile
   bottom nav keeps w-5 like the original bottom bar. */
const ICONS: Record<AppSection, React.ReactNode> = {
  dashboard: <LightningIcon className="w-4 h-4" size={16} />,
  fields: <LayersIcon className="w-4 h-4" size={16} />,
  rotation: <RefreshIcon className="w-4 h-4" size={16} />,
  chat: <MessageCircleIcon className="w-4 h-4" size={16} />,
  profile: <UserIcon className="w-5 h-5" size={20} />,
};

const BOTTOM_ICONS: Record<AppSection, React.ReactNode> = {
  dashboard: <LightningIcon className="w-5 h-5" size={20} />,
  fields: <LayersIcon className="w-5 h-5" size={20} />,
  rotation: <RefreshIcon className="w-5 h-5" size={20} />,
  chat: <MessageCircleIcon className="w-5 h-5" size={20} />,
  profile: <UserIcon className="w-5 h-5" size={20} />,
};

/* Main navigation only. Settings live on /profile; /settings is a
   permanent redirect there, not a page. */
const ORDER: AppSection[] = ['dashboard', 'fields', 'rotation', 'chat'];

export function MobileNav({
  active,
  lang,
  onSection,
}: {
  active: AppSection;
  lang: Language;
  /** Dashboard handles its own tabs in-page instead of reloading. */
  onSection?: (section: AppSection) => boolean;
}) {
  return (
    <nav
      aria-label={lang === 'ar' ? 'التنقل الرئيسي' : 'Main navigation'}
      className="bf-bottomnav"
    >
      {ORDER.map((s) =>
        onSection && (s === 'dashboard' || s === 'rotation') ? (
          <button
            key={s}
            type="button"
            onClick={() => onSection(s)}
            aria-current={active === s ? 'page' : undefined}
            className="bf-bottom-nav-item"
          >
            {BOTTOM_ICONS[s]}
            <span className="bf-bottom-nav-label">{lang === 'ar' ? LABELS[s].ar : LABELS[s].en}</span>
          </button>
        ) : (
          <Link
            key={s}
            href={LABELS[s].href}
            aria-current={active === s ? 'page' : undefined}
            className="bf-bottom-nav-item"
          >
            {BOTTOM_ICONS[s]}
            <span className="bf-bottom-nav-label">{lang === 'ar' ? LABELS[s].ar : LABELS[s].en}</span>
          </Link>
        )
      )}
    </nav>
  );
}

export function AppHeader({
  active,
  lang,
  onSection,
  leading,
  context,
  sticky = true,
}: {
  active: AppSection;
  lang: Language;
  /** Dashboard handles its own tabs in-page instead of reloading. */
  onSection?: (section: AppSection) => boolean;
  /** Page-functional control before the brand (chat sidebar toggle). */
  leading?: React.ReactNode;
  /** Page-functional context between brand and nav (field picker /
      chat title). Flexes and truncates; never a second bar. */
  context?: React.ReactNode;
  /** Chat's header sits in a fixed-height flex column, not page flow. */
  sticky?: boolean;
}) {
  const ar = lang === 'ar';
  return (
    <header className={sticky ? 'bf-header' : 'bf-header bf-header-static'}>
      {/* Keyboard/screen-reader shortcut past the chrome. Pages render a
          bare <main> (no shared id), so focus the first main directly. */}
      <a
        href="#main"
        className="bf-skip-link"
        onClick={(e) => {
          const main = document.querySelector('main');
          if (main) {
            e.preventDefault();
            main.setAttribute('tabindex', '-1');
            main.focus({ preventScroll: false });
          }
        }}
      >
        {ar ? 'تخطَّ إلى المحتوى' : 'Skip to content'}
      </a>
      <div className="bf-header-inner">
        {leading}
        <Link href="/dashboard" className="bf-brand" aria-label="BlinkFarms">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" width={36} height={36} />
          <span className="bf-brand-name" dir="ltr">BlinkFarms</span>
        </Link>
        {context ? <div className="bf-header-context">{context}</div> : null}
        {/* Desktop/tablet icon-only pill nav: icons over words, the
            label lives in aria-label + title. Same 4 sections, same
            order and icons as the mobile bottom nav, on every page. */}
        <nav
          aria-label={ar ? 'التنقل الرئيسي' : 'Main navigation'}
          className="bf-nav-pill"
        >
          {ORDER.map((s) =>
            onSection && (s === 'dashboard' || s === 'rotation') ? (
              <button
                key={s}
                type="button"
                onClick={() => onSection(s)}
                aria-current={active === s ? 'page' : undefined}
                aria-label={ar ? LABELS[s].ar : LABELS[s].en}
                title={ar ? LABELS[s].ar : LABELS[s].en}
                className="bf-nav-item"
              >
                {ICONS[s]}
              </button>
            ) : (
              <Link
                key={s}
                href={LABELS[s].href}
                aria-current={active === s ? 'page' : undefined}
                aria-label={ar ? LABELS[s].ar : LABELS[s].en}
                title={ar ? LABELS[s].ar : LABELS[s].en}
                className="bf-nav-item"
              >
                {ICONS[s]}
              </Link>
            )
          )}
        </nav>
        {/* The one account entry point: language, settings, account
            and usage all live on /profile now. */}
        <Link
          href="/profile"
          className="bf-profile-btn"
          aria-current={active === 'profile' ? 'page' : undefined}
          aria-label={ar ? LABELS.profile.ar : LABELS.profile.en}
          title={ar ? LABELS.profile.ar : LABELS.profile.en}
        >
          {ICONS.profile}
        </Link>
      </div>
    </header>
  );
}

/**
 * Auth gate for app pages. Renders nothing but a loading state until the
 * stored profile is checked — no flash of app content, no data fetch before
 * the gate (callers must wait for `ready`).
 */
export function useAppGate(nextPath: string): {
  ready: boolean;
  lang: Language;
  toggleLang: () => void;
  profile: AuthProfile | null;
} {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [lang, setLang] = useState<Language>('ar');
  const [profile, setProfile] = useState<AuthProfile | null>(null);

  useEffect(() => {
    const p = readAuthProfile();
    // This account's own language wins over the device key, so two
    // accounts on one device keep their own language (round 10).
    const owner = ownerScopeKey(p);
    let stored: string | null = null;
    try { stored = owner ? localStorage.getItem(ownerLangKey(owner)) : null; } catch {}
    const l: Language = stored === 'ar' || stored === 'en' ? stored : readLang();
    setLang(l);
    document.documentElement.lang = l;
    document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr';
    if (!p) {
      // No display profile on this device is NOT proof of sign-out: a
      // live session cookie (new device, cleared storage, deep link)
      // restores the profile from the server before we bounce to login.
      let cancelled = false;
      void restoreSessionProfile().then((r) => {
        if (cancelled) return;
        if (r.kind === 'restored') {
          setProfile(r.user);
          setReady(true);
          void syncAccountSettings().then((resolved) => {
            if (resolved?.lang && resolved.lang !== l) {
              setLang(resolved.lang);
              document.documentElement.lang = resolved.lang;
              document.documentElement.dir = resolved.lang === 'ar' ? 'rtl' : 'ltr';
            }
          });
        } else {
          router.replace(`/login?next=${encodeURIComponent(nextPath)}`);
        }
      });
      return () => { cancelled = true; };
    }
    setProfile(p);
    setReady(true);
    // Account settings win over this device (lib/settings.ts rule);
    // unit/TTS listeners update live via the settings event.
    void syncAccountSettings().then((resolved) => {
      if (resolved?.lang && resolved.lang !== l) {
        setLang(resolved.lang);
        document.documentElement.lang = resolved.lang;
        document.documentElement.dir = resolved.lang === 'ar' ? 'rtl' : 'ltr';
      }
    });
  }, [router, nextPath]);

  const toggleLang = () => {
    const next: Language = lang === 'ar' ? 'en' : 'ar';
    setLang(next);
    document.documentElement.lang = next;
    document.documentElement.dir = next === 'ar' ? 'rtl' : 'ltr';
    writeLang(next);
    const owner = ownerScopeKey(profile);
    try { if (owner) localStorage.setItem(ownerLangKey(owner), next); } catch {}
    updateSetting({ lang: next });
  };

  return { ready, lang, toggleLang, profile };
}

export function PageLoading({ lang }: { lang: Language }) {
  return (
    <main
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="min-h-dvh flex items-center justify-center p-4 bg-[#F8F5EE]"
      role="status"
      aria-busy="true"
    >
      <div className="w-full max-w-sm space-y-3">
        <div className="bf-skeleton h-6 w-2/3" />
        <div className="bf-skeleton h-4 w-full" />
        <div className="bf-skeleton h-4 w-4/5" />
        <p className="bf-caption">
          {lang === 'ar' ? 'بيفتح…' : 'Opening…'}
        </p>
      </div>
    </main>
  );
}
