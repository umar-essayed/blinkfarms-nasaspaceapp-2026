// r14 printable report model: same numbers as the decision, gaps stay
// unavailable, calibration/source honesty lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDecisionReport,
  calibrationText,
  depthUnavailableText,
  reportSourceStatusText,
} from '../.test-dist/decisionReport.js';

const base = {
  fieldName: 'حقلّي',
  areaFeddan: 2,
  cropLabel: 'قمح',
  plantingDate: '2026-11-01',
  reportDateIso: '2026-12-15T10:00:00Z',
  decisionGeneratedAtIso: '2026-12-15T09:00:00Z',
  weatherObservedAtIso: '2026-12-15T08:00:00Z',
  depthMm: 40,
  depthRangeMm: { low: 30, high: 40 },
  volumePerFeddanM3: 168,
  volumeTotalM3: 336,
  volumeRangePerFeddanM3: { low: 126, high: 168 },
  urgency: 'soon',
  depthWarning: false,
  estimateDegraded: false,
  netOnly: true,
  splitRemainderMm: null,
  saturationWarning: false,
  calibration: 'uncalibrated_model',
  measurementAgeDays: null,
  et0MmDay: 3.2,
  etcMmDay: 2.1,
  kc: 0.65,
  ndvi: { value: 0.55, basis: 'polygon_mean', ageDays: 4 },
  depthUnavailable: null,
  sources: [{ id: 'open_meteo', status: 'ok', stale: false, fromCache: false }],
  anySourceStale: false,
  cacheStale: false,
};

test('engine whole-field volume preferred, range scaled by area', () => {
  const r = buildDecisionReport(base);
  assert.equal(r.hasDecision, true);
  assert.equal(r.volumeTotalPrintedM3, 336);
  assert.deepEqual(r.volumeRangeTotalM3, { low: 252, high: 336 });
});

test('missing engine total falls back to dashboard multiplication only', () => {
  const r = buildDecisionReport({ ...base, volumeTotalM3: null });
  assert.equal(r.volumeTotalPrintedM3, 336); // 168 x 2 feddan, as dashboard shows
});

test('no depth: nothing invented, reason line honest', () => {
  const r = buildDecisionReport({
    ...base, depthMm: null, depthRangeMm: null, volumePerFeddanM3: null,
    volumeTotalM3: null, volumeRangePerFeddanM3: null, depthUnavailable: 'no_crop',
  });
  assert.equal(r.hasDecision, false);
  assert.equal(r.volumeTotalPrintedM3, null);
  assert.equal(r.volumeRangeTotalM3, null);
  assert.match(depthUnavailableText('no_crop', true), /غير متاح/);
  assert.match(depthUnavailableText('conflict', false), /disagree/);
});

test('calibration lines: uncalibrated declared, applied carries age', () => {
  assert.match(calibrationText('uncalibrated_model', null, true), /غير معاير ميدانيًا/);
  assert.match(calibrationText('field_measurement_applied', 3, true), /منذ 3 يوم/);
  assert.match(calibrationText('field_measurement_stale', 40, false), /not applied/);
});

test('source status wording never reads stale as fresh', () => {
  assert.match(reportSourceStatusText({ id: 'x', status: 'ok', stale: true, fromCache: true }, true), /قديمة/);
  assert.match(reportSourceStatusText({ id: 'x', status: 'not_configured', stale: false, fromCache: false }, false), /Not connected/);
  assert.equal(reportSourceStatusText({ id: 'x', status: 'ok', stale: false, fromCache: false }, false), 'Answered');
});
