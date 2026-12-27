import * as maplibregl from '/vendor/maplibre/maplibre-gl.mjs';

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smoothstep = (x) => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const easeOutCubic = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

let plan;
let map;
let scale = 1;
let width = 1080;
let height = 1920;
let completedSource;
let activeSource;
let trails = [];
let labelItems = [];
let dom = {};
let lastCompletedCount = -1;
let lastActiveKey = null;

window.__ready = false;
window.__error = null;

function formatDateKey(dateKey, withYear = true) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const base = `${d} ${MONTHS[m - 1]}`;
  return withYear ? `${base} ${y}` : base;
}

function haversineKm(a, b) {
  const R = 6371.0088;
  const toRad = Math.PI / 180;
  const lat1 = a[1] * toRad;
  const lat2 = b[1] * toRad;
  const dLat = lat2 - lat1;
  const dLon = (b[0] - a[0]) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function formatDistanceCounter(value, target) {
  if (value <= 0) return '0';
  if (target < 10) return value.toFixed(1);
  return Math.round(value).toLocaleString('en-US');
}

function setClass(el, base, tone) {
  el.className = `${base} ${tone}`;
}

/* ------------------------------------------------------------------ */
/* Reference-style basemap restyling                                   */
/* ------------------------------------------------------------------ */

function applyReferenceStyle(map) {
  const style = map.getStyle();
  const layers = style.layers ?? [];
  const ids = new Set(layers.map((l) => l.id));
  const paint = (id, props) => {
    if (!ids.has(id)) return;
    for (const [key, value] of Object.entries(props)) {
      try {
        map.setPaintProperty(id, key, value);
      } catch {
        /* Style differences between providers should never abort a render. */
      }
    }
  };
  const layout = (id, props) => {
    if (!ids.has(id)) return;
    for (const [key, value] of Object.entries(props)) {
      try {
        map.setLayoutProperty(id, key, value);
      } catch {
        /* ignore unsupported layout properties */
      }
    }
  };
  const hide = (id) => layout(id, { visibility: 'none' });
  const s = scale;

  paint('background', { 'background-color': '#f5f1e6' });
  paint('park', { 'fill-color': '#e5ead4', 'fill-opacity': 0.9 });
  paint('water', { 'fill-color': '#79c7c6' });
  paint('waterway', { 'line-color': '#8ed0cd' });
  paint('landcover_wood', { 'fill-color': '#dde7d0' });
  paint('landcover_ice_shelf', { 'fill-opacity': 0.8 });
  paint('landcover_glacier', { 'fill-opacity': 0.8 });
  paint('landuse_residential', { 'fill-color': '#f2ecdf' });
  paint('building', { 'fill-color': '#e8dfcf', 'fill-outline-color': '#d9cfbc' });

  paint('boundary_3', { 'line-color': '#c6bba5' });
  paint('boundary_2', { 'line-color': '#b4a68e' });
  paint('boundary_disputed', { 'line-color': '#b4a68e' });

  // Roads: quiet cream street grid and pale yellow motorways.
  paint('tunnel_motorway_casing', { 'line-color': '#e1d3a9' });
  paint('tunnel_motorway_inner', { 'line-color': '#f7e7b5' });
  paint('highway_motorway_casing', { 'line-color': '#dfcc99' });
  paint('highway_motorway_inner', { 'line-color': '#f8e8b5' });
  paint('highway_motorway_subtle', { 'line-color': 'rgba(205, 187, 144, 0.55)' });
  paint('highway_motorway_bridge_casing', { 'line-color': '#dfcc99' });
  paint('highway_motorway_bridge_inner', { 'line-color': '#f8e8b5' });
  paint('highway_major_casing', { 'line-color': '#ded2ba' });
  paint('highway_major_inner', { 'line-color': '#fffdf7' });
  paint('highway_major_subtle', { 'line-color': 'rgba(196, 181, 150, 0.72)' });
  paint('highway_minor', { 'line-color': '#fffdf7', 'line-opacity': 0.86 });
  paint('highway_path', { 'line-color': '#eadfc9' });
  paint('aeroway-taxiway', { 'line-color': '#f2ebdd' });
  paint('aeroway-runway-casing', { 'line-color': '#ece4d4' });
  paint('aeroway-area', { 'fill-color': '#f8f3e8' });
  paint('aeroway-runway', { 'line-color': '#fffdf7' });
  paint('road_area_pier', { 'fill-color': '#f5f1e6' });
  paint('road_pier', { 'line-color': '#fffdf7' });
  paint('railway_transit', { 'line-color': '#d8cdb9' });
  paint('railway_transit_dashline', { 'line-color': '#f8f3e8' });
  paint('railway_service', { 'line-color': '#ddd2c0' });
  paint('railway_service_dashline', { 'line-color': '#faf6ec' });
  paint('railway', { 'line-color': '#d6cbb8' });
  paint('railway_dashline', { 'line-color': '#faf6ec' });

  // Remove noisy road shields, local road names and airport labels.
  for (const id of [
    'highway-name-path',
    'highway-name-minor',
    'highway-name-major',
    'highway-shield-non-us',
    'highway-shield-us-interstate',
    'road_shield_us',
    'airport',
  ]) {
    hide(id);
  }

  const halo = 'rgba(248, 244, 233, 0.94)';
  const placeField = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
  const styleLabel = (id, opts) => {
    if (!ids.has(id)) return;
    layout(id, {
      'text-field': placeField,
      'text-font': [opts.font ?? 'Noto Sans Bold'],
    });
    paint(id, {
      'text-color': opts.color,
      'text-halo-color': halo,
      'text-halo-width': opts.haloWidth ?? 1.7,
      'text-halo-blur': 0.2,
      'text-size': opts.size,
      ...(opts.letterSpacing != null ? { 'text-letter-spacing': opts.letterSpacing } : {}),
      ...(opts.opacity != null ? { 'text-opacity': opts.opacity } : {}),
    });
  };

  styleLabel('waterway_line_label', {
    color: '#4f89ab',
    font: 'Noto Sans Italic',
    size: ['interpolate', ['linear'], ['zoom'], 8, 18 * s, 12, 23 * s],
    haloWidth: 1.3,
  });
  styleLabel('water_name_point_label', {
    color: '#3d7da4',
    font: 'Noto Sans Italic',
    size: ['interpolate', ['linear'], ['zoom'], 6, 20 * s, 11, 25 * s],
    haloWidth: 1.4,
  });
  styleLabel('water_name_line_label', {
    color: '#3d7da4',
    font: 'Noto Sans Italic',
    size: ['interpolate', ['linear'], ['zoom'], 6, 19 * s, 11, 24 * s],
    haloWidth: 1.4,
  });

  styleLabel('label_other', {
    color: '#4d7fa5',
    font: 'Noto Sans Regular',
    size: ['interpolate', ['linear'], ['zoom'], 8, 20 * s, 12, 25 * s],
    letterSpacing: 0.01,
  });
  styleLabel('label_village', {
    color: '#4d7fa5',
    font: 'Noto Sans Regular',
    size: ['interpolate', ['linear'], ['zoom'], 7, 20 * s, 11, 25 * s],
    opacity: 0.92,
  });
  styleLabel('label_town', {
    color: '#3c719e',
    font: 'Noto Sans Bold',
    size: ['interpolate', ['linear'], ['zoom'], 6, 22 * s, 10, 27 * s],
  });
  styleLabel('label_state', {
    color: '#7395b2',
    font: 'Noto Sans Bold',
    size: ['interpolate', ['linear'], ['zoom'], 4, 21 * s, 8, 28 * s],
    letterSpacing: 0.07,
    opacity: 0.92,
  });
  styleLabel('label_city', {
    color: '#33699b',
    font: 'Noto Sans Bold',
    size: ['interpolate', ['linear'], ['zoom'], 5, 23 * s, 8, 29 * s, 12, 34 * s],
    letterSpacing: 0.01,
  });
  styleLabel('label_city_capital', {
    color: '#275e92',
    font: 'Noto Sans Bold',
    size: ['interpolate', ['linear'], ['zoom'], 4, 25 * s, 8, 31 * s, 12, 36 * s],
    letterSpacing: 0.01,
  });
  styleLabel('label_country_1', {
    color: '#3f709e',
    font: 'Noto Sans Bold',
    size: ['interpolate', ['linear'], ['zoom'], 3, 30 * s, 6, 37 * s],
    letterSpacing: 0.08,
    opacity: 0.92,
  });
  styleLabel('label_country_2', {
    color: '#4a799f',
    font: 'Noto Sans Bold',
    size: ['interpolate', ['linear'], ['zoom'], 3, 27 * s, 6, 33 * s],
    letterSpacing: 0.08,
    opacity: 0.9,
  });
  styleLabel('label_country_3', {
    color: '#5b85a6',
    font: 'Noto Sans Bold',
    size: ['interpolate', ['linear'], ['zoom'], 4, 23 * s, 7, 28 * s],
    letterSpacing: 0.07,
    opacity: 0.88,
  });
}

/* ------------------------------------------------------------------ */
/* DOM and map setup                                                   */
/* ------------------------------------------------------------------ */

function initDom() {
  dom = {
    stage: $('stage'),
    topbar: $('topbar'),
    periodChip: $('period-chip'),
    periodText: $('period-text'),
    dateChip: $('date-chip'),
    dateText: $('date-text'),
    chapterChip: $('chapter-chip'),
    chapterText: $('chapter-text'),
    labels: $('labels'),
    marker: $('route-marker'),
    card: $('stats-card'),
    distanceValue: $('distance-value'),
    distanceUnit: $('distance-unit'),
    subtitle: $('card-subtitle'),
    statsLine: $('stats-line'),
    credit: $('credit'),
  };

  dom.periodText.textContent = plan.meta.periodLabel;
  dom.distanceUnit.textContent = plan.meta.unitLabel;
  dom.subtitle.textContent = plan.meta.subtitle;
  dom.statsLine.textContent = plan.stats.statsLine ?? '';
  dom.credit.textContent = plan.meta.attribution;
  dom.dateText.textContent = '';
  dom.card.style.transform = 'translate3d(0, 105%, 0)';
  dom.card.style.opacity = '0';
  dom.topbar.style.opacity = '0';

  for (const lab of plan.labels ?? []) {
    const anchorEl = document.createElement('div');
    setClass(anchorEl, 'map-anchor', lab.tone === 'accent' ? 'accent' : 'ink');
    const el = document.createElement('div');
    setClass(el, 'map-label', lab.tone ?? 'ink');
    el.textContent = lab.text;
    dom.labels.append(anchorEl, el);
    labelItems.push({ ...lab, el, anchorEl, w: 0, h: 0, placed: false });
  }
}

function measureLabels() {
  for (const item of labelItems) {
    item.w = item.el.offsetWidth;
    item.h = item.el.offsetHeight;
  }
}

function prepareTrails() {
  trails = (plan.route?.trails ?? []).map((trail, trailIndex) => {
    const coords = trail.coords;
    const cumulative = new Array(coords.length);
    cumulative[0] = 0;
    for (let i = 1; i < coords.length; i += 1) {
      cumulative[i] = cumulative[i - 1] + haversineKm(coords[i - 1], coords[i]);
    }
    return {
      ...trail,
      index: trailIndex,
      cumulative,
      length: cumulative[cumulative.length - 1] || 0,
    };
  });
}

function addRouteLayers(map) {
  const s = scale;
  const empty = { type: 'FeatureCollection', features: [] };
  map.addSource('route-completed', { type: 'geojson', data: empty });
  map.addSource('route-active', { type: 'geojson', data: empty });
  completedSource = map.getSource('route-completed');
  activeSource = map.getSource('route-active');

  const innerWidth = ['interpolate', ['linear'], ['zoom'], 4, 6.4 * s, 7, 8 * s, 10, 10.5 * s, 14, 13 * s];
  const casingWidth = ['interpolate', ['linear'], ['zoom'], 4, 13.4 * s, 7, 15.6 * s, 10, 18.5 * s, 14, 22 * s];
  for (const source of ['route-completed', 'route-active']) {
    map.addLayer({
      id: `${source}-casing`,
      type: 'line',
      source,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#fffdf7',
        'line-width': casingWidth,
        'line-opacity': 0.98,
      },
    });
    map.addLayer({
      id: `${source}-inner`,
      type: 'line',
      source,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#b31664',
        'line-width': innerWidth,
        'line-opacity': 1,
      },
    });
  }
}

