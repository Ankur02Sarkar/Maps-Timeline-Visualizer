import { haversineKm } from '../timeline/geo.js';

/**
 * Seconds per hour helper kept local so trace splitting rules are easy to read.
 */
const HOUR_MS = 3_600_000;

/**
 * A jump is treated as a teleport (flight / missing-data transfer) rather than a
 * ground trail when it is far enough and either fast or separated by a time gap.
 * This prevents flight-sized jumps being drawn as roads.
 */
export function isTeleportJump(prev, next) {
  const km = haversineKm(prev, next);
  const hours = Math.max(0, (next.ms - prev.ms) / HOUR_MS);
  if (km < 80) return { teleport: false, km, hours };
  const speedKmh = hours > 0 ? km / hours : Infinity;
  const teleport = hours > 3 || speedKmh > 300;
  return {
    teleport,
    km,
    hours,
    speedKmh,
    reason: teleport ? (speedKmh > 300 ? 'implausible-speed' : 'time-gap') : null,
  };
}

function samePosition(a, b) {
  return a.lat === b.lat && a.lon === b.lon;
}

/**
 * Turn normalised timelinePath points into continuous ground trails.
 * Teleports split the trace and are returned separately so the planner can draw
 * them as dashed transit arcs instead of ground routes.
 */
export function buildTrace(selection, options = {}) {
  const gapLimitMs = options.gapHours ? options.gapHours * HOUR_MS : null;
  const points = [...selection.pathPoints].sort(
    (a, b) => a.ms - b.ms || a.segmentIndex - b.segmentIndex,
  );
  if (!points.length) {
    return { trails: [], teleports: [], totalLengthKm: 0, bounds: null };
  }

  const trails = [];
  const teleports = [];
  let run = [];
  let lastKept = null;
  let lastRaw = null;

  const finishRun = () => {
    if (run.length < 2) {
      run = [];
      return;
    }
    const coords = run.map((p) => [roundLon(p.lon), roundLat(p.lat)]);
    let lengthKm = 0;
    for (let i = 1; i < run.length; i += 1) lengthKm += haversineKm(run[i - 1], run[i]);
    if (lengthKm < 0.005) {
      run = [];
      return;
    }
    trails.push({
      id: `trail-${trails.length}`,
      kind: 'ground',
      coords,
      times: run.map((p) => p.ms),
      dates: run.map((p) => p.dateKey),
      lengthKm: Number(lengthKm.toFixed(4)),
      startKm: 0,
      endKm: 0,
      startMs: run[0].ms,
      endMs: run[run.length - 1].ms,
      startDateKey: run[0].dateKey,
      endDateKey: run[run.length - 1].dateKey,
      pointCount: run.length,
    });
    run = [];
  };

  for (const p of points) {
    if (lastRaw) {
      const jump = isTeleportJump(lastRaw, p);
      const gapBreak = gapLimitMs != null && p.ms - lastRaw.ms > gapLimitMs;
      if (jump.teleport || gapBreak) {
        finishRun();
        if (jump.teleport && !options.suppressTeleports) {
          teleports.push({
            id: `teleport-${teleports.length}`,
            from: { lat: lastRaw.lat, lon: lastRaw.lon, ms: lastRaw.ms, dateKey: lastRaw.dateKey },
            to: { lat: p.lat, lon: p.lon, ms: p.ms, dateKey: p.dateKey },
            km: Number(jump.km.toFixed(2)),
            hours: Number(jump.hours.toFixed(2)),
            reason: jump.reason,
            afterTrailId: trails.length ? trails[trails.length - 1].id : null,
          });
        }
        lastKept = null;
      }
    }

    // Repeated stationary fixes add no geometry; keep the first and move on.
    if (!lastKept || !samePosition(lastKept, p)) {
      run.push(p);
      lastKept = p;
    }
    lastRaw = p;
  }
  finishRun();

  let cumulative = 0;
  for (const trail of trails) {
    trail.startKm = Number(cumulative.toFixed(4));
    cumulative += trail.lengthKm;
    trail.endKm = Number(cumulative.toFixed(4));
    trail.startProgress = 0;
    trail.endProgress = 0;
  }
  const totalLengthKm = cumulative;
  if (totalLengthKm > 0) {
    for (const trail of trails) {
      trail.startProgress = trail.startKm / totalLengthKm;
      trail.endProgress = trail.endKm / totalLengthKm;
    }
  }

  return {
    trails,
    teleports,
    totalLengthKm: Number(totalLengthKm.toFixed(4)),
    bounds: boundsOfPoints(points),
  };
}

function roundLat(v) {
  return Number(v.toFixed(6));
}
function roundLon(v) {
  return Number(v.toFixed(6));
}

function boundsOfPoints(points) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const p of points) {
    if (p.lon < west) west = p.lon;
    if (p.lon > east) east = p.lon;
    if (p.lat < south) south = p.lat;
    if (p.lat > north) north = p.lat;
  }
  return Number.isFinite(west) ? [west, south, east, north] : null;
}
