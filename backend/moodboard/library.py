"""Videos added at runtime must survive hosts with an ephemeral disk: each one is saved to the private
dataset as library/added/<id>.json (its rows) plus its keyframes, and merged back into the db on boot."""
import json
import os

from . import config, db, persist

ADDED = config.DATA_DIR / "added"


def _safe(vid: str) -> str:
    return vid.replace(":", "_")


def publish(vid: str):
    c = db.connect()
    bundle = {"video": dict(c.execute("SELECT * FROM videos WHERE id=?", (vid,)).fetchone()),
              "shots": [dict(r) for r in c.execute("SELECT * FROM shots WHERE video_id=? ORDER BY idx", (vid,))]}
    ADDED.mkdir(parents=True, exist_ok=True)
    path = ADDED / f"{_safe(vid)}.json"
    path.write_text(json.dumps(bundle))
    if not persist.enabled():
        return
    from huggingface_hub import CommitOperationAdd, HfApi
    ops = [CommitOperationAdd(f"library/added/{path.name}", str(path))]
    ops += [CommitOperationAdd(f"library/{s['keyframe_path']}", str(config.DATA_DIR / s["keyframe_path"]))
            for s in bundle["shots"] if s["keyframe_path"] and (config.DATA_DIR / s["keyframe_path"]).exists()]
    HfApi(token=persist.TOKEN).create_commit(persist.REPO, ops, repo_type="dataset", commit_message=f"add video {vid}")


def merge() -> int:
    """Insert any saved video that the db doesn't have. Shot ids are kept (projects refer to them) unless taken."""
    if not ADDED.is_dir():
        return 0
    c, n = db.connect(), 0
    cols = {t: [r["name"] for r in c.execute(f"PRAGMA table_info({t})")] for t in ("videos", "shots")}

    def insert(table, row):
        keys = [k for k in cols[table] if k in row]
        c.execute(f"INSERT INTO {table}({','.join(keys)}) VALUES({','.join('?' * len(keys))})", [row[k] for k in keys])

    for path in sorted(ADDED.glob("*.json")):
        try:
            b = json.loads(path.read_text())
            if c.execute("SELECT 1 FROM videos WHERE id=? OR url=?", (b["video"]["id"], b["video"]["url"])).fetchone():
                continue
            with db.tx(c):
                insert("videos", b["video"])
                for s in b["shots"]:
                    if c.execute("SELECT 1 FROM shots WHERE id=?", (s["id"],)).fetchone():
                        s.pop("id")
                    insert("shots", s)
            n += 1
        except Exception as e:  # one bad file must not stop the app from starting
            print("could not merge", path.name, e, flush=True)
    return n
