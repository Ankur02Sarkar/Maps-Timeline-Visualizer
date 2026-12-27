# Timeline Recap

Turn a Google Maps **Timeline.json** export into a vertical map video of where you went.

The map is a real street map built with [MapLibre GL JS](https://maplibre.org/) and [OpenFreeMap](https://openfreemap.org/), restyled to match the reference recap look: cream land, teal water, blue place names, a magenta route, pill labels and a dark summary card.

> Status: **Phase 2 (v0.2)** — automatic zoom chapters, transit arcs, snapshot camera transitions and cached reverse-geocoded stop names. Music, nearby/radius filters and final polish arrive in Phase 3.

## Requirements

- Node.js 22 or newer (tested on Node 24)
- Google Chrome (or a Chromium browser via `RECAP_CHROME_PATH`)
- `ffmpeg` and `ffprobe` on `PATH` (tested with FFmpeg 9)
- Internet access for map tiles and (first run only) place-name lookup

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
| `--out FILE` | Output path. Defaults to `out/recap-<period>.mp4` (or `.png` with `--still`). |
| `--duration SECONDS` | Video length, 3–180 s. Default: automatic from chapter complexity (about 53 s for the full 2026 file). |
| `--fps N` | 12–60. Default: 30 (preview: 24). |
| `--size WxH` | Must be 9:16. Default: `1080x1920` (preview: `540x960`). |
| `--title TEXT` | Card title. Default: `My Journey`. |
| `--units km\|mi` | Distance units. Default: `km`. |
| `--labels` / `--no-labels` | Show or hide Home/Work and place-name labels. `--no-labels` also skips geocoding. Default: show. |
| `--preview` | 540x960 at 24 fps draft. |
| `--still SECONDS` | Render a single PNG instead of a video. |
| `--inspect`, `--plan` | Print the chapter, camera, label and timing plan as JSON and exit. |
| `--basemap openfreemap` | Map tiles provider. Default: OpenFreeMap Positron. |

Videos are **always 9:16**. `1920x1080`, square and other sizes are rejected.

## How the recap is structured

The planner reads the selected period and builds a sequence of chapters with deterministic timing:

1. **India overview** (when the selection leaves home) — totals card rises, period chip appears.
2. **Home base** — fits the dense core around `HOME` (within 28 km for this file) and draws local trails across the period, labelled with `Home`, `Work` and up to three most-visited neighbourhoods.
3. **Trip chapters** in date order — each continuous ground stretch that leaves the home radius becomes a chapter with its own camera fit, zooming into that city or route. Chapters are grouped into trips (`Trip 1`, `Trip 2`, …) with a chapter chip such as `Trip 1 · Varanasi`.
4. **Outro** — pulls back to the full overview showing all ground routes and dashed transit arcs, then reveals days/places under the final distance.

A week or month confined to the home city skips the overview and simply draws the city chapter, then settles on the totals.

### Routes, gaps and distance

- Ground trails come from `timelinePath` points. Repeated stationary fixes are removed.
- Jumps of 80 km or more that are implausibly fast or separated by a gap of more than three hours split the trail instead of being drawn as a road. Each split becomes a dashed, curved **transit arc** between the surrounding chapters.
- A continuous drive that leaves the home radius (for example the 24–26 Dec drive to Tirupati) is split at the boundary point into a home piece and an away piece, so the away chapter zooms to the actual journey.
- A home trail that wanders more than 28 km out and back is trimmed for the city chapter so the home camera stays at city detail instead of pulling out to a regional view.
- **Recorded distance** is summed from Timeline `activity.distanceMeters` (not from sparse path points, which retrace the same movement and miss straight-line flights). Path distance is the fallback when no activity records exist.
- **Days** counts days with location records; **places** clusters visits within 150 m.

### Cameras and transitions

Chapter cameras are fitted in Web Mercator in Node (`src/planner/mercator.js`) and applied per frame in Chrome with MapLibre. Every chapter camera is preloaded and snapshotted before frame capture. Between chapters, the video dissolves between the two pre-rendered camera snapshots with a subtle push-in/pull-out; this avoids blank tiles at intermediate zoom levels and keeps the final MP4 deterministic. During chapter drawing the map is static and the route, arcs, date ticker and labels are evaluated purely as a function of frame time.

### Labels and geocoding

- `Home` and `Work` come from `userLocationProfile.frequentPlaces` and need no network call.
- Up to three top dwell clusters in the home base and up to two distinct dwell clusters per trip chapter are reverse-geocoded through OpenStreetMap **Nominatim** (`https://nominatim.openstreetmap.org/reverse`), at most one request per second.
- Names are cached in `.cache/geocode.json` for 180 days (`RECAP_CACHE_DIR` overrides the directory), so later renders make zero geocoding requests.
- If Nominatim is unreachable or rate-limited, lookup stops early and the video still renders with `Home`/`Work` labels and date-based chapter titles. `--no-labels` avoids geocoding entirely.

## Input support

Phase 2 reads the Android on-device export shape:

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
- Map tiles are fetched from OpenFreeMap / OpenStreetMap while rendering, which reveals the viewed map areas to the tile host.
- On the first render with labels enabled, approximate visit-cluster coordinates (roughly two dozen) are sent to OpenStreetMap Nominatim for reverse geocoding. Use `--no-labels` to prevent this.

## Attribution

The bottom card permanently shows `OpenFreeMap © OpenMapTiles · Data from OpenStreetMap`, as required for video use by [OpenFreeMap](https://openfreemap.org/). Place-name lookup uses [OpenStreetMap Nominatim](https://nominatim.openstreetmap.org/) under its usage policy. Do not remove the credit from rendered videos.

## Development

```bash
npm test
```

Tests cover coordinate encodings, schema normalisation, local-date period selection, gap splitting and base slicing, chapter/trip planning and timing, Mercator camera fitting, label clustering and geocode caching, 9:16 CLI validation, and expected plans against the supplied `Timeline.json` when present.

## Known limits (Phase 2)

- Output is 9:16 only.
- The base chapter focuses on the dense home core; rare excursions beyond 28 km are not drawn.
- Away-chapter names come from the most-dwelt visit clusters; tiny stops with little dwell time are not labelled.
- No background music yet.
- Full 1080x1920 renders can take several minutes; use `--preview` while iterating.
