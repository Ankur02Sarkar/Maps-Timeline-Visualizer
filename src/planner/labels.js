import { haversineKm } from '../timeline/geo.js';
import { formatDateRange } from '../timeline/select.js';
import { geocodeKey, requestZoom } from './placeKey.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function withinBounds(coord, bounds, margin = 0) {
  const lon = coord.lon ?? coord[0];
  const lat = coord.lat ?? coord[1];
  return (
    lon >= bounds[0] - margin &&
    lon <= bounds[2] + margin &&
    lat >= bounds[1] - margin &&
    lat <= bounds[3] + margin
  );
}

function shortDateRange(startDate, endDate) {
  return formatDateRange(startDate, endDate);
}

/** Greedy spatial clustering of visits, weighted by dwell time. */
export function clusterVisits(visits, radiusKm = 1.5, range = null) {
  const clusters = [];
  const rangeStart = range?.startMs ?? -Infinity;
  const rangeEnd = range?.endMs ?? Infinity;
  for (const visit of visits) {
    let cluster = clusters.find(
      (c) => haversineKm({ lat: c.lat, lon: c.lon }, visit) <= radiusKm,
    );
    if (!cluster) {
      cluster = {
        lat: visit.lat,
        lon: visit.lon,
        dwellMs: 0,
        visitCount: 0,
        firstDate: visit.startDateKey,
        lastDate: visit.endDateKey,
        firstMs: visit.startMs,
        lastMs: visit.endMs,
      };
      clusters.push(cluster);
    }
    const dwell = Math.max(
      0,
      Math.min(visit.endMs, rangeEnd) - Math.max(visit.startMs, rangeStart),
    );
    cluster.visitCount += 1;
    cluster.dwellMs += dwell;
    cluster.firstMs = Math.min(cluster.firstMs, visit.startMs);
    cluster.lastMs = Math.max(cluster.lastMs, visit.endMs);
    if (visit.startDateKey < cluster.firstDate) cluster.firstDate = visit.startDateKey;
    if (visit.endDateKey > cluster.lastDate) cluster.lastDate = visit.endDateKey;
    // Running weighted centroid.
    cluster.lat = cluster.lat + (visit.lat - cluster.lat) / cluster.visitCount;
    cluster.lon = cluster.lon + (visit.lon - cluster.lon) / cluster.visitCount;
  }
  clusters.sort((a, b) => b.dwellMs - a.dwellMs || b.visitCount - a.visitCount);
  return clusters;
}

/**
 * Progress (0..1 within the chapter's draw window) at which a windingly
 * revealed route first comes within thresholdKm of coord.
 */
export function progressNearCoord(steps, coord, thresholdKm = 0.8) {
  const totalWeight = steps.reduce((sum, s) => sum + (s.weight ?? 1), 0);
  if (totalWeight <= 0) return null;
  let cumulative = 0;
  const anchor = { lat: coord[1], lon: coord[0] };
  for (const step of steps) {
    const weight = step.weight ?? 1;
    if (step.type === 'ground' && step.coords.length >= 2) {
      const cosLat = Math.cos((anchor.lat * Math.PI) / 180);
      const n = step.coords.length;
      for (let i = 1; i < n; i += 1) {
        const a = step.coords[i - 1];
        const b = step.coords[i];
        const ax = a[0] * cosLat;
        const ay = a[1];
        const bx = b[0] * cosLat;
        const by = b[1];
        const px = anchor.lon * cosLat;
        const py = anchor.lat;
        const dx = bx - ax;
        const dy = by - ay;
        const len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1) : 0;
        const closest = { lat: ay + dy * t, lon: (ax + dx * t) / cosLat };
        if (haversineKm(closest, anchor) <= thresholdKm) {
          const inside = (i - 1 + t) / (n - 1);
          return clamp((cumulative + inside * weight) / totalWeight, 0, 0.99);
        }
      }
    }
    cumulative += weight;
  }
  return null;
}

function visitedNear(selection, anchor, radiusKm = 0.45) {
  for (const v of selection.visits) {
    if (haversineKm(v, anchor) <= radiusKm) return true;
  }
  for (const p of selection.pathPoints) {
    if (haversineKm(p, anchor) <= radiusKm) return true;
  }
  return false;
}

function requestKeyFor(requests, coord, kind) {
  const zoom = requestZoom(kind);
  const key = geocodeKey(coord, zoom);
  if (!requests.has(key)) {
    requests.set(key, {
      key,
      coord: [Number(coord[0].toFixed(5)), Number(coord[1].toFixed(5))],
      zoom,
      kind,
    });
  }
  return key;
}

/**
 * Build resolved labels, geocode requests and chapter/trip chip titles.
 * `names` maps geocodeKey -> short place name. Missing names simply hide
 * optional place labels so the CLI still works offline.
 */
