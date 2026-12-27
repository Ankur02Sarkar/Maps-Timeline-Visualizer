import fs from 'node:fs';
import { addMinutesIso, parseLocalParts } from './time.js';

export class TimelineFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TimelineFormatError';
  }
}

/**
 * Parse any of the coordinate encodings found in Timeline exports:
 *   "12.9719°, 77.7028°", "geo:12.9719,77.7028", { latLng: ... }
 */
export function parseCoordinate(value) {
  let raw = value;
  if (raw && typeof raw === 'object') {
    raw = raw.latLng ?? raw.location ?? raw.point ?? raw.placeLocation ?? null;
  }
  if (typeof raw !== 'string') return null;
  const cleaned = raw.replace(/^geo:/i, '');
  const nums = cleaned.match(/-?\d+(?:\.\d+)?/g);
  if (!nums || nums.length < 2) return null;
  const lat = Number(nums[0]);
  const lon = Number(nums[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return { lat, lon };
}

function finiteNumber(value) {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function parseTime(value) {
  if (typeof value !== 'string') return null;
  return parseLocalParts(value) ? value : null;
}

/**
 * Normalise the Android on-device Timeline export:
 *   { semanticSegments: [...], rawSignals: [...], userLocationProfile: {...} }
 */
export function normalizeDataset(json) {
  if (json && Array.isArray(json.timelineObjects)) {
    throw new TimelineFormatError(
      'This looks like an older Google Takeout export ("timelineObjects"). Export Timeline data from the Google Maps phone app instead.',
    );
  }
  if (Array.isArray(json)) {
    throw new TimelineFormatError(
      'This looks like an iPhone Timeline export (root-level array). This version supports Android exports with "semanticSegments".',
    );
  }
  if (!json || typeof json !== 'object' || !Array.isArray(json.semanticSegments)) {
    throw new TimelineFormatError(
      'Unsupported Timeline file. Expected an Android Timeline export with a "semanticSegments" array.',
    );
  }

  const dataset = {
    format: 'android-timeline-v1',
    segmentCount: json.semanticSegments.length,
    rawSignalCount: Array.isArray(json.rawSignals) ? json.rawSignals.length : 0,
    pathPoints: [],
    visits: [],
    activities: [],
    memories: [],
    frequentPlaces: [],
    skipped: { points: 0, visits: 0, activities: 0 },
  };

  json.semanticSegments.forEach((segment, segmentIndex) => {
    if (!segment || typeof segment !== 'object') return;
    const segStart = parseTime(segment.startTime);
    const segEnd = parseTime(segment.endTime) ?? segStart;

    if (Array.isArray(segment.timelinePath)) {
      for (const rawPoint of segment.timelinePath) {
        if (!rawPoint || typeof rawPoint !== 'object') continue;
        const coord = parseCoordinate(rawPoint.point);
        let time = parseTime(rawPoint.time);
        if (!time && segStart && rawPoint.durationMinutesOffsetFromStartTime != null) {
          const mins = finiteNumber(rawPoint.durationMinutesOffsetFromStartTime);
          if (mins != null) time = addMinutesIso(segStart, mins);
        }
        const p = time ? parseLocalParts(time) : null;
        if (!coord || !p) {
          dataset.skipped.points += 1;
          continue;
        }
        dataset.pathPoints.push({
          segmentIndex,
          time,
          ms: p.ms,
          dateKey: p.dateKey,
          lat: coord.lat,
          lon: coord.lon,
        });
      }
    }

    if (segment.visit && typeof segment.visit === 'object') {
      const v = segment.visit;
      const candidate = v.topCandidate ?? {};
      const coord = parseCoordinate(candidate.placeLocation ?? candidate.placeLocation?.latLng);
      const start = segStart;
      const end = segEnd ?? segStart;
      const sp = start ? parseLocalParts(start) : null;
      const ep = end ? parseLocalParts(end) : null;
      if (!coord || !sp || !ep) {
        dataset.skipped.visits += 1;
        return;
      }
      dataset.visits.push({
        segmentIndex,
        startTime: start,
        endTime: end,
        startMs: sp.ms,
        endMs: ep.ms,
        startDateKey: sp.dateKey,
        endDateKey: ep.dateKey,
        lat: coord.lat,
        lon: coord.lon,
        placeId: candidate.placeId ?? candidate.placeID ?? null,
        semanticType: candidate.semanticType ?? 'UNKNOWN',
        probability: finiteNumber(candidate.probability) ?? finiteNumber(v.probability),
        hierarchyLevel: finiteNumber(v.hierarchyLevel) ?? 0,
      });
    }

    if (segment.activity && typeof segment.activity === 'object') {
      const a = segment.activity;
      const startCoord = parseCoordinate(a.start);
      const endCoord = parseCoordinate(a.end);
      const start = segStart;
      const end = segEnd ?? segStart;
      const sp = start ? parseLocalParts(start) : null;
      const ep = end ? parseLocalParts(end) : null;
      if (!startCoord || !endCoord || !sp || !ep) {
        dataset.skipped.activities += 1;
        return;
      }
      dataset.activities.push({
        segmentIndex,
        startTime: start,
        endTime: end,
        startMs: sp.ms,
        endMs: ep.ms,
        startDateKey: sp.dateKey,
        endDateKey: ep.dateKey,
        from: startCoord,
        to: endCoord,
        distanceKm: Math.max(0, (finiteNumber(a.distanceMeters) ?? 0) / 1000),
        type: a.topCandidate?.type ?? 'UNKNOWN',
        probability: finiteNumber(a.probability) ?? finiteNumber(a.topCandidate?.probability),
      });
    }

    if (segment.timelineMemory && typeof segment.timelineMemory === 'object') {
      const trip = segment.timelineMemory.trip;
      if (trip && segStart) {
        const sp = parseLocalParts(segStart);
        dataset.memories.push({
          segmentIndex,
          startTime: segStart,
          startMs: sp.ms,
          startDateKey: sp.dateKey,
          distanceFromOriginKms: finiteNumber(trip.distanceFromOriginKms),
          destinationPlaceIds: Array.isArray(trip.destinations)
            ? trip.destinations.map((d) => d?.identifier?.placeId).filter(Boolean)
            : [],
        });
      }
    }
  });

  const frequent = json.userLocationProfile?.frequentPlaces;
  if (Array.isArray(frequent)) {
    for (const fp of frequent) {
      const coord = parseCoordinate(fp?.placeLocation);
      if (!coord) continue;
      dataset.frequentPlaces.push({
        placeId: fp.placeId ?? null,
        label: typeof fp.label === 'string' ? fp.label.toUpperCase() : null,
        lat: coord.lat,
        lon: coord.lon,
      });
    }
  }

  dataset.range = {
    startDateKey: earliestDate(dataset),
    endDateKey: latestDate(dataset),
  };
  return dataset;
}

function allDateKeys(dataset) {
  const keys = [];
  for (const p of dataset.pathPoints) keys.push(p.dateKey);
  for (const v of dataset.visits) keys.push(v.startDateKey, v.endDateKey);
  for (const a of dataset.activities) keys.push(a.startDateKey, a.endDateKey);
  return keys.filter(Boolean).sort();
}

function earliestDate(dataset) {
  return allDateKeys(dataset)[0] ?? null;
}

function latestDate(dataset) {
  const keys = allDateKeys(dataset);
  return keys[keys.length - 1] ?? null;
}

export function loadDataset(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read Timeline file at ${filePath}: ${error.message}`);
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new TimelineFormatError(`Timeline file is not valid JSON: ${error.message}`);
  }
  if (Array.isArray(json)) {
    throw new TimelineFormatError(
      'This looks like an iPhone Timeline export (root-level array). This version supports Android exports with "semanticSegments".',
    );
  }
  if (json && Array.isArray(json.timelineObjects)) {
    throw new TimelineFormatError(
      'This looks like an older Google Takeout export ("timelineObjects"). Export Timeline data from the Google Maps phone app instead.',
    );
  }
  return normalizeDataset(json);
}

export function datasetSummary(dataset) {
  return {
    segments: dataset.segmentCount,
    pathPoints: dataset.pathPoints.length,
    visits: dataset.visits.length,
    activities: dataset.activities.length,
    memories: dataset.memories.length,
    frequentPlaces: dataset.frequentPlaces.length,
    range: dataset.range,
  };
}
