import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  addMinutesIso,
  isoWeekRange,
  parseLocalParts,
} from '../src/timeline/time.js';

test('parseLocalParts preserves the recorded wall-clock time and offset', () => {
  const p = parseLocalParts('2026-03-10T00:30:00.000+05:30');
  assert.equal(p.dateKey, '2026-03-10');
  assert.equal(p.hour, 0);
  assert.equal(p.minute, 30);
  assert.equal(p.offsetMinutes, 330);
  assert.equal(p.ms, Date.parse('2026-03-10T00:30:00.000+05:30'));
});

test('local date does not drift to the previous UTC day', () => {
  assert.equal(parseLocalParts('2026-01-22T00:15:00+05:30').dateKey, '2026-01-22');
  assert.equal(parseLocalParts('2026-01-22T00:15:00+05:30').ms, Date.parse('2026-01-21T18:45:00Z'));
});

test('ISO weeks are Monday to Sunday', () => {
  assert.deepEqual(isoWeekRange(2026, 11), { start: '2026-03-09', end: '2026-03-15' });
  assert.deepEqual(isoWeekRange(2026, 1), { start: '2025-12-29', end: '2026-01-04' });
  assert.throws(() => isoWeekRange(2026, 54), /does not exist/);
});

test('addDays crosses month and year boundaries', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2024-03-01', -1), '2024-02-29');
});

test('addMinutesIso preserves the original offset', () => {
  assert.equal(addMinutesIso('2026-03-10T23:50:00.000+05:30', 20), '2026-03-11T00:10:00.000+05:30');
});
