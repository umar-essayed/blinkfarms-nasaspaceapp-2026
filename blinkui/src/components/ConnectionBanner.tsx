'use client';

// App-wide connection state (r12-states). Offline used to be silent:
// pages kept showing whatever they had, reloads hit the browser's raw
// error page, and nothing said the numbers on screen might be stale.
// This banner appears ONLY when the connection drops (and briefly when
// it returns) — zero clutter while online. It claims nothing about
// data freshness beyond "what you see may be old", which is the truth.

import { useEffect, useRef, useState } from 'react';

export default function ConnectionBanner() {
  const [state, setState] = useState<'online' | 'offline' | 'back'>('online');
  const [lang, setLang] = useState<'ar' | 'en'>('ar');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const readLang = () => {
      try {
        setLang(localStorage.getItem('blinkfarms_lang') === 'en' ? 'en' : 'ar');
      } catch { /* keep default */ }
    };
    readLang();
    if (!navigator.onLine) setState('offline');
    const onOffline = () => {
      if (timer.current) clearTimeout(timer.current);
      readLang();
      setState('offline');
    };
    const onOnline = () => {
      readLang();
      setState((s) => (s === 'offline' ? 'back' : s));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setState('online'), 4000);
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  if (state === 'online') return null;
  const ar = lang === 'ar';
  return (
    <div
      role="status"
      aria-live="polite"
      dir={ar ? 'rtl' : 'ltr'}
      className={`bf-connection-banner${state === 'back' ? ' bf-connection-banner-back' : ''}`}
    >
      {state === 'offline'
        ? ar
          ? 'مفيش نت دلوقتي — اللي شايفه ممكن يكون قديم. أول ما النت يرجع هنكمّل.'
          : 'No connection right now — what you see may be out of date. We will continue when it returns.'
        : ar
          ? 'النت رجع.'
          : 'Connection is back.'}
    </div>
  );
}
