'use client';

// Optional field measurement entry (R11): measured soil moisture and/or
// last actual irrigation depth, each dated. One quiet expansion under
// the decision — no card, no clutter. Saving is the dashboard's job
// (account field record when one exists, else owner-scoped device copy,
// labelled as such); this component only collects and validates.

import React, { useState } from 'react';
import type { Language } from '@/lib/types';
import { fmtNum } from '@/lib/i18n';
import {
  isMeasurementStale,
  measurementAgeDays,
  validateFieldMeasurement,
  type FieldMeasurement,
} from '@/lib/fieldMeasurement';
import { DropletsIcon, InfoIcon } from './Icons';

interface Props {
  lang: Language;
  current: FieldMeasurement | null;
  /** Where the saved copy lives, for the honest storage label. */
  storage: 'account' | 'device' | null;
  onSave: (m: FieldMeasurement) => Promise<void>;
  onClear: () => Promise<void>;
}

const todayIso = () => new Date().toISOString().slice(0, 10);

export default function FieldMeasurementEntry({
  lang,
  current,
  storage,
  onSave,
  onClear,
}: Props) {
  const ar = lang === 'ar';
  const [thetaPct, setThetaPct] = useState('');
  const [thetaDate, setThetaDate] = useState(todayIso());
  const [irrMm, setIrrMm] = useState('');
  const [irrDate, setIrrDate] = useState(todayIso());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const age = measurementAgeDays(current);
  const stale = isMeasurementStale(current);

  const submit = async () => {
    setError(null);
    setSaved(false);
    const candidate: Record<string, unknown> = {
      enteredAt: new Date().toISOString(),
    };
    if (thetaPct.trim() !== '') {
      candidate.thetaM3m3 = Number(thetaPct) / 100;
      candidate.thetaMeasuredAt = thetaDate;
    }
    if (irrMm.trim() !== '') {
      candidate.irrigationDepthMm = Number(irrMm);
      candidate.irrigationAt = irrDate;
    }
    const parsed = validateFieldMeasurement(candidate);
    if (!parsed.ok) {
      setError(
        ar
          ? 'القيم مش صالحة: الرطوبة 0–65%، عمق الري 0–300 مم، والتاريخ مش في المستقبل.'
          : 'Invalid values: moisture 0–65%, irrigation 0–300 mm, dates not in the future.'
      );
      return;
    }
    setBusy(true);
    try {
      await onSave(parsed.value);
      setSaved(true);
      setThetaPct('');
      setIrrMm('');
    } catch {
      setError(
        ar
          ? 'الحفظ فشل — القياس ما اتسجلش.'
          : 'Saving failed — the measurement was not recorded.'
      );
    } finally {
      setBusy(false);
    }
  };

  const inputCls =
    'min-h-11 w-full rounded-xl bg-[#EDE6D9] px-3 text-sm font-bold text-[#243023] focus:outline-none focus:ring-2 focus:ring-[#384536]/40';
  const labelCls = 'text-[11px] font-bold text-[#576855]';

  return (
    <details className="group" id="field-measurement">
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-bold text-[#576855] [&::-webkit-details-marker]:hidden">
        <DropletsIcon className="h-4 w-4 shrink-0" />
        {ar ? 'دقّق القرار بقياس من أرضك' : 'Sharpen the decision with a soil reading'}
        <span className="ms-auto font-medium text-[#7E907C]">
          {current
            ? stale
              ? ar
                ? 'قياس قديم — مش مستخدم'
                : 'Stale — not used'
              : ar
                ? `آخر قياس ${age !== null && age < 1 ? 'النهاردة' : `من ${Math.round(age ?? 0)} يوم`}`
                : `Last ${age !== null && age < 1 ? 'today' : `${Math.round(age ?? 0)}d ago`}`
            : ar
              ? 'اختياري — من غيره القرار تقدير بس'
              : 'Optional — without it, estimate only'}
        </span>
      </summary>
      <div className="space-y-3 pb-2 pt-1">
        {current && (
          <p className="flex flex-wrap items-center gap-x-2 text-xs font-bold text-[#576855]">
            {current.thetaM3m3 !== undefined && (
              <span>
                {ar ? 'رطوبة' : 'Moisture'}{' '}
                <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                  {fmtNum(current.thetaM3m3 * 100, lang, 0)}%
                </span>{' '}
                · <span dir="ltr" className="[unicode-bidi:isolate]">{current.thetaMeasuredAt?.slice(0, 10)}</span>
              </span>
            )}
            {current.irrigationDepthMm !== undefined && (
              <span>
                {ar ? 'آخر ري' : 'Last irrigation'}{' '}
                <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
                  {fmtNum(current.irrigationDepthMm, lang, 0)} {ar ? 'مم' : 'mm'}
                </span>{' '}
                · <span dir="ltr" className="[unicode-bidi:isolate]">{current.irrigationAt?.slice(0, 10)}</span>
              </span>
            )}
            <span className="text-[#7E907C]">
              {storage === 'account'
                ? ar
                  ? 'محفوظ في سجل الحقل بحسابك'
                  : 'Saved on your account field record'
                : ar
                  ? 'محفوظ على الجهاز ده بس'
                  : 'Saved on this device only'}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await onClear();
                } finally {
                  setBusy(false);
                }
              }}
              className="flex min-h-11 items-center font-black text-[#A8382B] underline underline-offset-4 disabled:opacity-50"
            >
              {ar ? 'حذف' : 'Delete'}
            </button>
          </p>
        )}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <label className="space-y-1">
            <span className={labelCls}>{ar ? 'رطوبة التربة %' : 'Soil moisture %'}</span>
            <input
              className={inputCls}
              inputMode="decimal"
              dir="ltr"
              placeholder="25"
              value={thetaPct}
              onChange={(e) => setThetaPct(e.target.value)}
            />
          </label>
          <label className="space-y-1">
            <span className={labelCls}>{ar ? 'تاريخ القياس' : 'Measured on'}</span>
            <input
              className={inputCls}
              type="date"
              dir="ltr"
              max={todayIso()}
              value={thetaDate}
              onChange={(e) => setThetaDate(e.target.value)}
            />
          </label>
          <label className="space-y-1">
            <span className={labelCls}>{ar ? 'آخر ري فعلي (مم)' : 'Last irrigation (mm)'}</span>
            <input
              className={inputCls}
              inputMode="decimal"
              dir="ltr"
              placeholder="40"
              value={irrMm}
              onChange={(e) => setIrrMm(e.target.value)}
            />
          </label>
          <label className="space-y-1">
            <span className={labelCls}>{ar ? 'تاريخ الري' : 'Irrigated on'}</span>
            <input
              className={inputCls}
              type="date"
              dir="ltr"
              max={todayIso()}
              value={irrDate}
              onChange={(e) => setIrrDate(e.target.value)}
            />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy || (thetaPct.trim() === '' && irrMm.trim() === '')}
            onClick={() => void submit()}
            className="flex min-h-11 items-center rounded-full bg-[#384536] px-5 text-sm font-black text-[#FAF7F2] transition active:scale-95 disabled:opacity-40"
          >
            {busy ? (ar ? 'بيتحفظ…' : 'Saving…') : ar ? 'احفظ القياس' : 'Save measurement'}
          </button>
          {saved && (
            <span className="text-xs font-black text-[#2F6E3E]" role="status">
              {ar ? 'اتحفظ — القرار اتصحح بيه' : 'Saved — decision corrected with it'}
            </span>
          )}
          {error && (
            <span className="text-xs font-black text-[#A8382B]" role="alert">
              {error}
            </span>
          )}
        </div>
        <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-[#7E907C]">
          <InfoIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          {ar
            ? 'القياس الحديث بيوزن أكتر من النموذج ووزنه بيقل مع عمره؛ بعد 14 يوم بيبقى قديم ومش بيستخدم. من غير قياس القرار تقدير نموذج غير معاير ميدانيًا.'
            : 'A fresh reading outweighs the model and loses weight as it ages; past 14 days it is stale and unused. Without one, the decision is an uncalibrated model estimate.'}
        </p>
      </div>
    </details>
  );
}
