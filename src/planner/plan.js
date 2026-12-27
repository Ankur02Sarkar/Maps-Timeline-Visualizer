import { kmToMiles } from '../timeline/geo.js';
import { buildTrace } from '../journey/trace.js';
import { computeStats } from '../journey/stats.js';
import { buildChapterPlan, DEFAULT_MAX_ZOOM, defaultPadding } from './chapters.js';
import { buildLabelPlan } from './labels.js';

export const BASEMAPS = {
  openfreemap: {
    name: 'OpenFreeMap Positron',
    styleUrl: () => 'https://tiles.openfreemap.org/styles/positron',
    attribution: 'OpenFreeMap © OpenMapTiles · Data from OpenStreetMap',
  },
  carto: {
    name: 'CARTO Positron',
    styleUrl: (cartoKey) =>
      `https://basemaps.cartocdn.com/gl/positron-gl-style/style.json${cartoKey ? `?key=${encodeURIComponent(cartoKey)}` : ''}`,
    attribution: '© OpenStreetMap contributors © CARTO',
  },
};

const VALID_UNITS = new Set(['km', 'mi']);

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function emptyLabelPlan(chapterPlan) {
  const chapterTexts = {};
  for (const chapter of chapterPlan.chapters) {
    chapterTexts[chapter.id] = { chipTitle: null, placeNames: [] };
  }
  const tripTexts = {};
  for (const trip of chapterPlan.trips) {
    tripTexts[trip.id] = {
      title: `Trip ${trip.index} · ${trip.startDate} → ${trip.endDate}`,
      placeNames: [],
    };
  }
  return { labels: [], labelRequests: [], chapterTexts, tripTexts };
}

function cleanStep(step) {
  if (step.type === 'arc') {
    return {
      id: step.id,
      type: 'arc',
      from: step.from,
      to: step.to,
      coords: step.coords,
      lengthKm: step.lengthKm,
      km: step.km,
      fromDate: step.fromDate,
      toDate: step.toDate,
      reason: step.reason,
      weight: Number(step.weight.toFixed(4)),
    };
  }
  return {
    id: step.id,
    type: 'ground',
    trailId: step.trailId,
    coords: step.coords,
    times: step.times,
    dates: step.dates,
    lengthKm: step.lengthKm,
    pointCount: step.pointCount,
    startMs: step.startMs,
    endMs: step.endMs,
    startDateKey: step.startDateKey,
    endDateKey: step.endDateKey,
    weight: Number(step.weight.toFixed(4)),
  };
}

