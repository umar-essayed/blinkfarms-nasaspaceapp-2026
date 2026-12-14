'use client';

import Link from 'next/link';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="bf-ledger-bg min-h-dvh flex items-center justify-center p-4">
      <div className="bf-state bf-state-error w-full max-w-md" role="alert">
        <h1 className="font-black text-ink text-lg">حصل خطأ في الصفحة دي</h1>
        <p className="mt-2 text-sm text-muted leading-relaxed">
          Something went wrong on this page. Your saved field and chats on this
          device are untouched. بياناتك المحفوظة على الجهاز زي ما هي.
        </p>
        <div className="mt-4 flex gap-2 justify-center flex-wrap">
          <button type="button" className="bf-btn bf-btn-primary" onClick={reset}>
            حاول تاني / Retry
          </button>
          <Link href="/dashboard" className="bf-btn bf-btn-ghost">
            رجوع للحقل / Back to field
          </Link>
        </div>
      </div>
    </main>
  );
}
