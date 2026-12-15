'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { RefreshIcon } from '@/components/Icons';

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
    <main className="min-h-screen bg-[#F8F5EE] flex items-center justify-center font-sans text-[#243023] p-4">
      <div dir="rtl" className="flex flex-col items-center gap-3">
        <div className="flex items-center gap-2.5" role="status">
          <RefreshIcon className="w-5 h-5 text-[#384536] animate-spin" size={20} />
          <span className="text-sm font-bold">الدورة…</span>
        </div>
        <Link
          href="/dashboard?tab=rotation"
          className="inline-flex items-center min-h-[44px] px-4 rounded-2xl bg-[#384536] hover:bg-[#253024] text-[#FAF7F2] text-xs font-bold shadow-sm active:scale-95 transition-all"
        >
          افتح الدورة
        </Link>
      </div>
    </main>
  );
}
