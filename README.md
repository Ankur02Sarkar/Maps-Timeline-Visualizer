# Timeline Recap

Turn a Google Maps **Timeline.json** export into a vertical map video of where you went.

The map is a real street map built with [MapLibre GL JS](https://maplibre.org/) and [OpenFreeMap](https://openfreemap.org/) vector tiles, restyled to match the reference recap look: cream land, teal water, blue place names, a magenta route, pill labels and a dark summary card.

> Status: **Phase 1 (v0.1)** — end-to-end overview recap. Automatic zoom chapters, trip arcs and resolved stop names arrive in Phase 2.

## Requirements

- Node.js 22 or newer (tested on Node 24)
- Google Chrome (or a Chromium browser via `RECAP_CHROME_PATH`)
- `ffmpeg` and `ffprobe` on `PATH` (tested with FFmpeg 9)
- Internet access for map tiles

```bash
npm install
```

## Usage

```bash
# Latest year in the file (default)
node bin/recap.js Timeline.json

# Explicit period
node bin/recap.js Timeline.json --period year --year 2026
node bin/recap.js Timeline.json --period month --month 2026-03
node bin/recap.js Timeline.json --period week --week 2026-W11
node bin/recap.js Timeline.json --period range --from 2026-03-10 --to 2026-03-18

# Fast half-resolution draft (540x960 @ 24 fps)
node bin/recap.js Timeline.json --preview

# One PNG frame at 6 seconds into the video
node bin/recap.js Timeline.json --still 6 --out out/frame.png

# Print the computed plan without rendering
node bin/recap.js Timeline.json --inspect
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
| `--duration SECONDS` | Video length, 3–180 s. Default: automatic (Phase 1: 12 s). |
| `--fps N` | 12–60. Default: 30 (preview: 24). |
| `--size WxH` | Must be 9:16. Default: `1080x1920` (preview: `540x960`). |
| `--title TEXT` | Card title. Default: `My Journey`. |
| `--units km\|mi` | Distance units. Default: `km`. |
| `--labels` / `--no-labels` | Show or hide Home/Work labels. Default: show. |
| `--preview` | 540x960 at 24 fps draft. |
| `--still SECONDS` | Render a single PNG instead of a video. |
| `--inspect` | Print a plan summary as JSON and exit. |
| `--basemap openfreemap` | Map tiles provider. Default: OpenFreeMap Positron. |

Videos are **always 9:16**. `1920x1080`, square and other sizes are rejected.

## What gets rendered

- Real OpenStreetMap vector tiles for India and surrounding regions, with English place labels, state/country labels, roads, water and boundaries.
- Your recorded path drawn progressively in magenta with a white casing and a playhead marker.
- **Recorded distance** summed from Timeline `activity.distanceMeters` (not from sparse path points, which retrace the same movement and miss straight-line flights). If no activity records exist in the selection, local trail distance is used instead.
- Days and spatially clustered places (visits within 150 m count as one place).
- Long jumps between path points (flight-sized or after a long time gap) are split out of the ground route rather than drawn as roads. Phase 1 does not yet draw them as arcs.
- Home and Work labels when those places were actually visited in the selected period.

## Input support

Phase 1 reads the Android on-device export shape:

```json
{ "semanticSegments": [ ... ], "rawSignals": [ ... ], "userLocationProfile": { ... } }
```

Records used:

- `timelinePath` points for route geometry
- `visit.topCandidate.placeLocation` / `placeId` / `semanticType` for stops
- `activity.start` / `end` / `distanceMeters` / `topCandidate.type` for movement and distance
- `userLocationProfile.frequentPlaces` labels (`HOME`, `WORK`)

Older Takeout `timelineObjects` files and iPhone root-array exports are rejected with an explanatory error. `rawSignals` are not needed for the initial route reconstruction.

## Privacy

`Timeline.json` is sensitive location data.

- It is never uploaded anywhere by this tool; parsing and rendering happen locally.
- It is ignored by `.gitignore` and must not be committed.
- Map tiles are fetched from OpenFreeMap / OpenStreetMap while rendering, which necessarily reveals the viewed map area to the tile host.

## Attribution

The bottom card permanently shows `OpenFreeMap © OpenMapTiles · Data from OpenStreetMap`, as required for video use by [OpenFreeMap](https://openfreemap.org/). Do not remove this credit from rendered videos.

## Development

```bash
npm test
```

Tests cover coordinate encodings, schema normalisation, local-date period selection (including a check against the supplied `Timeline.json` when present), gap splitting, stats, plan timing and 9:16 CLI validation.

## Known limits (Phase 1)

- One fixed overview camera for the whole selection. City-level detail for a year selection is not visible until Phase 2's automatic zoom chapters.
- Home and Work are the only labels; no reverse-geocoded stop names yet.
- Long jumps are omitted from the drawn line.
- No background music.
