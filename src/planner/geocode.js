import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requestZoom } from './placeKey.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
export const DEFAULT_CACHE_DIR = path.join(PROJECT_ROOT, '.cache');
const CACHE_TTL_MS = 1000 * 60 * 60 * 24 * 180;
const MIN_REQUEST_INTERVAL_MS = 1100;

function cleanName(value) {
  if (typeof value !== 'string') return null;
  let text = value.trim().replace(/\s+/g, ' ');
  if (!text) return null;
  const greater = /^Greater\s+(.+)$/i.exec(text);
  if (greater) text = greater[1];
  text = text
    .replace(/\s+(City Corporation|Municipal Corporation|Municipality)$/i, '')
    .replace(/\s+(Ward|Taluka|Mandal)$/i, '')
    .trim();
  return text || null;
}

function pickName(address, order, fallbackName) {
  const candidates = [];
  for (const field of order) {
    const raw = address?.[field];
    if (typeof raw === 'string') candidates.push(raw, ...raw.split(/\s*[;/]\s*/));
  }
  if (fallbackName) candidates.push(fallbackName);
  const cleaned = candidates.map(cleanName).filter(Boolean);
  const short = cleaned.find((c) => c.length <= 24);
  if (short) return short;
  if (cleaned.length) return cleaned[0].slice(0, 23).trimEnd() + '…';
  return null;
}

/** Turn a Nominatim JSON response into one short label-friendly place name. */
export function extractPlaceName(result, kind) {
  if (!result) return null;
  const address = result.address ?? {};
  if (kind === 'locality') {
    const cleaned = { ...address };
    // Wards and city corporations are administrative, not recognisable places.
    if (/Ward$/i.test(cleaned.suburb ?? '')) delete cleaned.suburb;
    if (/City Corporation$/i.test(cleaned.city_district ?? '')) delete cleaned.city_district;
    return pickName(
      cleaned,
      ['suburb', 'neighbourhood', 'quarter', 'residential', 'commercial', 'village', 'town', 'city'],
      result.name,
    );
  }
  const greater = cleanName(address.municipality);
  if (greater && /^Greater\s+/i.test(String(address.municipality ?? ''))) {
    return greater;
  }
  return pickName(
    address,
    ['city', 'town', 'municipality', 'village', 'hamlet', 'county', 'state_district', 'state'],
    result.name,
  );
}

export async function loadGeocodeCache(cacheDir = DEFAULT_CACHE_DIR) {
  const file = path.join(cacheDir, 'geocode.json');
  try {
    const raw = await fs.readFile(file, 'utf8');
    const json = JSON.parse(raw);
    if (json && json.version === 1 && json.entries && typeof json.entries === 'object') return json;
  } catch {
    /* missing or unreadable cache starts empty */
  }
  return { version: 1, entries: {} };
}

async function saveGeocodeCache(cacheDir, cache) {
  await fs.mkdir(cacheDir, { recursive: true });
  const file = path.join(cacheDir, 'geocode.json');
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(cache, null, 2));
  await fs.rename(tmp, file);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Resolve missing reverse-geocode requests through OSM Nominatim, one request
 * per second (usage policy), persisting successes in a local cache.
 * Returns { [key]: name } for everything available.
 */
export async function resolveGeocodeRequests(requests, options = {}) {
  const cacheDir = options.cacheDir ?? process.env.RECAP_CACHE_DIR ?? DEFAULT_CACHE_DIR;
  const log = options.log ?? (() => {});
  const fetchImpl = options.fetchImpl ?? fetch;
  const delayMs = options.delayMs ?? MIN_REQUEST_INTERVAL_MS;
  const now = options.now ?? Date.now;
  const cache = await loadGeocodeCache(cacheDir);
  const names = {};
  const missing = [];

  for (const request of requests) {
    const entry = cache.entries[request.key];
    if (entry && entry.name && now() - entry.fetchedAt < CACHE_TTL_MS) {
      names[request.key] = entry.name;
    } else if (!missing.some((m) => m.key === request.key)) {
      missing.push(request);
    }
  }

  if (!missing.length) {
    return { names, fromCache: requests.length, requested: 0 };
  }

  log(
    `Geocoding ${missing.length} place name${missing.length === 1 ? '' : 's'} with OpenStreetMap Nominatim (~${Math.ceil((missing.length * delayMs) / 1000)} s first run, cached afterwards)…`,
  );
  let lastRequestAt = 0;
  let resolved = 0;
  let aborted = false;
  for (const request of missing) {
    const elapsed = now() - lastRequestAt;
    if (lastRequestAt && elapsed < delayMs) {
      await sleep(delayMs - elapsed);
    }
    lastRequestAt = now();
    const [lon, lat] = request.coord;
    const zoom = request.zoom ?? requestZoom(request.kind);
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&zoom=${zoom}&addressdetails=1`;
    try {
      const response = await fetchImpl(url, {
        headers: {
          'User-Agent': 'timeline-recap/0.2 (local CLI)',
          'Accept-Language': 'en',
        },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = await response.json();
      const name = extractPlaceName(json, request.kind);
      if (name) {
        names[request.key] = name;
        cache.entries[request.key] = {
          name,
          displayName: json.display_name ?? null,
          fetchedAt: now(),
        };
        await saveGeocodeCache(cacheDir, cache).catch(() => {});
        resolved += 1;
      }
    } catch (error) {
      const message = String(error?.message ?? error);
      const status = /^HTTP (\d+)$/.exec(message)?.[1];
      const fatal = error?.name === 'TimeoutError' || !status || Number(status) >= 400;
      log(`  Could not geocode ${request.coord[1].toFixed(3)}, ${request.coord[0].toFixed(3)}: ${message}`);
      if (fatal) {
        // Network unavailable, timed out, rate-limited or blocked: stop the
        // batch instead of retrying every remaining coordinate.
        log('  Place-name lookup stopped early; continuing with Home/Work labels only.');
        aborted = true;
        break;
      }
    }
  }
  log(
    `Geocoded ${resolved} of ${missing.length} new place name${missing.length === 1 ? '' : 's'}` +
      (aborted ? ' (lookup stopped early)' : ''),
  );
  return { names, fromCache: requests.length - missing.length, requested: missing.length, resolved, aborted };
}
