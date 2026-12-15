'use client';

// Request a password-reset link. The answer never reveals whether the
// email is registered. When the server has no mail provider configured
// the page says so plainly, up front and after submitting — no false
// "check your inbox".

import React, { useEffect, useRef, useState } from 'react';
import AuthShell, { authInputCls, authLabelCls, authPrimaryCls, useAuthLang } from '@/components/AuthShell';

export default function ForgotPasswordPage() {
  const [lang, toggleLang] = useAuthLang();
  const ar = lang === 'ar';
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // null = not known yet; false = server cannot send mail at all.
  const [mailConfigured, setMailConfigured] = useState<boolean | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    fetch('/api/auth/password-reset/status')
      .then((res) => res.json())
      .then((data) => setMailConfigured(data?.mailConfigured === true))
      .catch(() => setMailConfigured(null));
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmed = email.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
      setFieldError(ar ? 'البريد الإلكتروني مش مكتوب صح' : 'That email looks incomplete');
      emailRef.current?.focus();
      return;
    }
    setFieldError(null);
    setError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/auth/password-reset/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmed, lang }),
      });
      const data = await res.json().catch(() => null);
      if (res.status === 429) {
        setError(ar ? 'محاولات كتير — استنى شوية وجرّب تاني' : 'Too many attempts — wait a bit and retry');
        return;
      }
      if (!res.ok || !data?.success) {
        setError(ar ? 'حصل خطأ، حاول تاني' : 'Something failed, retry');
        return;
      }
      if (typeof data.mailConfigured === 'boolean') setMailConfigured(data.mailConfigured);
      setDone(true);
    } catch {
      setError(ar ? 'مفيش اتصال بالخادم' : 'Could not reach the server');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell lang={lang} onToggleLang={toggleLang} title={ar ? 'نسيت كلمة المرور؟' : 'Forgot your password?'}>
      {mailConfigured === false && (
        <div
          role="status"
          className="py-2.5 px-3 rounded-xl bg-[#8A5A12]/10 border border-[#8A5A12]/25 text-[#6E470D] text-xs sm:text-sm font-semibold text-center"
        >
          {ar
            ? 'إرسال البريد غير مهيأ على الخادم حاليًا، فمش هيوصل رابط استعادة. كلّم مسؤول المنصة لتعيين كلمة مرور جديدة.'
            : 'Email sending is not configured on the server yet, so no reset link can arrive. Contact the platform admin to set a new password.'}
        </div>
      )}

      {done ? (
        <div
          role="status"
          className="py-3 px-3 rounded-xl bg-[#2F6E3E]/10 border border-[#2F6E3E]/20 text-[#2F6E3E] text-sm font-semibold text-center"
        >
          {mailConfigured === false
            ? ar
              ? 'طلبك اتسجل، لكن الإرسال غير مهيأ على الخادم — مفيش رسالة هتوصلك دلوقتي.'
              : 'Your request was recorded, but sending is not configured on the server — no email will arrive right now.'
            : ar
              ? 'لو البريد ده مسجل عندنا، هيوصلك رابط تعيين كلمة مرور جديدة. الرابط صالح 30 دقيقة.'
              : 'If that email is registered with us, a link to set a new password is on its way. It is valid for 30 minutes.'}
        </div>
      ) : (
        <>
          <p className="text-sm text-[#576855] font-medium text-center">
            {ar
              ? 'اكتب بريدك وهنبعتلك رابط تعيين كلمة مرور جديدة.'
              : 'Enter your email and we will send you a link to set a new password.'}
          </p>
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
              <label htmlFor="reset-email" className={authLabelCls}>
                {ar ? 'البريد' : 'Email'}
              </label>
              <input
                id="reset-email"
                ref={emailRef}
                type="email"
                autoComplete="email"
                inputMode="email"
                dir="ltr"
                disabled={busy}
                aria-invalid={Boolean(fieldError)}
                aria-describedby={fieldError ? 'reset-email-error' : undefined}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (fieldError) setFieldError(null);
                }}
                placeholder="farmer@example.com"
                className={`${authInputCls} text-left [unicode-bidi:isolate] ${fieldError ? '!border-[#A8382B]/60' : ''}`}
              />
              {fieldError && (
                <p id="reset-email-error" role="alert" className="mt-1 text-xs font-bold text-[#A8382B]">
                  {fieldError}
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
                  <span>{ar ? 'جارٍ الإرسال…' : 'Sending…'}</span>
                </>
              ) : (
                <span>{ar ? 'ابعت رابط الاستعادة' : 'Send reset link'}</span>
              )}
            </button>
          </form>
        </>
      )}
    </AuthShell>
  );
}
