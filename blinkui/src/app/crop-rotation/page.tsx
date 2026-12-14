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
    <main className="flex min-h-dvh items-center justify-center bg-[#F8F5EE] p-4 font-sans text-[#243023]">
      <div className="w-full max-w-sm rounded-3xl border border-[#384536]/10 bg-white p-5 text-center shadow-sm">
        <span className="text-2xl" aria-hidden>🔄</span>
        <p className="mt-2 text-sm font-bold">جاري فتح خطة الدورة الزراعية…</p>
        <p className="mt-1 text-xs text-[#576855]">Opening the crop rotation planner…</p>
        <Link
          href="/?tab=rotation"
          className="mt-4 flex min-h-11 items-center justify-center rounded-2xl bg-[#384536] px-4 text-sm font-bold text-[#FAF7F2] transition active:scale-95"
        >
          فتح الدورة / Open rotation
        </Link>
      </div>
    </main>
  );
}
