'use client';

// Set a new password from the emailed link (?token=…). The token is
// lifted into state and scrubbed from the address bar immediately so
// it does not linger in history/screenshots. Expired, used or tampered
// links get one honest message with a path to request a fresh link.

import React, { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import AuthShell, { authInputCls, authLabelCls, authPrimaryCls, useAuthLang } from '@/components/AuthShell';

function ResetPasswordForm() {
  const [lang, toggleLang] = useAuthLang();
  const ar = lang === 'ar';
  const searchParams = useSearchParams();
  // Read synchronously so a dead link shows its message on first paint,
  // never a flash of the form.
  const [token] = useState<string>(() => searchParams.get('token') || '');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; confirm?: string }>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [tokenDead, setTokenDead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (token) {
      window.history.replaceState(null, '', '/reset-password');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !token) return;
    const errors: { password?: string; confirm?: string } = {};
    if (password.length < 8) {
      errors.password = ar ? 'كلمة المرور 8 أحرف على الأقل' : 'Password must be at least 8 characters';
    }
    if (confirm !== password) {
      errors.confirm = ar ? 'الكلمتين مش زي بعض' : 'The two passwords do not match';
    }
    setFieldErrors(errors);
    if (errors.password) { passwordRef.current?.focus(); return; }
    if (errors.confirm) { confirmRef.current?.focus(); return; }

    setError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/auth/password-reset/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, newPassword: password }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        setDone(true);
        return;
      }
      if (data?.error === 'invalid_or_expired_token') {
        setTokenDead(true);
      } else if (data?.error === 'rate_limited') {
        setError(ar ? 'محاولات كتير — استنى شوية وجرّب تاني' : 'Too many attempts — wait a bit and retry');
      } else if (data?.error === 'invalid_password') {
        setFieldErrors({ password: ar ? 'كلمة المرور 8 أحرف على الأقل' : 'Password must be at least 8 characters' });
      } else {
        setError(ar ? 'حصل خطأ، حاول تاني' : 'Something failed, retry');
      }
    } catch {
      setError(ar ? 'مفيش اتصال بالخادم' : 'Could not reach the server');
    } finally {
      setBusy(false);
    }
  };

  const deadLink = token === '' || tokenDead;

  return (
    <AuthShell lang={lang} onToggleLang={toggleLang} title={ar ? 'كلمة مرور جديدة' : 'New password'}>
      {done ? (
        <div className="space-y-3">
          <div
            role="status"
            className="py-3 px-3 rounded-xl bg-[#2F6E3E]/10 border border-[#2F6E3E]/20 text-[#2F6E3E] text-sm font-semibold text-center"
          >
            {ar
              ? 'اتعيّنت كلمة المرور الجديدة، واتقفلت كل الجلسات القديمة. سجّل دخولك بيها دلوقتي.'
              : 'Your new password is set and all old sessions were signed out. Sign in with it now.'}
          </div>
          <Link href="/login" className={authPrimaryCls}>
            {ar ? 'تسجيل الدخول' : 'Sign in'}
          </Link>
        </div>
      ) : deadLink ? (
        <div className="space-y-3">
          <div
            role="alert"
            className="py-3 px-3 rounded-xl bg-[#A8382B]/10 border border-[#A8382B]/20 text-[#A8382B] text-sm font-semibold text-center"
          >
            {ar
              ? 'الرابط ده مش صالح أو انتهى أو اتستخدم قبل كده. اطلب رابط جديد.'
              : 'This link is invalid, expired, or already used. Request a fresh one.'}
          </div>
          <Link href="/forgot-password" className={authPrimaryCls}>
            {ar ? 'اطلب رابط جديد' : 'Request a new link'}
          </Link>
        </div>
      ) : (
        <>
          {error && (
            <div
              role="alert"
              className="py-2.5 px-3 rounded-xl bg-[#A8382B]/10 border border-[#A8382B]/20 text-[#A8382B] text-xs sm:text-sm font-semibold text-center"
            >
              {error}
            </div>
          )}
          <form onSubmit={submit} noValidate className="space-y-3">
            <div>
              <div className="flex justify-between items-center">
                <label htmlFor="reset-new-password" className={`${authLabelCls} mb-0`}>
                  {ar ? 'كلمة المرور الجديدة' : 'New password'}
                </label>
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-pressed={showPassword}
                  className="inline-flex items-center min-h-[44px] px-2 -me-2 text-xs font-bold text-[#576855] hover:text-[#243023]"
                >
                  {showPassword ? (ar ? 'إخفاء' : 'Hide') : ar ? 'إظهار' : 'Show'}
                </button>
              </div>
              <input
                id="reset-new-password"
                ref={passwordRef}
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                dir="ltr"
                disabled={busy}
                aria-invalid={Boolean(fieldErrors.password)}
                aria-describedby={fieldErrors.password ? 'reset-new-password-error' : 'reset-new-password-hint'}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined }));
                }}
                placeholder="••••••••"
                className={`${authInputCls} text-left [unicode-bidi:isolate] ${fieldErrors.password ? '!border-[#A8382B]/60' : ''}`}
              />
              {fieldErrors.password ? (
                <p id="reset-new-password-error" role="alert" className="mt-1 text-xs font-bold text-[#A8382B]">
                  {fieldErrors.password}
                </p>
              ) : (
                <p id="reset-new-password-hint" className="mt-1 text-[11px] font-semibold text-[#576855]">
                  {ar ? (
                    <>
                      <span dir="ltr" className="tabular-nums [unicode-bidi:isolate]">8</span> أحرف على الأقل
                    </>
                  ) : (
                    'At least 8 characters'
                  )}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="reset-confirm-password" className={authLabelCls}>
                {ar ? 'كرر كلمة المرور' : 'Repeat password'}
              </label>
              <input
                id="reset-confirm-password"
                ref={confirmRef}
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                dir="ltr"
                disabled={busy}
                aria-invalid={Boolean(fieldErrors.confirm)}
                aria-describedby={fieldErrors.confirm ? 'reset-confirm-password-error' : undefined}
                value={confirm}
                onChange={(e) => {
                  setConfirm(e.target.value);
                  if (fieldErrors.confirm) setFieldErrors((p) => ({ ...p, confirm: undefined }));
                }}
                placeholder="••••••••"
                className={`${authInputCls} text-left [unicode-bidi:isolate] ${fieldErrors.confirm ? '!border-[#A8382B]/60' : ''}`}
              />
              {fieldErrors.confirm && (
                <p id="reset-confirm-password-error" role="alert" className="mt-1 text-xs font-bold text-[#A8382B]">
                  {fieldErrors.confirm}
                </p>
              )}
            </div>
            <button type="submit" disabled={busy} aria-busy={busy} className={authPrimaryCls}>
              {busy ? (
                <>
                  <span
                    aria-hidden="true"
                    className="w-4 h-4 border-2 border-[#FAF7F2] border-t-transparent rounded-full animate-spin shrink-0"
                  />
                  <span>{ar ? 'جارٍ التعيين…' : 'Setting…'}</span>
                </>
              ) : (
                <span>{ar ? 'عيّن كلمة المرور' : 'Set password'}</span>
              )}
            </button>
          </form>
        </>
      )}
    </AuthShell>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <main
          className="min-h-dvh w-full bg-[#F8F5EE] flex items-center justify-center p-3 sm:p-5 overflow-x-hidden"
          role="status"
          aria-busy="true"
          aria-label="جارٍ التحميل"
        >
          <div className="w-full max-w-sm sm:max-w-md lg:max-w-lg bg-white/95 rounded-3xl border border-[#384536]/10 shadow-[0_12px_40px_rgba(56,69,54,0.08)] p-5 sm:p-7 lg:p-8 space-y-4">
            <div className="h-6 w-2/3 mx-auto rounded-xl bg-[#EDE6D9] animate-pulse" />
            <div className="h-12 w-full rounded-xl bg-[#FAF7F2] border border-[#384536]/10 animate-pulse" />
            <div className="h-[52px] w-full rounded-xl bg-[#384536]/20 animate-pulse" />
          </div>
        </main>
      }
    >
      <ResetPasswordForm />
    </Suspense>
  );
}
