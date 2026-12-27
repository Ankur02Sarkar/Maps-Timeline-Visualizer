export function requestZoom(kind) {
  return kind === 'locality' ? 16 : 10;
}

/** Stable cache key for a reverse-geocode request. Coord is [lon, lat]. */
export function geocodeKey(coord, zoom) {
  const lat = Number(coord[1]).toFixed(4);
  const lon = Number(coord[0]).toFixed(4);
  return `${lat},${lon}@z${zoom}`;
}
