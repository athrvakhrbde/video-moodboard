# Video Moodboard

A Pinterest-style board for video *shots*. Paste YouTube / X links into `urls.txt`, ingest them, then browse,
filter and collect shots on named boards. No AI, and nothing is downloaded: videos are read as streams.

## Run

```bash
# one-time
cd backend && python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
cd ../frontend && npm install && npm run build

# ingest (resumable + idempotent: re-run any time, only missing work is done)
cd ../backend && .venv/bin/python -m moodboard.cli ingest

# serve the app (API + built UI) at http://localhost:8000
.venv/bin/python -m uvicorn moodboard.api:app --port 8000
```

Frontend dev with hot reload: `cd frontend && npm run dev` (proxies `/api` and `/media` to :8000).

## How ingest works

`urls.txt` → per video: **resolve** metadata/stream URL with yt-dlp (no download) → **detect** cuts with
PySceneDetect (ffmpeg decodes the remote stream, frames are piped in) → **keyframe** per shot (ffmpeg seeks
inside the stream, saves one JPEG) → **colors** (5 dominant colours, median cut).

State lives in SQLite (`data/moodboard.db`), table `stages`: a stage is skipped only if it is `done` with
identical params. Failures are recorded and retried next run; one bad shot/video never blocks the rest.
Changing `DETECT_THRESHOLD` / `DETECT_MIN_SCENE_SEC` (env vars) re-detects and rebuilds shots.

Dev aid: `ingest --limit-videos N`, `ingest --limit-seconds S`, `ingest --urls other.txt`.

## The app: three sections (top nav)

**Home**: masonry grid of every shot. Hover a YouTube shot to play its window. Filter by colour family, source
video, shot length and title; **≈ Similar** ranks shots by palette. `＋ Add` lists your recent timelines and canvases (or starts a new one) and puts the shot there.

**Add video** (top right on Home): paste a YouTube or X link and it is split into shots in the background (max 30
minutes per video). On a host with `HF_TOKEN` + `BACKUP_REPO`, each added video is saved to that private dataset and
merged back after a restart. YouTube refuses requests from many cloud hosts (Render included): add the video in a local
run, then `cd backend && .venv/bin/python -m moodboard.cli publish --repo <user/dataset>` and restart the host.

**Patterns**: a gallery of still images. Add, drop or paste JPEG/PNG/WebP/GIF files (up to 20 MB), then search by
name or filter by colour. **Rings** is its own section inside Patterns; images added while it is open go there, and it can be narrowed to plain rings or rings with something on top. Saved to the same private dataset as added videos.

The look is defined in [DESIGN.md](DESIGN.md).

**Timelines**: a gallery of timeline projects (new, rename, duplicate, delete; each opens at `#/timelines/<id>`), and a
Clipchamp-style editor for each one. Media bin (shots / whole videos), preview player, and a timeline with a
ruler, playhead, filmstrip clips, trim handles, split, reorder, duplicate, undo/redo and autosave. **Layers**: add up to
five layers above the base track; layer clips sit at any time and may leave gaps, and where clips overlap the highest
layer covers the ones below (cut-aways / B-roll). Preview and export both play the flattened stack; empty stretches
render black. Pin comments to a
moment or a whole clip (they follow the footage through trims and reorders). **Export** renders an MP4 (720p/1080p):
ffmpeg reads only the clipped ranges straight from each stream, re-encodes them and joins them. Only the final file
is kept (`data/exports/`, cached by content).
Keys: Space play · S split · C comment · Del delete · arrows step · Ctrl/⌘Z undo.

**Canvases**: a gallery of canvas projects (same actions; `#/canvases/<id>`), and an infinite Figma-style canvas for each. Pan (scroll / Space+drag), zoom (Ctrl/⌘+scroll, pinch), marquee and
shift selection, move, resize, duplicate, z-order, sticky notes and text. Drop in shots, whole videos, or a timeline's
clips as playable tiles (double-click or ▶ plays in place). **Trim**: select a video tile and drag the in/out handles
(or type seconds) to choose which part plays; the marker previews a moment. **Comments** pin to a tile at a timestamp (or
to the whole canvas); they show as dots on the tile and in a side panel. Autosaves; **Export PNG** renders the whole canvas.
Keys: V select · H pan · N note · T text · C comment · Ctrl/⌘A · Shift+1 fit.

## Known limits

- YouTube embed `start`/`end` are whole seconds, so a shot's playback window on Home/Canvas can be off by up to a second.
- X embeds can't seek: X shots show in Home/Canvas but can't play a window, and can't be used in timelines/exports.
- Timeline preview uses one embedded player, so it pauses ~1s when switching to a different source video. The exported
  MP4 has no such gaps.
- Stream URLs expire, so they are resolved fresh each run/export; a removed/private video keeps its keyframes but can't
  play or export.
- Shot detection runs at ~2x realtime, so long videos take a while.
- Comments are not rendered into exported videos.

## Access
With `APP_PASSWORD` set, anyone with the link can browse; only someone signed in with the password can add, edit,
delete or export. Without it (local runs) everything is open.
