'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Language } from '@/lib/types';
import { DownloadIcon, XIcon } from './Icons';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface PwaInstallPromptProps {
  lang: Language;
}

const DISMISS_KEY = 'blinkfarms_pwa_dismissed_at';
const DISMISS_DAYS = 14;

/**
 * Install affordance shown only when installation is actually possible:
 * a captured beforeinstallprompt (Chromium) or iOS Safari guidance.
 * Hidden when already installed or recently dismissed.
 */
export default function PwaInstallPrompt({ lang }: PwaInstallPromptProps) {
  const ar = lang === 'ar';
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [isIos, setIsIos] = useState(false);
  const [hidden, setHidden] = useState(true);
  const [showGuide, setShowGuide] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    if (standalone) return;

    const dismissedAt = Number(localStorage.getItem(DISMISS_KEY) || 0);
    if (dismissedAt && Date.now() - dismissedAt < DISMISS_DAYS * 86400000) return;

    const ua = window.navigator.userAgent.toLowerCase();
    const ios = /iphone|ipad|ipod/.test(ua);
    setIsIos(ios);
    if (ios) setHidden(false);

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
      setHidden(false);
    };
    const onInstalled = () => setHidden(true);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  useEffect(() => {
    if (!showGuide) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowGuide(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [showGuide]);

  const dismiss = useCallback(() => {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
    setHidden(true);
    setShowGuide(false);
  }, []);

  const install = useCallback(async () => {
    if (!deferred) {
      setShowGuide(true);
      return;
    }
    try {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      if (choice.outcome === 'accepted') {
        setDeferred(null);
        setHidden(true);
      } else {
        dismiss();
      }
    } catch {
      setShowGuide(true);
    }
  }, [deferred, dismiss]);

  if (hidden) return null;

  return (
    <>
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={install}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-ink text-paper text-xs font-black shadow-stamp-sm shrink-0"
        >
          <DownloadIcon className="w-4 h-4" size={16} />
          <span>{ar ? 'تثبيت التطبيق' : 'Install app'}</span>
        </button>
        <button
          type="button"
          onClick={dismiss}
          aria-label={ar ? 'إخفاء اقتراح التثبيت' : 'Dismiss install suggestion'}
          className="w-7 h-7 rounded-full bg-paper-2 border border-ink/15 flex items-center justify-center text-muted shrink-0"
        >
          <XIcon className="w-3.5 h-3.5" size={14} />
        </button>
      </div>

      {showGuide && (
        <div
          className="fixed inset-0 z-[5000] bg-ink/50 flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fadeIn"
          onClick={() => setShowGuide(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={ar ? 'تثبيت BlinkFarms' : 'Install BlinkFarms'}
            dir={ar ? 'rtl' : 'ltr'}
            className="bf-card w-full max-w-sm p-5 space-y-4 text-center rounded-b-none sm:rounded-b-[14px]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.svg" alt="" className="w-14 h-14 mx-auto rounded-[14px]" />
            <div>
              <h3 className="text-base font-black text-ink">
                {ar ? 'تثبيت BlinkFarms على الشاشة الرئيسية' : 'Install BlinkFarms on your home screen'}
              </h3>
              <p className="text-xs text-muted mt-1 leading-relaxed">
                {ar
                  ? 'التثبيت بيحتاج اتصال HTTPS (أو localhost أثناء التطوير).'
                  : 'Installation requires an HTTPS connection (or localhost while developing).'}
              </p>
            </div>
            <ol className="bf-panel p-3.5 space-y-2.5 text-start text-[13px] font-medium text-ink-2 list-none">
              {isIos ? (
                <>
                  <li>{ar ? '١. اضغط زر المشاركة في سفاري.' : '1. Tap the Share button in Safari.'}</li>
                  <li>{ar ? '٢. اختر «إضافة إلى الشاشة الرئيسية».' : '2. Choose “Add to Home Screen”.'}</li>
                </>
              ) : (
                <>
                  <li>{ar ? '١. افتح قائمة المتصفح (⋮).' : '1. Open the browser menu (⋮).'}</li>
                  <li>{ar ? '٢. اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».' : '2. Choose “Install app” or “Add to Home screen”.'}</li>
                </>
              )}
            </ol>
            <button
              ref={closeRef}
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full py-2.5 rounded-[10px] bg-ink text-paper text-sm font-black shadow-stamp-sm"
            >
              {ar ? 'فهمت' : 'Got it'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
