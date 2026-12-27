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
        startTime: '2026-03-10T12:00:00+05:30',
        endTime: '2026-03-10T13:00:00+05:30',
        visit: {
          topCandidate: {
            placeId: 'home-other-stop',
            semanticType: 'UNKNOWN',
            placeLocation: { latLng: '12.94°, 77.65°' },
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

function withTestNames(plan, pick) {
  const names = {};
  for (const request of plan.labelRequests) names[request.key] = pick(request);
  return names;
}

test('buildPlan creates overview, base and stop chapters with deterministic timing', () => {
  const ds = makeDataset();
  const selection = selectPeriod(ds, resolvePeriod(ds, { year: '2026' }));
  const plan = buildPlan(selection, { dataset: ds, width: 1080, height: 1920, fps: 30 });

  assert.equal(plan.version, 2);
  assert.equal(plan.meta.width, 1080);
  assert.equal(plan.meta.height, 1920);
  assert.equal(plan.meta.subtitle, '2026 · My Journey');
  assert.equal(plan.meta.attribution, 'OpenFreeMap © OpenMapTiles · Data from OpenStreetMap');
  assert.equal(plan.meta.autoDuration, true);
  assert.ok(plan.meta.durationMs >= 8000 && plan.meta.durationMs < 25000);
  assert.equal(plan.meta.frameCount, Math.round((plan.meta.durationMs / 1000) * 30));

  assert.deepEqual(
    plan.chapters.map((c) => c.id),
    ['overview', 'base', 'stop-1', 'outro'],
  );
  assert.equal(plan.trips.length, 1);
  assert.equal(plan.chapters[0].steps.length, 0);
  assert.equal(plan.chapters[1].steps.length, 1);
  assert.equal(plan.chapters[2].steps.length, 2);
  assert.equal(plan.chapters[2].steps[0].type, 'arc');
  assert.equal(plan.chapters[2].steps[1].type, 'ground');
  assert.ok(plan.chapters[2].steps[0].coords.length > 10);
  assert.ok(plan.route.arcs.length === 1);
  assert.ok(plan.chapters[1].camera.zoom > plan.chapters[0].camera.zoom);
  assert.ok(plan.chapters[2].camera.zoom > 10);

  // Chapters tile the video with no gaps or overlaps.
  let cursor = 0;
  for (const chapter of plan.chapters) {
    assert.equal(chapter.startMs, cursor);
    assert.ok(chapter.endMs > chapter.startMs);
    assert.ok(chapter.drawStartMs >= chapter.startMs);
    assert.ok(chapter.drawEndMs <= chapter.endMs);
    assert.ok(chapter.drawEndMs >= chapter.drawStartMs);
    cursor = chapter.endMs;
  }
  assert.equal(cursor, plan.meta.durationMs);

  assert.equal(plan.stats.distanceKm, 350);
  assert.equal(plan.stats.recordedDistanceKm, 350);
});

test('labels, requests and chapter titles resolve through the names map', () => {
  const ds = makeDataset();
  const selection = selectPeriod(ds, resolvePeriod(ds, { year: '2026' }));
  const draft = buildPlan(selection, { dataset: ds });
  assert.ok(draft.labelRequests.length >= 2);
  for (const request of draft.labelRequests) {
    assert.ok(request.key && Array.isArray(request.coord) && request.zoom && request.kind);
  }

  // Without names, only fixed Home/Work labels survive.
  assert.deepEqual(draft.labels.map((l) => l.text).sort(), ['Home', 'Work']);
  assert.equal(draft.chapters.find((c) => c.id === 'base').title, 'Home');
  assert.match(draft.trips[0].title, /^Trip 1 · /);

  const names = withTestNames(draft, (r) => (r.kind === 'city' ? 'Test City' : 'Test Place'));
  const plan = buildPlan(selection, { dataset: ds, names });
  assert.equal(plan.chapters.find((c) => c.id === 'base').title, 'Home · Test City');
  assert.equal(plan.chapters.find((c) => c.id === 'stop-1').title, 'Trip 1 · Test City');
  assert.match(plan.trips[0].title, /^Trip 1 · .*Test City/);
  const baseLabels = plan.labels.filter((l) => l.chapterId === 'base');
  const texts = baseLabels.map((l) => l.text);
  assert.ok(texts.includes('Home'));
  assert.ok(texts.includes('Work'));
  assert.ok(baseLabels.some((l) => l.tone === 'yellow' && l.kind === 'stop'));
  const home = plan.labels.find((l) => l.id === 'home');
  assert.ok(home.revealProgress < 0.05);
  const stopLabels = plan.labels.filter((l) => l.chapterId === 'stop-1');
  assert.equal(stopLabels.length, 1);
  assert.ok(stopLabels[0].revealProgress <= 0.1);
});

test('duration, units, title, label and 9:16 options are respected', () => {
  const ds = makeDataset();
  const selection = selectPeriod(ds, resolvePeriod(ds, { month: '2026-03' }));

  const scaled = buildPlan(selection, {
    dataset: ds,
    width: 540,
    height: 960,
    fps: 24,
    durationSec: 10,
    units: 'mi',
    labels: false,
    title: 'Roads & Rails',
  });
  assert.equal(scaled.meta.durationMs, 10_000);
  assert.equal(scaled.meta.frameCount, 240);
  assert.equal(scaled.meta.autoDuration, false);
  assert.equal(scaled.chapters.at(-1).endMs, 10_000);
  assert.equal(scaled.meta.unitLabel, 'mi');
  assert.ok(Math.abs(scaled.stats.distanceValue - 350 * 0.621371192) < 0.01);
  assert.deepEqual(scaled.labels, []);
  assert.deepEqual(scaled.labelRequests, []);
  assert.equal(scaled.meta.subtitle, 'March 2026 · Roads & Rails');

  assert.throws(() => buildPlan(selection, { dataset: ds, width: 1920, height: 1080 }), /always 9:16/);
  assert.throws(() => buildPlan(selection, { dataset: ds, units: 'leagues' }), /Invalid --units/);
  assert.throws(() => buildPlan(selection, { dataset: ds, durationSec: 2 }), /Invalid duration/);
  assert.throws(() => buildPlan(selection, { dataset: ds, basemap: 'nope' }), /Unknown --basemap/);

  const carto = buildPlan(selection, {
    dataset: ds,
    basemap: 'carto',
    cartoKey: 'test-key',
  });
  assert.equal(
    carto.meta.basemapStyleUrl,
    'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json?key=test-key',
  );
  assert.equal(carto.meta.attribution, '© OpenStreetMap contributors © CARTO');
  const cartoNoKey = buildPlan(selection, { dataset: ds, basemap: 'carto', cartoKey: '' });
  assert.equal(
    cartoNoKey.meta.basemapStyleUrl,
    'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
  );
});

test('a selection confined to the home city skips the India overview', () => {
  const ds = makeDataset();
  const selection = selectPeriod(ds, resolvePeriod(ds, { week: '2026-W11' }));
  // Remove the far visit so only home movement remains by building a home-only selection.
  selection.visits = selection.visits.filter((v) => v.lat < 20);
  selection.pathPoints = selection.pathPoints.filter((p) => p.lat < 20);
  const plan = buildPlan(selection, { dataset: ds, width: 540, height: 960, fps: 24 });
  assert.equal(plan.chapters[0].kind, 'base');
  assert.equal(plan.chapters.some((c) => c.kind === 'overview'), false);
  assert.equal(plan.chapters.at(-1).kind, 'outro');
  assert.equal(plan.trips.length, 0);
});

const REAL_FILE = new URL('../Timeline.json', import.meta.url);
test('real 2026 file produces the expected Phase 2 journey plan', { skip: !fs.existsSync(REAL_FILE) }, () => {
  const ds = loadDataset(REAL_FILE);
  const selection = selectPeriod(ds, resolvePeriod(ds, {}));
  const plan = buildPlan(selection, { dataset: ds });
  const summary = planSummary(plan);

  assert.equal(summary.video.width, 1080);
  assert.equal(summary.video.height, 1920);
  assert.equal(summary.video.fps, 30);
  assert.equal(summary.video.autoDuration, true);
  assert.ok(Math.abs(summary.video.durationMs / 1000 - 53.33) < 0.2);
  assert.equal(summary.stats.distanceKm, 15454.96);
  assert.equal(summary.stats.days, 328);
  assert.equal(summary.stats.places, 136);

  assert.equal(plan.chapters.length, 15);
  assert.equal(plan.trips.length, 5);
  assert.deepEqual(
    plan.chapters.map((c) => c.kind),
    ['overview', 'base', 'stop', 'stop', 'stop', 'stop', 'stop', 'stop', 'stop', 'stop', 'stop', 'stop', 'stop', 'stop', 'outro'],
  );
  assert.equal(plan.route.arcs.length, 16);
  assert.ok(plan.chapters.find((c) => c.id === 'base').camera.zoom > 10.5);
  assert.ok(plan.chapters.find((c) => c.id === 'stop-3').camera.zoom >= 14);
  assert.ok(plan.labelRequests.length >= 15);
  assert.deepEqual(plan.labels.map((l) => l.id), ['home', 'work']); // no names supplied yet
  assert.deepEqual(summary.labels.map((l) => l.id), ['home', 'work']);

  // Trip breakdown: 4 chapters in trip 1, 2 in trip 3, 4 in trip 4.
  assert.deepEqual(
    plan.trips.map((t) => t.chapterIds.length),
    [4, 1, 2, 4, 1],
  );
  const stop3 = plan.chapters.find((c) => c.id === 'stop-3');
  assert.equal(stop3.tripId, 'trip-1');
  assert.equal(stop3.dateStart, '2026-03-14');
});
