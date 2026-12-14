import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="bf-ledger-bg min-h-dvh flex items-center justify-center p-4">
      <div className="bf-state w-full max-w-md">
        <p className="bf-num text-4xl font-black text-ink">404</p>
        <h1 className="mt-2 font-black text-ink">الصفحة دي مش موجودة</h1>
        <p className="mt-1.5 text-sm text-muted">This page does not exist.</p>
        <div className="mt-4 flex gap-2 justify-center flex-wrap">
          <Link href="/" className="bf-btn bf-btn-primary">الصفحة الرئيسية / Home</Link>
          <Link href="/dashboard" className="bf-btn bf-btn-ghost">حقلّي / My field</Link>
        </div>
      </div>
    </main>
  );
}
