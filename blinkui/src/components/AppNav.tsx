'use client';

// Shared app chrome, restored to the original d8cfd16 composition:
// a sticky cream top bar (logo + name, segmented pill nav on md+,
// forest language pill) and a mobile bottom nav. No sidebar — the
// original never had one. Active state is passed explicitly by each
// page (no route guessing).

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Language } from '@/lib/types';
import { readAuthProfile, readLang, writeLang, type AuthProfile } from '@/lib/flow';
import {
  GlobeIcon,
  LayersIcon,
  LightningIcon,
  MessageCircleIcon,
  RefreshIcon,
  SlidersIcon,
} from '@/components/Icons';

export type AppSection = 'dashboard' | 'fields' | 'rotation' | 'chat' | 'settings';

const LABELS: Record<AppSection, { ar: string; en: string; href: string }> = {
  dashboard: { ar: 'الحقل', en: 'Field', href: '/dashboard' },
  fields: { ar: 'حقولي', en: 'Fields', href: '/fields' },
  rotation: { ar: 'الدورة', en: 'Rotation', href: '/dashboard?tab=rotation' },
  chat: { ar: 'المساعد', en: 'Assistant', href: '/chat' },
  settings: { ar: 'الإعدادات', en: 'Settings', href: '/settings' },
};

/* Pill-nav icons are w-4 like the original header tabs; the mobile
   bottom nav keeps w-5 like the original bottom bar. */
const ICONS: Record<AppSection, React.ReactNode> = {
  dashboard: <LightningIcon className="w-4 h-4" size={16} />,
  fields: <LayersIcon className="w-4 h-4" size={16} />,
  rotation: <RefreshIcon className="w-4 h-4" size={16} />,
  chat: <MessageCircleIcon className="w-4 h-4" size={16} />,
  settings: <SlidersIcon className="w-4 h-4" size={16} />,
};

const BOTTOM_ICONS: Record<AppSection, React.ReactNode> = {
  dashboard: <LightningIcon className="w-5 h-5" size={20} />,
  fields: <LayersIcon className="w-5 h-5" size={20} />,
  rotation: <RefreshIcon className="w-5 h-5" size={20} />,
  chat: <MessageCircleIcon className="w-5 h-5" size={20} />,
  settings: <SlidersIcon className="w-5 h-5" size={20} />,
};

const ORDER: AppSection[] = ['dashboard', 'fields', 'rotation', 'chat', 'settings'];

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
  onToggleLang,
}: {
  active: AppSection;
  lang: Language;
  onToggleLang: () => void;
}) {
  const ar = lang === 'ar';
  return (
    <header className="bf-header">
      <div className="bf-header-inner">
        <Link href="/dashboard" className="bf-brand" aria-label="BlinkFarms">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" width={36} height={36} />
          <span className="bf-brand-name" dir="ltr">BlinkFarms</span>
        </Link>
        {/* Desktop/tablet segmented pill nav, as in the original header */}
        <nav
          aria-label={ar ? 'التنقل الرئيسي' : 'Main navigation'}
          className="bf-nav-pill"
        >
          {ORDER.map((s) => (
            <Link
              key={s}
              href={LABELS[s].href}
              aria-current={active === s ? 'page' : undefined}
              className="bf-nav-item"
            >
              {ICONS[s]}
              <span>{ar ? LABELS[s].ar : LABELS[s].en}</span>
            </Link>
          ))}
        </nav>
        <button
          type="button"
          onClick={onToggleLang}
          className="bf-lang-btn"
          aria-label={ar ? 'Switch to English' : 'التبديل للعربية'}
          title={ar ? 'English' : 'عربي'}
        >
          <GlobeIcon className="w-4 h-4" size={16} />
          <span dir={ar ? 'ltr' : 'rtl'}>{ar ? 'EN' : 'ع'}</span>
        </button>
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
    const l = readLang();
    setLang(l);
    document.documentElement.lang = l;
    document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr';
    const p = readAuthProfile();
    if (!p) {
      router.replace(`/login?next=${encodeURIComponent(nextPath)}`);
      return;
    }
    setProfile(p);
    setReady(true);
  }, [router, nextPath]);

  const toggleLang = () => {
    const next: Language = lang === 'ar' ? 'en' : 'ar';
    setLang(next);
    writeLang(next);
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