function setCamera() {
  const cam = plan.camera;
  const result = map.cameraForBounds(cam.bounds, {
    padding: cam.padding,
    maxZoom: cam.maxZoom ?? 13.5,
    absolutePadding: true,
  });
  if (result) {
    map.jumpTo({ center: result.center, zoom: result.zoom, bearing: 0, pitch: 0 });
  }
}

function waitForMapIdle(timeoutMs = 800) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      map.off('idle', finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    map.once('idle', finish);
    map.triggerRepaint();
  });
}

/* ------------------------------------------------------------------ */
/* Route drawing                                                       */
/* ------------------------------------------------------------------ */

function featureForCoords(coords) {
  return {
    type: 'Feature',
    properties: {},
    geometry: { type: 'LineString', coordinates: coords },
  };
}

function partialTrail(trail, fraction) {
  const coords = trail.coords;
  const n = coords.length;
  if (n < 2 || trail.length <= 0) {
    return { coords: coords.slice(0, 1), tip: coords[0], dateIndex: 0 };
  }
  const target = clamp(fraction, 0, 1) * trail.length;
  let j = 0;
  while (j < n - 2 && trail.cumulative[j + 1] <= target) j += 1;
  const segLen = trail.cumulative[j + 1] - trail.cumulative[j];
  const segFrac = segLen > 0 ? clamp((target - trail.cumulative[j]) / segLen, 0, 1) : 0;
  const a = coords[j];
  const b = coords[j + 1];
  const tip = [a[0] + (b[0] - a[0]) * segFrac, a[1] + (b[1] - a[1]) * segFrac];
  const out = coords.slice(0, j + 1);
  if (segFrac > 0.0005) out.push(tip);
  return { coords: out.length >= 2 ? out : coords.slice(0, 1), tip, dateIndex: j };
}

