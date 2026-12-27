import * as maplibregl from '/vendor/maplibre/maplibre-gl.mjs';
import { interpolateCamera } from '/render/mercator.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smoothstep = (x) => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const easeOutCubic = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
const easeInOutCubic = (x) => {
  const t = clamp(x, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

let plan;
let map;
let scale = 1;
let width = 1080;
let height = 1920;
let chapters = [];
let allSteps = [];
let stepsWeight = 0;
let labelItems = [];
let dom = {};
const snapshots = new Map();

let groundCompletedSource;
let arcCompletedSource;
let activeSource;
let lastGroundCount = -1;
let lastArcCount = -1;
let lastActiveKey = 'init';
let lastAppliedCamKey = null;
let autoWarm = true;

window.__ready = false;
window.__error = null;

function formatDateKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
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

/** Recolour the CARTO Positron (Protomaps schema) style to the same palette. */
function applyCartoReferenceStyle(map) {
  const layers = map.getStyle().layers ?? [];
  const paint = (id, props) => {
    for (const [key, value] of Object.entries(props)) {
      try {
        map.setPaintProperty(id, key, value);
      } catch {
        /* Layer sets differ between style releases; skip what is absent. */
      }
    }
  };
  const layout = (id, props) => {
    for (const [key, value] of Object.entries(props)) {
      try {
        map.setLayoutProperty(id, key, value);
      } catch {
        /* ignore */
      }
    }
  };

  paint('background', { 'background-color': '#f5f1e6' });
  paint('landcover', { 'fill-color': '#e2ead3', 'fill-opacity': 0.9 });
  paint('landuse', { 'fill-color': '#e8edd9', 'fill-opacity': 0.75 });
  paint('park_national_park', { 'fill-color': '#dfe9cc', 'fill-opacity': 0.9 });
  paint('park_nature_reserve', { 'fill-color': '#dfe9cc', 'fill-opacity': 0.85 });
  paint('landuse_residential', { 'fill-color': '#f2ecdf', 'fill-opacity': 0.85 });
  paint('water', { 'fill-color': '#79c7c6' });
  paint('water_shadow', { 'fill-opacity': 0 });
  paint('waterway', { 'line-color': '#8ed0cd' });
  paint('building', { 'fill-color': '#e8dfcf', 'fill-outline-color': '#d9cfbc' });
  paint('building-top', { 'fill-color': '#e8dfcf', 'fill-outline-color': '#d9cfbc' });
  paint('boundary_county', { 'line-color': '#cdc2ad' });
  paint('boundary_state', { 'line-color': '#c0b39a' });
  paint('boundary_country_outline', { 'line-color': '#d8cdb8' });
  paint('boundary_country_inner', { 'line-color': '#b4a68e' });

  const halo = 'rgba(248, 244, 233, 0.94)';
  for (const layer of layers) {
    if (layer.type === 'line' && layer['source-layer'] === 'roads') {
      const id = layer.id;
      if (id.startsWith('aeroway')) {
        paint(id, { 'line-color': id.includes('taxiway') ? '#f2ebdd' : '#fffdf7' });
      } else if (id.includes('path')) {
        paint(id, { 'line-color': '#eadfc9' });
      } else if (id.includes('rail') && id.includes('dash')) {
        paint(id, { 'line-color': '#faf6ec' });
      } else if (id.includes('rail')) {
        paint(id, { 'line-color': '#d6cbb8' });
      } else if (id.includes('_case')) {
        paint(id, { 'line-color': '#dccfb5' });
      } else if (/(^|_)(mot|trunk|pri)_/.test(id) && id.includes('fill')) {
        paint(id, { 'line-color': '#f8e8b5' });
      } else if (id.includes('fill')) {
        paint(id, { 'line-color': '#fffdf7' });
      }
      continue;
    }
    if (layer.type !== 'symbol') continue;
    const source = layer['source-layer'];
    const id = layer.id;
    if (source === 'roads' || source === 'buildings' || source === 'pois') {
      layout(id, { visibility: 'none' });
    } else if (source === 'water' && id !== 'waterway_label') {
      paint(id, { 'text-color': '#3d7da4', 'text-halo-color': halo, 'text-halo-width': 1.3 });
    } else if (source === 'places') {
      const light = id.includes('country') || id.includes('state') || id.includes('continent');
      paint(id, {
        'text-color': light ? '#7395b2' : '#33699b',
        'text-halo-color': halo,
        'text-halo-width': 1.5,
      });
    } else if (id === 'waterway_label') {
      paint(id, { 'text-color': '#4f89ab', 'text-halo-color': halo, 'text-halo-width': 1.3 });
    }
  }
}

/* ------------------------------------------------------------------ */
/* DOM and setup                                                       */
/* ------------------------------------------------------------------ */

function setToneClass(el, base, tone) {
  const cls = tone === 'accent' ? 'accent' : tone === 'white' ? 'white' : tone === 'ink' ? 'ink' : 'yellow';
  el.className = `${base} ${cls}`;
}

function initDom() {
  dom = {
    topbar: $('topbar'),
    periodChip: $('period-chip'),
    periodText: $('period-text'),
    dateChip: $('date-chip'),
    dateText: $('date-text'),
    chapterChip: $('chapter-chip'),
    chapterText: $('chapter-text'),
    labels: $('labels'),
    transition: $('transition'),
    transitionA: $('transition-a'),
    transitionB: $('transition-b'),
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
  dom.chapterChip.hidden = true;
  dom.dateChip.style.opacity = '0';
  dom.transition.style.display = 'none';

  for (const label of plan.labels ?? []) {
    const anchorEl = document.createElement('div');
    setToneClass(anchorEl, 'map-anchor', label.tone);
    const el = document.createElement('div');
    setToneClass(el, 'map-label', label.tone);
    el.textContent = label.text;
    dom.labels.append(anchorEl, el);
    labelItems.push({
      ...label,
      el,
      anchorEl,
      w: 0,
      h: 0,
      placed: false,
    });
  }
}

function measureLabels() {
  for (const item of labelItems) {
    item.w = item.el.offsetWidth;
    item.h = item.el.offsetHeight;
  }
}

function prepareSteps() {
  chapters = plan.chapters;
  let cumulativeWeight = 0;
  allSteps = [];
  for (let ci = 0; ci < chapters.length; ci += 1) {
    const chapter = chapters[ci];
    chapter.index = ci;
    chapter._weightBefore = cumulativeWeight;
    chapter._stepsWeight = 0;
    chapter.stepStates = [];
    for (const step of chapter.steps) {
      const coords = step.coords;
      const cum = new Array(coords.length);
      cum[0] = 0;
      for (let i = 1; i < coords.length; i += 1) {
        cum[i] = cum[i - 1] + haversineKm(coords[i - 1], coords[i]);
      }
      step._cum = cum;
      step._len = cum[cum.length - 1] || 0;
      step._weightBefore = cumulativeWeight;
      step.chapterIndex = ci;
      cumulativeWeight += step.weight;
      chapter._stepsWeight += step.weight;
      allSteps.push(step);
    }
  }
  stepsWeight = cumulativeWeight;
}

function addRouteLayers(map) {
  const s = scale;
  const empty = { type: 'FeatureCollection', features: [] };
  map.addSource('ground-completed', { type: 'geojson', data: empty });
  map.addSource('arc-completed', { type: 'geojson', data: empty });
  map.addSource('route-active', { type: 'geojson', data: empty });
  groundCompletedSource = map.getSource('ground-completed');
  arcCompletedSource = map.getSource('arc-completed');
  activeSource = map.getSource('route-active');

  const groundInner = ['interpolate', ['linear'], ['zoom'], 4, 6.4 * s, 7, 8 * s, 10, 10.5 * s, 14, 13 * s];
  const groundCasing = ['interpolate', ['linear'], ['zoom'], 4, 13.4 * s, 7, 15.6 * s, 10, 18.5 * s, 14, 22 * s];
  const arcInner = ['interpolate', ['linear'], ['zoom'], 4, 4.4 * s, 7, 5.4 * s, 10, 6.8 * s, 14, 8 * s];
  const arcCasing = ['interpolate', ['linear'], ['zoom'], 4, 8.8 * s, 7, 10.6 * s, 10, 13.2 * s, 14, 15.6 * s];

  map.addLayer({
    id: 'arc-completed-casing',
    type: 'line',
    source: 'arc-completed',
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#fffdf7', 'line-width': arcCasing, 'line-opacity': 0.9 },
  });
  map.addLayer({
    id: 'arc-completed-inner',
    type: 'line',
    source: 'arc-completed',
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: {
      'line-color': '#153d52',
      'line-width': arcInner,
      'line-dasharray': [2, 1.5],
      'line-opacity': 0.86,
    },
  });
  map.addLayer({
    id: 'arc-active-casing',
    type: 'line',
    source: 'route-active',
    filter: ['==', ['get', 'kind'], 'arc'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: { 'line-color': '#fffdf7', 'line-width': arcCasing, 'line-opacity': 0.9 },
  });
  map.addLayer({
    id: 'arc-active-inner',
    type: 'line',
    source: 'route-active',
    filter: ['==', ['get', 'kind'], 'arc'],
    layout: { 'line-cap': 'butt', 'line-join': 'round' },
    paint: {
      'line-color': '#153d52',
      'line-width': arcInner,
      'line-dasharray': [2, 1.5],
      'line-opacity': 0.86,
    },
  });
  map.addLayer({
    id: 'ground-completed-casing',
    type: 'line',
    source: 'ground-completed',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#fffdf7', 'line-width': groundCasing, 'line-opacity': 0.98 },
  });
  map.addLayer({
    id: 'ground-completed-inner',
    type: 'line',
    source: 'ground-completed',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#b31664', 'line-width': groundInner, 'line-opacity': 1 },
  });
  map.addLayer({
    id: 'ground-active-casing',
    type: 'line',
    source: 'route-active',
    filter: ['==', ['get', 'kind'], 'ground'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#fffdf7', 'line-width': groundCasing, 'line-opacity': 0.98 },
  });
  map.addLayer({
    id: 'ground-active-inner',
    type: 'line',
    source: 'route-active',
    filter: ['==', ['get', 'kind'], 'ground'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#b31664', 'line-width': groundInner, 'line-opacity': 1 },
  });
}

/* ------------------------------------------------------------------ */
/* Map settle helpers                                                  */
/* ------------------------------------------------------------------ */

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

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until MapLibre reports idle *and* all tiles for the view are present. */
async function settleTiles(timeoutMs = 5000, attempts = 4) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await waitForMapIdle(timeoutMs);
    await pause(120);
    if (map.areTilesLoaded()) return true;
  }
  return map.areTilesLoaded();
}

function waitForMapRender(timeoutMs = 350) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      map.off('render', finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    map.once('render', finish);
  });
}

function cameraKey(cam) {
  return `${cam.center[0].toFixed(5)},${cam.center[1].toFixed(5)}@${cam.zoom.toFixed(4)}`;
}

async function applyFrameCamera(cam) {
  const key = cameraKey(cam);
  if (key === lastAppliedCamKey) return false;
  const rendered = waitForMapRender(400);
  map.jumpTo({ center: cam.center, zoom: cam.zoom, bearing: 0, pitch: 0 });
  map.triggerRepaint();
  lastAppliedCamKey = key;
  await rendered;
  return true;
}

/**
 * Load the tiles for every chapter's target camera up front. During playback
 * the per-frame camera is deterministic and only interpolates between these
 * pre-warmed views, so chapter drawings always render on fully loaded tiles.
 */
async function warmCameras() {
  const seen = new Set();
  const targets = [];
  for (const chapter of chapters) {
    const key = cameraKey(chapter.camera);
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ key, camera: chapter.camera });
  }
  console.info(`[recap] preloading ${targets.length} map views for ${chapters.length} chapters`);
  let warmIndex = 0;
  let retries = 0;
  for (const { key, camera } of targets) {
    const minSnapshotLength = width * height * 0.12;
    let snapshot = null;
    for (let attempt = 1; attempt <= 3 && !snapshot; attempt += 1) {
      const timeoutMs = attempt === 1 ? 5000 : 7000;
      const idle = waitForMapIdle(timeoutMs);
      map.jumpTo({ center: camera.center, zoom: camera.zoom, bearing: 0, pitch: 0 });
      map.triggerRepaint();
      await idle;
      await pause(80);
      if (map.areTilesLoaded()) {
        // Routes, DOM layers and overlays are still empty here, so the canvas
        // is a clean basemap snapshot for transition dissolves.
        try {
          const data = map.getCanvas().toDataURL('image/png');
          if (data.length >= minSnapshotLength) snapshot = data;
        } catch (error) {
          console.warn('[recap] could not snapshot camera', String(error?.message ?? error));
        }
      }
      if (!snapshot) {
        retries += 1;
        console.info(`[recap] re-requesting slow map view ${warmIndex + 1}/${targets.length} (attempt ${attempt + 1})`);
        await pause(250 * attempt);
      }
    }
    if (snapshot) snapshots.set(key, snapshot);
    else console.warn('[recap] map view finished without a complete snapshot', key);
    warmIndex += 1;
    if (warmIndex === targets.length || warmIndex % 4 === 0) {
      console.info(`[recap] preloaded map views ${warmIndex}/${targets.length}`);
    }
  }
  if (retries) console.info(`[recap] retried slow map views ${retries} time${retries === 1 ? '' : 's'}`);
  const firstCamera = chapters[0]?.camera;
  if (firstCamera) {
    const idle = waitForMapIdle(5000);
    map.jumpTo({ center: firstCamera.center, zoom: firstCamera.zoom, bearing: 0, pitch: 0 });
    map.triggerRepaint();
    await idle;
  }
  // Decode every snapshot now so the first frame of a transition never shows
  // an image that is still being decoded.
  await Promise.all(
    [...snapshots.values()].map(async (src) => {
      const img = new Image();
      img.src = src;
      try {
        await img.decode();
      } catch {
        /* an undecodable snapshot just falls back to the live map */
      }
    }),
  );
  lastAppliedCamKey = null;
}

