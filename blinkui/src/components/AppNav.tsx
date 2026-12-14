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
      className="md:hidden fixed bottom-0 inset-x-0 z-[2000] bg-paper-card border-t-2 border-ink/15 px-1 pt-1.5 pb-[max(0.6rem,env(safe-area-inset-bottom))] flex items-stretch justify-around"
    >
      {ORDER.map((s) =>
        onSection && (s === 'dashboard' || s === 'rotation') ? (
          <button
            key={s}
            type="button"
            onClick={() => onSection(s)}
            aria-current={active === s ? 'page' : undefined}
            className={`flex flex-1 flex-col items-center justify-center gap-0.5 min-h-11 text-[11px] font-black py-1.5 px-1 rounded-[10px] ${
              active === s ? 'text-paper bg-ink' : 'text-muted'
            }`}
          >
            {ICONS[s]}
            <span>{lang === 'ar' ? LABELS[s].ar : LABELS[s].en}</span>
          </button>
        ) : (
        <Link
          key={s}
          href={LABELS[s].href}
          aria-current={active === s ? 'page' : undefined}
          className={`flex flex-1 flex-col items-center justify-center gap-0.5 min-h-11 text-[11px] font-black py-1.5 px-1 rounded-[10px] ${
            active === s ? 'text-paper bg-ink' : 'text-muted'
          }`}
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
  return (
    <header className="sticky top-0 z-40 bg-paper border-b-2 border-ink/15">
      <div className="max-w-6xl mx-auto px-3 sm:px-6 py-2.5 flex items-center gap-3">
        <Link href="/dashboard" className="flex items-center gap-2 shrink-0" aria-label="BlinkFarms">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" className="w-9 h-9 rounded-[10px]" />
          <span className="text-base font-black tracking-tight text-ink">BlinkFarms</span>
        </Link>
        <nav
          aria-label={ar ? 'التنقل الرئيسي' : 'Main navigation'}
          className="hidden md:flex items-center gap-1 ms-4"
        >
          {ORDER.map((s) => (
            <Link
              key={s}
              href={LABELS[s].href}
              aria-current={active === s ? 'page' : undefined}
              className={`px-3 py-2 min-h-11 flex items-center rounded-[10px] text-[13px] font-black border ${
                active === s
                  ? 'bg-ink text-paper border-ink'
                  : 'text-muted border-transparent hover:text-ink'
              }`}
            >
              {ar ? LABELS[s].ar : LABELS[s].en}
            </Link>
          ))}
        </nav>
        <button
          type="button"
          onClick={onToggleLang}
          className="bf-btn bf-btn-ghost ms-auto !min-h-11 !py-1.5 !px-3 text-xs"
        >
          {ar ? 'English' : 'عربي'}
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
      className="bf-ledger-bg min-h-dvh flex items-center justify-center p-4"
      role="status"
      aria-busy="true"
    >
      <div className="bf-card w-full max-w-sm p-5 space-y-3">
        <div className="bf-skeleton h-6 w-2/3" />
        <div className="bf-skeleton h-4 w-full" />
        <div className="bf-skeleton h-4 w-4/5" />
        <p className="text-xs font-bold text-muted">
          {lang === 'ar' ? 'جاري فتح الصفحة…' : 'Opening the page…'}
        </p>
      </div>
    </main>
  );
}
