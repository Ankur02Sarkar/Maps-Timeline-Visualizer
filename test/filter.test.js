import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadDataset, normalizeDataset } from '../src/timeline/parse.js';
import { resolvePeriod, selectPeriod } from '../src/timeline/select.js';
import { filterSelectionByRadius } from '../src/timeline/filter.js';
import { buildPlan } from '../src/planner/plan.js';

function makeSelection() {
  const ds = normalizeDataset({
    semanticSegments: [
      {
        startTime: '2026-03-10T08:00:00+05:30',
        endTime: '2026-03-10T08:10:00+05:30',
        timelinePath: [
          { point: '12.97°, 77.70°', time: '2026-03-10T08:00:00+05:30' },
          { point: '12.98°, 77.71°', time: '2026-03-10T08:10:00+05:30' },
        ],
      },
    ],
    userLocationProfile: {
      frequentPlaces: [{ placeId: 'h', label: 'HOME', placeLocation: '12.97°, 77.70°' }],
    },
  });
  return { ds, selection: selectPeriod(ds, resolvePeriod(ds, { year: '2026' })) };
}

test('filterSelectionByRadius keeps records inside the circle and activities wholly inside', () => {
  const { selection } = makeSelection();
  selection.visits = [
    { lat: 12.971, lon: 77.701, startDateKey: '2026-03-10', endDateKey: '2026-03-10' },
    { lat: 22.99, lon: 88.38, startDateKey: '2026-03-10', endDateKey: '2026-03-10' },
  ];
  selection.activities = [
    { from: { lat: 12.97, lon: 77.70 }, to: { lat: 12.98, lon: 77.71 }, distanceKm: 1 },
    { from: { lat: 12.97, lon: 77.70 }, to: { lat: 22.99, lon: 88.38 }, distanceKm: 1500 },
    { from: { lat: 22.99, lon: 88.38 }, to: { lat: 23.0, lon: 88.4 }, distanceKm: 2 },
  ];
  const filtered = filterSelectionByRadius(selection, { lat: 12.9716, lon: 77.5946 }, 30);
  assert.equal(filtered.pathPoints.length, 2);
  assert.equal(filtered.visits.length, 1);
  assert.equal(filtered.activities.length, 1);
  assert.equal(filtered.activities[0].distanceKm, 1);
  assert.deepEqual(filtered.near.center, { lat: 12.9716, lon: 77.5946 });
  assert.equal(filtered.near.radiusKm, 30);

  const empty = filterSelectionByRadius(selection, { lat: 0, lon: 0 }, 10);
  assert.equal(empty.pathPoints.length + empty.visits.length + empty.activities.length, 0);
});

test('a filtered near-Kolkata selection becomes one zoomed base chapter without Home/Work', () => {
  const ds = normalizeDataset({
    semanticSegments: [
      {
        startTime: '2026-03-10T08:00:00+05:30',
        endTime: '2026-03-10T08:20:00+05:30',
        timelinePath: [
          { point: '22.97°, 88.36°', time: '2026-03-10T08:00:00+05:30' },
          { point: '22.98°, 88.37°', time: '2026-03-10T08:10:00+05:30' },
          { point: '22.99°, 88.38°', time: '2026-03-10T08:20:00+05:30' },
        ],
      },
      {
        startTime: '2026-03-10T09:00:00+05:30',
        endTime: '2026-03-10T09:30:00+05:30',
        visit: {
          topCandidate: {
            placeId: 'k',
            placeLocation: { latLng: '22.98°, 88.37°' },
          },
        },
      },
      // A home-city path far away that should be removed by the filter.
      {
        startTime: '2026-03-10T10:00:00+05:30',
        endTime: '2026-03-10T10:10:00+05:30',
        timelinePath: [
          { point: '12.97°, 77.70°', time: '2026-03-10T10:00:00+05:30' },
          { point: '12.98°, 77.71°', time: '2026-03-10T10:10:00+05:30' },
        ],
      },
    ],
    userLocationProfile: {
      frequentPlaces: [
        { placeId: 'h', label: 'HOME', placeLocation: '12.97°, 77.70°' },
        { placeId: 'w', label: 'WORK', placeLocation: '12.99°, 77.72°' },
      ],
    },
  });
  const period = resolvePeriod(ds, { year: '2026' });
  let selection = selectPeriod(ds, period);
  selection = filterSelectionByRadius(selection, { lat: 22.98, lon: 88.37 }, 25);
  selection.near = { label: 'Kolkata', center: { lat: 22.98, lon: 88.37 }, radiusKm: 25 };

  const draft = buildPlan(selection, { dataset: ds, width: 540, height: 960, fps: 24 });
  assert.deepEqual(draft.chapters.map((c) => c.kind), ['base', 'outro']);
  assert.equal(draft.chapters[0].steps.length, 1);
  assert.equal(draft.route.arcs.length, 0);
  assert.ok(draft.chapters[0].camera.bounds[0] > 87 && draft.chapters[0].camera.bounds[0] < 88.5);
  assert.deepEqual(draft.labels, []);
  assert.equal(draft.chapters[0].title, 'Kolkata');
  const names = Object.fromEntries(draft.labelRequests.map((r) => [r.key, 'Kolkata']));
  const named = buildPlan(selection, { dataset: ds, width: 540, height: 960, fps: 24, names });
  assert.equal(named.chapters[0].title, 'Kolkata');
  assert.ok(named.labels.every((l) => l.id !== 'home' && l.id !== 'work'));
  assert.equal(named.source.near.label, 'Kolkata');
});

const REAL_FILE = new URL('../Timeline.json', import.meta.url);
test('real file --near Bengaluru 30 km and Kolkata 60 km produce local-only chapters', { skip: !fs.existsSync(REAL_FILE) }, () => {
  const ds = loadDataset(REAL_FILE);

  const blrPeriod = resolvePeriod(ds, { year: '2026' });
  let blr = selectPeriod(ds, blrPeriod);
  blr = filterSelectionByRadius(blr, { lat: 12.9716, lon: 77.5946 }, 30);
  blr.near = { label: 'Bengaluru', center: { lat: 12.9716, lon: 77.5946 }, radiusKm: 30 };
  const blrPlan = buildPlan(blr, { dataset: ds });
  assert.deepEqual(blrPlan.chapters.map((c) => c.kind), ['base', 'outro']);
  assert.equal(blrPlan.route.arcs.length, 0);
  assert.ok(blrPlan.route.groundSteps > 10);
  assert.ok(blrPlan.chapters[0].camera.zoom > 10 && blrPlan.chapters[0].camera.zoom < 11.5);
  assert.ok(blrPlan.chapters[0].steps.every((s) => s.type === 'ground'));
  assert.deepEqual(blrPlan.labels.map((l) => l.id), ['home', 'work']); // no geocoded names supplied
  assert.equal(blrPlan.stats.distanceKm, 4488.25);

  const kolPeriod = resolvePeriod(ds, { year: '2026' });
  let kol = selectPeriod(ds, kolPeriod);
  kol = filterSelectionByRadius(kol, { lat: 22.572646, lon: 88.363895 }, 60);
  kol.near = { label: 'Kolkata', center: { lat: 22.572646, lon: 88.363895 }, radiusKm: 60 };
  const kolPlan = buildPlan(kol, { dataset: ds });
  assert.deepEqual(kolPlan.chapters.map((c) => c.kind), ['base', 'outro']);
  assert.equal(kolPlan.route.arcs.length, 0);
  assert.ok(Math.abs(kolPlan.stats.distanceKm - 469) < 2);
  assert.deepEqual(kolPlan.labels, []); // Home/Work are outside the Kolkata focus area
});
