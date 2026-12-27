import { boundsFromCoords } from '../timeline/geo.js';
import { fitBoundsToCamera, cameraEquals } from './mercator.js';
import {
  BASE_RADIUS_KM,
  buildArcStep,
  deriveBaseAnchor,
  splitTrailByBase,
} from './slices.js';

export const DEFAULT_MAX_ZOOM = 14.5;
export const BASE_FOCUS_RADIUS_KM = 28;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function roundTo(v, digits) {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

export function defaultPadding(width, height) {
  return {
    top: Math.round(height * 0.115),
    right: Math.round(width * 0.085),
    bottom: Math.round(height * 0.285),
    left: Math.round(width * 0.085),
  };
}

export function padBounds(bounds, minSpan) {
  const [west, south, east, north] = bounds;
  let w = west;
  let e = east;
  let s = south;
  let n = north;
  if (e - w < minSpan) {
    const mid = (w + e) / 2;
    w = mid - minSpan / 2;
    e = mid + minSpan / 2;
  }
  if (n - s < minSpan) {
    const mid = (s + n) / 2;
    s = mid - minSpan / 2;
    n = mid + minSpan / 2;
  }
  return [
    roundTo(w, 6),
    roundTo(Math.max(-85, s), 6),
    roundTo(e, 6),
    roundTo(Math.min(85, n), 6),
  ];
}

export function stepWeight(step) {
  // Arcs get little draw time: most of an incoming flight is outside the
  // destination chapter's frame, so the local ground trail should start soon.
  if (step.type === 'arc') return 0.55;
  return clamp(1.6 + 0.55 * Math.log10(Math.max(1, step.lengthKm)), 1.8, 4.2);
}

export function sliceToGroundStep(slice, id) {
  const step = {
    id,
    type: 'ground',
    trailId: slice.trailId,
    zone: slice.zone,
    coords: slice.coords,
    times: slice.times,
    dates: slice.dates,
    lengthKm: slice.lengthKm,
    pointCount: slice.pointCount,
    startMs: slice.startMs,
    endMs: slice.endMs,
    startDateKey: slice.startDateKey,
    endDateKey: slice.endDateKey,
  };
  step.weight = stepWeight(step);
  return step;
}

function boundsOfSlices(slices) {
  const coords = [];
  for (const s of slices) coords.push(...s.coords);
  return boundsFromCoords(coords);
}

/**
 * Home movement can include occasional 50–75 km day trips that would push a
 * city framing out to regional zoom and draw lines off the edge of the frame.
 * Keep only runs inside the dense core around home (99% of this file's home
 * points are within 18 km). If a selection has too few core points, fall back
 * to the unfiltered slices.
 */
function focusHomeSlices(homeSlices, anchor, focusRadiusKm = BASE_FOCUS_RADIUS_KM) {
  const out = [];
  for (const slice of homeSlices) {
    let coords = [];
    let times = [];
    let dates = [];
    const flush = () => {
      if (coords.length >= 2) {
        let km = 0;
        for (let i = 1; i < coords.length; i += 1) km += haversineCoordKm(coords[i - 1], coords[i]);
        if (km > 0.01) {
          out.push({
            trailId: slice.trailId,
            zone: 'home',
            trailIndex: slice.trailIndex,
            coords,
            times,
            dates,
            lengthKm: Number(km.toFixed(4)),
            pointCount: coords.length,
            startCoord: coords[0],
            endCoord: coords[coords.length - 1],
            startMs: times[0],
            endMs: times[times.length - 1],
            startDateKey: dates[0],
            endDateKey: dates[dates.length - 1],
          });
        }
      }
      coords = [];
      times = [];
      dates = [];
    };
    for (let i = 0; i < slice.coords.length; i += 1) {
      const coord = slice.coords[i];
      if (haversineCoordKm([anchor.lon, anchor.lat], coord) <= focusRadiusKm) {
        coords.push(coord);
        times.push(slice.times[i]);
        dates.push(slice.dates[i]);
      } else {
        flush();
      }
    }
    flush();
  }
  const originalPoints = homeSlices.reduce((sum, s) => sum + s.pointCount, 0);
  const focusedPoints = out.reduce((sum, s) => sum + s.pointCount, 0);
  if (focusedPoints < 10 || focusedPoints < originalPoints * 0.25) {
    return homeSlices;
  }
  return out;
}

function cameraForBounds(bounds, { width, height, padding, maxZoom }) {
  return fitBoundsToCamera(bounds, { width, height, padding, maxZoom });
}

function overallBoundsFrom(selection, trace) {
  let coords = [];
  for (const p of selection.pathPoints) coords.push([p.lon, p.lat]);
  for (const v of selection.visits) coords.push([v.lon, v.lat]);
  for (const a of selection.activities) {
    coords.push([a.from.lon, a.from.lat], [a.to.lon, a.to.lat]);
  }
  if (!coords.length) {
    for (const trail of trace.trails) coords.push(...trail.coords);
  }
  const bounds = boundsFromCoords(coords);
  if (!bounds) return [77, 12, 78, 13];
  // Keep tiny spans expandable by the fitter rather than collapsing to zero.
  return padBounds(bounds, 0.01);
}

/**
 * Build chapters, steps, cameras and the timing skeleton. Text labels are
 * attached later once stop names have been resolved.
 */
export function buildChapterPlan(selection, trace, dataset, options = {}) {
  const width = Math.round(options.width ?? 1080);
  const height = Math.round(options.height ?? 1920);
  const fps = Math.round(options.fps ?? 30);
  const padding = defaultPadding(width, height);
  const maxZoom = options.maxZoom ?? DEFAULT_MAX_ZOOM;
  const focus = options.focus ?? null;
  const baseRadiusKm = focus ? Math.max(BASE_RADIUS_KM, focus.radiusKm + 1) : BASE_RADIUS_KM;
  const focusRadiusKm = focus ? focus.radiusKm : BASE_FOCUS_RADIUS_KM;
  const baseAnchor = focus
    ? { lat: focus.center.lat, lon: focus.center.lon, source: 'focus' }
    : deriveBaseAnchor(dataset, selection);
  const overallBounds = overallBoundsFrom(selection, trace);
  const homeSource = baseAnchor.source === 'home';
  const nearLabel = focus?.label ?? null;

  const globalSlices = [];
  const homeSlices = [];
  const awaySlices = [];
  const trips = [];
  let currentTrip = null;

  for (let trailIndex = 0; trailIndex < trace.trails.length; trailIndex += 1) {
    const trail = trace.trails[trailIndex];
    const pieces = splitTrailByBase(trail, baseAnchor, baseRadiusKm);
    for (const piece of pieces) {
      const slice = { ...piece.slice, zone: piece.zone, trailIndex };
      if (piece.zone === 'home') {
        currentTrip = null;
        slice.tripId = null;
        slice.chapterId = 'base';
        homeSlices.push(slice);
      } else {
        if (!currentTrip) {
          currentTrip = {
            id: `trip-${trips.length + 1}`,
            index: trips.length + 1,
            chapterIds: [],
            sliceIds: [],
          };
          trips.push(currentTrip);
        }
        slice.tripId = currentTrip.id;
        slice.chapterIndex = awaySlices.length;
        slice.chapterId = `stop-${awaySlices.length + 1}`;
        currentTrip.chapterIds.push(slice.chapterId);
        currentTrip.sliceIds.push(slice.trailId);
        awaySlices.push(slice);
      }
      globalSlices.push(slice);
    }
  }

  for (const trip of trips) {
    const slices = awaySlices.filter((s) => s.tripId === trip.id);
    trip.startDate = slices[0].startDateKey;
    trip.endDate = slices[slices.length - 1].endDateKey;
    trip.startMs = slices[0].startMs;
    trip.endMs = slices[slices.length - 1].endMs;
  }

  const chapters = [];
  const hasBase = homeSlices.length > 0;
  const hasAway = awaySlices.length > 0;
  const noTrails = !hasBase && !hasAway;

  const includeOverview = hasAway && ((hasBase && hasAway) || awaySlices.length > 1);

  if (noTrails) {
    // Visits/activities without usable path geometry still deserve a recap.
    const visitCoords = selection.visits.map((v) => [v.lon, v.lat]);
    const bounds = padBounds(
      boundsFromCoords(visitCoords) ?? overallBounds,
      0.02,
    );
    const cam = cameraForBounds(bounds, { width, height, padding, maxZoom: 13.5 });
    chapters.push({
      id: 'stays',
      kind: 'stays',
      tripId: null,
      dateStart: selection.bounds.startDate,
      dateEnd: selection.bounds.endDate,
      bounds,
      camera: cam,
      steps: [],
      rawHoldMs: 2100,
      drawMs: 0,
    });
    chapters.push({
      id: 'outro',
      kind: 'outro',
      tripId: null,
      dateStart: selection.bounds.startDate,
      dateEnd: selection.bounds.endDate,
      bounds,
      camera: cam,
      steps: [],
      rawTransitionMs: 0,
      rawHoldMs: 1800,
      rawDrawMs: 0,
    });
    assignTimings(chapters, { options, fps, steps: 0 });
    return {
      chapters,
      trips,
      overallBounds,
      baseAnchor,
      homeSource,
      nearLabel,
      baseRadiusKm,
      focusRadiusKm,
      homeSlices,
      awaySlices,
      noTrails: true,
      padding,
      maxZoom,
    };
  }

  if (includeOverview) {
    const overviewBounds = padBounds(overallBounds, 0.01);
    const overviewCam = cameraForBounds(overviewBounds, {
      width,
      height,
      padding,
      maxZoom: Math.min(11.5, maxZoom),
    });
    chapters.push({
      id: 'overview',
      kind: 'overview',
      tripId: null,
      dateStart: selection.bounds.startDate,
      dateEnd: selection.bounds.endDate,
      bounds: overviewBounds,
      camera: overviewCam,
      steps: [],
      rawTransitionMs: 0,
      rawHoldMs: 3800,
      rawDrawMs: 0,
    });
  }

  if (hasBase) {
    const focusedSlices = focusHomeSlices(homeSlices, baseAnchor, focusRadiusKm);
    const baseBounds = padBounds(boundsOfSlices(focusedSlices), 0.012);
    const baseCam = cameraForBounds(baseBounds, {
      width,
      height,
      padding,
      maxZoom: Math.min(14.2, maxZoom),
    });
    const steps = focusedSlices.map((slice, i) => sliceToGroundStep(slice, `base-step-${i + 1}`));
    const points = steps.reduce((sum, s) => sum + s.pointCount, 0);
    const km = steps.reduce((sum, s) => sum + s.lengthKm, 0);
    const drawMs = clamp(1400 + Math.sqrt(points) * 42 + Math.sqrt(km) * 26, 2200, 6500);
    chapters.push({
      id: 'base',
      kind: 'base',
      tripId: null,
      dateStart: homeSlices[0].startDateKey,
      dateEnd: homeSlices[homeSlices.length - 1].endDateKey,
      bounds: baseBounds,
      camera: baseCam,
      steps,
      rawDrawMs: drawMs,
      rawHoldMs: 700,
    });
  }

  if (hasAway) {
    const homeChaptersDrawn = hasBase;
    let arcCounter = 0;
    for (let i = 0; i < awaySlices.length; i += 1) {
      const slice = awaySlices[i];
      const globalIndex = globalSlices.indexOf(slice);
      const prev = globalIndex > 0 ? globalSlices[globalIndex - 1] : null;
      const next = globalIndex >= 0 && globalIndex < globalSlices.length - 1 ? globalSlices[globalIndex + 1] : null;
      const steps = [];

      if (prev && prev.chapterId !== slice.chapterId) {
        const km = haversineCoordKm(prev.endCoord, slice.startCoord);
        if (km >= 40) {
          const sign = arcCounter % 2 === 0 ? 1 : -1;
          arcCounter += 1;
          const arc = buildArcStep({
            id: `${slice.chapterId}-arc-in`,
            from: prev.endCoord,
            to: slice.startCoord,
            fromDate: prev.endDateKey,
            toDate: slice.startDateKey,
            curvature: 0.15 * sign,
            existingKm: km,
          });
          if (arc) {
            arc.weight = stepWeight(arc);
            steps.push(arc);
          }
        }
      }

      steps.push(sliceToGroundStep(slice, `${slice.chapterId}-ground`));

      // Return arcs to a home slice are drawn at the end of the away chapter;
      // arcs to another away chapter become that chapter's opening arc.
      if (next && next.zone === 'home' && (hasBase || !homeChaptersDrawn)) {
        const km = haversineCoordKm(slice.endCoord, next.startCoord);
        if (km >= 40) {
          const sign = arcCounter % 2 === 0 ? 1 : -1;
          arcCounter += 1;
          const arc = buildArcStep({
            id: `${slice.chapterId}-arc-out`,
            from: slice.endCoord,
            to: next.startCoord,
            fromDate: slice.endDateKey,
            toDate: next.startDateKey,
            curvature: 0.15 * sign,
            existingKm: km,
          });
          if (arc) {
            arc.weight = stepWeight(arc);
            steps.push(arc);
          }
        }
      }

      const bounds = padBounds(boundsFromCoords(slice.coords), 0.008);
      const cam = cameraForBounds(bounds, { width, height, padding, maxZoom });
      const points = slice.pointCount;
      const drawMs = clamp(1000 + Math.sqrt(points) * 55 + Math.sqrt(slice.lengthKm) * 30, 1300, 2600);
      chapters.push({
        id: slice.chapterId,
        kind: 'stop',
        tripId: slice.tripId,
        tripIndex: trips.find((t) => t.id === slice.tripId)?.index ?? 1,
        dateStart: slice.startDateKey,
        dateEnd: slice.endDateKey,
        bounds,
        camera: cam,
        steps,
        slice,
        rawDrawMs: drawMs,
        rawHoldMs: 380,
      });
    }
  }

  // Outro always pulls back to the overview framing and lets the totals settle.
  const outroBounds = padBounds(overallBounds, 0.01);
  const outroCam = cameraForBounds(outroBounds, {
    width,
    height,
    padding,
    maxZoom: Math.min(11.5, maxZoom),
  });
  chapters.push({
    id: 'outro',
    kind: 'outro',
    tripId: null,
    dateStart: selection.bounds.startDate,
    dateEnd: selection.bounds.endDate,
    bounds: outroBounds,
    camera: outroCam,
    steps: [],
    rawTransitionMs: 0,
    rawHoldMs: 1300,
    rawDrawMs: 0,
  });

  assignTransitions(chapters);
  assignTimings(chapters, { options, fps });
  return {
    chapters,
    trips,
    overallBounds,
    baseAnchor,
    homeSource,
    nearLabel,
    baseRadiusKm,
    focusRadiusKm,
    homeSlices,
    awaySlices,
    noTrails: false,
    padding,
    maxZoom,
  };
}

function haversineCoordKm(a, b) {
  // Local import avoided at top to keep tree simple; same formula as timeline/geo.
  const R = 6371.0088;
  const toRad = Math.PI / 180;
  const lat1 = a[1] * toRad;
  const lat2 = b[1] * toRad;
  const dLat = lat2 - lat1;
  const dLon = (b[0] - a[0]) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function assignTransitions(chapters) {
  for (let i = 0; i < chapters.length; i += 1) {
    const chapter = chapters[i];
    if (i === 0) {
      chapter.rawTransitionMs = 0;
      continue;
    }
    const prev = chapters[i - 1];
    const sameCamera = cameraEquals(prev.camera, chapter.camera, 1e-4);
    if (chapter.kind === 'outro') {
      chapter.rawTransitionMs = sameCamera ? 0 : 2100;
      chapter.rawHoldMs = 1300;
      continue;
    }
    if (chapter.kind === 'base') {
      chapter.rawTransitionMs = prev.kind === 'overview' && !sameCamera ? 1300 : 0;
      continue;
    }
    if (chapter.kind === 'stop') {
      let ms;
      if (prev.kind === 'overview') ms = 1450;
      else if (prev.kind === 'base') ms = 1300;
      else if (chapter.tripId && chapter.tripId === prev.tripId) ms = 850;
      else ms = 1150;
      if (sameCamera) ms = 550;
      chapter.rawTransitionMs = ms;
      continue;
    }
    chapter.rawTransitionMs = 0;
  }
}

function assignTimings(chapters, { options, fps, steps = 0 }) {
  for (const chapter of chapters) {
    chapter.rawDurationMs =
      (chapter.rawTransitionMs ?? 0) + (chapter.rawDrawMs ?? 0) + (chapter.rawHoldMs ?? 0);
  }
  const autoTotalMs = chapters.reduce((sum, c) => sum + c.rawDurationMs, 0);
  let targetMs;
  let autoDuration = true;
  if (options.durationSec != null) {
    const frameCount = Math.max(1, Math.round(options.durationSec * fps));
    targetMs = Math.round((frameCount / fps) * 1000);
    autoDuration = false;
  } else {
    const frameCount = Math.max(1, Math.round((autoTotalMs / 1000) * fps));
    targetMs = Math.round((frameCount / fps) * 1000);
  }
  const scale = targetMs / autoTotalMs;
  const durations = chapters.map((c) => Math.max(1, Math.round(c.rawDurationMs * scale)));
  let sum = durations.reduce((a, b) => a + b, 0);
  durations[durations.length - 1] += targetMs - sum;

  let cursor = 0;
  chapters.forEach((chapter, index) => {
    const duration = durations[index];
    const startMs = cursor;
    const endMs = startMs + duration;
    cursor = endMs;
    chapter.startMs = startMs;
    chapter.endMs = endMs;
    chapter.durationMs = duration;

    const rawTrans = chapter.rawTransitionMs ?? 0;
    const rawHold = chapter.rawHoldMs ?? 0;
    const hasSteps = chapter.steps.length > 0;
    let transitionMs = Math.min(Math.round(rawTrans * scale), Math.floor(duration * 0.45));
    let holdMs = Math.min(Math.round(rawHold * scale), Math.floor(duration * 0.25));
    if (chapter.kind === 'overview' || chapter.kind === 'stays') {
      transitionMs = Math.min(transitionMs, Math.floor(duration * 0.4));
      holdMs = 0;
    }
    if (chapter.kind === 'outro') {
      holdMs = Math.max(0, duration - transitionMs);
    }
    if (!hasSteps && chapter.kind === 'overview') {
      chapter.drawStartMs = startMs + transitionMs;
      chapter.drawEndMs = startMs + transitionMs;
    } else if (!hasSteps) {
      chapter.drawStartMs = startMs + transitionMs;
      chapter.drawEndMs = startMs + transitionMs;
    } else {
      const drawStartMs = startMs + transitionMs;
      const drawEndMs = Math.max(drawStartMs + 1, endMs - holdMs);
      chapter.drawStartMs = drawStartMs;
      chapter.drawEndMs = drawEndMs;
    }
    chapter.transitionMs = transitionMs;
    chapter.holdMs = holdMs;
  });

  return {
    autoDuration,
    targetMs,
    autoTotalMs,
    scale,
    fps,
  };
}

export { cameraForBounds, haversineCoordKm };
