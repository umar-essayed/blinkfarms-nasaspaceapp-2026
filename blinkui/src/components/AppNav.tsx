'use client';

// Shared app chrome for the pages/flow slice: one header + one mobile bottom
// nav so dashboard/fields/map/settings/chat feel like one product.
// Active state is passed explicitly by each page (no route guessing).

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Language } from '@/lib/types';
import { readAuthProfile, readLang, writeLang, type AuthProfile } from '@/lib/flow';
import {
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

const ICONS: Record<AppSection, React.ReactNode> = {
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
      style={{
        background: 'rgba(248, 245, 238, 0.9)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        borderTop: '1px solid rgba(56, 69, 54, 0.12)',
      }}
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
            {ICONS[s]}
            <span>{lang === 'ar' ? LABELS[s].ar : LABELS[s].en}</span>
          </button>
        ) : (
          <Link
            key={s}
            href={LABELS[s].href}
            aria-current={active === s ? 'page' : undefined}
            className="bf-bottom-nav-item"
          >
            {ICONS[s]}
            <span>{lang === 'ar' ? LABELS[s].ar : LABELS[s].en}</span>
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
  const brand = (
    <Link href="/dashboard" className="bf-brand" aria-label="BlinkFarms">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/logo.png" alt="" width={32} height={32} />
      <span className="bf-brand-name">BlinkFarms</span>
    </Link>
  );
  const langButton = (
    <button type="button" onClick={onToggleLang} className="bf-btn bf-btn-secondary shrink-0">
      {ar ? 'English' : 'عربي'}
    </button>
  );
  const chromeStyle: React.CSSProperties = {
    background: 'rgba(248, 245, 238, 0.88)',
    backdropFilter: 'blur(20px)',
    WebkitBackdropFilter: 'blur(20px)',
  };
  return (
    <>
      {/* Mobile: logo + name + one button, nothing else. */}
      <header
        className="bf-mobile-header"
        style={{ ...chromeStyle, borderBottom: '1px solid rgba(56, 69, 54, 0.12)' }}
      >
        <div className="bf-mobile-header-inner min-w-0 overflow-hidden">
          {brand}
          <span className="ms-auto shrink-0">{langButton}</span>
        </div>
      </header>
      {/* Desktop: cream translucent sidebar, active item in forest. */}
      <aside
        className="bf-sidebar"
        style={{ ...chromeStyle, borderInlineEnd: '1px solid rgba(56, 69, 54, 0.12)' }}
      >
        {brand}
        <nav
          aria-label={ar ? 'التنقل الرئيسي' : 'Main navigation'}
          className="bf-sidebar-nav"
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
        <div className="bf-sidebar-footer">{langButton}</div>
      </aside>
    </>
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
      <div className="bf-card w-full max-w-sm p-6 space-y-3" style={{ borderRadius: 24 }}>
        <div className="bf-skeleton h-6 w-2/3" />
        <div className="bf-skeleton h-4 w-full" />
        <div className="bf-skeleton h-4 w-4/5" />
        <p className="bf-caption">
          {lang === 'ar' ? 'جاري فتح الصفحة…' : 'Opening the page…'}
        </p>
      </div>
    </main>
  );
}