export function buildLabelPlan({ selection, dataset, chapterPlan, names = {} }) {
  const chapters = chapterPlan.chapters;
  const requests = new Map();
  const labels = [];
  const chapterTexts = {};
  const tripTexts = {};
  const usedIds = new Set();
  const range = selection.bounds;

  const freq = dataset.frequentPlaces ?? [];
  const homePlace = freq.find((p) => p.label === 'HOME') ?? null;
  const workPlace = freq.find((p) => p.label === 'WORK') ?? null;
  const homeSource = chapterPlan.homeSource;
  const baseAnchor = chapterPlan.baseAnchor;
  const baseChapter = chapters.find((c) => c.kind === 'base') ?? null;
  const stopChapters = chapters.filter((c) => c.kind === 'stop');
  const staysChapter = chapters.find((c) => c.kind === 'stays') ?? null;

  const addLabel = (spec) => {
    if (usedIds.has(spec.id)) return;
    usedIds.add(spec.id);
    labels.push(spec);
  };

  /* ---------------- Base chapter (home city) ---------------- */
  if (baseChapter) {
    const baseCityKey = requestKeyFor(requests, [baseAnchor.lon, baseAnchor.lat], 'city');
    const baseCityName = names[baseCityKey] ?? null;

    const nearRegion = withinBounds(homePlace, baseChapter.bounds, 0.05);
    if (homePlace && nearRegion && (homeSource || visitedNear(selection, homePlace, 0.8))) {
      const nearProgress = progressNearCoord(baseChapter.steps, [homePlace.lon, homePlace.lat], 0.8);
      addLabel({
        id: 'home',
        chapterId: baseChapter.id,
        kind: 'home',
        text: 'Home',
        coord: [Number(homePlace.lon.toFixed(6)), Number(homePlace.lat.toFixed(6))],
        tone: 'accent',
        priority: 100,
        revealProgress: Number((nearProgress ?? 0).toFixed(4)),
      });
    }

    if (
      workPlace &&
      withinBounds(workPlace, baseChapter.bounds, 0.05) &&
      visitedNear(selection, workPlace, 0.45)
    ) {
      const nearProgress = progressNearCoord(baseChapter.steps, [workPlace.lon, workPlace.lat], 0.9);
      addLabel({
        id: 'work',
        chapterId: baseChapter.id,
        kind: 'work',
        text: 'Work',
        coord: [Number(workPlace.lon.toFixed(6)), Number(workPlace.lat.toFixed(6))],
        tone: 'white',
        priority: 90,
        revealProgress: Number(clamp(nearProgress ?? 0.12, 0.02, 0.9).toFixed(4)),
      });
    }

    const baseVisits = selection.visits.filter(
      (v) => haversineKm(v, baseAnchor) <= chapterPlan.baseRadiusKm + 12,
    );
    const clusters = clusterVisits(baseVisits, 1.5, range);
    const maxStops = baseVisits.length > 300 ? 3 : baseVisits.length > 60 ? 2 : 1;
    const special = [homePlace, workPlace].filter(Boolean);
    const acceptedNames = new Set();
    let attempts = 0;
    for (const cluster of clusters) {
      if (attempts >= maxStops) break;
      const center = { lat: cluster.lat, lon: cluster.lon };
      if (special.some((s) => haversineKm(s, center) <= 1.0)) continue;
      attempts += 1;
      const key = requestKeyFor(requests, [cluster.lon, cluster.lat], 'locality');
      const name = names[key];
      if (!name) continue;
      const normalized = name.toLowerCase();
      if (normalized === 'home' || normalized === 'work') continue;
      if (baseCityName && normalized === baseCityName.toLowerCase()) continue;
      if (acceptedNames.has(normalized)) continue;
      acceptedNames.add(normalized);
      const chosenIndex = acceptedNames.size - 1;
      const nearProgress = progressNearCoord(
        baseChapter.steps,
        [cluster.lon, cluster.lat],
        1.2,
      );
      addLabel({
        id: `base-stop-${chosenIndex + 1}`,
        chapterId: baseChapter.id,
        kind: 'stop',
        text: name,
        coord: [Number(cluster.lon.toFixed(6)), Number(cluster.lat.toFixed(6))],
        tone: chosenIndex === 0 ? 'yellow' : 'ink',
        priority: 72 - chosenIndex,
        revealProgress: Number(clamp(nearProgress ?? 0.1 + chosenIndex * 0.12, 0.02, 0.9).toFixed(4)),
      });
    }

    const hasHomeLabel = labels.some((l) => l.id === 'home');
    let chip;
    if (hasHomeLabel) chip = baseCityName ? `Home · ${baseCityName}` : 'Home';
    else chip = baseCityName ?? chapterPlan.nearLabel ?? (homeSource ? 'Home' : 'Home base');
    chapterTexts[baseChapter.id] = {
      chipTitle: chip,
      placeNames: [baseCityName].filter(Boolean),
    };
  }

  /* ---------------- Visit-only fallback chapter ---------------- */
  if (staysChapter) {
    const clusters = clusterVisits(selection.visits, 1.5, range).slice(0, 2);
    let primaryName = null;
    clusters.forEach((cluster, index) => {
      const key = requestKeyFor(requests, [cluster.lon, cluster.lat], 'city');
      const name = names[key];
      if (!name) return;
      if (index === 0) primaryName = name;
      addLabel({
        id: `stay-${index + 1}`,
        chapterId: staysChapter.id,
        kind: 'stop',
        text: name,
        coord: [Number(cluster.lon.toFixed(6)), Number(cluster.lat.toFixed(6))],
        tone: index === 0 ? 'yellow' : 'white',
        priority: 70 - index,
        revealProgress: 0,
      });
    });
    chapterTexts[staysChapter.id] = {
      chipTitle: primaryName ?? 'Places',
      placeNames: clusters.map((c, i) => (i === 0 ? primaryName : null)).filter(Boolean),
    };
  }

  /* ---------------- Away chapters ---------------- */
  for (const chapter of stopChapters) {
    const visitsHere = selection.visits.filter(
      (v) =>
        v.startDateKey <= chapter.dateEnd &&
        v.endDateKey >= chapter.dateStart &&
        withinBounds(v, chapter.bounds, 0.12),
    );
    const clusters = clusterVisits(visitsHere, 1.5, range);
    const candidateClusters = [];
    for (const cluster of clusters) {
      if (candidateClusters.length >= 3) break;
      if (candidateClusters.length && cluster.dwellMs < 2 * 60_000) continue;
      if (
        candidateClusters.some((c) => haversineKm(c, cluster) < 4) &&
        candidateClusters.length > 0
      ) {
        continue;
      }
      candidateClusters.push(cluster);
    }
    const chosenClusters = [];

    let primaryName = null;
    const placeNames = [];
    const localTexts = new Set();

    for (const cluster of candidateClusters) {
      if (localTexts.size >= 2) break;
      const key = requestKeyFor(requests, [cluster.lon, cluster.lat], 'city');
      const name = names[key];
      if (!name) continue;
      const normalized = name.toLowerCase();
      if (localTexts.has(normalized)) continue;
      localTexts.add(normalized);
      chosenClusters.push(cluster);
      if (localTexts.size === 1) primaryName = name;
      placeNames.push(name);
      const labelIndex = localTexts.size - 1;
      const near = progressNearCoord(chapter.steps, [cluster.lon, cluster.lat], 1.5);
      addLabel({
        id: `${chapter.id}-label-${labelIndex + 1}`,
        chapterId: chapter.id,
        kind: 'stop',
        text: name,
        coord: [Number(cluster.lon.toFixed(6)), Number(cluster.lat.toFixed(6))],
        tone: labelIndex === 0 ? 'yellow' : 'white',
        priority: 80 - labelIndex * 10,
        revealProgress:
          labelIndex === 0
            ? Number(Math.min(near ?? 0.04, 0.06).toFixed(4))
            : Number(clamp(near ?? 0.3, 0.05, 0.92).toFixed(4)),
      });
    }

    if (!chosenClusters.length) {
      // No visits on this leg: name the midpoint of the ground geometry.
      const ground = chapter.steps.find((s) => s.type === 'ground');
      if (ground && ground.coords.length) {
        const mid = ground.coords[Math.floor(ground.coords.length / 2)];
        const key = requestKeyFor(requests, mid, 'city');
        const name = names[key];
        if (name) {
          primaryName = name;
          placeNames.push(name);
          addLabel({
            id: `${chapter.id}-label-1`,
            chapterId: chapter.id,
            kind: 'stop',
            text: name,
            coord: [Number(mid[0].toFixed(6)), Number(mid[1].toFixed(6))],
            tone: 'yellow',
            priority: 80,
            revealProgress: 0.03,
          });
        }
      }
    }

    const trip = chapterPlan.trips.find((t) => t.id === chapter.tripId);
    let chip;
    if (trip) {
      chip = primaryName
        ? `Trip ${trip.index} · ${primaryName}`
        : `Trip ${trip.index} · ${shortDateRange(chapter.dateStart, chapter.dateEnd)}`;
    } else {
      chip = primaryName ?? shortDateRange(chapter.dateStart, chapter.dateEnd);
    }
    chapterTexts[chapter.id] = { chipTitle: chip, primaryName, placeNames };
  }

  /* ---------------- Trip titles ---------------- */
  for (const trip of chapterPlan.trips) {
    const namesInOrder = [];
    for (const chapterId of trip.chapterIds) {
      const meta = chapterTexts[chapterId];
      for (const name of meta?.placeNames ?? []) {
        if (!namesInOrder.length || namesInOrder[namesInOrder.length - 1] !== name) {
          namesInOrder.push(name);
        }
      }
    }
    const title = namesInOrder.length
      ? `Trip ${trip.index} · ${namesInOrder.join(' → ')}`
      : `Trip ${trip.index} · ${shortDateRange(trip.startDate, trip.endDate)}`;
    tripTexts[trip.id] = { title, placeNames: namesInOrder };
  }

  for (const chapter of chapters) {
    if (chapter.kind === 'overview' || chapter.kind === 'outro') {
      chapterTexts[chapter.id] = { chipTitle: null, placeNames: [] };
    }
    if (!chapterTexts[chapter.id]) {
      chapterTexts[chapter.id] = { chipTitle: null, placeNames: [] };
    }
  }

  return {
    labels,
    labelRequests: [...requests.values()],
    chapterTexts,
    tripTexts,
  };
}
