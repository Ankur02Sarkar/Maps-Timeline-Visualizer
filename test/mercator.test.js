import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fitBoundsToCamera,
  interpolateCamera,
  lonLatToMercator,
  mercatorToLonLat,
} from '../src/planner/mercator.js';
import { haversineKm } from '../src/timeline/geo.js';

test('Mercator round trip is accurate', () => {
  const p = lonLatToMercator([77.5946, 12.9716]);
  const [lon, lat] = mercatorToLonLat(p.x, p.y);
  assert.ok(Math.abs(lon - 77.5946) < 1e-9);
  assert.ok(Math.abs(lat - 12.9716) < 1e-9);
  assert.ok(haversineKm({ lat: 12.9716, lon: 77.5946 }, { lat, lon }) < 1e-5);
});

test('fitBoundsToCamera centres the bounds when padding is symmetric', () => {
  const cam = fitBoundsToCamera([77, 12, 78, 13], {
    width: 1080,
    height: 1920,
    padding: { top: 100, right: 100, bottom: 100, left: 100 },
  });
  assert.ok(Math.abs(cam.center[0] - 77.5) < 0.002);
  assert.ok(Math.abs(cam.center[1] - 12.5) < 0.01);
  // usable width 880 -> zoom = log2((880 / (1/360)) / 512)
  const expectedZoom = Math.log2(880 * 360 / 512);
  assert.ok(Math.abs(cam.zoom - expectedZoom) < 0.002);
});

test('asymmetric padding shifts the camera so bounds sit above the bottom card', () => {
  const bounds = [77, 12, 78, 13];
  const padding = { top: 220, right: 90, bottom: 540, left: 90 };
  const cam = fitBoundsToCamera(bounds, { width: 1080, height: 1920, padding, maxZoom: 22 });
  // Centre of padded area is above viewport centre, so camera centre sits below bounds midpoint..
  const padCy = (padding.top + (1920 - padding.bottom)) / 2;
  assert.ok(padCy < 960);
  assert.ok(cam.center[1] < 12.5);

  // Reproject the bounds' Mercator midpoint through the camera and check it
  // lands on the centre of the padded area (not the raw viewport centre).
  const scale = 512 * 2 ** cam.zoom;
  const nw = lonLatToMercator([bounds[0], bounds[3]]);
  const se = lonLatToMercator([bounds[2], bounds[1]]);
  const m = { x: (nw.x + se.x) / 2, y: (nw.y + se.y) / 2 };
  const c = lonLatToMercator(cam.center);
  const sx = (m.x - c.x) * scale + 1080 / 2;
  const sy = (m.y - c.y) * scale + 1920 / 2;
  assert.ok(Math.abs(sy - padCy) < 0.05);
  assert.ok(Math.abs(sx - 540) < 0.05);
});

test('maxZoom caps the fit zoom', () => {
  const cam = fitBoundsToCamera([77.70, 12.97, 77.70, 12.97], {
    width: 1080,
    height: 1920,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    maxZoom: 14.5,
  });
  assert.equal(cam.zoom, 14.5);
  assert.equal(cam.clipped, true);
});

test('interpolateCamera is continuous and hits both ends', () => {
  const a = { center: [77.6, 12.97], zoom: 10 };
  const b = { center: [88.36, 22.57], zoom: 6 };
  const start = interpolateCamera(a, b, 0);
  const end = interpolateCamera(a, b, 1);
  assert.ok(Math.abs(start.zoom - 10) < 1e-9);
  assert.ok(Math.abs(end.zoom - 6) < 1e-9);
  const mid = interpolateCamera(a, b, 0.5);
  assert.equal(mid.zoom, 8);
  assert.ok(mid.center[0] > 77.6 && mid.center[0] < 88.36);
});
