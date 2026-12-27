import { haversineKm } from './geo.js';

/**
 * Keep only records inside a circle around a centre point. Activities count
 * when both endpoints are inside so distance is not double-counted for trips
 * that cross the boundary; local path points inside still carry the detail.
 */
export function filterSelectionByRadius(selection, center, radiusKm) {
  const inside = (lat, lon) => haversineKm(center, { lat, lon }) <= radiusKm;
  const pathPoints = selection.pathPoints.filter((p) => inside(p.lat, p.lon));
  const visits = selection.visits.filter((v) => inside(v.lat, v.lon));
  const activities = selection.activities.filter(
    (a) => inside(a.from.lat, a.from.lon) && inside(a.to.lat, a.to.lon),
  );
  return {
    ...selection,
    pathPoints,
    visits,
    activities,
    near: {
      label: selection.near?.label ?? null,
      center: { lat: center.lat, lon: center.lon },
      radiusKm,
    },
  };
}

export function selectionRecordCount(selection) {
  return selection.pathPoints.length + selection.visits.length + selection.activities.length;
}
