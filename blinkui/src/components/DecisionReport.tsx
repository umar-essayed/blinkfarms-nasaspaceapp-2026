'use client';

// Printable decision report (r14): an on-screen preview of exactly what
// prints. Print CSS (globals.css) isolates .bf-report, so the browser's
// print / save-as-PDF produces one clean page — no PDF library, Arabic
// shaping stays the browser's. Every number comes from the same mapped
// decision the dashboard shows (lib/decisionReport); gaps print as
// «غير متاح», never filled.

import React, { useState } from 'react';
import {
  buildDecisionReport,
  calibrationText,
  depthUnavailableText,
  reportSourceStatusText,
  type DecisionReportInput,
} from '@/lib/decisionReport';
import { observationDateText, sourceName } from '@/lib/sourceNames';
import { areaUnitLabel, formatAreaValue, type AreaUnit } from '@/lib/units';
import { fmtNum } from '@/lib/i18n';
import type { Language } from '@/lib/types';
import { PrinterIcon } from './Icons';

function N({ children }: { children: React.ReactNode }) {
  return (
    <span dir="ltr" className="[unicode-bidi:isolate] tabular-nums">
      {children}
    </span>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-[#384536]/10 py-2 last:border-b-0">
      <dt className="shrink-0 text-xs font-bold text-[#576855]">{label}</dt>
      <dd className="min-w-0 text-end text-sm font-black text-[#243023]">{children}</dd>
    </div>
  );
}

const dateOnly = (iso: string | null): string | null => observationDateText(iso);

export default function DecisionReport({
  input,
  lang,
  areaUnit,
}: {
  input: DecisionReportInput;
  lang: Language;
  areaUnit: AreaUnit;
}) {
  const ar = lang === 'ar';
  const [open, setOpen] = useState(false);
  const report = buildDecisionReport(input);
  const unavailable = ar ? 'غير متاح' : 'Unavailable';

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        className="bf-btn bf-btn-secondary min-h-[48px] px-4 text-sm font-black"
        onClick={() => setOpen((v) => !v)}
      >
        <PrinterIcon className="h-5 w-5" size={20} />
        {ar ? 'تقرير القرار للطباعة' : 'Decision report'}
      </button>

      {open && (
        <div className="mt-3">
          <article
            className="bf-report rounded-[24px] border border-[#384536]/15 bg-[#FAF7F2] px-5 py-5"
            dir={ar ? 'rtl' : 'ltr'}
            aria-label={ar ? 'تقرير قرار الري' : 'Irrigation decision report'}
          >
            <header className="flex items-start justify-between gap-3 border-b-2 border-[#384536]/20 pb-3">
              <div className="min-w-0">
                <h2 className="text-xl font-black text-[#243023]">
                  {ar ? 'تقرير قرار الري' : 'Irrigation decision report'}
                </h2>
                <p className="mt-0.5 truncate text-sm font-extrabold text-[#384536]">
                  <bdi>{report.fieldName}</bdi>
                  {report.cropLabel ? (
                    <>
                      {' · '}
                      <bdi>{report.cropLabel}</bdi>
                    </>
                  ) : null}
                  {report.plantingDate ? (
                    <>
                      {' · '}
                      {ar ? 'زراعة' : 'planted'}{' '}
                      <N>{report.plantingDate}</N>
                    </>
                  ) : null}
                </p>
              </div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo.png" alt="" className="h-9 w-9 shrink-0" />
            </header>

            <dl>
              <Row label={ar ? 'تاريخ التقرير' : 'Report date'}>
                <N>{dateOnly(report.reportDateIso) ?? unavailable}</N>
              </Row>
              <Row label={ar ? 'مساحة الحقل' : 'Field area'}>
                <N>{formatAreaValue(report.areaFeddan, areaUnit)}</N>{' '}
                {areaUnitLabel(areaUnit, ar)}
              </Row>
              <Row label={ar ? 'قرار الري (عمق)' : 'Irrigation depth'}>
                {report.depthMm !== null ? (
                  <>
                    <N>{fmtNum(report.depthMm, lang, 1)}</N> {ar ? 'مم' : 'mm'}
                    {report.netOnly ? (
                      <span className="block text-[11px] font-bold text-[#576855]">
                        {ar ? 'صافي — من غير كفاءة إضافة' : 'Net — before application efficiency'}
                      </span>
                    ) : null}
                  </>
                ) : (
                  unavailable
                )}
              </Row>
              {report.depthMm !== null && report.depthRangeMm && (
                <Row label={ar ? 'مجال الحساسية المعلن' : 'Declared sensitivity range'}>
                  <N>
                    {fmtNum(report.depthRangeMm.low, lang, 0)}–
                    {fmtNum(report.depthRangeMm.high, lang, 0)}
                  </N>{' '}
                  {ar ? 'مم' : 'mm'}
                  <span className="block text-[11px] font-bold text-[#576855]">
                    {ar
                      ? 'حسب دقة البيانات — مش فترة ثقة إحصائية'
                      : 'Given data accuracy — not a statistical confidence interval'}
                  </span>
                </Row>
              )}
              <Row label={ar ? 'حجم ماء الحقل كله' : 'Whole-field volume'}>
                {report.volumeTotalPrintedM3 !== null ? (
                  <>
                    <N>{fmtNum(report.volumeTotalPrintedM3, lang, 0)}</N>{' '}
                    {ar ? 'م³' : 'm³'}
                    {report.volumeRangeTotalM3 ? (
                      <span className="block text-[11px] font-bold text-[#576855]">
                        {ar ? 'غالبًا بين' : 'likely between'}{' '}
                        <N>{fmtNum(report.volumeRangeTotalM3.low, lang, 0)}</N>
                        {ar ? ' و' : ' and '}
                        <N>{fmtNum(report.volumeRangeTotalM3.high, lang, 0)}</N>{' '}
                        {ar ? 'م³' : 'm³'}
                      </span>
                    ) : null}
                  </>
                ) : (
                  unavailable
                )}
              </Row>
              <Row label={ar ? 'لكل فدان' : 'Per feddan'}>
                {report.volumePerFeddanM3 !== null ? (
                  <>
                    <N>{fmtNum(report.volumePerFeddanM3, lang, 0)}</N>{' '}
                    {ar ? 'م³/فدان' : 'm³/feddan'}
                  </>
                ) : (
                  unavailable
                )}
              </Row>
              <Row label={ar ? 'البخر المرجعي ET0' : 'Reference ET0'}>
                {report.et0MmDay !== null ? (
                  <>
                    <N>{fmtNum(report.et0MmDay, lang, 1)}</N> {ar ? 'مم/يوم' : 'mm/day'}
                  </>
                ) : (
                  unavailable
                )}
              </Row>
              <Row label={ar ? 'احتياج المحصول ETc' : 'Crop demand ETc'}>
                {report.etcMmDay !== null ? (
                  <>
                    <N>{fmtNum(report.etcMmDay, lang, 1)}</N> {ar ? 'مم/يوم' : 'mm/day'}
                    {report.kc !== null ? (
                      <span className="text-[11px] font-bold text-[#576855]">
                        {' · Kc '}
                        <N>{fmtNum(report.kc, lang, 2)}</N>
                      </span>
                    ) : null}
                  </>
                ) : (
                  unavailable
                )}
              </Row>
              <Row label={ar ? 'خضرة النبات NDVI' : 'Crop greenness NDVI'}>
                {report.ndvi ? (
                  <>
                    <N>{fmtNum(report.ndvi.value, lang, 2)}</N>
                    <span className="block text-[11px] font-bold text-[#576855]">
                      {report.ndvi.basis === 'polygon_mean'
                        ? ar ? 'متوسط عينات داخل الحدود' : 'Sample mean inside the boundary'
                        : ar ? 'قيمة نقطة' : 'Point value'}
                      {report.ndvi.ageDays !== null ? (
                        <>
                          {' · '}
                          {ar ? 'مشهد منذ' : 'scene'}{' '}
                          <N>{fmtNum(report.ndvi.ageDays, lang, 0)}</N>{' '}
                          {ar ? 'يوم' : 'days old'}
                        </>
                      ) : (
                        <> · {ar ? 'بدون تاريخ مشهد' : 'no scene date'}</>
                      )}
                    </span>
                  </>
                ) : (
                  unavailable
                )}
              </Row>
            </dl>

            {!report.hasDecision && (
              <p className="mt-3 rounded-2xl bg-[#EFDFC8]/60 px-4 py-3 text-sm font-extrabold text-[#384536]" role="status">
                {depthUnavailableText(report.depthUnavailable, ar)}
              </p>
            )}
            {report.depthWarning && (
              <p className="mt-3 rounded-2xl bg-[#A8382B]/10 px-4 py-3 text-sm font-extrabold text-[#A8382B]" role="alert">
                {ar
                  ? 'تحذير: العمق فوق ١٠٠ مم — غالبًا تعارض بين النماذج. ما تنفذش الرقم ده من غير مراجعة الأرض.'
                  : 'Warning: depth above 100 mm — likely cross-model disagreement. Do not apply this number without checking the field.'}
              </p>
            )}
            {report.splitRemainderMm !== null && report.splitRemainderMm > 0 && (
              <p className="mt-3 text-sm font-bold text-[#384536]">
                {ar ? (
                  <>
                    الباقي فوق جرعة واحدة: <N>{fmtNum(report.splitRemainderMm, lang, 0)}</N> مم —
                    يتقسم بعد إعادة فحص الرطوبة، مش في نفس الريّة.
                  </>
                ) : (
                  <>
                    Remainder above one dose: <N>{fmtNum(report.splitRemainderMm, lang, 0)}</N> mm —
                    split only after re-checking moisture, not in the same irrigation.
                  </>
                )}
              </p>
            )}
            {report.saturationWarning && (
              <p className="mt-2 text-sm font-bold text-[#384536]">
                {ar
                  ? 'تنبيه تشبع: التربة قريبة من الامتلاء — ري زيادة هيضيع في الصرف.'
                  : 'Saturation warning: soil is near full — extra water will drain away.'}
              </p>
            )}
            {report.estimateDegraded && report.hasDecision && (
              <p className="mt-2 text-sm font-bold text-[#384536]">
                {ar
                  ? 'تقدير متدهور: مصدر أو أكثر ناقص أو متعارض — الرقم تقريبي.'
                  : 'Degraded estimate: one or more sources missing or conflicting — treat as approximate.'}
              </p>
            )}

            <section className="mt-4 border-t border-[#384536]/10 pt-3" aria-label={ar ? 'المصادر' : 'Sources'}>
              <h3 className="text-xs font-black text-[#576855]">
                {ar ? 'المصادر وتواريخها' : 'Sources and dates'}
              </h3>
              <ul className="mt-1.5 space-y-1 text-xs font-bold text-[#384536]">
                <li>
                  {ar ? 'القرار اتحسب: ' : 'Decision computed: '}
                  <N>{dateOnly(report.decisionGeneratedAtIso) ?? unavailable}</N>
                  {report.cacheStale
                    ? ar ? ' · نسخة أقدم وبنحدّثها' : ' · older copy, refreshing'
                    : ''}
                </li>
                <li>
                  {ar ? 'رصد الطقس: ' : 'Weather observed: '}
                  <N>{dateOnly(report.weatherObservedAtIso) ?? (ar ? 'بدون تاريخ رصد' : 'no observation date')}</N>
                </li>
                {report.sources.map((s) => (
                  <li key={s.id}>
                    {sourceName(s.id, ar)} — {reportSourceStatusText(s, ar)}
                  </li>
                ))}
                {report.sources.length === 0 && (
                  <li>{ar ? 'قائمة المصادر غير متاحة في القرار ده.' : 'Source list unavailable for this decision.'}</li>
                )}
              </ul>
            </section>

            <footer className="mt-4 border-t-2 border-[#384536]/20 pt-3">
              <p className="text-xs font-extrabold leading-relaxed text-[#384536]">
                {calibrationText(report.calibration, report.measurementAgeDays, ar)}
              </p>
              <p className="mt-1 text-[11px] font-semibold leading-relaxed text-[#7E907C]">
                {ar
                  ? 'الأرقام دي نفس أرقام قرار النهارده في التطبيق بمصادرها وتواريخها؛ اللي مش متاح مكتوب غير متاح. الطباعة أو الحفظ PDF من زر الطباعة في المتصفح.'
                  : 'These are today’s in-app decision numbers with their sources and dates; anything missing says unavailable. Print or save as PDF from the browser print dialog.'}
              </p>
            </footer>
          </article>

          <button
            type="button"
            className="bf-btn bf-btn-primary mt-3 min-h-[52px] px-6 text-sm font-black"
            onClick={() => window.print()}
          >
            <PrinterIcon className="h-5 w-5" size={20} />
            {ar ? 'اطبع / احفظ PDF' : 'Print / save PDF'}
          </button>
        </div>
      )}
    </div>
  );
}
