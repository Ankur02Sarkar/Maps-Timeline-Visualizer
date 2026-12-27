import { haversineKm, kmToMiles } from '../timeline/geo.js';
import { buildTrace } from '../journey/trace.js';
import { computeStats } from '../journey/stats.js';

export const BASEMAPS = {
  openfreemap: {
    name: 'OpenFreeMap Positron',
    styleUrl: 'https://tiles.openfreemap.org/styles/positron',
    attribution: 'OpenFreeMap © OpenMapTiles · Data from OpenStreetMap',
  },
};

const VALID_UNITS = new Set(['km', 'mi']);

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function boundsFromSelection(selection, trace) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  const extend = (lat, lon) => {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  };
  for (const p of selection.pathPoints) extend(p.lat, p.lon);
  for (const v of selection.visits) extend(v.lat, v.lon);
  for (const a of selection.activities) {
    extend(a.from.lat, a.from.lon);
    extend(a.to.lat, a.to.lon);
  }
  if (!Number.isFinite(west) && trace.bounds) {
    [west, south, east, north] = trace.bounds;
  }
  if (!Number.isFinite(west)) return [77, 12, 78, 13];
  // Give a degenerate bounds a little room to breathe.
  if (east - west < 0.004) {
    west -= 0.002;
    east += 0.002;
  }
  if (north - south < 0.004) {
    south -= 0.002;
    north += 0.002;
  }
  return [west, south, east, north];
}

function nearestProgressTo(trails, anchor, totalLengthKm) {
  if (!trails.length || totalLengthKm <= 0) return null;
  let best = Infinity;
  let bestProgress = null;
  let firstNearProgress = null;
  const NEAR_KM = 0.25;
  const cosLat = Math.cos((anchor.lat * Math.PI) / 180);
  for (const trail of trails) {
    const span = Math.max(1e-9, trail.endProgress - trail.startProgress);
    let before = 0;
    for (let i = 1; i < trail.coords.length; i += 1) {
      const a = trail.coords[i - 1];
      const b = trail.coords[i];
      const segLen = haversineKm(
        { lat: a[1], lon: a[0] },
        { lat: b[1], lon: b[0] },
      );
      const ax = a[0] * cosLat;
      const ay = a[1];
      const bx = b[0] * cosLat;
      const by = b[1];
      const px = anchor.lon * cosLat;
      const py = anchor.lat;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0;
      const closest = { lat: ay + dy * t, lon: (ax + dx * t) / cosLat };
      const dist = haversineKm(closest, anchor);
      const inside = trail.lengthKm > 0 ? (before + segLen * t) / trail.lengthKm : 0;
      const progress = trail.startProgress + clamp(inside, 0, 1) * span;
      if (dist <= NEAR_KM && firstNearProgress == null) firstNearProgress = progress;
      if (dist < best) {
        best = dist;
        bestProgress = progress;
      }
      before += segLen;
    }
  }
  if (firstNearProgress != null) return clamp(firstNearProgress, 0, 0.98);
  if (!Number.isFinite(best) || best > 0.6) return null;
  return clamp(bestProgress, 0, 0.98);
}

function buildLabels(dataset, selection, trails, totalLengthKm, enabled) {
  if (!enabled) return [];
  const labels = [];
  const anchors = dataset.frequentPlaces.filter(
    (f) => f.label === 'HOME' || f.label === 'WORK',
  );
  const seen = new Set();
  for (const anchor of anchors) {
    if (seen.has(anchor.label)) continue;
    let visited = 0;
    for (const v of selection.visits) {
      if (haversineKm(v, anchor) <= 0.2) visited += 1;
    }
    if (!visited) {
      for (const p of selection.pathPoints) {
        if (haversineKm(p, anchor) <= 0.3) {
          visited += 1;
          break;
        }
      }
    }
    if (!visited) continue;
    seen.add(anchor.label);
    const progress = nearestProgressTo(trails, anchor, totalLengthKm) ?? 0.02;
    labels.push({
      id: anchor.label.toLowerCase(),
      text: anchor.label === 'HOME' ? 'Home' : 'Work',
      coord: [Number(anchor.lon.toFixed(6)), Number(anchor.lat.toFixed(6))],
      tone: anchor.label === 'HOME' ? 'accent' : 'dark',
      revealProgress: Number(progress.toFixed(4)),
      priority: anchor.label === 'HOME' ? 2 : 1,
    });
  }
  return labels.sort((a, b) => b.priority - a.priority);
}

