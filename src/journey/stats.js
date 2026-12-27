import { haversineKm } from '../timeline/geo.js';

function listDatesBetween(startDate, endDate, cap = 400) {
  const out = [];
  let cur = startDate;
  let guard = 0;
  while (cur <= endDate && guard < cap) {
    out.push(cur);
    const [y, m, d] = cur.split('-').map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    cur = `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
    guard += 1;
  }
  return out;
}

/**
 * Count distinct visited places by clustering visit locations within 150 m.
 */
export function countPlaceClusters(visits, thresholdKm = 0.15) {
  const clusters = [];
  for (const v of visits) {
    let found = false;
    for (const c of clusters) {
      if (haversineKm(v, c) <= thresholdKm) {
        found = true;
        break;
      }
    }
    if (!found) clusters.push({ lat: v.lat, lon: v.lon });
  }
  return clusters.length;
}

export function computeStats(selection, trace) {
  const { startDate, endDate } = selection.bounds;
  const activityDistanceKm = selection.activities.reduce((sum, a) => sum + (a.distanceKm || 0), 0);
  const pathDistanceKm = trace.totalLengthKm;
  const distanceKm = activityDistanceKm > 0 ? activityDistanceKm : pathDistanceKm;

  const days = new Set();
  for (const p of selection.pathPoints) {
    if (p.dateKey >= startDate && p.dateKey <= endDate) days.add(p.dateKey);
  }
  for (const v of selection.visits) {
    for (const d of listDatesBetween(
      v.startDateKey < startDate ? startDate : v.startDateKey,
      v.endDateKey > endDate ? endDate : v.endDateKey,
    )) {
      days.add(d);
    }
  }
  for (const a of selection.activities) {
    for (const d of listDatesBetween(
      a.startDateKey < startDate ? startDate : a.startDateKey,
      a.endDateKey > endDate ? endDate : a.endDateKey,
    )) {
      days.add(d);
    }
  }

  return {
    distanceKm,
    activityDistanceKm,
    pathDistanceKm,
    days: days.size,
    places: countPlaceClusters(selection.visits),
    visits: selection.visits.length,
    activities: selection.activities.length,
  };
}