function updateRoute(progress) {
  const p = clamp(progress, 0, 1);
  let routeChanged = false;
  let settlePromise = null;
  let tip = null;
  let dateKey = null;
  let markerOpacity = 0;
  const startSettle = () => {
    // Attach the idle listener *before* mutating the source so the quiet
    // repaint that follows cannot slip past us and fall back to the timeout.
    if (!settlePromise) settlePromise = waitForMapIdle(600);
    routeChanged = true;
  };

  if (trails.length === 0) {
    if (lastCompletedCount !== 0 || lastActiveKey !== 'none') {
      startSettle();
      completedSource?.setData({ type: 'FeatureCollection', features: [] });
      activeSource?.setData({ type: 'FeatureCollection', features: [] });
      lastCompletedCount = 0;
      lastActiveKey = 'none';
    }
    return { routeChanged, tip, dateKey, markerOpacity, settle: settlePromise };
  }

  if (p <= 0.00001) {
    if (lastCompletedCount !== 0 || lastActiveKey !== 'empty') {
      startSettle();
      completedSource.setData({ type: 'FeatureCollection', features: [] });
      activeSource.setData({ type: 'FeatureCollection', features: [] });
      lastCompletedCount = 0;
      lastActiveKey = 'empty';
    }
    return { routeChanged, tip: null, dateKey: null, markerOpacity: 0, settle: settlePromise };
  }

  let activeIndex = trails.findIndex((tr) => p < tr.endProgress - 1e-9);
  let fraction;
  if (activeIndex === -1) {
    activeIndex = trails.length - 1;
    fraction = 1;
  } else {
    const tr = trails[activeIndex];
    const span = Math.max(1e-9, tr.endProgress - tr.startProgress);
    fraction = clamp((p - tr.startProgress) / span, 0, 1);
  }
  const activeTrail = trails[activeIndex];

  let completedCount = activeIndex;
  if (fraction >= 1) completedCount = activeIndex + 1;

  if (completedCount !== lastCompletedCount) {
    const features = [];
    for (let i = 0; i < completedCount; i += 1) {
      const tr = trails[i];
      if (tr.coords.length >= 2) features.push(featureForCoords(tr.coords));
    }
    startSettle();
    completedSource.setData({ type: 'FeatureCollection', features });
    lastCompletedCount = completedCount;
  }

  if (fraction >= 1) {
    const key = `done:${activeTrail.index}`;
    if (key !== lastActiveKey) {
      startSettle();
      activeSource.setData({ type: 'FeatureCollection', features: [] });
      lastActiveKey = key;
    }
    tip = activeTrail.coords[activeTrail.coords.length - 1];
    dateKey = activeTrail.dates[activeTrail.dates.length - 1];
    markerOpacity = 1;
  } else {
    const part = partialTrail(activeTrail, fraction);
    const key = `active:${activeTrail.index}:${Math.round(fraction * 2_000_000)}`;
    if (key !== lastActiveKey) {
      const features = part.coords.length >= 2 ? [featureForCoords(part.coords)] : [];
      startSettle();
      activeSource.setData({ type: 'FeatureCollection', features });
      lastActiveKey = key;
    }
    tip = part.tip;
    dateKey = activeTrail.dates[Math.min(part.dateIndex, activeTrail.dates.length - 1)];
    markerOpacity = 1;
  }

  return { routeChanged, tip, dateKey, markerOpacity, settle: settlePromise };
}

