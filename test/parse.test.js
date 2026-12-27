import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadDataset, normalizeDataset, parseCoordinate, TimelineFormatError } from '../src/timeline/parse.js';

test('parseCoordinate accepts every phone-export coordinate encoding', () => {
  assert.deepEqual(parseCoordinate('12.9719309°, 77.7028265°'), { lat: 12.9719309, lon: 77.7028265 });
  assert.deepEqual(parseCoordinate('geo:12.9719,77.7028'), { lat: 12.9719, lon: 77.7028 });
  assert.deepEqual(parseCoordinate({ latLng: '25.3176°, 82.9739°' }), { lat: 25.3176, lon: 82.9739 });
  assert.deepEqual(parseCoordinate({ latLng: 'geo:25.3,82.9' }), { lat: 25.3, lon: 82.9 });
  assert.equal(parseCoordinate('not a coordinate'), null);
  assert.equal(parseCoordinate('91.0°, 77.0°'), null);
  assert.equal(parseCoordinate(null), null);
});

test('normalizeDataset extracts paths, visits, activities and frequent places', () => {
  const json = {
    semanticSegments: [
      {
        startTime: '2026-03-10T08:00:00.000+05:30',
        endTime: '2026-03-10T10:00:00.000+05:30',
        timelinePath: [
          { point: '12.97°, 77.70°', time: '2026-03-10T08:10:00.000+05:30' },
          { point: '12.98°, 77.71°', time: '2026-03-10T08:40:00.000+05:30' },
        ],
      },
      {
        startTime: '2026-03-10T10:00:00.000+05:30',
        endTime: '2026-03-10T11:00:00.000+05:30',
        visit: {
          hierarchyLevel: 0,
          probability: 0.9,
          topCandidate: {
            placeId: 'place-1',
            semanticType: 'UNKNOWN',
            probability: 0.7,
            placeLocation: { latLng: '12.98°, 77.71°' },
          },
        },
      },
      {
        startTime: '2026-03-10T11:00:00.000+05:30',
        endTime: '2026-03-10T12:00:00.000+05:30',
        activity: {
          start: { latLng: '12.98°, 77.71°' },
          end: { latLng: '12.99°, 77.72°' },
          distanceMeters: 2500,
          topCandidate: { type: 'WALKING', probability: 0.8 },
        },
      },
    ],
    rawSignals: [{}, {}],
    userLocationProfile: {
      frequentPlaces: [
        { placeId: 'x', placeLocation: '12.98°, 77.71°', label: 'HOME' },
        { placeId: 'y', placeLocation: '12.97°, 77.70°' },
      ],
    },
  };
  const ds = normalizeDataset(json);
  assert.equal(ds.segmentCount, 3);
  assert.equal(ds.pathPoints.length, 2);
  assert.equal(ds.visits.length, 1);
  assert.equal(ds.visits[0].placeId, 'place-1');
  assert.equal(ds.activities.length, 1);
  assert.equal(ds.activities[0].distanceKm, 2.5);
  assert.equal(ds.activities[0].type, 'WALKING');
  assert.equal(ds.frequentPlaces.length, 2);
  assert.equal(ds.frequentPlaces[0].label, 'HOME');
  assert.equal(ds.range.startDateKey, '2026-03-10');
});

test('unsupported roots give actionable errors', () => {
  assert.throws(() => normalizeDataset({}), TimelineFormatError);
  assert.throws(() => normalizeDataset({ timelineObjects: [] }), /older Google Takeout/);
  assert.throws(() => loadDataset('/definitely/not/here.json'), /Cannot read Timeline file/);
});

const REAL_FILE = new URL('../Timeline.json', import.meta.url);
const hasRealFile = fs.existsSync(REAL_FILE);

test('real Timeline.json matches the researched structure', { skip: !hasRealFile }, () => {
  const ds = loadDataset(REAL_FILE);
  assert.equal(ds.segmentCount, 3361);
  assert.equal(ds.pathPoints.length, 10078);
  assert.equal(ds.visits.length, 894);
  assert.equal(ds.activities.length, 1251);
  assert.equal(ds.memories.length, 5);
  assert.deepEqual(ds.range, { startDateKey: '2026-01-22', endDateKey: '2026-12-27' });
  const uniquePlaces = new Set(ds.visits.map((v) => v.placeId));
  assert.equal(uniquePlaces.size, 193);
});