/* ------------------------------------------------------------------ */
/* Timeline evaluation                                                 */
/* ------------------------------------------------------------------ */

function findChapterIndex(t) {
  for (let i = 0; i < chapters.length; i += 1) {
    if (t < chapters[i].endMs) return i;
  }
  return chapters.length - 1;
}

function evaluateCamera(t) {
  const index = findChapterIndex(t);
  const chapter = chapters[index];
  if (index > 0 && chapter.transitionMs > 0 && t < chapter.startMs + chapter.transitionMs) {
    const prev = chapters[index - 1];
    const k = (t - chapter.startMs) / chapter.transitionMs;
    return {
      index,
      camera: interpolateCamera(prev.camera, chapter.camera, easeInOutCubic(k)),
      from: prev.camera,
      to: chapter.camera,
      transitionP: k,
      inTransition: true,
    };
  }
  return {
    index,
    camera: chapter.camera,
    from: chapter.camera,
    to: chapter.camera,
    transitionP: 1,
    inTransition: false,
  };
}

/**
 * Between chapters, dissolve between pre-rendered map snapshots of the two
 * camera targets while pushing in/out slightly. This keeps the basemap crisp
 * without requesting intermediate-zoom tiles on every transition frame.
 */
function updateTransitionOverlay(camInfo) {
  if (!camInfo.inTransition) {
    dom.transition.style.display = 'none';
    return false;
  }
  const fromKey = cameraKey(camInfo.from);
  const toKey = cameraKey(camInfo.to);
  const fromShot = snapshots.get(fromKey);
  const toShot = snapshots.get(toKey);
  if (!fromShot || !toShot) {
    dom.transition.style.display = 'none';
    return false;
  }
  dom.transition.style.display = 'block';
  if (dom.transitionA.dataset.key !== fromKey) {
    dom.transitionA.src = fromShot;
    dom.transitionA.dataset.key = fromKey;
  }
  if (dom.transitionB.dataset.key !== toKey) {
    dom.transitionB.src = toShot;
    dom.transitionB.dataset.key = toKey;
  }
  const k = clamp(camInfo.transitionP, 0, 1);
  const eased = easeInOutCubic(k);
  const dz = camInfo.to.zoom - camInfo.from.zoom;
  const dir = dz >= 0 ? 1 : -1;
  const amount = Math.min(0.11, 0.045 + Math.abs(dz) * 0.009);
  const scaleB = 1 + dir * amount * (1 - eased);
  const scaleA = 1 + dir * amount * 0.55 * eased;
  const opacityA = 1 - smoothstep(clamp((k - 0.22) / 0.56, 0, 1));
  dom.transitionA.style.transform = `scale(${scaleA.toFixed(4)})`;
  dom.transitionA.style.opacity = opacityA.toFixed(4);
  dom.transitionB.style.transform = `scale(${scaleB.toFixed(4)})`;
  return true;
}

