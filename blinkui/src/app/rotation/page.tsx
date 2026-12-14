'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

/**
 * Legacy route: the rotation planner lives on the dashboard tab. Preserve any
 * other query parameters while forcing tab=rotation, and keep a tappable
 * fallback link if client navigation stalls.
 */
export default function RotationRedirectPage() {
  const router = useRouter();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set('tab', 'rotation');
    router.replace(`/dashboard?${params.toString()}`);
  }, [router]);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-paper p-4 text-ink">
      <div className="w-full max-w-sm text-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="" className="w-10 h-10 rounded-[8px] mx-auto" />
        <h1 className="mt-3 text-lg font-bold">جاري فتح خطة الدورة الزراعية…</h1>
        <p className="bf-caption mt-1">Opening the crop rotation planner…</p>
        <Link href="/dashboard?tab=rotation" className="bf-btn bf-btn-primary bf-btn-block mt-5">
          فتح الدورة / Open rotation
        </Link>
      </div>
    </main>
  );
}
