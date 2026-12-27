import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  extractPlaceName,
  parseNearCoordinate,
  resolveGeocodeRequests,
  resolveNearPlace,
  loadGeocodeCache,
} from '../src/planner/geocode.js';
import { geocodeKey, requestZoom } from '../src/planner/placeKey.js';
import { clusterVisits, progressNearCoord } from '../src/planner/labels.js';

test('locality names prefer a recognisable suburb and ignore administrative wards', () => {
  assert.equal(
    extractPlaceName({ name: '5th Cross Road', address: { road: '5th Cross Road', suburb: 'HSR Layout', city: 'Bengaluru' } }, 'locality'),
    'HSR Layout',
  );
  assert.equal(
    extractPlaceName(
      { address: { suburb: 'Shivanasamudra Ward', neighbourhood: 'Ambalipura', city: 'Bengaluru' } },
      'locality',
    ),
    'Ambalipura',
  );
  assert.equal(
    extractPlaceName({ address: { road: 'X', city_district: 'Bengaluru East City Corporation', village: 'Bellandur' } }, 'locality'),
    'Bellandur',
  );
});

test('city names use Greater Kolkata municipality, cities, towns and counties in order', () => {
  assert.equal(
    extractPlaceName({ address: { city: 'Hugli-Chuchura', municipality: 'Greater Kolkata', state: 'West Bengal' } }, 'city'),
    'Kolkata',
  );
  assert.equal(extractPlaceName({ address: { city: 'Varanasi', state: 'Uttar Pradesh' } }, 'city'), 'Varanasi');
  assert.equal(
    extractPlaceName({ address: { city: 'Ayodhya', county: 'Faizabad', state_district: 'Ayodhya' } }, 'city'),
    'Ayodhya',
  );
  assert.equal(
    extractPlaceName({ address: { town: 'Sadar Bazar Ayodhya Cantt', county: 'Faizabad', state_district: 'Ayodhya' } }, 'city'),
    'Faizabad',
  );
  assert.equal(extractPlaceName({ address: { county: 'Ballarpur Taluka' } }, 'city'), 'Ballarpur');
  assert.equal(extractPlaceName(null, 'city'), null);
});

test('geocodeKey is stable for tiny coordinate noise', () => {
  assert.equal(geocodeKey([77.7027534, 12.9717448], requestZoom('city')), '12.9717,77.7028@z10');
  assert.equal(geocodeKey([77.7027534, 12.9717448], requestZoom('locality')), '12.9717,77.7028@z16');
  assert.equal(geocodeKey([77.7027534 + 1e-6, 12.9717448], 10), '12.9717,77.7028@z10');
});

test('resolveGeocodeRequests caches successes and reports failures without caching them', async () => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'recap-geo-'));
  const requests = [
    { key: 'a', coord: [77.7028, 12.9717], zoom: 10, kind: 'city' },
    { key: 'b', coord: [77.65, 12.924], zoom: 16, kind: 'locality' },
  ];
  const urls = [];
  const fakeFetch = async (url) => {
    urls.push(url);
    const parsed = new URL(url);
    const lat = Number(parsed.searchParams.get('lat'));
    const body =
      lat > 12.95
        ? { address: { city: 'Bengaluru', state: 'Karnataka' } }
        : { address: { suburb: 'HSR Layout', city: 'Bengaluru' } };
    return { ok: true, status: 200, json: async () => body };
  };

  const first = await resolveGeocodeRequests(requests, {
    cacheDir,
    fetchImpl: fakeFetch,
    delayMs: 0,
    now: () => 1_000_000,
  });
  assert.deepEqual(first.names, { a: 'Bengaluru', b: 'HSR Layout' });
  assert.equal(first.requested, 2);
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => u.includes('nominatim.openstreetmap.org/reverse')));
  assert.ok(urls[0].includes('zoom=10'));

  const second = await resolveGeocodeRequests(requests, {
    cacheDir,
    fetchImpl: async () => {
      throw new Error('should not hit the network when cached');
    },
    delayMs: 0,
    now: () => 1_000_000 + 1000,
  });
  assert.deepEqual(second.names, { a: 'Bengaluru', b: 'HSR Layout' });
  assert.equal(second.requested, 0);
  assert.equal(second.fromCache, 2);

  const failingDir = await fs.mkdtemp(path.join(os.tmpdir(), 'recap-geo-fail-'));
  const failing = await resolveGeocodeRequests([requests[0]], {
    cacheDir: failingDir,
    fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }),
    delayMs: 0,
  });
  assert.deepEqual(failing.names, {});
  assert.deepEqual(Object.keys((await loadGeocodeCache(failingDir)).entries), []);
});

