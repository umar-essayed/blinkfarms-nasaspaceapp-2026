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
    <main className="flex min-h-dvh items-center justify-center bg-[#F8F5EE] p-4 text-[#243023]">
      <div className="w-full max-w-sm rounded-[28px] border border-[#384536]/10 bg-white/80 p-7 text-center shadow-[0_8px_30px_rgba(56,69,54,0.06)] backdrop-blur">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/logo.png" alt="" className="w-12 h-12 rounded-[12px] mx-auto mb-4" />

        <p className="text-base font-bold text-[#253024]">جاري فتح خطة الدورة الزراعية…</p>
        <p className="mt-1.5 text-xs font-semibold text-[#576855]">Opening the crop rotation planner…</p>
        <Link
          href="/dashboard?tab=rotation"
          className="mt-6 flex min-h-[52px] w-full items-center justify-center rounded-[14px] bg-[#384536] px-5 text-sm font-bold text-[#F8F5EE] shadow-[0_10px_28px_rgba(56,69,54,0.22)] transition hover:bg-[#253024] active:scale-[0.98]"
        >
          فتح الدورة / Open rotation
        </Link>
      </div>
    </main>
  );
}
