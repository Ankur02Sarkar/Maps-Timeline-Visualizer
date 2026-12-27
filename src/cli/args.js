export const HELP_TEXT = `timeline-recap — turn a Google Maps Timeline export into a map recap video (9:16)

USAGE
  recap <Timeline.json> [options]

PERIOD  (default: latest year in the file)
  --period year|month|week|range
  --year YYYY                 with --period year
  --month YYYY-MM             calendar month
  --week YYYY-Www             ISO week, Monday–Sunday
  --from YYYY-MM-DD           inclusive range start
  --to YYYY-MM-DD             inclusive range end

VIDEO
  --out FILE                  output MP4 (default: out/recap-<period>.mp4)
  --duration SECONDS          video length (default: automatic, ~45–60 s for a year)
  --fps N                     frames per second (default: 30; preview: 24)
  --size WxH                  must be 9:16 (default: 1080x1920)
  --title TEXT                card title (default: "My Journey")
  --units km|mi               distance units (default: km)
  --near PLACE|lat,lon        focus on one area (place name, Home/Work, or "12.97,77.59")
  --radius KM                 radius for --near (default: 50; implies --near Home if omitted)
  --music FILE                optional audio track for the MP4 (looped, trimmed, faded)
  --labels, --no-labels       show or hide place labels (default: show)
  --preview                   fast 540x960 draft at 24 fps
  --still SECONDS             render one PNG frame instead of a video
  --inspect, --plan           print the computed chapter plan and exit
  --basemap openfreemap|carto  map provider (default: openfreemap; carto uses CARTO_API_KEY if set)

  -h, --help                  show this help
  -v, --version               show version

EXAMPLES
  recap Timeline.json
  recap Timeline.json --period month --month 2026-03
  recap Timeline.json --period week --week 2026-W11
  recap Timeline.json --period range --from 2026-03-10 --to 2026-03-18
  recap Timeline.json --period year --preview
  recap Timeline.json --near Bengaluru --radius 30
  recap Timeline.json --music soundtrack.mp3 --out out/2026-with-music.mp4

The video is always 9:16. Internet access is required for map tiles.
`;

const BOOL_FLAGS = {
  '--preview': 'preview',
  '--labels': 'labels',
  '--no-labels': 'noLabels',
  '--help': 'help',
  '-h': 'help',
  '--version': 'version',
  '-v': 'version',
  '--inspect': 'inspect',
  '--plan': 'inspect',
};

const VALUE_FLAGS = {
  '--period': 'period',
  '--year': 'year',
  '--month': 'month',
  '--week': 'week',
  '--from': 'from',
  '--to': 'to',
  '--out': 'out',
  '-o': 'out',
  '--duration': 'duration',
  '--fps': 'fps',
  '--size': 'size',
  '--title': 'title',
  '--units': 'units',
  '--still': 'still',
  '--basemap': 'basemap',
  '--near': 'near',
  '--radius': 'radius',
  '--music': 'music',
};

export function parseArgs(argv) {
  const opts = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('-') && token !== '-') {
      const eq = token.indexOf('=');
      const flag = eq >= 0 ? token.slice(0, eq) : token;
      const inlineValue = eq >= 0 ? token.slice(eq + 1) : null;
      if (BOOL_FLAGS[flag]) {
        if (inlineValue != null) {
          if (inlineValue === 'true' || inlineValue === 'false') {
            opts[BOOL_FLAGS[flag]] = inlineValue === 'true';
          } else {
            throw new Error(`Flag ${flag} does not take a value.`);
          }
        } else {
          opts[BOOL_FLAGS[flag]] = true;
        }
        continue;
      }
      if (VALUE_FLAGS[flag]) {
        let value = inlineValue;
        if (value == null) {
          value = argv[i + 1];
          if (value == null || (value.startsWith('--') && value.length > 2)) {
            throw new Error(`Missing value for ${flag}.`);
          }
          i += 1;
        }
        opts[VALUE_FLAGS[flag]] = value;
        continue;
      }
      throw new Error(`Unknown option ${flag}. Run "recap --help" for usage.`);
    }
    positionals.push(token);
  }
  if (opts.noLabels) opts.labels = false;
  if (positionals.length > 1) {
    throw new Error(`Expected one Timeline.json path, got ${positionals.length} positional arguments.`);
  }
  return { opts, input: positionals[0] ?? null };
}

export function parseSize(value) {
  const m = /^(\d+)x(\d+)$/.exec(String(value));
  if (!m) throw new Error(`Invalid --size "${value}". Use WxH, for example 1080x1920.`);
  const width = Number(m[1]);
  const height = Number(m[2]);
  if (width <= 0 || height <= 0 || width % 2 !== 0 || height % 2 !== 0) {
    throw new Error(`Invalid --size "${value}". Width and height must be positive even numbers.`);
  }
  if (width * 16 !== height * 9) {
    throw new Error(
      `Unsupported --size "${value}". Timeline recap videos are always 9:16 (for example 1080x1920 or 540x960).`,
    );
  }
  if (width < 360 || height > 3840) {
    throw new Error(`Unsupported --size "${value}". Use a 9:16 size between 360x640 and 2160x3840.`);
  }
  return { width, height };
}

export function parseIntOption(value, name, { min, max }) {
  if (!/^-?\d+$/.test(String(value))) {
    throw new Error(`Invalid ${name} "${value}". Expected a whole number.`);
  }
  const n = Number(value);
  if (n < min || n > max) {
    throw new Error(`Invalid ${name} "${value}". Use a value from ${min} to ${max}.`);
  }
  return n;
}

export function parseNumberOption(value, name, { min, max }) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new Error(`Invalid ${name} "${value}". Use a number from ${min} to ${max}.`);
  }
  return n;
}