function chapterDrawProgress(chapter, t) {
  const span = chapter.drawEndMs - chapter.drawStartMs;
  if (span <= 0) return t >= chapter.drawStartMs ? 1 : 0;
  return clamp((t - chapter.drawStartMs) / span, 0, 1);
}

function partialStep(step, fraction) {
  const coords = step.coords;
  const n = coords.length;
  if (n < 2 || step._len <= 0) {
    return { coords: coords.slice(0, 1), tip: coords[0], index: 0 };
  }
  const target = clamp(fraction, 0, 1) * step._len;
  let j = 0;
  while (j < n - 2 && step._cum[j + 1] <= target) j += 1;
  const segLen = step._cum[j + 1] - step._cum[j];
  const segFrac = segLen > 0 ? clamp((target - step._cum[j]) / segLen, 0, 1) : 0;
  const a = coords[j];
  const b = coords[j + 1];
  const tip = [a[0] + (b[0] - a[0]) * segFrac, a[1] + (b[1] - a[1]) * segFrac];
  const out = coords.slice(0, j + 1);
  if (segFrac > 0.0005) out.push(tip);
  return { coords: out.length >= 2 ? out : coords.slice(0, 1), tip, index: j };
}

function computeRouteState(t, chapter, drawP) {
  const target = chapter._weightBefore + drawP * chapter._stepsWeight;
  const completedGround = [];
  const completedArcs = [];
  let active = null;
  let weighted = 0;

  for (const step of allSteps) {
    const progress = clamp((target - step._weightBefore) / step.weight, 0, 1);
    if (progress <= 0) continue;
    weighted += step.weight * progress;
    if (progress >= 1) {
      if (step.type === 'ground') completedGround.push(step);
      else completedArcs.push(step);
    } else if (progress > 0) {
      active = { step, progress };
    }
  }

  const globalProgress = stepsWeight > 0 ? weighted / stepsWeight : null;
  return { completedGround, completedArcs, active, globalProgress };
}

