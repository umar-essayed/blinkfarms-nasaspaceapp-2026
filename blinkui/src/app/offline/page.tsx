import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'مفيش نت — BlinkFarms',
};

// Served by the service worker when a navigation fails offline (r12-states).
// Static and dependency-free so the precached copy works with no network:
// it says what happened, that saved data is untouched, and what to do.
export default function OfflinePage() {
  return (
    <main className="bf-ledger-bg min-h-dvh flex items-center justify-center p-4">
      <div className="bf-state w-full max-w-md" role="status">
        <h1 className="font-black text-ink text-lg">مفيش نت دلوقتي</h1>
        <p className="mt-2 text-sm text-muted leading-relaxed">
          الصفحة دي محتاجة اتصال عشان تجيب بيانات جديدة. حقولك ومحادثاتك
          المحفوظة زي ما هي، مفيش حاجة ضاعت.
        </p>
        <p className="mt-2 text-sm text-muted leading-relaxed" dir="ltr">
          No connection right now. Your saved fields and chats are untouched —
          reconnect and try again.
        </p>
        <div className="mt-4 flex gap-2 justify-center flex-wrap">
          <a href="/dashboard" className="bf-btn bf-btn-primary">
            حاول تاني / Retry
          </a>
        </div>
      </div>
    </main>
  );
}
