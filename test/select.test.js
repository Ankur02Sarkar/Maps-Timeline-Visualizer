import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDataset } from '../src/timeline/parse.js';
import {
  formatDateRange,
  listAvailable,
  resolvePeriod,
  selectPeriod,
} from '../src/timeline/select.js';

function makeDataset() {
  const segments = [];
  const times = [
    ['2026-01-01T00:05:00+05:30', '12.97°, 77.70°'],
    ['2026-03-09T00:10:00+05:30', '12.98°, 77.71°'],
    ['2026-03-15T23:50:00+05:30', '12.99°, 77.72°'],
    ['2026-03-16T00:05:00+05:30', '13.00°, 77.73°'],
    ['2027-01-01T00:05:00+05:30', '13.01°, 77.74°'],
  ];
  for (const [time, point] of times) {
    segments.push({
      startTime: time,
      endTime: time,
      timelinePath: [{ point, time }],
    });
  }
  // A visit that crosses the end of the selected week.
  segments.push({
    startTime: '2026-03-15T22:00:00+05:30',
    endTime: '2026-03-16T02:00:00+05:30',
    visit: {
      topCandidate: { placeId: 'p', semanticType: 'UNKNOWN', placeLocation: { latLng: '12.99°, 77.72°' } },
    },
  });
  // An activity that starts before the week and ends inside it.
  segments.push({
    startTime: '2026-03-08T23:00:00+05:30',
    endTime: '2026-03-09T01:00:00+05:30',
    activity: {
      start: { latLng: '12.90°, 77.60°' },
      end: { latLng: '12.98°, 77.71°' },
      distanceMeters: 1000,
      topCandidate: { type: 'IN_PASSENGER_VEHICLE' },
    },
  });
  return normalizeDataset({ semanticSegments: segments });
}

test('default period is the latest year in the dataset', () => {
  const ds = makeDataset();
  assert.deepEqual(listAvailable(ds).years, ['2026', '2027']);
  const period = resolvePeriod(ds, {});
  assert.equal(period.kind, 'year');
  assert.equal(period.year, 2027);
  assert.equal(period.startDate, '2027-01-01');
  assert.equal(period.endDate, '2027-12-31');
});

test('year, month, week and range resolve to inclusive local dates', () => {
  const ds = makeDataset();
  assert.equal(resolvePeriod(ds, { year: '2026' }).label, '2026');
  assert.equal(resolvePeriod(ds, { month: '2026-03' }).label, 'March 2026');
  const week = resolvePeriod(ds, { week: '2026-W11' });
  assert.equal(week.startDate, '2026-03-09');
  assert.equal(week.endDate, '2026-03-15');
  assert.equal(week.slug, '2026-W11');
  const range = resolvePeriod(ds, { from: '2026-03-10', to: '2026-03-18' });
  assert.equal(range.label, '10–18 Mar 2026');
  assert.equal(range.slug, '2026-03-10_2026-03-18');
});

test('selection filters by local calendar date, not UTC', () => {
  const ds = makeDataset();
  const jan1 = selectPeriod(ds, resolvePeriod(ds, { from: '2026-01-01', to: '2026-01-01' }));
  assert.equal(jan1.pathPoints.length, 1);
  assert.equal(jan1.pathPoints[0].dateKey, '2026-01-01');

  const week = selectPeriod(ds, resolvePeriod(ds, { week: '2026-W11' }));
  // Points on 9 Mar, 15 Mar (23:50 local is still the 15th, even though UTC is the 15th too).
  assert.equal(week.pathPoints.length, 2);
  assert.deepEqual(week.pathPoints.map((p) => p.dateKey), ['2026-03-09', '2026-03-15']);
  assert.equal(week.visits.length, 1);
  assert.equal(week.activities.length, 1);
});

test('date range labels handle same-day, same-month and cross-year spans', () => {
  assert.equal(formatDateRange('2026-03-10', '2026-03-10'), '10 Mar 2026');
  assert.equal(formatDateRange('2026-03-28', '2026-04-03'), '28 Mar – 3 Apr 2026');
  assert.equal(formatDateRange('2026-12-30', '2027-01-02'), '30 Dec 2026 – 2 Jan 2027');
});

test('invalid period options give actionable errors', () => {
  const ds = makeDataset();
  assert.throws(() => resolvePeriod(ds, { month: '2026-13' }), /Invalid month/);
  assert.throws(() => resolvePeriod(ds, { week: '2026-W90' }), /does not exist/);
  assert.throws(() => resolvePeriod(ds, { from: '2026-03-10', to: '2026-03-01' }), /is after/);
  assert.throws(() => selectPeriod(ds, resolvePeriod(ds, { year: '2020' })), /No Timeline data in 2020/);
});
