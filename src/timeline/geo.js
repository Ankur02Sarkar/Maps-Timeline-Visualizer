const EARTH_RADIUS_KM = 6371.0088;

export function haversineKm(a, b) {
  const toRad = Math.PI / 180;
  const lat1 = a.lat * toRad;
  const lat2 = b.lat * toRad;
  const dLat = lat2 - lat1;
  const dLon = (b.lon - a.lon) * toRad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function boundsFromCoords(coords) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const c of coords) {
    const lon = Array.isArray(c) ? c[0] : c.lon;
    const lat = Array.isArray(c) ? c[1] : c.lat;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  if (!Number.isFinite(west)) return null;
  return [west, south, east, north];
}

export function extendBounds(bounds, lon, lat) {
  if (!bounds) return [lon, lat, lon, lat];
  return [
    Math.min(bounds[0], lon),
    Math.min(bounds[1], lat),
    Math.max(bounds[2], lon),
    Math.max(bounds[3], lat),
  ];
}

export function formatLatLon(coord) {
  return `${coord.lat.toFixed(4)}, ${coord.lon.toFixed(4)}`;
}

export function kmToMiles(km) {
  return km * 0.621371192;
}

export function formatDistanceValue(km, units = 'km') {
  const value = units === 'mi' ? kmToMiles(km) : km;
  if (!Number.isFinite(value)) return '0';
  if (value > 0 && value < 10) return value.toFixed(1);
  return Math.round(value).toLocaleString('en-US');
}
