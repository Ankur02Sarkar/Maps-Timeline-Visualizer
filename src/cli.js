import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDataset, datasetSummary } from './timeline/parse.js';
import { resolvePeriod, selectPeriod } from './timeline/select.js';
import { buildPlan } from './planner/plan.js';
import { captureStill, captureVideo } from './render/capture.js';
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

export function planSummary(plan) {
  return {
    period: {
      label: plan.meta.periodLabel,
      startDate: plan.source.startDate,
      endDate: plan.source.endDate,
    },
    video: {
      width: plan.meta.width,
      height: plan.meta.height,
      fps: plan.meta.fps,
      durationMs: plan.meta.durationMs,
      frames: plan.meta.frameCount,
    },
    title: plan.meta.title,
    subtitle: plan.meta.subtitle,
    basemap: plan.meta.basemap,
    attribution: plan.meta.attribution,
    stats: plan.stats,
    timing: plan.timing,
    camera: plan.camera,
    route: {
      trails: plan.route.trails.length,
      teleports: plan.route.teleports.length,
      totalLengthKm: plan.route.totalLengthKm,
    },
    chapters: plan.chapters.map((c) => ({
      id: c.id,
      title: c.title,
      startMs: c.startMs,
      endMs: c.endMs,
      bounds: c.camera?.bounds ?? null,
    })),
    labels: plan.labels.map((l) => ({ id: l.id, text: l.text, revealProgress: l.revealProgress })),
    teleports: plan.route.teleports,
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
  const selection = selectPeriod(dataset, period);
  const isPreview = Boolean(opts.preview);

  const size = parseSize(opts.size ?? (isPreview ? '540x960' : '1080x1920'));
  const fps = opts.fps != null ? parseIntOption(opts.fps, '--fps', { min: 12, max: 60 }) : isPreview ? 24 : 30;
  const durationSec =
    opts.duration != null ? parseNumberOption(opts.duration, '--duration', { min: 3, max: 180 }) : undefined;
  const units = opts.units ?? 'km';
  const basemap = opts.basemap ?? 'openfreemap';

  let plan;
  try {
    plan = buildPlan(selection, {
      dataset,
      width: size.width,
      height: size.height,
      fps,
      durationSec,
      title: opts.title,
      units,
      labels: opts.labels !== false,
      basemap,
    });
  } catch (error) {
    throw new Error(error.message);
  }
  plan.meta.preview = isPreview;

  const summary = datasetSummary(dataset);
  console.log(
    `Timeline: ${fmtInt(summary.segments)} segments · ${fmtInt(summary.pathPoints)} path points · ${summary.range.startDateKey} → ${summary.range.endDateKey}`,
  );
  console.log(
    `Selection: ${period.label} (${period.startDate} → ${period.endDate}) · ${describeSelection(selection)}`,
  );
  console.log(
    `Journey: ${plan.route.trails.length} ground trails · ${plan.route.teleports.length} transit gaps · ${formatDistanceValue(plan.stats.distanceKm, units)} ${units} recorded · ${plan.stats.days} days · ${plan.stats.places} places`,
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

  console.log(
    `Video: ${size.width}x${size.height} @ ${fps} fps · ${(plan.meta.durationMs / 1000).toFixed(1)} s (${plan.meta.frameCount} frames)${isPreview ? ' · preview' : ''}`,
  );
  console.log(`Rendering with Chrome + FFmpeg → ${outPath}`);

  let lastReported = -1;
  const result = await captureVideo(plan, {
    outPath,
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
  console.log(
    `Wrote ${outPath} · ${size.width}x${size.height} · ${(p.durationSec ?? 0).toFixed(2)} s · ${p.codec}/${p.pixelFormat} · ${(p.sizeBytes / 1_048_576).toFixed(1)} MB · rendered in ${result.elapsedSec.toFixed(1)} s`,
  );
  return 0;
}