function cleanTrailForPlan(trail) {
  return {
    id: trail.id,
    kind: trail.kind,
    coords: trail.coords,
    times: trail.times,
    dates: trail.dates,
    lengthKm: trail.lengthKm,
    startProgress: Number(trail.startProgress.toFixed(6)),
    endProgress: Number(trail.endProgress.toFixed(6)),
    startMs: trail.startMs,
    endMs: trail.endMs,
    startDateKey: trail.startDateKey,
    endDateKey: trail.endDateKey,
  };
}

export function buildPlan(selection, options = {}) {
  const width = Math.round(options.width ?? 1080);
  const height = Math.round(options.height ?? 1920);
  const fps = Math.round(options.fps ?? 30);
  const units = options.units ?? 'km';
  if (!VALID_UNITS.has(units)) throw new Error(`Invalid --units "${units}". Use km or mi.`);
  const title = (options.title ?? 'My Journey').trim() || 'My Journey';
  const basemapKey = options.basemap ?? 'openfreemap';
  const basemap = BASEMAPS[basemapKey];
  if (!basemap) {
    throw new Error(`Unknown --basemap "${basemapKey}". Use one of: ${Object.keys(BASEMAPS).join(', ')}.`);
  }

  const period = selection.period;
  const dataset = options.dataset;
  if (!dataset) throw new Error('buildPlan requires options.dataset for frequent-place labels.');

  const trace = buildTrace(selection);
  const stats = computeStats(selection, trace);

  const durationSec = options.durationSec != null ? Number(options.durationSec) : 12;
  if (!Number.isFinite(durationSec) || durationSec < 3 || durationSec > 180) {
    throw new Error(`Invalid duration. Use between 3 and 180 seconds (got ${options.durationSec}).`);
  }
  const frameCount = Math.round(durationSec * fps);
  const durationMs = Math.round((frameCount / fps) * 1000);
  const introMs = Math.min(1400, durationMs * 0.16);
  const outroMs = Math.min(2200, durationMs * 0.2);
  const drawStartMs = Math.round(introMs * 0.75);
  const drawEndMs = Math.max(drawStartMs + 1000, Math.round(durationMs - outroMs));

  const padding = {
    top: Math.round(height * 0.115),
    right: Math.round(width * 0.085),
    bottom: Math.round(height * 0.285),
    left: Math.round(width * 0.085),
  };
  const bounds = boundsFromSelection(selection, trace);
  const labels = buildLabels(dataset, selection, trace.trails, trace.totalLengthKm, options.labels !== false);

  const distanceValue = units === 'mi' ? kmToMiles(stats.distanceKm) : stats.distanceKm;
  const statsBits = [];
  if (stats.days > 0) statsBits.push(plural(stats.days, 'day'));
  if (stats.places > 0) statsBits.push(plural(stats.places, 'place'));

  return {
    version: 1,
    meta: {
      title,
      periodLabel: period.label,
      subtitle: `${period.label} · ${title}`,
      units,
      unitLabel: units === 'mi' ? 'mi' : 'km',
      width,
      height,
      fps,
      frameCount,
      durationMs,
      basemap: basemapKey,
      basemapStyleUrl: basemap.styleUrl,
      attribution: basemap.attribution,
    },
    stats: {
      distanceKm: Number(stats.distanceKm.toFixed(2)),
      distanceValue: Number(distanceValue.toFixed(2)),
      days: stats.days,
      places: stats.places,
      statsLine: statsBits.join(' · '),
      recordedDistanceKm: Number(stats.activityDistanceKm.toFixed(2)),
      pathDistanceKm: Number(stats.pathDistanceKm.toFixed(2)),
    },
    timing: {
      introMs: Math.round(introMs),
      outroMs: Math.round(outroMs),
      drawStartMs,
      drawEndMs,
    },
    camera: {
      bounds,
      padding,
      maxZoom: options.maxZoom ?? 13.5,
    },
    route: {
      trails: trace.trails.map(cleanTrailForPlan),
      teleports: trace.teleports.map((t) => ({
        id: t.id,
        from: [Number(t.from.lon.toFixed(6)), Number(t.from.lat.toFixed(6))],
        to: [Number(t.to.lon.toFixed(6)), Number(t.to.lat.toFixed(6))],
        fromDate: t.from.dateKey,
        toDate: t.to.dateKey,
        km: t.km,
        reason: t.reason,
      })),
      totalLengthKm: trace.totalLengthKm,
      drawStartMs,
      drawEndMs,
    },
    labels,
    chapters: [],
    source: {
      periodKind: period.kind,
      startDate: selection.bounds.startDate,
      endDate: selection.bounds.endDate,
    },
  };
}
