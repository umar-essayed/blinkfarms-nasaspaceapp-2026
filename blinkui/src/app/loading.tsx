export default function Loading() {
  return (
    <main className="bf-ledger-bg min-h-dvh flex items-center justify-center p-4" role="status" aria-busy="true">
      <div className="bf-card w-full max-w-sm p-5 space-y-3">
        <div className="bf-skeleton h-6 w-2/3" />
        <div className="bf-skeleton h-4 w-full" />
        <div className="bf-skeleton h-4 w-4/5" />
        <p className="text-xs font-bold text-muted">جاري فتح الصفحة… / Opening the page…</p>
      </div>
    </main>
  );
}