/* ------------------------------------------------------------------ */
/* Route source updates                                                */
/* ------------------------------------------------------------------ */

function featuresFor(steps) {
  const features = [];
  for (const step of steps) {
    if (step.coords.length < 2) continue;
    features.push({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: step.coords },
    });
  }
  return { type: 'FeatureCollection', features };
}

function activeFeature(active) {
  if (!active) return { type: 'FeatureCollection', features: [] };
  const { step, progress } = active;
  const part = partialStep(step, progress);
  if (part.coords.length < 2) return { type: 'FeatureCollection', features: [] };
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { kind: step.type },
        geometry: { type: 'LineString', coordinates: part.coords },
      },
    ],
  };
}

function dateForActive(active) {
  if (!active) return null;
  const { step, progress } = active;
  if (step.type === 'ground') {
    const part = partialStep(step, progress);
    const idx = Math.min(part.index, step.dates.length - 1);
    return step.dates[Math.max(0, idx)];
  }
  if (step.fromDate === step.toDate) return step.fromDate;
  return progress < 0.55 ? step.fromDate : step.toDate;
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

function hideAllLabels() {
  for (const item of labelItems) {
    if (item._visible) {
      item.el.style.opacity = '0';
      item.anchorEl.style.opacity = '0';
      item._visible = false;
    }
    item.placed = false;
  }
}

function updateLabels(chapter, t, drawP) {
  const showing = chapter && (chapter.kind === 'base' || chapter.kind === 'stop' || chapter.kind === 'stays');
  if (!showing || t < chapter.drawStartMs || t > chapter.endMs) {
    hideAllLabels();
    return;
  }

  const isStays = chapter.kind === 'stays' || chapter.steps.length === 0;
  const localP = isStays ? 1 : drawP;
  if (!isStays && drawP <= 0) {
    hideAllLabels();
    return;
  }

  const cardH = dom.card.offsetHeight;
  const topbarH = dom.topbar.offsetHeight;
  const obstacles = [
    {
      x: dom.topbar.offsetLeft - 16 * scale,
      y: dom.topbar.offsetTop - 16 * scale,
      w: Math.max(dom.topbar.offsetWidth, 280 * scale) + 32 * scale,
      h: topbarH + 32 * scale,
    },
    { x: -1000, y: height - cardH - 18 * scale, w: width + 2000, h: cardH + 1000 },
  ];
  const safe = {
    x: 34 * scale,
    y: 34 * scale,
    right: width - 34 * scale,
    bottom: height - cardH - 22 * scale,
  };
  const gap = 27 * scale;
  const margin = 10 * scale;

  const mine = labelItems
    .filter((item) => item.chapterId === chapter.id)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const mineIds = new Set(mine.map((m) => m.id));

  for (const item of labelItems) {
    if (!mineIds.has(item.id)) {
      if (item._visible) {
        item.el.style.opacity = '0';
        item.anchorEl.style.opacity = '0';
        item._visible = false;
      }
      item.placed = false;
    }
  }

  const fadeIn = isStays ? smoothstep((t - chapter.drawStartMs) / 350) : 1;
  const placedRects = [];
  const placedAnchors = [];

  for (const item of mine) {
    const reveal = isStays
      ? 0
      : smoothstep(clamp((localP - (item.revealProgress ?? 0)) / 0.035, 0, 1));
    const opacity = fadeIn * reveal;
    if (opacity <= 0.001) {
      if (item._visible) {
        item.el.style.opacity = '0';
        item.anchorEl.style.opacity = '0';
        item._visible = false;
      }
      item.placed = false;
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
      if (placedAnchors.some((r) => rectsOverlap(rect, r, margin / 2))) continue;
      chosen = rect;
      break;
    }

    if (!chosen) {
      // No free spot: hide the pill and its dot together so unplaced places do
      // not leave stray anchor circles on the map.
      item.el.style.opacity = '0';
      item.anchorEl.style.opacity = '0';
      item.placed = false;
      item._visible = false;
      continue;
    }

    const anchorHalf = 17 * scale;
    const anchorRect = {
      x: pt.x - anchorHalf,
      y: pt.y - anchorHalf,
      w: anchorHalf * 2,
      h: anchorHalf * 2,
    };
    if (!obstacles.some((o) => rectsOverlap(anchorRect, o, 0))) {
      placedAnchors.push(anchorRect);
    }
    item.anchorEl.style.transform = `translate3d(${pt.x}px, ${pt.y}px, 0)`;
    item.anchorEl.style.opacity = String(opacity);
    placedRects.push(chosen);
    item.placed = true;
    item._visible = true;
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
  const t = clamp(Number(timeMs) || 0, 0, meta.durationMs);

  // Intro animation for the summary card and top chips.
  const cardE = easeOutCubic(clamp(t / 560, 0, 1));
  dom.card.style.transform = `translate3d(0, ${((1 - cardE) * 105).toFixed(3)}%, 0)`;
  dom.card.style.opacity = String(clamp(cardE * 1.25, 0, 1));
  const topE = easeOutCubic(clamp((t - 130) / 520, 0, 1));
  dom.topbar.style.opacity = String(topE);
  dom.topbar.style.transform = `translate3d(0, ${((1 - topE) * -16 * scale).toFixed(2)}px, 0)`;

  const camInfo = evaluateCamera(t);
  const index = camInfo.index;
  const chapter = chapters[index];
  const drawP = chapterDrawProgress(chapter, t);
  const usingSnapshot = updateTransitionOverlay(camInfo);
  const camera = usingSnapshot ? camInfo.to : camInfo.camera;

  const state = computeRouteState(t, chapter, drawP);

  // 1. Camera and route geometry. With snapshot transitions the live map jumps
  // straight to the next chapter camera underneath the overlay, so it is ready
  // (and its tiles loaded) when the drawing starts. Without snapshots (single
  // stills), wait for tiles whenever the camera moves.
  const cameraChanged = await applyFrameCamera(camera);
  if (cameraChanged && !usingSnapshot) {
    await settleTiles(8000, 4);
  }

  const groundCount = state.completedGround.length;
  const arcCount = state.completedArcs.length;
  const activeKey = state.active
    ? `${state.active.step.id}:${Math.round(state.active.progress * 2_000_000)}`
    : 'none';
  const groundChanged = groundCount !== lastGroundCount;
  const arcChanged = arcCount !== lastArcCount;
  const activeChanged = activeKey !== lastActiveKey;

  if (groundChanged || arcChanged || activeChanged) {
    // Attach idle before mutating sources so the repaint cannot slip past us.
    const idlePromise = waitForMapIdle(3000);
    if (groundChanged) {
      groundCompletedSource.setData(featuresFor(state.completedGround));
      lastGroundCount = groundCount;
    }
    if (arcChanged) {
      arcCompletedSource.setData(featuresFor(state.completedArcs));
      lastArcCount = arcCount;
    }
    if (activeChanged) {
      activeSource.setData(activeFeature(state.active));
      lastActiveKey = activeKey;
    }
    await idlePromise;
  }

  // 2. Distance counter.
  const target = plan.stats.distanceValue;
  let globalProgress = state.globalProgress;
  if (globalProgress == null) {
    globalProgress = clamp(t / Math.max(1, meta.durationMs - 900), 0, 1);
  }
  dom.distanceValue.textContent = formatDistanceCounter(target * globalProgress, target);

  // 3. Secondary stats line settles in the outro.
  const statsStart = Math.max(0, meta.durationMs - 1600);
  const statsOp = smoothstep(clamp((t - statsStart) / 600, 0, 1));
  dom.statsLine.style.opacity = String(statsOp);

  // 4. Top chips: chapter title and rolling date.
  const showChapterChip =
    chapter.chipTitle &&
    (chapter.kind === 'base' || chapter.kind === 'stop' || chapter.kind === 'stays') &&
    t >= chapter.drawStartMs;
  if (showChapterChip) {
    dom.chapterChip.hidden = false;
    if (dom.chapterText.textContent !== chapter.chipTitle) {
      dom.chapterText.textContent = chapter.chipTitle;
    }
    dom.chapterChip.style.opacity = String(smoothstep((t - chapter.drawStartMs) / 300));
  } else {
    dom.chapterChip.style.opacity = '0';
    dom.chapterChip.hidden = true;
  }

  let dateKey = null;
  if (state.active) {
    dateKey = dateForActive(state.active);
  } else if (t >= chapter.drawStartMs && chapter.kind !== 'overview' && chapter.kind !== 'outro' && chapter.kind !== 'stays') {
    dateKey = chapter.dateEnd;
  }
  const beforeDraw = t < chapter.drawStartMs;
  if (dateKey && !beforeDraw) {
    const text = formatDateKey(dateKey);
    if (dom.dateText.textContent !== text) dom.dateText.textContent = text;
    const appearStart = chapter.transitionMs > 0 ? chapter.drawStartMs : chapter.drawStartMs;
    dom.dateChip.style.opacity = String(smoothstep((t - appearStart) / 240) * 0.98);
  } else {
    dom.dateChip.style.opacity = '0';
  }

  // 5. Playhead marker rides the tip of the active ground trail.
  if (state.active && state.active.step.type === 'ground') {
    const part = partialStep(state.active.step, state.active.progress);
    const pt = map.project(part.tip);
    dom.marker.style.transform = `translate3d(${pt.x}px, ${pt.y}px, 0)`;
    dom.marker.style.opacity = '1';
  } else {
    dom.marker.style.opacity = '0';
  }

  // 6. Place labels for the chapter currently being drawn.
  updateLabels(chapter, t, drawP);

  return {
    t,
    chapterId: chapter.id,
    drawP,
    dateKey,
    globalProgress,
    completedGround: groundCount,
    completedArcs: arcCount,
    active: activeKey,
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
  autoWarm = new URLSearchParams(window.location.search).get('warm') !== '0';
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

  if (plan.meta.basemap === 'carto') applyCartoReferenceStyle(map);
  else applyReferenceStyle(map);
  prepareSteps();
  addRouteLayers(map);
  map.resize();
  measureLabels();
  if (autoWarm) await warmCameras();
  measureLabels();

  window.__renderAt = renderAt;
  window.__getState = () => ({
    camera: { center: map.getCenter(), zoom: map.getZoom() },
    labels: labelItems.map((l) => ({
      id: l.id,
      chapterId: l.chapterId,
      text: l.text,
      placed: l.placed,
      opacity: l.el.style.opacity,
      rect: l.rect ?? null,
    })),
    completedGround: lastGroundCount,
    completedArcs: lastArcCount,
    active: lastActiveKey,
    canvas: { width: map.getCanvas().width, height: map.getCanvas().height },
  });
  await renderAt(0);
  window.__ready = true;
}

init().catch((error) => {
  window.__error = String(error?.stack ?? error);
  console.error(error);
});
