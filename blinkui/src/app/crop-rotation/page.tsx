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
    router.replace(`/?${params.toString()}`);
  }, [router]);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-bg p-4 font-sans text-text">
      <div className="bf-card w-full max-w-sm p-6 text-center" role="status" aria-busy="true">
        <span className="bf-spinner mx-auto block text-primary" aria-hidden="true" />
        <p className="mt-4 text-base font-semibold">جاري فتح خطة الدورة الزراعية…</p>
        <p className="mt-1 text-sm text-text-2">Opening the crop rotation planner…</p>
        <Link
          href="/?tab=rotation"
          className="bf-btn bf-btn-primary mt-5 w-full"
        >
          فتح الدورة / Open rotation
        </Link>
      </div>
    </main>
  );
}