/**
 * Compose the deterministic render plan: chapters, cameras, steps, timing,
 * labels and summary stats. Pass `names` (geocodeKey -> short name) to attach
 * reverse-geocoded place labels; call once without names to read
 * `plan.labelRequests`.
 */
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
    throw new Error(
      `Unknown --basemap "${basemapKey}". Use one of: ${Object.keys(BASEMAPS).join(', ')}.`,
    );
  }
  const styleUrl =
    basemapKey === 'carto'
      ? basemap.styleUrl(options.cartoKey ?? process.env.CARTO_API_KEY ?? '')
      : basemap.styleUrl();
  if (options.durationSec != null) {
    const d = Number(options.durationSec);
    if (!Number.isFinite(d) || d < 3 || d > 180) {
      throw new Error(`Invalid duration. Use between 3 and 180 seconds (got ${options.durationSec}).`);
    }
  }
  if (width * 16 !== height * 9) {
    throw new Error(`Unsupported output size ${width}x${height}. Timeline recap videos are always 9:16.`);
  }
  const dataset = options.dataset;
  if (!dataset) throw new Error('buildPlan requires options.dataset for frequent-place labels.');

  const period = selection.period;
  // A --near selection has already dropped points outside the circle, so
  // reconnect only continuous local movement: split at long pauses and never
  // draw transit arcs between unrelated days in the same city.
  const trace = buildTrace(
    selection,
    selection.near ? { gapHours: 4, suppressTeleports: true } : undefined,
  );
  const stats = computeStats(selection, trace);
  const padding = defaultPadding(width, height);

  const focus = options.focus ?? (selection.near?.center ? selection.near : null);
  const chapterPlan = buildChapterPlan(selection, trace, dataset, {
    width,
    height,
    fps,
    padding,
    maxZoom: options.maxZoom ?? DEFAULT_MAX_ZOOM,
    durationSec: options.durationSec,
    focus,
  });
  const labelPlan = options.labels === false
    ? emptyLabelPlan(chapterPlan)
    : buildLabelPlan({
        selection,
        dataset,
        chapterPlan,
        names: options.names ?? {},
      });

  const chapters = chapterPlan.chapters.map((chapter) => {
    const meta = labelPlan.chapterTexts[chapter.id] ?? { chipTitle: null, placeNames: [] };
    return {
      id: chapter.id,
      kind: chapter.kind,
      tripId: chapter.tripId ?? null,
      tripIndex: chapter.tripIndex ?? null,
      title: meta.chipTitle,
      chipTitle: meta.chipTitle,
      placeNames: meta.placeNames,
      dateStart: chapter.dateStart,
      dateEnd: chapter.dateEnd,
      startMs: chapter.startMs,
      endMs: chapter.endMs,
      durationMs: chapter.durationMs,
      transitionMs: chapter.transitionMs,
      holdMs: chapter.holdMs,
      drawStartMs: chapter.drawStartMs,
      drawEndMs: chapter.drawEndMs,
      camera: {
        center: chapter.camera.center,
        zoom: chapter.camera.zoom,
        bounds: chapter.camera.bounds,
      },
      steps: chapter.steps.map(cleanStep),
    };
  });

  const durationMs = chapters.length ? chapters[chapters.length - 1].endMs : 0;
  const frameCount = Math.round((durationMs / 1000) * fps);
  const trips = chapterPlan.trips.map((trip) => {
    const text = labelPlan.tripTexts[trip.id];
    return {
      id: trip.id,
      index: trip.index,
      title: text?.title ?? `Trip ${trip.index}`,
      startDate: trip.startDate,
      endDate: trip.endDate,
      startMs: trip.startMs,
      endMs: trip.endMs,
      chapterIds: trip.chapterIds,
      placeNames: text?.placeNames ?? [],
    };
  });

  const allSteps = chapters.flatMap((c) => c.steps);
  const groundSteps = allSteps.filter((s) => s.type === 'ground');
  const arcSteps = allSteps.filter((s) => s.type === 'arc');
  const overviewChapter = chapters.find((c) => c.kind === 'overview') ?? null;

  const distanceValue = units === 'mi' ? kmToMiles(stats.distanceKm) : stats.distanceKm;
  const statsBits = [];
  if (stats.days > 0) statsBits.push(plural(stats.days, 'day'));
  if (stats.places > 0) statsBits.push(plural(stats.places, 'place'));

  return {
    version: 2,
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
      autoDuration: options.durationSec == null,
      basemap: basemapKey,
      basemapStyleUrl: styleUrl,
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
    camera: {
      padding,
      maxZoom: options.maxZoom ?? DEFAULT_MAX_ZOOM,
      overviewBounds: chapterPlan.overallBounds,
      overviewCamera: overviewChapter?.camera ?? chapters[0]?.camera ?? null,
      homeSource: chapterPlan.homeSource,
      baseAnchor: {
        lon: Number(chapterPlan.baseAnchor.lon.toFixed(6)),
        lat: Number(chapterPlan.baseAnchor.lat.toFixed(6)),
      },
      focus: focus
        ? {
            label: focus.label ?? null,
            center: [Number(focus.center.lon.toFixed(6)), Number(focus.center.lat.toFixed(6))],
            radiusKm: focus.radiusKm,
          }
        : null,
    },
    trips,
    chapters,
    labels: labelPlan.labels.map((label) => ({
      id: label.id,
      chapterId: label.chapterId,
      kind: label.kind,
      text: label.text,
      coord: label.coord,
      tone: label.tone,
      priority: label.priority,
      revealProgress: label.revealProgress,
    })),
    labelRequests: labelPlan.labelRequests,
    route: {
      trailCount: trace.trails.length,
      teleportCount: trace.teleports.length,
      totalLengthKm: trace.totalLengthKm,
      groundSteps: groundSteps.length,
      groundStepKm: Number(groundSteps.reduce((sum, s) => sum + s.lengthKm, 0).toFixed(2)),
      arcs: arcSteps.map((s) => ({
        id: s.id,
        from: s.from,
        to: s.to,
        km: s.km,
        fromDate: s.fromDate,
        toDate: s.toDate,
      })),
    },
    source: {
      periodKind: period.kind,
      startDate: selection.bounds.startDate,
      endDate: selection.bounds.endDate,
      near: selection.near
        ? {
            label: selection.near.label ?? null,
            center: {
              lat: Number(selection.near.center.lat.toFixed(6)),
              lon: Number(selection.near.center.lon.toFixed(6)),
            },
            radiusKm: selection.near.radiusKm,
          }
        : null,
    },
  };
}
