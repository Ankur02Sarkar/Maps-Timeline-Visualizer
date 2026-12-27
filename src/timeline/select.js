import { addDays, dayNumber, daysInMonth, isoWeekRange, parseDateKey } from './time.js';

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const MONTHS_SHORT = MONTHS.map((m) => m.slice(0, 3));

function pad(n, width = 2) {
  return String(n).padStart(width, '0');
}

function formatDateKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return { y, m, d };
}

export function formatDateRange(startDate, endDate) {
  const a = formatDateKey(startDate);
  const b = formatDateKey(endDate);
  if (startDate === endDate) return `${a.d} ${MONTHS_SHORT[a.m - 1]} ${a.y}`;
  if (a.y === b.y && a.m === b.m) {
    return `${a.d}–${b.d} ${MONTHS_SHORT[a.m - 1]} ${a.y}`;
  }
  if (a.y === b.y) {
    return `${a.d} ${MONTHS_SHORT[a.m - 1]} – ${b.d} ${MONTHS_SHORT[b.m - 1]} ${a.y}`;
  }
  return `${a.d} ${MONTHS_SHORT[a.m - 1]} ${a.y} – ${b.d} ${MONTHS_SHORT[b.m - 1]} ${b.y}`;
}

export function listAvailable(dataset) {
  const years = new Set();
  const months = new Set();
  const keys = [
    ...dataset.pathPoints.map((p) => p.dateKey),
    ...dataset.visits.map((v) => v.startDateKey),
    ...dataset.activities.map((a) => a.startDateKey),
  ].filter(Boolean);
  for (const key of keys) {
    years.add(key.slice(0, 4));
    months.add(key.slice(0, 7));
  }
  return {
    years: [...years].sort(),
    months: [...months].sort(),
    firstDate: dataset.range?.startDateKey ?? null,
    lastDate: dataset.range?.endDateKey ?? null,
  };
}

export function latestYear(dataset) {
  const years = listAvailable(dataset).years;
  if (!years.length) throw new Error('The Timeline file has no dated records.');
  return years[years.length - 1];
}

/**
 * Resolve CLI period options into an explicit inclusive local-date range.
 */
export function resolvePeriod(dataset, options = {}) {
  const available = listAvailable(dataset);
  let kind = options.period;
  if (!kind) {
    if (options.month) kind = 'month';
    else if (options.week) kind = 'week';
    else if (options.from || options.to) kind = 'range';
    else kind = 'year';
  }

  if (kind === 'year') {
    let year;
    if (options.year != null) {
      if (!/^\d{4}$/.test(String(options.year))) {
        throw new Error(`Invalid --year "${options.year}". Expected YYYY, e.g. 2026.`);
      }
      year = Number(options.year);
    } else {
      year = Number(latestYear(dataset));
    }
    return {
      kind,
      year,
      yearValue: year,
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      label: String(year),
      slug: String(year),
      options,
    };
  }

  if (kind === 'month') {
    const value = options.month;
    if (!value) {
      throw new Error('--period month needs --month YYYY-MM (for example --month 2026-03).');
    }
    const m = /^(\d{4})-(\d{2})$/.exec(String(value));
    if (!m) throw new Error(`Invalid --month "${value}". Expected YYYY-MM, e.g. 2026-03.`);
    const year = Number(m[1]);
    const month = Number(m[2]);
    if (month < 1 || month > 12) throw new Error(`Invalid month in --month "${value}".`);
    return {
      kind,
      yearValue: year,
      month,
      startDate: `${year}-${pad(month)}-01`,
      endDate: `${year}-${pad(month)}-${pad(daysInMonth(year, month))}`,
      label: `${MONTHS[month - 1]} ${year}`,
      slug: `${year}-${pad(month)}`,
      options,
    };
  }

  if (kind === 'week') {
    const value = options.week;
    if (!value) {
      throw new Error('--period week needs --week YYYY-Www (for example --week 2026-W11).');
    }
    const m = /^(\d{4})-W(\d{1,2})$/i.exec(String(value));
    if (!m) throw new Error(`Invalid --week "${value}". Expected YYYY-Www, e.g. 2026-W11.`);
    const year = Number(m[1]);
    const week = Number(m[2]);
    let range;
    try {
      range = isoWeekRange(year, week);
    } catch (error) {
      throw new Error(`Invalid --week "${value}": ${error.message}.`);
    }
    return {
      kind,
      yearValue: year,
      week,
      startDate: range.start,
      endDate: range.end,
      label: formatDateRange(range.start, range.end),
      slug: `${year}-W${pad(week)}`,
      options,
    };
  }

  if (kind === 'range') {
    if (!options.from || !options.to) {
      throw new Error('--period range needs both --from YYYY-MM-DD and --to YYYY-MM-DD.');
    }
    const start = parseDateKey(String(options.from), '--from');
    const end = parseDateKey(String(options.to), '--to');
    if (dayNumber(start) > dayNumber(end)) {
      throw new Error(`--from ${start} is after --to ${end}.`);
    }
    return {
      kind,
      startDate: start,
      endDate: end,
      label: formatDateRange(start, end),
      slug: `${start}_${end}`,
      options,
    };
  }

  throw new Error(
    `Unknown period "${kind}". Use year, month, week or range. Available years: ${available.years.join(', ') || 'none'}.`,
  );
}

function overlaps(item, startDate, endDate) {
  const a = item.startDateKey ?? item.dateKey;
  const b = item.endDateKey ?? a;
  return a <= endDate && b >= startDate;
}

export function selectPeriod(dataset, period) {
  const { startDate, endDate } = period;
  const pathPoints = dataset.pathPoints
    .filter((p) => p.dateKey >= startDate && p.dateKey <= endDate)
    .sort((a, b) => a.ms - b.ms || a.segmentIndex - b.segmentIndex);

  const visits = dataset.visits
    .filter((v) => overlaps(v, startDate, endDate))
    .sort((a, b) => a.startMs - b.startMs);

  const activities = dataset.activities
    .filter((a) => overlaps(a, startDate, endDate))
    .sort((a, b) => a.startMs - b.startMs);

  const memories = dataset.memories
    .filter((m) => m.startDateKey >= startDate && m.startDateKey <= endDate)
    .sort((a, b) => a.startMs - b.startMs);

  if (pathPoints.length === 0 && visits.length === 0 && activities.length === 0) {
    const available = listAvailable(dataset);
    const detail = available.firstDate
      ? `Available data spans ${available.firstDate} to ${available.lastDate}; years: ${available.years.join(', ')}.`
      : 'The file contains no location records.';
    throw new Error(`No Timeline data in ${period.label} (${startDate} to ${endDate}). ${detail}`);
  }

  return {
    period,
    pathPoints,
    visits,
    activities,
    memories,
    bounds: {
      startDate,
      endDate,
      startMs: Date.parse(`${startDate}T00:00:00Z`),
      endMs: Date.parse(`${addDays(endDate, 1)}T00:00:00Z`) - 1,
    },
  };
}
