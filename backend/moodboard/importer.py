"""Add videos from the app: a one-at-a-time background queue around the ingest pipeline."""
import json
import re
import threading
import uuid
from queue import Queue
from urllib.parse import parse_qs, urlparse

from . import config, db, library
from .pipeline import Ingest

MAX_DURATION = 30 * 60      # seconds; keeps one add from tying up a small host
MAX_WAITING = 10
JOBS: dict[str, dict] = {}
_queue: Queue = Queue()
_lock = threading.Lock()
_worker: threading.Thread | None = None

YT_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"}
X_HOSTS = {"x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com"}


def canonical(url: str) -> tuple[str, str]:
    """-> (video_id like 'youtube:abc', clean url). Only real YouTube / X video links get through,
    so the server never fetches an arbitrary address typed into the box."""
    u = (url or "").strip()
    if "://" not in u:
        u = "https://" + u
    p = urlparse(u)
    host = (p.hostname or "").lower()
    parts = [x for x in p.path.split("/") if x]
    vid = None
    if p.scheme in ("http", "https"):
        if host == "youtu.be" and parts:
            vid = parts[0]
        elif host in YT_HOSTS:
            if p.path == "/watch":
                vid = (parse_qs(p.query).get("v") or [None])[0]
            elif len(parts) == 2 and parts[0] in ("shorts", "embed", "live", "v"):
                vid = parts[1]
        if vid and re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
            return f"youtube:{vid}", f"https://www.youtube.com/watch?v={vid}"
        if host in X_HOSTS and len(parts) >= 3 and parts[1] == "status" and parts[2].isdigit() and re.fullmatch(r"\w{1,30}", parts[0]):
            return f"x:{parts[2]}", f"https://x.com/{parts[0]}/status/{parts[2]}"
    raise ValueError("Paste a YouTube or X video link, like https://www.youtube.com/watch?v=…")


def _in_library(c, vid: str):
    return c.execute("SELECT v.title, count(s.id) AS n FROM videos v JOIN shots s ON s.video_id=v.id "
                     "AND s.keyframe_path IS NOT NULL AND s.dominant_colors IS NOT NULL WHERE v.id=? GROUP BY v.id", (vid,)).fetchone()


def jobs() -> list[dict]:
    return list(JOBS.values())


def submit(url: str) -> dict:
    global _worker
    vid, clean = canonical(url)
    with _lock:
        for j in JOBS.values():
            if j["video_id"] == vid and j["status"] in ("queued", "running"):
                return j
        job = {"id": uuid.uuid4().hex[:10], "video_id": vid, "url": clean, "status": "queued", "step": "Waiting",
               "title": None, "error": None, "shots": 0, "warning": None}
        have = _in_library(db.connect(), vid)
        if have:
            job.update(status="done", step="Already in your library", title=have["title"], shots=have["n"])
            JOBS[job["id"]] = job
            return job
        if sum(j["status"] in ("queued", "running") for j in JOBS.values()) >= MAX_WAITING:
            raise ValueError("Too many videos are already waiting. Try again when some finish.")
        JOBS[job["id"]] = job
        _queue.put(job)
        if not (_worker and _worker.is_alive()):
            _worker = threading.Thread(target=_run, daemon=True)
            _worker.start()
    return job


def _friendly(msg: str) -> str:
    m = msg.lower()
    if "confirm you" in m and "bot" in m or "http error 429" in m or "http error 403" in m or "failed to extract any player response" in m:
        return "YouTube refused this server's request (it blocks many cloud hosts). Add the video from the app running on your computer."
    if "private video" in m or "video unavailable" in m or "not available" in m:
        return "That video is private, removed or not available."
    if "no video could be found" in m:
        return "That post has no video."
    return msg.replace("DownloadError: ", "").replace("ERROR: ", "")[:240]


def _discard(vid: str):
    """Remove the half-added video so a retry starts clean."""
    c = db.connect()
    ids = [r["id"] for r in c.execute("SELECT id FROM shots WHERE video_id=?", (vid,))]
    with db.tx(c):
        for sid in ids:
            c.execute("DELETE FROM stages WHERE entity=?", (f"s:{sid}",))
        c.execute("DELETE FROM stages WHERE entity=?", (f"v:{vid}",))
        c.execute("DELETE FROM videos WHERE id=?", (vid,))


def _process(job: dict):
    vid = job["video_id"]
    ing = Ingest(on_step=lambda s: job.update(step=s))
    row = ing.con.execute("SELECT url FROM videos WHERE id=?", (vid,)).fetchone()
    url = row["url"] if row else job["url"]
    job["step"] = "Reading video info"
    info = ing.info(url)
    if f"{vid.split(':')[0]}:{info['id']}" != vid:  # X ids differ from the post id: key on what the extractor reports
        vid = job["video_id"] = f"{vid.split(':')[0]}:{info['id']}"
        have = _in_library(ing.con, vid)
        if have:
            job.update(status="done", step="Already in your library", title=have["title"], shots=have["n"])
            return
    job["title"] = info.get("title")
    if info.get("is_live") or not info.get("duration"):
        raise ValueError("Live streams can't be added.")
    if info["duration"] > MAX_DURATION:
        raise ValueError(f"That video is longer than {MAX_DURATION // 60} minutes.")
    ing.run_video(url)
    have = _in_library(ing.con, vid)
    if not have:
        bad = ing.con.execute("SELECT error FROM stages WHERE status='failed' AND (entity=? OR entity IN "
                              "(SELECT 's:' || id FROM shots WHERE video_id=?)) LIMIT 1", (f"v:{vid}", vid)).fetchone()
        raise RuntimeError(bad["error"] if bad else "No shots could be read from that video.")
    db.backfill_dims(ing.con)
    job["shots"] = have["n"]
    job["step"] = "Saving"
    try:
        library.publish(vid)
    except Exception as e:  # the video is usable now; just say it may not survive a restart
        print("library publish failed:", e, flush=True)
        job["warning"] = "Added, but it could not be backed up, so it may disappear when the server restarts."
    job.update(status="done", step="Done")


def _run():
    while True:
        job = _queue.get()
        job["status"] = "running"
        try:
            _process(job)
        except Exception as e:
            try:
                _discard(job["video_id"])
            except Exception as e2:
                print("cleanup failed:", e2, flush=True)
            job.update(status="failed", step="Failed", error=_friendly(f"{type(e).__name__}: {e}" if not isinstance(e, ValueError) else str(e)))
