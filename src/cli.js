import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDataset, datasetSummary } from './timeline/parse.js';
import { resolvePeriod, selectPeriod } from './timeline/select.js';
import { buildPlan } from './planner/plan.js';
import { resolveGeocodeRequests, resolveNearPlace } from './planner/geocode.js';
import { filterSelectionByRadius, selectionRecordCount } from './timeline/filter.js';
import { captureStill, captureVideo, validateMusicFile } from './render/capture.js';
import {
  HELP_TEXT,
  parseArgs,
  parseNumberOption,
  parseIntOption,
  parseSize,
} from './cli/args.js';
import { formatDistanceValue } from './timeline/geo.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));

function fmtInt(n) {
  return Number(n).toLocaleString('en-US');
}

function describeSelection(selection) {
  return `${fmtInt(selection.pathPoints.length)} path points, ${fmtInt(selection.visits.length)} visits, ${fmtInt(selection.activities.length)} activities`;
}

function chapterSummary(chapter) {
  return {
    id: chapter.id,
    kind: chapter.kind,
    title: chapter.title,
    tripId: chapter.tripId,
    dateStart: chapter.dateStart,
    dateEnd: chapter.dateEnd,
    startMs: chapter.startMs,
    endMs: chapter.endMs,
    transitionMs: chapter.transitionMs,
    drawStartMs: chapter.drawStartMs,
    drawEndMs: chapter.drawEndMs,
    steps: chapter.steps.map((s) =>
      s.type === 'arc'
        ? { id: s.id, type: 'arc', km: s.km, fromDate: s.fromDate, toDate: s.toDate }
        : {
            id: s.id,
            type: 'ground',
            km: s.lengthKm,
            points: s.pointCount,
            startDate: s.startDateKey,
            endDate: s.endDateKey,
          },
    ),
    camera: chapter.camera,
  };
}

export function planSummary(plan) {
  return {
    period: {
      label: plan.meta.periodLabel,
      startDate: plan.source.startDate,
      endDate: plan.source.endDate,
      near: plan.source.near,
    },
    video: {
      width: plan.meta.width,
      height: plan.meta.height,
      fps: plan.meta.fps,
      durationMs: plan.meta.durationMs,
      autoDuration: plan.meta.autoDuration,
      frames: plan.meta.frameCount,
    },
    title: plan.meta.title,
    subtitle: plan.meta.subtitle,
    basemap: plan.meta.basemap,
    attribution: plan.meta.attribution,
    stats: plan.stats,
    camera: plan.camera,
    trips: plan.trips.map((t) => ({
      id: t.id,
      index: t.index,
      title: t.title,
      startDate: t.startDate,
      endDate: t.endDate,
      chapters: t.chapterIds,
    })),
    chapters: plan.chapters.map(chapterSummary),
    route: plan.route,
    labels: plan.labels.map((l) => ({
      id: l.id,
      chapterId: l.chapterId,
      text: l.text,
      tone: l.tone,
      revealProgress: l.revealProgress,
    })),
    labelRequests: plan.labelRequests,
  };
}

