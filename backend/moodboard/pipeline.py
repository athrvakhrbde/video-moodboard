"""Resumable, idempotent ingest. Re-running does only the work that is missing.

Stage order per video:  resolve -> detect -> keyframe -> colors
A stage is skipped iff stages(entity, stage) is 'done' with identical params.
Failures are recorded and retried next run; they never block other shots/videos.
"""
import sys
import traceback

from . import colors, config, db, detect, frames, sources

DETECT_PARAMS = f"v1;thr={config.DETECT_THRESHOLD};min={config.DETECT_MIN_SCENE_SEC}"
SHOT_STAGES = ["keyframe", "colors"]


def log(*a):
    print(*a, file=sys.stderr, flush=True)


class Ingest:
    def __init__(self, limit_seconds=None, on_step=None):
        self.con = db.connect()
        self.on_step = on_step or (lambda text: None)  # progress for the in-app "Add video"
        self.limit_seconds = limit_seconds  # dev aid: only analyse the first N seconds
        self._info = {}

    # -- helpers ---------------------------------------------------------
    def info(self, url):
        if url not in self._info:  # stream URLs expire, so resolve fresh per run
            self._info[url] = sources.extract(url)
        return self._info[url]

    def guarded(self, entity, stage, params, fn):
        """Run fn unless already done. Record done/failed. Returns True if work ran OK."""
        if db.stage_done(self.con, entity, stage, params):
            return False
        try:
            fn()
        except Exception as e:
            db.mark(self.con, entity, stage, "failed", params, f"{type(e).__name__}: {e}"[:500])
            log(f"  ! {entity} {stage} failed: {e}")
            if "-v" in sys.argv:
                traceback.print_exc()
            return False
        db.mark(self.con, entity, stage, "done", params)
        return True

    # -- per video -------------------------------------------------------
    def run(self, urls):
        for url in urls:
            try:
                self.run_video(url)
            except Exception as e:
                log(f"! {url}: {type(e).__name__}: {e}")
        db.backfill_dims(self.con)
        self.report()

    def run_video(self, url):
        platform = sources.platform_of(url)
        row = self.con.execute("SELECT * FROM videos WHERE url=?", (url,)).fetchone()
        if row is None:
            info = self.info(url)
            vid = f"{platform}:{info['id']}"
            f = sources.pick_stream(info, config.DETECT_MAX_HEIGHT)
            self.con.execute(
                "INSERT OR IGNORE INTO videos(id,url,platform,native_id,title,uploader,duration,fps,width,height,created_at)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,strftime('%s','now'))",
                (vid, url, platform, str(info["id"]), info.get("title"), info.get("uploader"),
                 info.get("duration"), float(f.get("fps") or info.get("fps") or 24),
                 info.get("width") or f["width"], info.get("height") or f["height"]))
            row = self.con.execute("SELECT * FROM videos WHERE url=?", (url,)).fetchone()
        vid = row["id"]
        log(f"== {vid}  {row['title']}")

        dp = DETECT_PARAMS + (f";lim={self.limit_seconds}" if self.limit_seconds else "")
        if not db.stage_done(self.con, f"v:{vid}", "detect", dp):
            self.on_step("Finding shots")
            try:
                self.do_detect(url, row, dp)
            except Exception as e:  # record it so it shows up in `stages` and is retried next run
                db.mark(self.con, f"v:{vid}", "detect", "failed", dp, f"{type(e).__name__}: {str(e)[:300]}")
                log(f"  ! detect failed for {vid}: {str(e)[:160]}")
                return

        shots = self.con.execute("SELECT * FROM shots WHERE video_id=? ORDER BY idx", (vid,)).fetchall()
        if not shots:
            return
        pending_kf = [s for s in shots if not db.stage_done(self.con, f"s:{s['id']}", "keyframe")
                      or not (config.DATA_DIR / (s["keyframe_path"] or "x")).exists()]
        if pending_kf:
            info = self.info(url)
            f = sources.pick_stream(info, config.KEYFRAME_MAX_HEIGHT)
            for n, s in enumerate(pending_kf, 1):
                self.on_step(f"Grabbing frames {n} of {len(pending_kf)}")
                db.invalidate(self.con, f"s:{s['id']}", ["keyframe"])  # file may have gone missing
                self.guarded(f"s:{s['id']}", "keyframe", "", lambda s=s: self.do_keyframe(s, f))
            log(f"  keyframes: {len(pending_kf)} attempted")
        self.on_step("Reading colours")
        for s in self.con.execute("SELECT * FROM shots WHERE video_id=? ORDER BY idx", (vid,)).fetchall():
            if not s["keyframe_path"] or not db.stage_done(self.con, f"s:{s['id']}", "keyframe"):
                continue
            self.guarded(f"s:{s['id']}", "colors", "", lambda s=s: self.do_colors(s))

    def do_detect(self, url, row, params):
        vid = row["id"]
        info = self.info(url)
        f = sources.pick_stream(info, config.DETECT_MAX_HEIGHT)
        log(f"  detecting shots on {f['height']}p stream ...")
        shots = detect.detect_shots(f["url"], float(f.get("fps") or row["fps"]), f["width"], f["height"],
                                    info["duration"], f.get("http_headers"), self.limit_seconds)
        with db.tx(self.con) as c:
            old = [r["id"] for r in c.execute("SELECT id FROM shots WHERE video_id=?", (vid,))]
            for sid in old:
                c.execute("DELETE FROM stages WHERE entity=?", (f"s:{sid}",))
            c.execute("DELETE FROM shots WHERE video_id=?", (vid,))  # re-detect => redo downstream
            for i, (a, b) in enumerate(shots):
                key = (a + b) / 2
                ce = min(a + config.CLIP_SECONDS, b)
                c.execute("INSERT INTO shots(video_id,idx,start_s,end_s,key_s,clip_start,clip_end)"
                          " VALUES(?,?,?,?,?,?,?)", (vid, i, a, b, key, a, ce))
            db.mark(c, f"v:{vid}", "detect", "done", params)
        log(f"  -> {len(shots)} shots")

    def do_keyframe(self, s, f):
        rel = f"keyframes/{s['video_id'].replace(':', '_')}/{s['idx']:04d}.jpg"
        frames.extract_keyframe(f["url"], s["key_s"], config.DATA_DIR / rel, f.get("http_headers"),
                                config.KEYFRAME_MAX_HEIGHT)
        self.con.execute("UPDATE shots SET keyframe_path=? WHERE id=?", (rel, s["id"]))

    def do_colors(self, s):
        cols = colors.dominant_colors(config.DATA_DIR / s["keyframe_path"])
        self.con.execute("UPDATE shots SET dominant_colors=? WHERE id=?", (db.j(cols), s["id"]))

    def report(self):
        def q(sql, *args):
            return self.con.execute(sql, args).fetchone()[0]
        log(f"\nvideos={q('select count(*) from videos')} shots={q('select count(*) from shots')} "
            f"keyframes={q('select count(*) from shots where keyframe_path is not null')} "
            f"colors={q('select count(*) from shots where dominant_colors is not null')} "
            f"failed_stages={q('select count(*) from stages where status = ?', 'failed')}")
