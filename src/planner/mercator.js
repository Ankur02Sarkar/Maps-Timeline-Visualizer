const DEG2RAD = Math.PI / 180;
const MAX_LAT = 85.05112878;
export const WORLD_SIZE = 512;

export function clampLat(lat) {
  return Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));
}

/** Normalised Web Mercator coordinates (0..1, y down). */
export function lonLatToMercator(coord) {
  const lon = Array.isArray(coord) ? coord[0] : coord.lon;
  const lat = Array.isArray(coord) ? coord[1] : coord.lat;
  const x = (lon + 180) / 360;
  const sin = Math.sin(clampLat(lat) * DEG2RAD);
  const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  return { x, y };
}

export function mercatorToLonLat(x, y) {
  const lon = x * 360 - 180;
  const n = Math.PI * (1 - 2 * y);
  const lat = Math.atan(Math.sinh(n)) / DEG2RAD;
  return [lon, lat];
}

/**
 * Fit [west, south, east, north] into the usable area left by padding.
 * Pure maths so Node planning and browser camera targets always agree.
 */
export function fitBoundsToCamera(bounds, options = {}) {
  const [west, south, east, north] = bounds;
  const width = options.width ?? 1080;
  const height = options.height ?? 1920;
  const padding = {
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    ...(options.padding ?? {}),
  };
  const minZoom = options.minZoom ?? 0;
  const maxZoom = options.maxZoom ?? 22;

  const nw = lonLatToMercator([west, north]);
  const se = lonLatToMercator([east, south]);
  const availableW = Math.max(1, width - padding.left - padding.right);
  const availableH = Math.max(1, height - padding.top - padding.bottom);
  const dx = Math.max(1e-9, se.x - nw.x);
  const dy = Math.max(1e-9, se.y - nw.y);
  const fittedScale = Math.min(availableW / dx, availableH / dy);
  const rawZoom = Math.log2(fittedScale / WORLD_SIZE);
  const zoom = Math.max(minZoom, Math.min(maxZoom, rawZoom));
  const scale = WORLD_SIZE * 2 ** zoom;

  const midX = (nw.x + se.x) / 2;
  const midY = (nw.y + se.y) / 2;
  // Bounds midpoint should land at the centre of the padded area, not at the
  // centre of the raw viewport.
  const padCentreX = (padding.left + (width - padding.right)) / 2;
  const padCentreY = (padding.top + (height - padding.bottom)) / 2;
  const camX = midX + (width / 2 - padCentreX) / scale;
  const camY = Math.max(0, Math.min(1, midY + (height / 2 - padCentreY) / scale));
  const [lon, lat] = mercatorToLonLat(camX, camY);

  return {
    center: [round(lon, 6), round(lat, 6)],
    zoom: round(zoom, 4),
    bounds: [west, south, east, north],
    clipped: rawZoom > maxZoom,
    computedZoom: round(rawZoom, 4),
  };
}

export function interpolateCamera(a, b, t) {
  const k = Math.max(0, Math.min(1, t));
  const ma = lonLatToMercator(a.center);
  const mb = lonLatToMercator(b.center);
  const x = ma.x + (mb.x - ma.x) * k;
  const y = ma.y + (mb.y - ma.y) * k;
  const zoom = a.zoom + (b.zoom - a.zoom) * k;
  return { center: mercatorToLonLat(x, y), zoom };
}

export function cameraEquals(a, b, epsilon = 1e-6) {
  return (
    Math.abs(a.center[0] - b.center[0]) < epsilon &&
    Math.abs(a.center[1] - b.center[1]) < epsilon &&
    Math.abs(a.zoom - b.zoom) < epsilon
  );
}

function round(value, digits) {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}
