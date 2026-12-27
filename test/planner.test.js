import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeDataset, loadDataset } from '../src/timeline/parse.js';
import { resolvePeriod, selectPeriod } from '../src/timeline/select.js';
import { buildPlan } from '../src/planner/plan.js';
import { planSummary } from '../src/cli.js';

function makeDataset() {
  return normalizeDataset({
    semanticSegments: [
      {
        startTime: '2026-03-10T08:00:00+05:30',
        endTime: '2026-03-10T08:20:00+05:30',
        timelinePath: [
          { point: '12.97°, 77.70°', time: '2026-03-10T08:00:00+05:30' },
          { point: '12.98°, 77.71°', time: '2026-03-10T08:10:00+05:30' },
          { point: '12.99°, 77.72°', time: '2026-03-10T08:20:00+05:30' },
        ],
      },
      {
        startTime: '2026-03-10T10:00:00+05:30',
        endTime: '2026-03-10T10:10:00+05:30',
        timelinePath: [
          { point: '26.80°, 83.00°', time: '2026-03-10T10:00:00+05:30' },
          { point: '26.81°, 83.01°', time: '2026-03-10T10:10:00+05:30' },
        ],
      },
      {
        startTime: '2026-03-10T08:25:00+05:30',
        endTime: '2026-03-10T09:00:00+05:30',
        visit: {
          topCandidate: {
            placeId: 'work-near',
            semanticType: 'INFERRED_WORK',
            placeLocation: { latLng: '12.99°, 77.72°' },
          },
        },
      },
      {
        startTime: '2026-03-10T10:15:00+05:30',
        endTime: '2026-03-10T11:00:00+05:30',
        visit: {
          topCandidate: {
            placeId: 'far',
            semanticType: 'UNKNOWN',
            placeLocation: { latLng: '26.81°, 83.01°' },
          },
        },
      },
      {
        startTime: '2026-03-10T09:00:00+05:30',
        endTime: '2026-03-10T09:45:00+05:30',
        activity: {
          start: { latLng: '12.97°, 77.70°' },
          end: { latLng: '12.99°, 77.72°' },
          distanceMeters: 350_000,
        },
      },
    ],
    userLocationProfile: {
      frequentPlaces: [
        { placeId: 'home', label: 'HOME', placeLocation: '12.97°, 77.70°' },
        { placeId: 'work', label: 'WORK', placeLocation: '12.99°, 77.72°' },
      ],
    },
  });
}

test('buildPlan creates a deterministic 9:16 overview with timing, camera, labels and stats', () => {
  const ds = makeDataset();
  const selection = selectPeriod(ds, resolvePeriod(ds, { year: '2026' }));
  const plan = buildPlan(selection, { dataset: ds, width: 1080, height: 1920, fps: 30, durationSec: 10 });
  assert.equal(plan.meta.width, 1080);
  assert.equal(plan.meta.height, 1920);
  assert.equal(plan.meta.frameCount, 300);
  assert.equal(plan.meta.durationMs, 10_000);
  assert.equal(plan.meta.subtitle, '2026 · My Journey');
  assert.equal(plan.meta.attribution, 'OpenFreeMap © OpenMapTiles · Data from OpenStreetMap');
  assert.equal(plan.route.trails.length, 2);
  assert.equal(plan.route.teleports.length, 1);
  assert.equal(plan.stats.distanceKm, 350);
  assert.equal(plan.stats.recordedDistanceKm, 350);
  assert.ok(plan.stats.places >= 2);
  assert.deepEqual(plan.labels.map((l) => l.text), ['Home', 'Work']);
  assert.ok(plan.labels[0].revealProgress < 0.1);
  assert.ok(plan.labels[1].revealProgress > 0.1);
  assert.ok(plan.timing.drawStartMs < plan.timing.drawEndMs);
  assert.ok(plan.timing.drawEndMs < plan.meta.durationMs);
  assert.deepEqual(plan.camera.bounds, [77.70, 12.97, 83.01, 26.81]);
  assert.equal(plan.labels[0].tone, 'accent');
});

test('units and labels options are respected', () => {
  const ds = makeDataset();
  const selection = selectPeriod(ds, resolvePeriod(ds, { month: '2026-03' }));
  const plan = buildPlan(selection, {
    dataset: ds,
    width: 540,
    height: 960,
    fps: 24,
    units: 'mi',
    labels: false,
    title: 'Roads & Rails',
  });
  assert.equal(plan.meta.unitLabel, 'mi');
  assert.ok(Math.abs(plan.stats.distanceValue - 350 * 0.621371192) < 0.01);
  assert.deepEqual(plan.labels, []);
  assert.equal(plan.meta.subtitle, 'March 2026 · Roads & Rails');
  assert.equal(plan.meta.frameCount, 288);
});

test('invalid plan options are rejected', () => {
  const ds = makeDataset();
  const selection = selectPeriod(ds, resolvePeriod(ds, { year: '2026' }));
  assert.throws(() => buildPlan(selection, { dataset: ds, units: 'leagues' }), /Invalid --units/);
  assert.throws(() => buildPlan(selection, { dataset: ds, durationSec: 2 }), /Invalid duration/);
});

const REAL_FILE = new URL('../Timeline.json', import.meta.url);
test('real 2026 file produces the expected Phase 1 plan', { skip: !fs.existsSync(REAL_FILE) }, () => {
  const ds = loadDataset(REAL_FILE);
  const selection = selectPeriod(ds, resolvePeriod(ds, {}));
  const plan = buildPlan(selection, { dataset: ds });
  const summary = planSummary(plan);
  assert.equal(summary.period.label, '2026');
  assert.equal(summary.stats.distanceKm, 15454.96);
  assert.equal(summary.stats.days, 328);
  assert.equal(summary.stats.places, 136);
  assert.equal(summary.route.trails, 17);
  assert.equal(summary.route.teleports, 17);
  assert.deepEqual(summary.labels.map((l) => l.id), ['home', 'work']);
});
