import json
import sqlite3
import time
from contextlib import contextmanager

from .config import DB_PATH

SCHEMA = """
CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY,            -- '<platform>:<native id>'
  url TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,         -- youtube | x
  native_id TEXT NOT NULL,
  title TEXT, uploader TEXT, duration REAL, fps REAL,
  width INTEGER, height INTEGER,
  created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS shots (
  id INTEGER PRIMARY KEY,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  start_s REAL NOT NULL, end_s REAL NOT NULL,
  key_s REAL NOT NULL,            -- timestamp of the keyframe
  clip_start REAL NOT NULL, clip_end REAL NOT NULL,   -- playback window
  keyframe_path TEXT,             -- relative to DATA_DIR


  dominant_colors TEXT,           -- JSON [{hex, pct}]
  UNIQUE(video_id, idx)
);
CREATE INDEX IF NOT EXISTS shots_video ON shots(video_id);
CREATE TABLE IF NOT EXISTS canvases (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  items TEXT NOT NULL DEFAULT '[]',   -- JSON list of canvas items (media / note / text)
  created_at REAL NOT NULL DEFAULT (strftime('%s','now')),
  updated_at REAL NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE TABLE IF NOT EXISTS timelines (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_at REAL NOT NULL DEFAULT (strftime('%s','now')),
  updated_at REAL NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE TABLE IF NOT EXISTS canvas_comments (
  id INTEGER PRIMARY KEY,
  canvas_id INTEGER NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
  item_id TEXT,                              -- canvas item this is pinned to (NULL = whole canvas)
  at_s REAL,                                 -- timestamp inside the item's video (media items only)
  text TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at REAL NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS canvas_comments_cv ON canvas_comments(canvas_id);

CREATE TABLE IF NOT EXISTS timeline_clips (
  id INTEGER PRIMARY KEY,
  timeline_id INTEGER NOT NULL REFERENCES timelines(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  start_s REAL NOT NULL, end_s REAL NOT NULL,
  position INTEGER NOT NULL,
  shot_id INTEGER REFERENCES shots(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS clips_tl ON timeline_clips(timeline_id, position);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  timeline_id INTEGER NOT NULL REFERENCES timelines(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  at_s REAL NOT NULL,                       -- source-video moment the comment is pinned to
  scope TEXT NOT NULL DEFAULT 'moment',     -- moment | clip (clip = pinned to the clip's first frame)
  text TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at REAL NOT NULL DEFAULT (strftime('%s','now'))
);
CREATE INDEX IF NOT EXISTS comments_tl ON comments(timeline_id);
-- One row per (entity, stage). This is what makes the pipeline resumable:
-- a stage is skipped only if it is 'done' with identical params.
CREATE TABLE IF NOT EXISTS stages (
  entity TEXT NOT NULL,           -- 'v:<video id>' or 's:<shot id>'
  stage TEXT NOT NULL,
  status TEXT NOT NULL,           -- done | failed
  params TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  updated REAL NOT NULL,
  PRIMARY KEY (entity, stage)
);
"""


def connect() -> sqlite3.Connection:
    # autocommit: single statements commit immediately; tx() does explicit BEGIN/COMMIT
    con = sqlite3.connect(DB_PATH, timeout=30, isolation_level=None)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA foreign_keys=ON")
    con.executescript(SCHEMA)
    cols = {r["name"] for r in con.execute("PRAGMA table_info(shots)")}
    for tbl in ("timelines", "canvases"):  # migration: last-edited time for the project galleries
        have = {r["name"] for r in con.execute(f"PRAGMA table_info({tbl})")}
        if "updated_at" not in have:
            con.execute(f"ALTER TABLE {tbl} ADD COLUMN updated_at REAL")
            con.execute(f"UPDATE {tbl} SET updated_at = created_at")
    have_k = {r["name"] for r in con.execute("PRAGMA table_info(timeline_clips)")}
    if "track" not in have_k:  # migration: layers
        con.execute("ALTER TABLE timeline_clips ADD COLUMN track INTEGER NOT NULL DEFAULT 0")
        con.execute("ALTER TABLE timeline_clips ADD COLUMN at_s REAL")
    for c in ("kf_w", "kf_h"):  # migration: keyframe pixel size, for masonry layout
        if c not in cols:
            con.execute(f"ALTER TABLE shots ADD COLUMN {c} INTEGER")
    return con


def backfill_dims(con):
    from PIL import Image
    from .config import DATA_DIR
    for r in con.execute("SELECT id, keyframe_path FROM shots WHERE keyframe_path IS NOT NULL AND kf_w IS NULL").fetchall():
        try:
            with Image.open(DATA_DIR / r["keyframe_path"]) as im:
                con.execute("UPDATE shots SET kf_w=?, kf_h=? WHERE id=?", (im.width, im.height, r["id"]))
        except Exception:
            pass


@contextmanager
def tx(con):
    try:
        con.execute("BEGIN")
        yield con
        con.execute("COMMIT")
    except BaseException:
        con.execute("ROLLBACK")
        raise


def stage_done(con, entity: str, stage: str, params: str = "") -> bool:
    r = con.execute(
        "SELECT status, params FROM stages WHERE entity=? AND stage=?", (entity, stage)
    ).fetchone()
    return bool(r and r["status"] == "done" and r["params"] == params)


def mark(con, entity, stage, status, params="", error=None):
    con.execute(
        """INSERT INTO stages(entity, stage, status, params, attempts, error, updated)
           VALUES(?,?,?,?,1,?,?)
           ON CONFLICT(entity, stage) DO UPDATE SET
             status=excluded.status, params=excluded.params, error=excluded.error,
             attempts=stages.attempts+1, updated=excluded.updated""",
        (entity, stage, status, params, error, time.time()),
    )


def invalidate(con, entity: str, stages: list[str]):
    con.executemany(
        "DELETE FROM stages WHERE entity=? AND stage=?", [(entity, s) for s in stages]
    )


def j(x):
    return json.dumps(x, ensure_ascii=False)
