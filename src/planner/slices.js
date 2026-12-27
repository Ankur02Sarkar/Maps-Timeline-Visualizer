import { haversineKm } from '../timeline/geo.js';
import { lonLatToMercator, mercatorToLonLat } from './mercator.js';

export const BASE_RADIUS_KM = 75;
export const MIN_ARC_KM = 40;

export function cumulativeLengths(coords) {
  const cumulative = new Array(coords.length);
  cumulative[0] = 0;
  for (let i = 1; i < coords.length; i += 1) {
    cumulative[i] =
      cumulative[i - 1] +
      haversineKm(
        { lat: coords[i - 1][1], lon: coords[i - 1][0] },
        { lat: coords[i][1], lon: coords[i][0] },
      );
  }
  return cumulative;
}

/**
 * Slice a trail between inclusive point indices. Boundary points are shared
 * between adjacent slices so each piece has a real line to draw.
 */
export function sliceTrail(trail, start, end) {
  const from = Math.max(0, start);
  const to = Math.min(trail.coords.length - 1, end);
  const coords = trail.coords.slice(from, to + 1);
  const times = trail.times ? trail.times.slice(from, to + 1) : null;
  const dates = trail.dates ? trail.dates.slice(from, to + 1) : null;
  const cumulative = cumulativeLengths(coords);
  const lengthKm = cumulative[cumulative.length - 1] ?? 0;
  return {
    trailId: trail.id,
    fromIndex: from,
    toIndex: to,
    coords,
    times,
    dates,
    cumulative,
    lengthKm: Number(lengthKm.toFixed(4)),
    pointCount: coords.length,
    startCoord: coords[0],
    endCoord: coords[coords.length - 1],
    startMs: times ? times[0] : trail.startMs,
    endMs: times ? times[times.length - 1] : trail.endMs,
    startDateKey: dates ? dates[0] : trail.startDateKey,
    endDateKey: dates ? dates[dates.length - 1] : trail.endDateKey,
  };
}

/**
 * Split a continuous trail into pieces inside and outside the home radius.
 * A drive that leaves Bengaluru and ends in Tirupati becomes a home prefix
 * and an away piece, sharing the boundary point so the route stays connected.
 */
export function splitTrailByBase(trail, base, radiusKm = BASE_RADIUS_KM) {
  const n = trail.coords.length;
  if (n < 2) return [];
  const distance = (coord) => haversineKm(base, { lat: coord[1], lon: coord[0] });
  let firstAway = -1;
  let lastAway = -1;
  for (let i = 0; i < n; i += 1) {
    if (distance(trail.coords[i]) > radiusKm) {
      if (firstAway === -1) firstAway = i;
      lastAway = i;
    }
  }
  if (firstAway === -1) {
    return [{ zone: 'home', slice: sliceTrail(trail, 0, n - 1) }];
  }
  if (firstAway === 0 && lastAway === n - 1) {
    return [{ zone: 'away', slice: sliceTrail(trail, 0, n - 1) }];
  }

  const pieces = [];
  if (firstAway > 1) {
    // Home run ends at the last point still inside the radius.
    const homeEnd = firstAway - 1;
    if (homeEnd >= 1) pieces.push({ zone: 'home', slice: sliceTrail(trail, 0, homeEnd) });
  }
  const awayStart = Math.max(0, firstAway - 1);
  const awayEnd = Math.min(n - 1, lastAway + 1);
  pieces.push({ zone: 'away', slice: sliceTrail(trail, awayStart, awayEnd) });
  if (awayEnd < n - 1) {
    pieces.push({ zone: 'home', slice: sliceTrail(trail, awayEnd, n - 1) });
  }
  return pieces;
}

export function buildCurvedArc(from, to, curvature = 0.16, samples = 36) {
  const a = lonLatToMercator(from);
  const b = lonLatToMercator(to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const chord = Math.hypot(dx, dy);
  const coords = [];
  if (chord < 1e-12) {
    return [from, to];
  }
  const normalX = -dy / chord;
  const normalY = dx / chord;
  const offset = chord * curvature;
  const ctrlX = (a.x + b.x) / 2 + normalX * offset;
  const ctrlY = (a.y + b.y) / 2 + normalY * offset;
  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const mt = 1 - t;
    const x = mt * mt * a.x + 2 * mt * t * ctrlX + t * t * b.x;
    const y = mt * mt * a.y + 2 * mt * t * ctrlY + t * t * b.y;
    const [lon, lat] = mercatorToLonLat(x, y);
    coords.push([Number(lon.toFixed(6)), Number(lat.toFixed(6))]);
  }
  return coords;
}

/** Build a curved arc step if the two endpoints are far enough apart. */
export function buildArcStep({ id, from, to, fromDate, toDate, curvature, existingKm, reason }) {
  const km =
    existingKm ??
    haversineKm({ lat: from[1], lon: from[0] }, { lat: to[1], lon: to[0] });
  if (km < MIN_ARC_KM) return null;
  const coords = buildCurvedArc(from, to, curvature);
  const cumulative = cumulativeLengths(coords);
  const lengthKm = cumulative[cumulative.length - 1] ?? km;
  return {
    id,
    type: 'arc',
    from: [Number(from[0].toFixed(6)), Number(from[1].toFixed(6))],
    to: [Number(to[0].toFixed(6)), Number(to[1].toFixed(6))],
    coords,
    lengthKm: Number(lengthKm.toFixed(3)),
    km: Number(km.toFixed(2)),
    fromDate,
    toDate,
    reason: reason ?? 'transit',
  };
}

/**
 * Density-based-enough base anchor: prefer the file's HOME, otherwise the
 * densest 25 km cell of visits and path points in the selection.
 */
export function deriveBaseAnchor(dataset, selection) {
  const home = (dataset.frequentPlaces ?? []).find((p) => p.label === 'HOME');
  if (home) return { lat: home.lat, lon: home.lon, source: 'home' };
  const cells = new Map();
  const add = (lat, lon, weight) => {
    const key = `${Math.round(lat / 0.25)}:${Math.round(lon / 0.25)}`;
    const entry = cells.get(key) ?? { lat: 0, lon: 0, weight: 0 };
    entry.lat += lat * weight;
    entry.lon += lon * weight;
    entry.weight += weight;
    cells.set(key, entry);
  };
  for (const p of selection.pathPoints) add(p.lat, p.lon, 1);
  for (const v of selection.visits) add(v.lat, v.lon, 5);
  let best = null;
  for (const entry of cells.values()) {
    if (!best || entry.weight > best.weight) best = entry;
  }
  if (!best) return { lat: 0, lon: 0, source: 'derived' };
  return { lat: best.lat / best.weight, lon: best.lon / best.weight, source: 'derived' };
}
