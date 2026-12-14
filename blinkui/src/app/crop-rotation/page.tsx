'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

/**
 * Legacy route: the rotation planner lives on the dashboard tab. Preserve any
 * other query parameters while forcing tab=rotation, and keep a tappable
 * fallback link if client navigation stalls.
 */
export default function CropRotationRedirectPage() {
  const router = useRouter();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set('tab', 'rotation');
    router.replace(`/dashboard?${params.toString()}`);
  }, [router]);

  return (
    <main className="bf-ledger-bg flex min-h-dvh items-center justify-center p-4 font-sans text-ink">
      <div className="bf-card w-full max-w-sm p-5 text-center">
        
        <p className="text-sm font-black">جاري فتح خطة الدورة الزراعية…</p>
        <p className="mt-1 text-xs font-bold text-muted">Opening the crop rotation planner…</p>
        <Link
          href="/dashboard?tab=rotation"
          className="bf-btn bf-btn-primary bf-btn-block mt-4"
        >
          فتح الدورة / Open rotation
        </Link>
      </div>
    </main>
  );
}