/* ------------------------------------------------------------------ */
/* Labels                                                              */
/* ------------------------------------------------------------------ */

function rectsOverlap(a, b, margin = 0) {
  return (
    a.x < b.x + b.w + margin &&
    a.x + a.w + margin > b.x &&
    a.y < b.y + b.h + margin &&
    a.y + a.h + margin > b.y
  );
}

function computeObstacles() {
  const topbar = dom.topbar;
  const cardH = dom.card.offsetHeight;
  return {
    cardH,
    rects: [
      {
        x: topbar.offsetLeft - 16 * scale,
        y: topbar.offsetTop - 16 * scale,
        w: topbar.offsetWidth + 32 * scale,
        h: topbar.offsetHeight + 32 * scale,
      },
      { x: -1000, y: height - cardH - 18 * scale, w: width + 2000, h: cardH + 1000 },
    ],
  };
}

function updateLabels(progress, routeStarted) {
  if (!labelItems.length) return;
  const { cardH, rects: obstacles } = computeObstacles();
  const safe = {
    x: 34 * scale,
    y: 34 * scale,
    right: width - 34 * scale,
    bottom: height - cardH - 22 * scale,
  };
  const gap = 27 * scale;
  const margin = 10 * scale;

  const ordered = [...labelItems].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const placedRects = [];

  for (const item of labelItems) {
    item.placed = false;
    item.el.style.opacity = '0';
    item.anchorEl.style.opacity = '0';
  }

  for (const item of ordered) {
    const reveal = clamp((progress - (item.revealProgress ?? 0)) / 0.032, 0, 1);
    const opacity = smoothstep(reveal);
    if (!routeStarted || opacity <= 0.001) {
      item.el.style.opacity = '0';
      item.anchorEl.style.opacity = '0';
      continue;
    }
    const pt = map.project(item.coord);
    const w = item.w || item.el.offsetWidth;
    const h = item.h || item.el.offsetHeight;
    const candidates = [
      { x: pt.x + gap, y: pt.y - h / 2 },
      { x: pt.x - w / 2, y: pt.y - gap - h },
      { x: pt.x - gap - w, y: pt.y - h / 2 },
      { x: pt.x - w / 2, y: pt.y + gap },
    ];

    let chosen = null;
    for (const c of candidates) {
      const rect = { x: c.x, y: c.y, w, h };
      const insideSafe =
        rect.x >= safe.x &&
        rect.y >= safe.y &&
        rect.x + rect.w <= safe.right &&
        rect.y + rect.h <= safe.bottom;
      if (!insideSafe) continue;
      if (obstacles.some((o) => rectsOverlap(rect, o, margin))) continue;
      if (placedRects.some((r) => rectsOverlap(rect, r, margin))) continue;
      chosen = rect;
      break;
    }

    // Keep the anchor dot visible; hide only the pill when no spot is free.
    const anchorInside =
      pt.x >= 0 && pt.x <= width && pt.y >= 0 && pt.y <= height - cardH;
    if (anchorInside) {
      item.anchorEl.style.transform = `translate3d(${pt.x}px, ${pt.y}px, 0)`;
      item.anchorEl.style.opacity = String(opacity);
    }
    if (!chosen) {
      item.el.style.opacity = '0';
      continue;
    }
    placedRects.push(chosen);
    item.placed = true;
    item.rect = chosen;
    item.el.style.transform = `translate3d(${chosen.x}px, ${chosen.y}px, 0)`;
    item.el.style.opacity = String(opacity);
  }
}