export async function runCli(argv, { cwd = process.cwd() } = {}) {
  const { opts, input } = parseArgs(argv);

  if (opts.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }
  if (opts.version) {
    process.stdout.write(`${PKG.version}\n`);
    return 0;
  }
  if (!input) {
    throw new Error('Missing Timeline.json path. Run "recap --help" for usage.');
  }

  const inputPath = path.resolve(cwd, input);
  const dataset = loadDataset(inputPath);
  const period = resolvePeriod(dataset, opts);
  let selection = selectPeriod(dataset, period);
  let near = null;
  if (opts.near != null || opts.radius != null) {
    const radiusKm =
      opts.radius != null
        ? parseNumberOption(opts.radius, '--radius', { min: 1, max: 2000 })
        : 50;
    const nearValue = opts.near ?? 'HOME';
    const place = await resolveNearPlace(nearValue, dataset, {
      log: (line) => console.log(line),
    });
    selection = filterSelectionByRadius(selection, place.center, radiusKm);
    if (selectionRecordCount(selection) === 0) {
      throw new Error(
        `No Timeline records in ${period.label} within ${radiusKm} km of ${place.label}. Try a larger --radius or a different period.`,
      );
    }
    selection.near = { label: place.label, center: place.center, radiusKm };
    near = selection.near;
  }
  const isPreview = Boolean(opts.preview);

  const size = parseSize(opts.size ?? (isPreview ? '540x960' : '1080x1920'));
  const fps = opts.fps != null ? parseIntOption(opts.fps, '--fps', { min: 12, max: 60 }) : isPreview ? 24 : 30;
  const durationSec =
    opts.duration != null ? parseNumberOption(opts.duration, '--duration', { min: 3, max: 180 }) : undefined;
  const units = opts.units ?? 'km';
  const basemap = opts.basemap ?? 'openfreemap';
  if (basemap !== 'openfreemap' && basemap !== 'carto') {
    throw new Error(`Unknown --basemap "${basemap}". Use openfreemap or carto.`);
  }
  if (basemap === 'carto' && !process.env.CARTO_API_KEY) {
    console.log(
      'Note: CARTO_API_KEY is not set. CARTO vector styles load without a key today, but a free key is recommended: https://carto.com/basemaps/apikey/',
    );
  }

  const planOptions = {
    dataset,
    width: size.width,
    height: size.height,
    fps,
    durationSec,
    title: opts.title,
    units,
    labels: opts.labels !== false,
    basemap,
    cartoKey: process.env.CARTO_API_KEY,
  };

  let plan;
  try {
    plan = buildPlan(selection, planOptions);
  } catch (error) {
    throw new Error(error.message);
  }

  if (opts.labels !== false && plan.labelRequests.length > 0) {
    const { names } = await resolveGeocodeRequests(plan.labelRequests, {
      log: (line) => console.log(line),
    });
    plan = buildPlan(selection, { ...planOptions, names });
  }
  plan.meta.preview = isPreview;

  const summary = datasetSummary(dataset);
  console.log(
    `Timeline: ${fmtInt(summary.segments)} segments · ${fmtInt(summary.pathPoints)} path points · ${summary.range.startDateKey} → ${summary.range.endDateKey}`,
  );
  console.log(
    `Selection: ${period.label} (${period.startDate} → ${period.endDate}) · ${describeSelection(selection)}`,
  );
  if (near) {
    console.log(
      `Near: within ${near.radiusKm} km of ${near.label} (${near.center.lat.toFixed(4)}, ${near.center.lon.toFixed(4)})`,
    );
  }
  console.log(
    `Journey: ${fmtInt(plan.route.trailCount)} ground trails · ${plan.route.arcs.length} transit arcs · ${formatDistanceValue(plan.stats.distanceKm, units)} ${units} recorded · ${plan.stats.days} days · ${plan.stats.places} places`,
  );
  console.log(
    `Chapters: ${plan.chapters.length} · ${plan.trips.length} trip${plan.trips.length === 1 ? '' : 's'} · ${(plan.meta.durationMs / 1000).toFixed(1)} s ${plan.meta.autoDuration ? 'auto' : 'requested'}`,
  );

  if (opts.inspect) {
    console.log(JSON.stringify(planSummary(plan), null, 2));
    return 0;
  }

  if (opts.still != null) {
    const timeSec = parseNumberOption(opts.still, '--still', {
      min: 0,
      max: plan.meta.durationMs / 1000,
    });
    let outPath;
    if (opts.out) {
      outPath = path.resolve(cwd, opts.out);
      if (!/\.(png|jpg|jpeg)$/i.test(outPath)) {
        throw new Error('With --still, --out must end in .png (or .jpg).');
      }
    } else {
      outPath = path.resolve(
        cwd,
        'out',
        `recap-${period.slug}${isPreview ? '-preview' : ''}-${String(timeSec).replace('.', '_')}s.png`,
      );
    }
    console.log(`Still: ${size.width}x${size.height} at ${timeSec.toFixed(2)} s`);
    const startedAt = Date.now();
    const result = await captureStill(plan, {
      timeSec,
      outPath,
      log: (line) => console.log(line),
    });
    console.log(`Wrote ${outPath} (${fmtInt(result.bytes)} bytes) in ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
    return 0;
  }

  let outPath;
  if (opts.out) {
    outPath = path.resolve(cwd, opts.out);
    if (!/\.mp4$/i.test(outPath)) throw new Error('--out must end in .mp4.');
  } else {
    outPath = path.resolve(cwd, 'out', `recap-${period.slug}${isPreview ? '-preview' : ''}.mp4`);
  }

  let musicPath = null;
  if (opts.music && String(opts.music).toLowerCase() !== 'none') {
    musicPath = path.resolve(cwd, opts.music);
    validateMusicFile(musicPath);
  }

  console.log(
    `Video: ${size.width}x${size.height} @ ${fps} fps · ${(plan.meta.durationMs / 1000).toFixed(1)} s (${plan.meta.frameCount} frames)${isPreview ? ' · preview' : ''}`,
  );
  if (musicPath) {
    console.log(`Audio: ${path.basename(musicPath)} (looped, trimmed and faded to the video length)`);
  }
  console.log(`Rendering with Chrome + FFmpeg → ${outPath}`);

  let lastReported = -1;
  const result = await captureVideo(plan, {
    outPath,
    musicPath,
    log: (line) => console.log(line),
    onProgress: ({ frame, frameCount, percent, elapsedSec }) => {
      const bucket = Math.floor(percent / 10);
      if (bucket > lastReported && percent < 100) {
        lastReported = bucket;
        const speed = (frame + 1) / Math.max(0.001, elapsedSec);
        const remaining = (frameCount - frame - 1) / Math.max(0.001, speed);
        console.log(
          `  ${String(percent).padStart(3, ' ')}% · ${fmtInt(frame + 1)}/${fmtInt(frameCount)} frames · ${elapsedSec.toFixed(1)} s elapsed · ~${Math.max(1, Math.round(remaining))} s left`,
        );
      }
    },
  });

  const p = result.probe;
  const audioLabel = p.hasAudio ? ` + ${p.audioCodec} audio` : '';
  console.log(
    `Wrote ${outPath} · ${size.width}x${size.height} · ${(p.durationSec ?? 0).toFixed(2)} s · ${p.codec}/${p.pixelFormat}${audioLabel} · ${(p.sizeBytes / 1_048_576).toFixed(1)} MB · rendered in ${result.elapsedSec.toFixed(1)} s`,
  );
  return 0;
}
