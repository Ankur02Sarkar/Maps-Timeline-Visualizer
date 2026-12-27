const ISO_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?$/;

const pad = (n) => String(n).padStart(2, '0');

/**
 * Parse an ISO timestamp without converting it to the machine's local timezone.
 * Returns the wall-clock components exactly as recorded at the location.
 */
export function parseLocalParts(iso) {
  if (typeof iso !== 'string') return null;
  const m = ISO_RE.exec(iso);
  if (!m) return null;
  const [, y, mo, d, hh, mm, ss = '0', frac = '0', zone = 'Z'] = m;
  const millis = Number(frac.padEnd(3, '0'));
  let offsetMinutes = 0;
  if (zone !== 'Z') {
    const sign = zone[0] === '-' ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    offsetMinutes = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4)));
  }
  const ms = Date.UTC(+y, +mo - 1, +d, +hh, +mm, +ss, millis) - offsetMinutes * 60_000;
  return {
    year: +y,
    month: +mo,
    day: +d,
    hour: +hh,
    minute: +mm,
    second: +ss,
    ms,
    offsetMinutes,
    zone,
    dateKey: `${y}-${mo}-${d}`,
  };
}

export function localDateKey(iso) {
  return parseLocalParts(iso)?.dateKey ?? null;
}

export function epochMs(iso) {
  return parseLocalParts(iso)?.ms ?? null;
}

export function toDateKeyFromMs(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function addDays(dateKey, n) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function dayNumber(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function isoWeekRange(year, week) {
  if (!Number.isInteger(year) || !Number.isInteger(week) || week < 1) {
    throw new Error(`Invalid ISO week: ${year}-W${week}`);
  }
  const jan4 = `${year}-01-04`;
  const dow = new Date(`${jan4}T00:00:00Z`).getUTCDay() || 7; // Mon=1..Sun=7
  const week1Monday = addDays(jan4, 1 - dow);
  const start = addDays(week1Monday, (week - 1) * 7);
  // Week 1 of the next year starts on the Monday of the week containing Jan 4.
  const nextJan4 = `${year + 1}-01-04`;
  const nextDow = new Date(`${nextJan4}T00:00:00Z`).getUTCDay() || 7;
  const nextWeek1 = addDays(nextJan4, 1 - nextDow);
  if (dayNumber(start) >= dayNumber(nextWeek1)) {
    throw new Error(`ISO week ${year}-W${week} does not exist`);
  }
  return { start, end: addDays(start, 6) };
}

export function isoWeekOf(dateKey) {
  const [y] = dateKey.split('-').map(Number);
  let year = y;
  let range = isoWeekRange(year, 1);
  if (dayNumber(dateKey) < dayNumber(range.start)) {
    year -= 1;
    range = isoWeekRange(year, 1);
  }
  const week = Math.floor((dayNumber(dateKey) - dayNumber(range.start)) / 7) + 1;
  return { year, week };
}

export function parseDateKey(value, label = 'date') {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`Invalid ${label} "${value}". Expected YYYY-MM-DD.`);
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new Error(`Invalid ${label} "${value}".`);
  }
  return value;
}

/** Add minutes to an ISO timestamp while preserving its recorded UTC offset. */
export function addMinutesIso(iso, minutes) {
  const p = parseLocalParts(iso);
  if (!p) return null;
  const shifted = new Date(p.ms + minutes * 60_000 + p.offsetMinutes * 60_000);
  const zone =
    p.zone === 'Z'
      ? 'Z'
      : `${p.offsetMinutes < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(p.offsetMinutes) / 60))}:${pad(Math.abs(p.offsetMinutes) % 60)}`;
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}:${pad(shifted.getUTCSeconds())}.${String(shifted.getUTCMilliseconds()).padStart(3, '0')}${zone}`;
}
