# Timeline Recap

Turn a Google Maps **Timeline.json** export into a vertical map video of where you went.

The map is a real street map built with [MapLibre GL JS](https://maplibre.org/) on [OpenFreeMap](https://openfreemap.org/) (or optionally CARTO Basemaps), restyled to match the reference recap look: cream land, teal water, blue place names, a magenta route, pill labels and a dark summary card.

> Status: **Phase 3 (v0.3)** — auto-zoom chapters, transit arcs, cached place names, area focus (`--near`/`--radius`), optional music and a CARTO basemap option.

## Requirements

- Node.js 22 or newer (tested on Node 24)
- Google Chrome (or a Chromium browser via `RECAP_CHROME_PATH`)
- `ffmpeg` and `ffprobe` on `PATH` (tested with FFmpeg 9)
- Internet access for map tiles and (first run only) place-name lookup
- Optional: `CARTO_API_KEY` for the CARTO basemap (the key is free at <https://carto.com/basemaps/apikey/>)

```bash
npm install
```

## Usage

```bash
# Latest year in the file (default), automatic duration (~53 s for this file)
node bin/recap.js Timeline.json

# Explicit period
node bin/recap.js Timeline.json --period year --year 2026
node bin/recap.js Timeline.json --period month --month 2026-03
node bin/recap.js Timeline.json --period week --week 2026-W11
node bin/recap.js Timeline.json --period range --from 2026-03-10 --to 2026-03-18

# Focus on one area: everything within 30 km of Bengaluru
node bin/recap.js Timeline.json --near Bengaluru --radius 30

# Add your own soundtrack (looped, trimmed and faded to the video)
node bin/recap.js Timeline.json --music soundtrack.mp3

# CARTO Positron basemap instead of OpenFreeMap
CARTO_API_KEY=your_key node bin/recap.js Timeline.json --basemap carto

# Fast half-resolution draft (540x960 @ 24 fps)
node bin/recap.js Timeline.json --preview

# One PNG frame at 30.8 seconds into the video
node bin/recap.js Timeline.json --still 30.8 --out out/frame.png

# Print the computed chapter plan as JSON without rendering
node bin/recap.js Timeline.json --plan
```

or install the local command once:

```bash
npm link
recap Timeline.json --preview
```

### Options

| Option | Description |
| --- | --- |
| `--period year\|month\|week\|range` | Selection mode. Inferred from `--month`, `--week` or `--from/--to` when omitted. Defaults to the latest year. |
| `--year YYYY` | Year for `--period year`. |
| `--month YYYY-MM` | Calendar month. |
| `--week YYYY-Www` | ISO week, Monday–Sunday. |
| `--from`, `--to` | Inclusive local-date range. |
| `--near PLACE\|lat,lon` | Focus on one area: a place name, `Home`/`Work`, or coordinates like `12.9716,77.5946`. |
| `--radius KM` | Radius for `--near` (default: 50). Without `--near`, uses `HOME`. |
| `--out FILE` | Output path. Defaults to `out/recap-<period>.mp4` (or `.png` with `--still`). |
| `--duration SECONDS` | Video length, 3–180 s. Default: automatic from chapter complexity (about 53 s for the full 2026 file). |
| `--fps N` | 12–60. Default: 30 (preview: 24). |
| `--size WxH` | Must be 9:16. Default: `1080x1920` (preview: `540x960`). |
| `--title TEXT` | Card title. Default: `My Journey`. |
| `--units km\|mi` | Distance units. Default: `km`. |
| `--music FILE` | Optional audio track added to the MP4 (MP3/M4A/WAV/AAC etc). `--music none` disables. Not used with `--still`. |
| `--labels` / `--no-labels` | Show or hide Home/Work and place-name labels. `--no-labels` also skips geocoding. Default: show. |
| `--preview` | 540x960 at 24 fps draft. |
| `--still SECONDS` | Render a single PNG instead of a video. |
| `--inspect`, `--plan` | Print the chapter, camera, label and timing plan as JSON and exit. |
| `--basemap openfreemap\|carto` | Map tiles provider. Default: `openfreemap`. `carto` uses CARTO Positron (and `CARTO_API_KEY` when set). |

Videos are **always 9:16**. `1920x1080`, square and other sizes are rejected.

## How the recap is structured

The planner reads the selected period and builds a sequence of chapters with deterministic timing:

1. **India overview** (when the selection leaves home) — totals card rises, period chip appears.
2. **Home base** — fits the dense core around `HOME` (within 28 km for this file) and draws local trails across the period, labelled with `Home`, `Work` and up to three most-visited neighbourhoods.
3. **Trip chapters** in date order — each continuous ground stretch that leaves the home radius becomes a chapter with its own camera fit, zooming into that city or route. Chapters are grouped into trips (`Trip 1`, `Trip 2`, …) with a chapter chip such as `Trip 1 · Varanasi`.
4. **Outro** — pulls back to the full overview showing all ground routes and dashed transit arcs, then reveals days/places under the final distance.

A week or month confined to the home city skips the overview and simply draws the city chapter, then settles on the totals.

### Focusing on one area (`--near` / `--radius`)

`--near` keeps only path points, visits and wholly-contained activities inside the circle, then builds a single city/region chapter instead of the overview + trip structure:

- `--near Bengaluru --radius 30` on the sample file keeps 9,073 local path points and 4,488 km of recorded distance within 30 km, draws local outings across the year with no transit arcs, and skips the India opener.
- `--near Kolkata --radius 60` collects movement around Kolkata across every trip into one Kolkata chapter; `Home`/`Work` labels are omitted when they lie outside the focused area.
- Place names are resolved once through Nominatim search and cached in `.cache/geocode-search.json`. Coordinates (`lat,lon`), `Home` and `Work` need no search. Long pauses inside a filtered view split local outings so unrelated days in the same city are never joined by a straight line.

### Routes, gaps and distance

- Ground trails come from `timelinePath` points. Repeated stationary fixes are removed.
- Jumps of 80 km or more that are implausibly fast or separated by a gap of more than three hours split the trail instead of being drawn as a road. Each split becomes a dashed, curved **transit arc** between the surrounding chapters.
- A continuous drive that leaves the home radius (for example the 24–26 Dec drive to Tirupati) is split at the boundary point into a home piece and an away piece, so the away chapter zooms to the actual journey.
- A home trail that wanders more than 28 km out and back is trimmed for the city chapter so the home camera stays at city detail instead of pulling out to a regional view.
- **Recorded distance** is summed from Timeline `activity.distanceMeters` (not from sparse path points, which retrace the same movement and miss straight-line flights). Path distance is the fallback when no activity records exist.
- **Days** counts days with location records; **places** clusters visits within 150 m.

### Cameras and transitions

Chapter cameras are fitted in Web Mercator in Node (`src/planner/mercator.js`) and applied per frame in Chrome with MapLibre. Every chapter camera is preloaded and snapshotted before frame capture (with up to three retries for slow tile responses). Between chapters, the video dissolves between the two pre-rendered camera snapshots with a subtle push-in/pull-out; this avoids blank tiles at intermediate zoom levels and keeps the final MP4 deterministic. During chapter drawing the map is static and the route, arcs, date ticker and labels are evaluated purely as a function of frame time.

### Labels and geocoding

- `Home` and `Work` come from `userLocationProfile.frequentPlaces` and need no network call.
- Up to three top dwell clusters in the home base and up to two distinct dwell clusters per trip chapter are reverse-geocoded through OpenStreetMap **Nominatim** (`https://nominatim.openstreetmap.org/reverse`), at most one request per second.
- Names are cached in `.cache/geocode.json` for 180 days (`RECAP_CACHE_DIR` overrides the directory), so later renders make zero geocoding requests.
- If Nominatim is unreachable or rate-limited, lookup stops early and the video still renders with `Home`/`Work` labels and date-based chapter titles. `--no-labels` avoids geocoding entirely.
- Label pills are placed with collision avoidance against each other, their anchor dots, the top chips and the summary card; places that do not fit stay hidden rather than overlapping.

### Music (`--music`)

Pass any audio file FFmpeg can read. It is validated with `ffprobe` before rendering starts, then looped if shorter than the video, trimmed to the video length, lowered to 55% volume, faded in and faded out, and encoded as AAC 160 kbps stereo inside the same MP4. No music is bundled with the project; use audio you have the right to publish.

### Basemap providers

| Provider | Style | Attribution shown on the card | Notes |
| --- | --- | --- | --- |
| `openfreemap` (default) | OpenFreeMap Positron, restyled | `OpenFreeMap © OpenMapTiles · Data from OpenStreetMap` | No key. OpenMapTiles vector schema. |
| `carto` | CARTO Positron, recoloured to the same palette | `© OpenStreetMap contributors © CARTO` | Set `CARTO_API_KEY` to add `?key=` to the style URL. CARTO's documentation states vector styles still load without a key today but recommends a free key; free tier is 5M requests/month non-commercial (1M commercial). |

Both providers use the same planner, camera, labels, route rendering and encoder; only the style URL, restyle pass and attribution change. CARTO serves the Protomaps vector schema, so `--basemap carto` swaps in a dedicated recolour pass in `renderer.js`.

## Input support

Phase 3 reads the Android on-device export shape:

```json
{ "semanticSegments": [ ... ], "rawSignals": [ ... ], "userLocationProfile": { ... } }
```

Records used:

- `timelinePath` points for route geometry
- `visit.topCandidate.placeLocation` / `placeId` / `semanticType` for stop clusters
- `activity.start` / `end` / `distanceMeters` / `topCandidate.type` for movement and distance
- `userLocationProfile.frequentPlaces` labels (`HOME`, `WORK`)

Older Takeout `timelineObjects` files and iPhone root-array exports are rejected with an explanatory error. `rawSignals` are not needed.

## Privacy

`Timeline.json` is sensitive location data.

- It is never uploaded anywhere by this tool; parsing and planning happen locally.
- It is ignored by `.gitignore` and must not be committed. `.cache/` and `out/` are ignored too.
- Map tiles are fetched from OpenFreeMap (or CARTO when selected) while rendering, which reveals the viewed map areas to that tile host.
- On the first render with labels enabled, roughly two dozen approximate visit-cluster coordinates are sent to OpenStreetMap Nominatim for reverse geocoding. A `--near` place name is sent once to Nominatim search and cached. Use `--no-labels` and coordinate-based `--near lat,lon` to avoid these lookups.

## Attribution

The bottom card permanently shows the attribution for the selected basemap:

- OpenFreeMap: `OpenFreeMap © OpenMapTiles · Data from OpenStreetMap`
- CARTO: `© OpenStreetMap contributors © CARTO`

Do not remove the credit from rendered videos. Place-name lookup uses [OpenStreetMap Nominatim](https://nominatim.openstreetmap.org/) under its usage policy. CARTO basemap use is subject to the [CARTO Basemaps terms](https://carto.com/legal/basemap-terms/).

## Development

```bash
npm test
```

44 tests cover coordinate encodings, schema normalisation, local-date period selection, gap splitting and base slicing, `--near` filtering and focus plans, chapter/trip planning and timing, Mercator camera fitting, label clustering and geocode caching, optional music validation, 9:16 CLI validation, CARTO URL/attribution, and expected plans against the supplied `Timeline.json` when present.

A full 1080x1920 render of the 53.3 s, 1,600-frame sample takes roughly six to eight minutes on the test machine depending on map-tile latency (about one to three minutes preloading map views and five minutes capturing/encoding frames). Previews are much faster; `--preview` is recommended while iterating.

## Known limits (Phase 3)

- Output is 9:16 only.
- The default home chapter focuses on the dense home core; rare excursions beyond 28 km are not drawn unless selected with `--near`.
- Away-chapter names come from the most-dwelt visit clusters; tiny stops with little dwell time are not labelled.
- Music must be supplied by the user; no track is bundled.
- CARTO's live vector style schema can change; the restyle pass targets the current Protomaps-style layer set and safely skips unknown layers.
