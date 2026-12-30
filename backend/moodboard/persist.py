"""Keep user projects (timelines, canvases, comments) safe on hosts with an ephemeral disk.

When HF_TOKEN and BACKUP_REPO (a private Hugging Face *dataset*, "user/name") are set:
  * after any successful write, a snapshot is uploaded shortly after;
  * image changes are queued and go up together with it, at most one commit per EVERY seconds
    (Hugging Face refuses more than 128 commits an hour), and are retried until they succeed;
  * on boot, if there are no projects yet, the last snapshot is restored (original ids kept).
The shot library itself is read-only and ships with the image, so only projects need saving.
"""
import json
import os
import threading
import time

from . import config, db

TOKEN = os.getenv("HF_TOKEN", "")
REPO = os.getenv("BACKUP_REPO", "")
FILE = "projects.json"
DELAY = 15
EVERY = 60
_lock = threading.Lock()         # guards the queue
_committing = threading.Lock()   # one commit at a time
_timer: threading.Timer | None = None
_files: dict[str, bytes | None] = {}  # path in the dataset -> new content, or None to delete
_projects = False
_last = 0.0
failing = False  # the last commit failed; what it held is still queued


def enabled() -> bool:
    return bool(TOKEN and REPO)


def snapshot() -> dict:
    c = db.connect()
    tls = []
    for t in c.execute("SELECT * FROM timelines ORDER BY id"):
        clips = [dict(r) for r in c.execute(
            "SELECT video_id,start_s,end_s,position,shot_id,track,at_s FROM timeline_clips WHERE timeline_id=? ORDER BY position", (t["id"],))]
        cms = [dict(r) for r in c.execute(
            "SELECT video_id,at_s,scope,text,resolved,created_at FROM comments WHERE timeline_id=?", (t["id"],))]
        tls.append({"id": t["id"], "name": t["name"], "created_at": t["created_at"], "updated_at": t["updated_at"], "clips": clips, "comments": cms})
    cvs = [{"id": r["id"], "name": r["name"], "items": json.loads(r["items"]), "created_at": r["created_at"], "updated_at": r["updated_at"],
            "comments": [dict(m) for m in c.execute("SELECT item_id,at_s,text,resolved,created_at FROM canvas_comments WHERE canvas_id=?", (r["id"],))]}
           for r in c.execute("SELECT * FROM canvases ORDER BY id")]
    return {"version": 1, "saved_at": time.time(), "timelines": tls, "canvases": cvs}


def restore(data: dict) -> tuple[int, int]:
    c = db.connect()
    valid_v = {r[0] for r in c.execute("SELECT id FROM videos")}
    valid_s = {r[0] for r in c.execute("SELECT id FROM shots")}
    with db.tx(c):
        for t in data.get("timelines", []):
            c.execute("INSERT INTO timelines(id,name,created_at,updated_at) VALUES(?,?,?,?)", (t["id"], t["name"], t["created_at"], t["updated_at"]))
            for k in t["clips"]:
                if k["video_id"] in valid_v:
                    c.execute("INSERT INTO timeline_clips(timeline_id,video_id,start_s,end_s,position,shot_id,track,at_s) VALUES(?,?,?,?,?,?,?,?)",
                              (t["id"], k["video_id"], k["start_s"], k["end_s"], k["position"], k["shot_id"] if k["shot_id"] in valid_s else None,
                               k.get("track", 0), k.get("at_s")))
            for m in t["comments"]:
                if m["video_id"] in valid_v:
                    c.execute("INSERT INTO comments(timeline_id,video_id,at_s,scope,text,resolved,created_at) VALUES(?,?,?,?,?,?,?)",
                              (t["id"], m["video_id"], m["at_s"], m["scope"], m["text"], m["resolved"], m["created_at"]))
        for v in data.get("canvases", []):
            c.execute("INSERT INTO canvases(id,name,items,created_at,updated_at) VALUES(?,?,?,?,?)",
                      (v["id"], v["name"], json.dumps(v["items"]), v["created_at"], v["updated_at"]))
            for m in v.get("comments", []):
                c.execute("INSERT INTO canvas_comments(canvas_id,item_id,at_s,text,resolved,created_at) VALUES(?,?,?,?,?,?)",
                          (v["id"], m["item_id"], m["at_s"], m["text"], m["resolved"], m["created_at"]))
    return len(data.get("timelines", [])), len(data.get("canvases", []))


def queue(add: dict[str, bytes] | None = None, remove: list[str] = ()):
    with _lock:
        _files.update(add or {})
        _files.update(dict.fromkeys(remove))
        _arm()


def schedule():
    """Projects changed: snapshot them with the next commit."""
    global _projects
    if not enabled():
        return
    with _lock:
        _projects = True
        _arm()


def _arm():
    """Start the timer for the next commit, unless one is waiting. Call with _lock held."""
    global _timer
    if _timer is None:
        _timer = threading.Timer(max(DELAY, _last + EVERY - time.monotonic()), flush)
        _timer.daemon = True
        _timer.start()


def flush():
    """Commit everything queued, now. Also called on shutdown."""
    global _timer, _projects, _last, failing
    with _committing:
        with _lock:
            if _timer:
                _timer.cancel()
                _timer = None
            files, projects = dict(_files), _projects
            _files.clear()
            _projects = False
        if not files and not projects:
            return
        try:
            from huggingface_hub import CommitOperationAdd, CommitOperationDelete, HfApi
            api = HfApi(token=TOKEN)
            # deleting a file that never reached the dataset would fail the whole commit
            there = set(api.list_repo_files(REPO, repo_type="dataset")) if None in files.values() else set()
            ops = [CommitOperationAdd(k, v) for k, v in files.items() if v is not None]
            ops += [CommitOperationDelete(k) for k, v in files.items() if v is None and k in there]
            if projects:
                ops.append(CommitOperationAdd(FILE, json.dumps(snapshot()).encode()))
            if ops:
                _last = time.monotonic()
                api.create_commit(REPO, ops, repo_type="dataset", commit_message="backup")
            failing = False
        except Exception as e:  # never break the app over a backup
            print("backup failed:", e, flush=True)
            failing = True
            with _lock:
                for k, v in files.items():
                    _files.setdefault(k, v)  # a newer change to the same file wins
                _projects = _projects or projects
                _arm()


def boot_restore():
    """Called once at startup. Creates the private dataset if needed and restores the last snapshot into an empty DB."""
    if not enabled():
        return
    try:
        from huggingface_hub import HfApi, hf_hub_download
        HfApi(token=TOKEN).create_repo(REPO, repo_type="dataset", private=True, exist_ok=True)
        c = db.connect()
        if c.execute("SELECT (SELECT COUNT(*) FROM timelines)+(SELECT COUNT(*) FROM canvases)").fetchone()[0]:
            return
        try:
            p = hf_hub_download(REPO, FILE, repo_type="dataset", token=TOKEN, force_download=True)
        except Exception:
            print("no backup yet", flush=True)
            return
        print("restored projects:", restore(json.load(open(p))), flush=True)
    except Exception as e:
        print("restore failed:", e, flush=True)
