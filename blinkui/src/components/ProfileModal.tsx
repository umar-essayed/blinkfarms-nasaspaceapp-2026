'use client';

import React, { useEffect, useRef } from 'react';
import { DataAvailabilityStatus, Language } from '@/lib/types';
import { fmtNum, t } from '@/lib/i18n';
import Link from 'next/link';
import { UserProfile } from './AuthGateway';
import { LeafIcon, UserIcon, XIcon } from './Icons';

interface ProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: UserProfile | null;
  lang: Language;
  farmAcreage: number | null;
  fieldName: string;
  /** Real data status for the current field; never assumed "active". */
  dataStatus?: DataAvailabilityStatus;
  onLogout: () => void;
  onOpenFarmSetup: () => void;
}

/**
 * Profile sheet. Shows only account data that actually exists — no
 * invented name/email, no "verified farmer", no satellite-sync claim.
 */
export default function ProfileModal({
  isOpen,
  onClose,
  user,
  lang,
  farmAcreage,
  fieldName,
  dataStatus,
  onLogout,
  onOpenFarmSetup,
}: ProfileModalProps) {
  const d = t(lang);
  const ar = lang === 'ar';
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const statusLabel =
    dataStatus === 'ready'
      ? d.statusReady
      : dataStatus === 'loading'
        ? d.statusLoading
        : dataStatus === 'degraded'
          ? d.statusDegraded
          : dataStatus === 'not_configured'
            ? d.statusNotConfigured
            : dataStatus === 'error'
              ? d.statusError
              : d.statusUnavailable;

  const row = (label: string, value: React.ReactNode) => (
    <div className="flex items-center justify-between gap-3 text-xs py-1">
      <span className="text-[#576855] font-medium shrink-0">{label}</span>
      <span className="font-bold text-[#243023] text-end min-w-0 truncate">
        {value}
      </span>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-[4000] bg-black/40 backdrop-blur-md flex items-center justify-center p-4 animate-fadeIn"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={d.profile}
        className="w-full max-w-sm bg-white/95 rounded-3xl p-6 sm:p-7 shadow-[0_16px_50px_rgba(56,69,54,0.12)] border border-[#384536]/15 space-y-5 animate-slideUp relative text-[#243023] max-h-[92dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label={ar ? 'إغلاق' : 'Close'}
          className="absolute top-4 end-4 w-8 h-8 rounded-full bg-[#EDE6D9] hover:bg-[#E2D8C6] text-[#576855] flex items-center justify-center text-sm font-bold transition-all shadow-xs"
        >
          <XIcon className="w-4 h-4" />
        </button>

        <div className="text-center pt-2 space-y-2">
          <div className="relative w-16 h-16 mx-auto">
            <div className="w-16 h-16 rounded-3xl bg-[#EDE6D9] text-[#384536] font-extrabold text-2xl flex items-center justify-center shadow-xs border border-[#384536]/10">
              <UserIcon className="w-8 h-8" />
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo.png"
              alt=""
              className="w-7 h-7 object-contain absolute -bottom-1 -end-1 drop-shadow-md"
            />
          </div>
          {user ? (
            <div>
              <h3 className="text-lg font-bold text-[#243023]">{user.name}</h3>
              {user.email && (
                <p className="text-xs text-[#7E907C] font-mono mt-0.5" dir="ltr">
                  {user.email}
                </p>
              )}
            </div>
          ) : (
            <div>
              <h3 className="text-base font-bold text-[#243023]">
                {ar ? 'بيانات الحساب غير متاحة' : 'Account data unavailable'}
              </h3>
              <p className="text-xs text-[#576855] mt-1 leading-relaxed">
                {ar
                  ? 'مش ظاهر عندنا اسم أو بريد مسجل في الجلسة دي.'
                  : 'No registered name or email is present in this session.'}
              </p>
            </div>
          )}
          <span className="inline-block px-3 py-1 rounded-full text-xs font-bold bg-[#EDE6D9] text-[#384536]">
            {ar ? 'حالة بيانات الحقل: ' : 'Field data: '}
            {statusLabel}
          </span>
        </div>

        <div className="space-y-2.5 pt-2 border-t border-[#384536]/10">
          {row(
            ar ? 'المساحة الحالية' : 'Current area',
            farmAcreage === null
              ? d.unavailable
              : `${fmtNum(farmAcreage, lang, 1)} ${ar ? 'فدان' : 'feddans'}`
          )}
          {row(ar ? 'الحقل الحالي' : 'Current field', fieldName)}
        </div>

        <div className="pt-2 space-y-2">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenFarmSetup();
            }}
            className="w-full py-2.5 rounded-2xl bg-[#EDE6D9] hover:bg-[#E2D8C6] text-xs font-bold text-[#243023] transition-all active:scale-95 shadow-xs"
          >
            <LeafIcon className="w-4 h-4 inline-block align-[-2px]" /> {ar ? 'تغيير أو تحديد حقل آخر' : 'Change Field Location'}
          </button>
          {/* Fields/settings live here so the dashboard header stays the
              original single row (logo + field + 3 tabs + profile + lang). */}
          <div className="grid grid-cols-2 gap-2">
            <Link
              href="/fields"
              onClick={onClose}
              className="py-2.5 rounded-2xl bg-white hover:bg-[#EDE6D9] border border-[#384536]/10 text-xs font-bold text-[#243023] text-center transition-all active:scale-95 shadow-xs"
            >
              {ar ? 'حقولي' : 'My fields'}
            </Link>
            <Link
              href="/settings"
              onClick={onClose}
              className="py-2.5 rounded-2xl bg-white hover:bg-[#EDE6D9] border border-[#384536]/10 text-xs font-bold text-[#243023] text-center transition-all active:scale-95 shadow-xs"
            >
              {ar ? 'الإعدادات' : 'Settings'}
            </Link>
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="w-full py-2.5 rounded-2xl bg-[#A8382B]/10 hover:bg-[#A8382B]/20 text-xs font-bold text-[#A8382B] transition-all active:scale-95"
          >
            {ar ? 'تسجيل الخروج' : 'Log Out'}
          </button>
        </div>

        <div className="flex items-center justify-center gap-2 pt-2 text-[11px] text-[#7E907C] font-medium">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="w-4 h-4 object-contain" />
          <span>BlinkFarms — {d.tagline}</span>
        </div>
      </div>
    </div>
  );
}
