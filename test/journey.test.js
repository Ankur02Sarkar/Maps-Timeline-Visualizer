import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDataset } from '../src/timeline/parse.js';
import { resolvePeriod, selectPeriod } from '../src/timeline/select.js';
import { buildTrace, isTeleportJump } from '../src/journey/trace.js';
import { computeStats } from '../src/journey/stats.js';

function pathSegment(startISO, points) {
  return {
    startTime: startISO,
    endTime: startISO,
    timelinePath: points.map(([time, point]) => ({ time, point })),
  };
}

function makeDataset() {
  return normalizeDataset({
    semanticSegments: [
      pathSegment('2026-03-10T08:00:00+05:30', [
        ['2026-03-10T08:00:00+05:30', '12.97°, 77.70°'],
        ['2026-03-10T08:00:00+05:30', '12.97°, 77.70°'], // duplicate stationary point
        ['2026-03-10T08:10:00+05:30', '12.98°, 77.71°'],
        ['2026-03-10T08:20:00+05:30', '12.99°, 77.72°'],
      ]),
      pathSegment('2026-03-10T10:00:00+05:30', [
        ['2026-03-10T10:00:00+05:30', '26.80°, 83.00°'],
        ['2026-03-10T10:10:00+05:30', '26.81°, 83.01°'],
      ]),
    ],
    userLocationProfile: {
      frequentPlaces: [{ placeId: 'home', label: 'HOME', placeLocation: '12.97°, 77.70°' }],
    },
  });
}

test('isTeleportJump catches long flights and long-gap transfers but not ground movement', () => {
  const base = { lat: 12.97, lon: 77.70, ms: 0 };
  const flight = { lat: 22.57, lon: 88.36, ms: 2 * 3_600_000 };
  assert.equal(isTeleportJump(base, flight).teleport, true);
  assert.equal(isTeleportJump(base, flight).reason, 'implausible-speed');
  const transfer = { lat: 26.8, lon: 83.0, ms: 20 * 3_600_000 };
  assert.equal(isTeleportJump(base, transfer).reason, 'time-gap');
  const drive = { lat: 13.3, lon: 77.9, ms: 2 * 3_600_000 };
  assert.equal(isTeleportJump(base, drive).teleport, false);
});

test('buildTrace splits on teleports, removes duplicate stationary fixes and assigns progress', () => {
  const ds = makeDataset();
  const selection = selectPeriod(ds, resolvePeriod(ds, { year: '2026' }));
  const trace = buildTrace(selection);
  assert.equal(trace.trails.length, 2);
  assert.equal(trace.teleports.length, 1);
  assert.equal(trace.trails[0].coords.length, 3); // duplicate removed
  assert.equal(trace.trails[0].startProgress, 0);
  assert.equal(trace.trails[1].endProgress, 1);
  assert.ok(trace.trails[0].lengthKm > 2 && trace.trails[0].lengthKm < 5);
  assert.ok(Math.abs(trace.trails[0].endProgress - trace.trails[1].startProgress) < 1e-6);
  assert.equal(trace.teleports[0].reason, 'implausible-speed');
});

test('activity distance is used for recorded distance and places are spatially clustered', () => {
  const ds = normalizeDataset({
    semanticSegments: [
      {
        startTime: '2026-03-10T09:00:00+05:30',
        endTime: '2026-03-10T10:00:00+05:30',
        activity: {
          start: { latLng: '12.97°, 77.70°' },
          end: { latLng: '12.98°, 77.71°' },
          distanceMeters: 400_000,
          topCandidate: { type: 'IN_PASSENGER_VEHICLE' },
        },
      },
      ...['12.9700, 77.7000', '12.9705, 77.7002', '26.8000, 83.0000'].map((loc, i) => ({
        startTime: `2026-03-10T1${i}:00:00+05:30`,
        endTime: `2026-03-10T1${i}:30:00+05:30`,
        visit: {
          topCandidate: {
            placeId: `p${i}`,
            placeLocation: { latLng: loc.replace(',', '°, ') + '°' },
          },
        },
      })),
    ],
  });
  const selection = selectPeriod(ds, resolvePeriod(ds, { year: '2026' }));
  const trace = buildTrace(selection);
  const stats = computeStats(selection, trace);
  assert.equal(stats.distanceKm, 400);
  assert.equal(stats.pathDistanceKm, 0);
  assert.equal(stats.places, 2); // the first two visits are 60 m apart
  assert.equal(stats.days, 1);
});
