'use client';

import React, { useEffect, useRef } from 'react';
import { DataAvailabilityStatus, Language } from '@/lib/types';
import { fmtNum, t } from '@/lib/i18n';
import { UserIcon, XIcon } from './Icons';
import { UserProfile } from './AuthGateway';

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
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-xs font-bold text-muted">{label}</span>
      <span className="text-xs font-black text-ink text-end min-w-0 truncate">
        {value}
      </span>
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-[4000] bg-ink/50 flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fadeIn"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={d.profile}
        className="bf-card w-full max-w-sm p-5 sm:p-6 space-y-4 animate-slideUp relative rounded-b-none sm:rounded-b-[14px] max-h-[92dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label={ar ? 'إغلاق' : 'Close'}
          className="absolute top-3 end-3 w-9 h-9 rounded-[10px] bg-paper-2 border border-ink/15 flex items-center justify-center text-ink"
        >
          <XIcon className="w-5 h-5" />
        </button>

        <div className="text-center pt-1 space-y-2">
          <div className="relative w-16 h-16 mx-auto">
            <div className="w-16 h-16 rounded-[14px] bg-paper-2 border-[1.5px] border-ink/25 text-ink flex items-center justify-center">
              <UserIcon className="w-8 h-8" size={32} />
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo.svg"
              alt=""
              className="w-7 h-7 absolute -bottom-1 -end-1 rounded-md"
            />
          </div>
          {user ? (
            <div>
              <h3 className="text-lg font-black text-ink">{user.name}</h3>
              {user.email && (
                <p className="text-xs text-muted bf-num mt-0.5" dir="ltr">
                  {user.email}
                </p>
              )}
            </div>
          ) : (
            <div>
              <h3 className="text-base font-black text-ink">
                {ar ? 'بيانات الحساب غير متاحة' : 'Account data unavailable'}
              </h3>
              <p className="text-xs text-muted mt-1 leading-relaxed">
                {ar
                  ? 'مش ظاهر عندنا اسم أو بريد مسجل في الجلسة دي.'
                  : 'No registered name or email is present in this session.'}
              </p>
            </div>
          )}
        </div>

        <div className="pt-2 border-t-2 border-ink/10 divide-y divide-ink/5">
          {row(
            ar ? 'المساحة الحالية' : 'Current area',
            farmAcreage === null
              ? d.unavailable
              : `${fmtNum(farmAcreage, lang, 1)} ${ar ? 'فدان' : 'feddans'}`
          )}
          {row(ar ? 'الحقل الحالي' : 'Current field', fieldName)}
          {row(ar ? 'حالة بيانات الحقل' : 'Field data status', statusLabel)}
        </div>

        <div className="space-y-2">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenFarmSetup();
            }}
            className="w-full py-2.5 rounded-[10px] bg-paper-2 border border-ink/20 text-sm font-black text-ink shadow-stamp-sm"
          >
            {d.changeField}
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="w-full py-2.5 rounded-[10px] bg-clay-soft border border-clay/30 text-sm font-black text-clay"
          >
            {ar ? 'تسجيل الخروج' : 'Log out'}
          </button>
        </div>

        <div className="flex items-center justify-center gap-2 pt-1 text-[11px] text-muted font-bold">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.svg" alt="" className="w-4 h-4 rounded" />
          <span>BlinkFarms — {d.tagline}</span>
        </div>
      </div>
    </div>
  );
}