test('a network failure stops the geocode batch instead of retrying every coordinate', async () => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'recap-geo-net-'));
  const requests = [
    { key: 'a', coord: [77.7028, 12.9717], zoom: 10, kind: 'city' },
    { key: 'b', coord: [77.65, 12.924], zoom: 16, kind: 'locality' },
    { key: 'c', coord: [83.01, 25.31], zoom: 10, kind: 'city' },
  ];
  let calls = 0;
  const result = await resolveGeocodeRequests(requests, {
    cacheDir,
    fetchImpl: async () => {
      calls += 1;
      throw new TypeError('fetch failed');
    },
    delayMs: 0,
  });
  assert.equal(calls, 1);
  assert.equal(result.aborted, true);
  assert.deepEqual(result.names, {});
});

test('parseNearCoordinate accepts lat,lon pairs and rejects malformed values', () => {
  assert.deepEqual(parseNearCoordinate('12.9716,77.5946'), { lat: 12.9716, lon: 77.5946 });
  assert.deepEqual(parseNearCoordinate(' 22.57 , 88.36 '), { lat: 22.57, lon: 88.36 });
  assert.equal(parseNearCoordinate('Bengaluru'), null);
  assert.equal(parseNearCoordinate('91,77'), null);
  assert.equal(parseNearCoordinate('12.97, 181'), null);
  assert.equal(parseNearCoordinate('12.97'), null);
});

test('resolveNearPlace handles coordinates, Home/Work and cached search results', async () => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'recap-near-'));
  const dataset = {
    frequentPlaces: [{ label: 'HOME', lat: 12.97, lon: 77.70 }],
  };
  const coords = await resolveNearPlace('12.97,77.59', dataset, { cacheDir });
  assert.equal(coords.source, 'coords');
  assert.deepEqual(coords.center, { lat: 12.97, lon: 77.59 });

  const home = await resolveNearPlace('home', dataset, { cacheDir });
  assert.equal(home.source, 'frequent');
  assert.equal(home.label, 'Home');
  assert.deepEqual(home.center, { lat: 12.97, lon: 77.70 });

  const searches = [];
  const fakeFetch = async (url) => {
    searches.push(url);
    return {
      ok: true,
      status: 200,
      json: async () => [{ lat: '22.572646', lon: '88.363895', name: 'Kolkata', display_name: 'Kolkata, West Bengal, India' }],
    };
  };
  const found = await resolveNearPlace('Kolkata', dataset, {
    cacheDir,
    fetchImpl: fakeFetch,
    delayMs: 0,
    now: () => 5_000_000,
  });
  assert.equal(found.source, 'search');
  assert.equal(found.label, 'Kolkata');
  assert.deepEqual(found.center, { lat: 22.572646, lon: 88.363895 });
  assert.equal(searches.length, 1);
  assert.ok(searches[0].includes('/search?format=jsonv2&q=Kolkata'));

  const cached = await resolveNearPlace('kolkata', dataset, {
    cacheDir,
    fetchImpl: async () => {
      throw new Error('network should not be called for a cached search');
    },
    now: () => 5_000_000 + 1000,
  });
  assert.equal(cached.source, 'search-cache');
  assert.equal(cached.label, 'Kolkata');

  await assert.rejects(
    () =>
      resolveNearPlace('Nowhereville', dataset, {
        cacheDir,
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => [] }),
      }),
    /No place found for --near/,
  );
  await assert.rejects(
    () =>
      resolveNearPlace('Offlineplace', dataset, {
        cacheDir,
        fetchImpl: async () => {
          throw new TypeError('fetch failed');
        },
      }),
    /pass coordinates instead/,
  );
});

test('clusterVisits groups nearby visits by dwell time', () => {
  const visits = [
    { lat: 12.97, lon: 77.70, startMs: 0, endMs: 1000, startDateKey: '2026-01-01', endDateKey: '2026-01-01' },
    { lat: 12.9705, lon: 77.7002, startMs: 2000, endMs: 5000, startDateKey: '2026-01-01', endDateKey: '2026-01-01' },
    { lat: 12.98, lon: 77.72, startMs: 6000, endMs: 6500, startDateKey: '2026-01-01', endDateKey: '2026-01-01' },
  ];
  const clusters = clusterVisits(visits, 1.5, { startMs: 0, endMs: 10_000 });
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].visitCount, 2);
  assert.equal(clusters[0].dwellMs, 4000);
  assert.equal(clusters[1].visitCount, 1);
});

test('progressNearCoord finds the first pass near a point and accounts for arc weights', () => {
  const steps = [
    { type: 'arc', weight: 0.55, coords: [[0, 0], [1, 1]] },
    {
      type: 'ground',
      weight: 2,
      coords: [
        [77.70, 12.97],
        [77.71, 12.98],
        [77.72, 12.99],
      ],
    },
  ];
  const total = 2.55;
  const early = progressNearCoord(steps, [77.70, 12.97], 0.5);
  assert.ok(early > 0.55 / total - 1e-9 && early < 0.7 / total);
  assert.ok(Math.abs(early - 0.55 / total) < 0.01);
  const late = progressNearCoord(steps, [77.72, 12.99], 0.5);
  assert.ok(late > 0.95);
  assert.equal(progressNearCoord(steps, [80, 20], 0.5), null);
});