/* ------------------------------------------------------------------ */
/* Frame evaluation                                                    */
/* ------------------------------------------------------------------ */

async function renderAt(timeMs) {
  const meta = plan.meta;
  const timing = plan.timing;
  const t = clamp(Number(timeMs) || 0, 0, meta.durationMs);

  // Stats card slide-up.
  const cardE = easeOutCubic(clamp(t / 560, 0, 1));
  dom.card.style.transform = `translate3d(0, ${((1 - cardE) * 105).toFixed(3)}%, 0)`;
  dom.card.style.opacity = String(clamp(cardE * 1.25, 0, 1));

  // Top chips slide/fade in just after the card starts moving.
  const topE = easeOutCubic(clamp((t - 130) / 520, 0, 1));
  dom.topbar.style.opacity = String(topE);
  dom.topbar.style.transform = `translate3d(0, ${((1 - topE) * -16 * scale).toFixed(2)}px, 0)`;

  const drawP = clamp((t - timing.drawStartMs) / (timing.drawEndMs - timing.drawStartMs), 0, 1);
  const routeStarted = t >= timing.drawStartMs && drawP > 0;

  const routeState = updateRoute(routeStarted ? drawP : 0);

  // Distance counter.
  const target = plan.stats.distanceValue;
  const countValue = target * easeOutCubic(drawP);
  dom.distanceValue.textContent = formatDistanceCounter(countValue, target);

  // Secondary stats line fades in near the end of the playback.
  const statsStart = timing.drawEndMs - 1100;
  const statsOp = smoothstep(clamp((t - statsStart) / 750, 0, 1));
  dom.statsLine.style.opacity = String(statsOp);

  // Date ticker.
  if (routeStarted && routeState.dateKey) {
    dom.dateText.textContent = formatDateKey(routeState.dateKey);
    const dateE = smoothstep(clamp((t - timing.drawStartMs) / 320, 0, 1));
    dom.dateChip.style.opacity = String(dateE);
  } else {
    dom.dateChip.style.opacity = '0';
  }

  // Playhead marker.
  if (routeState.tip && routeStarted) {
    const pt = map.project(routeState.tip);
    dom.marker.style.transform = `translate3d(${pt.x}px, ${pt.y}px, 0)`;
    dom.marker.style.opacity = String(routeState.markerOpacity);
  } else {
    dom.marker.style.opacity = '0';
  }

  // Chapter chip (populated in later planning modes).
  if (plan.chapters?.length && t >= timing.drawStartMs) {
    const activeChapter = [...plan.chapters].reverse().find((c) => t >= c.startMs) ?? plan.chapters[0];
    if (activeChapter && activeChapter.title) {
      dom.chapterChip.hidden = false;
      dom.chapterText.textContent = activeChapter.title;
      dom.chapterChip.style.opacity = String(
        smoothstep(clamp((t - activeChapter.startMs) / 350, 0, 1)),
      );
    }
  } else {
    dom.chapterChip.hidden = true;
  }

  if (routeState.routeChanged && routeState.settle) {
    await routeState.settle;
  }

  // Labels are positioned against the settled map camera.
  updateLabels(routeStarted ? drawP : 0, routeStarted);

  return {
    t,
    drawP,
    dateKey: routeState.dateKey,
    tip: routeState.tip,
    completedTrails: lastCompletedCount,
    activeKey: lastActiveKey,
  };
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  plan = await fetch('/plan.json').then((r) => {
    if (!r.ok) throw new Error(`Could not load plan.json (${r.status})`);
    return r.json();
  });
  width = plan.meta.width;
  height = plan.meta.height;
  scale = width / 1080;
  document.documentElement.style.setProperty('--s', String(scale));

  await Promise.all([
    document.fonts.load('600 32px Archivo'),
    document.fonts.load('800 32px Archivo'),
  ]);
  await document.fonts.ready;

  initDom();

  map = new maplibregl.Map({
    container: 'map',
    style: plan.meta.basemapStyleUrl,
    center: [78.9, 22.0],
    zoom: 4,
    attributionControl: false,
    interactive: false,
    fadeDuration: 0,
    maxZoom: 17,
    canvasContextAttributes: {
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    },
  });
  window.__map = map;

  map.on('error', (event) => {
    console.warn('[map-error]', event?.error?.message ?? String(event));
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for the map style to load')), 60_000);
    map.once('style.load', () => {
      clearTimeout(timer);
      resolve();
    });
    map.once('error', (event) => {
      if (!map.isStyleLoaded()) {
        clearTimeout(timer);
        reject(new Error(event?.error?.message ?? 'Map style failed to load'));
      }
    });
  });

  applyReferenceStyle(map);
  prepareTrails();
  addRouteLayers(map);
  setCamera();
  map.resize();
  await waitForMapIdle(8000);
  measureLabels();

  window.__renderAt = renderAt;
  window.__getState = () => ({
    camera: { center: map.getCenter(), zoom: map.getZoom() },
    labels: labelItems.map((l) => ({ id: l.id, text: l.text, placed: l.placed, rect: l.rect ?? null })),
    completedTrails: lastCompletedCount,
    activeKey: lastActiveKey,
    canvas: { width: map.getCanvas().width, height: map.getCanvas().height },
  });
  await renderAt(0);
  window.__ready = true;
}

init().catch((error) => {
  window.__error = String(error?.stack ?? error);
  console.error(error);
});
