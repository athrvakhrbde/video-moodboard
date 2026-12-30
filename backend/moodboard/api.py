import json
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import auth, importer, keepawake, layers, library, patterns, persist, colorfam, config, db, export as exporter

app = FastAPI(title="Video Moodboard")
app.middleware("http")(auth.gate)


@app.middleware("http")
async def backup_on_write(request, call_next):
    r = await call_next(request)
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and r.status_code < 400 and request.url.path.startswith("/api/") \
            and not request.url.path.startswith("/api/auth/"):
        persist.schedule()
    return r


@app.on_event("startup")
def _restore():
    n = library.merge()  # before projects: they may use videos that were added at runtime
    if n:
        print(f"merged {n} added video(s)", flush=True)
    persist.boot_restore()
    patterns.start_fetch()
    keepawake.start()


@app.on_event("shutdown")
def _save_queued():
    persist.flush()  # a redeploy or restart must not drop what is still waiting


app.include_router(auth.router)
app.include_router(patterns.router)
FRONTEND = config.ROOT / "frontend" / "dist"


def con():
    c = db.connect()
    db.backfill_dims(c)
    return c


def embed_info(platform: str, native_id: str, a: float, b: float) -> dict:
    if platform == "youtube":
        s, e = int(a), max(int(a) + 1, int(round(b)))
        return {"kind": "youtube", "src": (
            f"https://www.youtube-nocookie.com/embed/{native_id}?start={s}&end={e}&autoplay=1&mute=1"
            f"&controls=0&loop=1&playlist={native_id}&modestbranding=1&playsinline=1&rel=0&disablekb=1"),
            "watch": f"https://www.youtube.com/watch?v={native_id}&t={int(a)}s"}
    return {"kind": "x", "src": f"https://platform.twitter.com/embed/Tweet.html?id={native_id}",
            "watch": None}


def shot_row(r) -> dict:
    cols = json.loads(r["dominant_colors"] or "[]")
    return {
        "id": r["id"], "video_id": r["video_id"], "idx": r["idx"], "video_title": r["title"],
        "platform": r["platform"], "url": r["url"], "native_id": r["native_id"], "duration": r["duration"],
        "start": r["start_s"], "end": r["end_s"], "length": round(r["end_s"] - r["start_s"], 2),
        "image": f"/media/{r['keyframe_path']}", "w": r["kf_w"] or 16, "h": r["kf_h"] or 9,
        "colors": cols, "families": colorfam.families_of(cols),
        "embed": embed_info(r["platform"], r["native_id"], r["clip_start"], r["clip_end"]),
    }


SELECT = """SELECT s.*, v.title, v.platform, v.url, v.native_id, v.duration FROM shots s
            JOIN videos v ON v.id = s.video_id WHERE s.keyframe_path IS NOT NULL AND s.dominant_colors IS NOT NULL"""


class AddVideo(BaseModel):
    url: str


@app.post("/api/videos")
def add_video(body: AddVideo):
    if len(body.url) > 500:
        raise HTTPException(400, "That link is too long.")
    try:
        return importer.submit(body.url)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.get("/api/videos/jobs")
def video_jobs():
    return importer.jobs()


@app.get("/api/facets")
def facets():
    c = con()
    vids = [dict(r) for r in c.execute(
        "SELECT v.id, v.title, v.platform, v.native_id, v.duration, count(s.id) AS shots, "
        "(SELECT '/media/' || keyframe_path FROM shots k WHERE k.video_id=v.id AND k.keyframe_path IS NOT NULL ORDER BY idx LIMIT 1) AS thumb "
        "FROM videos v JOIN shots s ON s.video_id=v.id AND s.keyframe_path IS NOT NULL AND s.dominant_colors IS NOT NULL "
        "GROUP BY v.id ORDER BY v.created_at")]
    return {"videos": vids, "colors": [{"name": n, "hex": colorfam.SWATCH[n]} for n in colorfam.FAMILIES]}


@app.get("/api/shots")
def shots(video: str | None = None, color: str | None = None, min_len: float = 0,
          max_len: float = 1e9, q: str | None = None, ids: str | None = None, limit: int = 2000):
    c = con()
    sql, args = SELECT, []
    if video:
        sql += " AND s.video_id=?"; args.append(video)
    if q:
        sql += " AND v.title LIKE ?"; args.append(f"%{q}%")
    if ids:
        want = [int(i) for i in ids.split(",") if i.strip().isdigit()]
        sql += f" AND s.id IN ({','.join('?' * len(want))})"; args += want
    sql += " AND (s.end_s - s.start_s) BETWEEN ? AND ? ORDER BY s.video_id, s.idx LIMIT ?"
    args += [min_len, max_len, limit]
    out = [shot_row(r) for r in c.execute(sql, args)]
    if color:
        wanted = set(color.split(","))
        out = [s for s in out if wanted & set(s["families"])]
    return out


@app.get("/api/shots/{shot_id}/similar")
def similar(shot_id: int, limit: int = 24):
    c = con()
    rows = [shot_row(r) for r in c.execute(SELECT)]
    me = next((s for s in rows if s["id"] == shot_id), None)
    if not me:
        raise HTTPException(404)
    scored = sorted(((colorfam.palette_distance(me["colors"], s["colors"]), s) for s in rows if s["id"] != shot_id),
                    key=lambda t: t[0])
    return [s for _, s in scored[:limit]]


class NameIn(BaseModel):
    name: str


# ---- timelines ----------------------------------------------------------
MIN_CLIP = 0.2


class ClipIn(BaseModel):
    video_id: str
    start: float
    end: float
    shot_id: int | None = None
    position: int | None = None
    track: int = 0
    at: float | None = None


class ClipPatch(BaseModel):
    start: float
    end: float


class Order(BaseModel):
    clip_ids: list[int]


def check_range(c, video_id, start, end):
    v = c.execute("SELECT * FROM videos WHERE id=?", (video_id,)).fetchone()
    if not v:
        raise HTTPException(404, "unknown video")
    if v["platform"] != "youtube":
        raise HTTPException(400, "only YouTube videos can be used in timelines (X embeds can't seek)")
    if start < 0 or end - start < MIN_CLIP or (v["duration"] and end > v["duration"] + 0.01):
        raise HTTPException(400, f"invalid range: need {MIN_CLIP}s+ within 0-{v['duration']:.1f}s")


def clip_dict(c, r):
    shot = (c.execute("SELECT * FROM shots WHERE id=?", (r["shot_id"],)).fetchone() if r["shot_id"] else None) or \
        c.execute("SELECT * FROM shots WHERE video_id=? AND keyframe_path IS NOT NULL AND start_s<=? "
                  "ORDER BY start_s DESC LIMIT 1", (r["video_id"], r["start_s"])).fetchone()
    v = c.execute("SELECT * FROM videos WHERE id=?", (r["video_id"],)).fetchone()
    return {"id": r["id"], "video_id": r["video_id"], "native_id": v["native_id"], "title": v["title"],
            "start": r["start_s"], "end": r["end_s"], "length": round(r["end_s"] - r["start_s"], 2),
            "track": r["track"], "at": r["at_s"],
            "shot_id": r["shot_id"], "image": f"/media/{shot['keyframe_path']}" if shot and shot["keyframe_path"] else None}


def touch(c, table, rid):
    c.execute(f"UPDATE {table} SET updated_at=strftime('%s','now') WHERE id=?", (rid,))


def timeline_dict(c, t):
    clips = [clip_dict(c, r) for r in c.execute(
        "SELECT * FROM timeline_clips WHERE timeline_id=? ORDER BY position, id", (t["id"],))]
    for k, tm in zip(clips, layers.with_times(clips)):
        k["at"] = tm["t0"]
    return {"id": t["id"], "name": t["name"], "clips": clips, "duration": round(layers.duration(clips), 2),
            "tracks": max([k["track"] for k in clips], default=0) + 1,
            "created_at": t["created_at"], "updated_at": t["updated_at"] or t["created_at"]}


def get_tl(c, tid):
    t = c.execute("SELECT * FROM timelines WHERE id=?", (tid,)).fetchone()
    if not t:
        raise HTTPException(404)
    return t


@app.get("/api/timelines")
def timelines():
    c = con()
    return [timeline_dict(c, t) for t in c.execute("SELECT * FROM timelines ORDER BY id")]


@app.post("/api/timelines")
def create_timeline(b: NameIn):
    if not b.name.strip():
        raise HTTPException(400, "name required")
    c = con()
    cur = c.execute("INSERT INTO timelines(name) VALUES(?)", (b.name.strip(),))
    return timeline_dict(c, get_tl(c, cur.lastrowid))


@app.patch("/api/timelines/{tid}")
def rename_timeline(tid: int, b: NameIn):
    c = con()
    get_tl(c, tid)
    c.execute("UPDATE timelines SET name=? WHERE id=?", (b.name.strip(), tid))
    touch(c, "timelines", tid)
    return timeline_dict(c, get_tl(c, tid))


@app.delete("/api/timelines/{tid}")
def delete_timeline(tid: int):
    con().execute("DELETE FROM timelines WHERE id=?", (tid,))
    return {"ok": True}


@app.post("/api/timelines/{tid}/duplicate")
def duplicate_timeline(tid: int):
    c = con()
    t = get_tl(c, tid)
    cur = c.execute("INSERT INTO timelines(name) VALUES(?)", (f"{t['name']} copy",))
    c.execute("INSERT INTO timeline_clips(timeline_id,video_id,start_s,end_s,position,shot_id,track,at_s) "
              "SELECT ?,video_id,start_s,end_s,position,shot_id,track,at_s FROM timeline_clips WHERE timeline_id=? ORDER BY position", (cur.lastrowid, tid))
    return timeline_dict(c, get_tl(c, cur.lastrowid))


@app.post("/api/timelines/{tid}/clips")
def add_clip(tid: int, a: ClipIn):
    c = con()
    get_tl(c, tid)
    check_range(c, a.video_id, a.start, a.end)
    if not 0 <= a.track <= layers.MAX_TRACK:
        raise HTTPException(400, f"track must be 0..{layers.MAX_TRACK}")
    n = c.execute("SELECT count(*) FROM timeline_clips WHERE timeline_id=?", (tid,)).fetchone()[0]
    pos = n if a.position is None else max(0, min(a.position, n))
    at = None
    if a.track > 0:  # overlay: explicit time, default = end of that layer
        at = a.at
        if at is None:
            cur = [clip_dict(c, r) for r in c.execute("SELECT * FROM timeline_clips WHERE timeline_id=? ORDER BY position, id", (tid,))]
            ends = [x["t1"] for x in layers.with_times(cur) if x["track"] == a.track]
            at = max(ends, default=0.0)
        at = round(max(0.0, at), 2)
        pos = n
    c.execute("UPDATE timeline_clips SET position=position+1 WHERE timeline_id=? AND position>=?", (tid, pos))
    c.execute("INSERT INTO timeline_clips(timeline_id,video_id,start_s,end_s,position,shot_id,track,at_s) VALUES(?,?,?,?,?,?,?,?)",
              (tid, a.video_id, round(a.start, 2), round(a.end, 2), pos, a.shot_id, a.track, at))
    cur = [clip_dict(c, r) for r in c.execute("SELECT * FROM timeline_clips WHERE timeline_id=? ORDER BY position, id", (tid,))]
    bad = layers.validate(cur)
    if bad:
        c.execute("DELETE FROM timeline_clips WHERE timeline_id=? AND position=?", (tid, pos))
        raise HTTPException(400, bad)
    touch(c, "timelines", tid)
    return timeline_dict(c, get_tl(c, tid))


@app.patch("/api/timelines/{tid}/clips/{cid}")
def edit_clip(tid: int, cid: int, p: ClipPatch):
    c = con()
    r = c.execute("SELECT * FROM timeline_clips WHERE id=? AND timeline_id=?", (cid, tid)).fetchone()
    if not r:
        raise HTTPException(404)
    check_range(c, r["video_id"], p.start, p.end)
    c.execute("UPDATE timeline_clips SET start_s=?, end_s=? WHERE id=?", (round(p.start, 2), round(p.end, 2), cid))
    touch(c, "timelines", tid)
    return timeline_dict(c, get_tl(c, tid))


@app.delete("/api/timelines/{tid}/clips/{cid}")
def delete_clip(tid: int, cid: int):
    c = con()
    c.execute("DELETE FROM timeline_clips WHERE id=? AND timeline_id=?", (cid, tid))
    for i, r in enumerate(c.execute("SELECT id FROM timeline_clips WHERE timeline_id=? ORDER BY position, id", (tid,)).fetchall()):
        c.execute("UPDATE timeline_clips SET position=? WHERE id=?", (i, r["id"]))
    touch(c, "timelines", tid)
    return timeline_dict(c, get_tl(c, tid))


@app.put("/api/timelines/{tid}/order")
def reorder(tid: int, o: Order):
    c = con()
    have = {r["id"] for r in c.execute("SELECT id FROM timeline_clips WHERE timeline_id=?", (tid,))}
    if set(o.clip_ids) != have or len(o.clip_ids) != len(have):
        raise HTTPException(400, "clip_ids must list exactly the timeline's clips")
    with db.tx(c):
        for i, cid in enumerate(o.clip_ids):
            c.execute("UPDATE timeline_clips SET position=? WHERE id=?", (i, cid))
    touch(c, "timelines", tid)
    return timeline_dict(c, get_tl(c, tid))


class ReplaceClips(BaseModel):
    clips: list[ClipIn]


@app.put("/api/timelines/{tid}/clips")
def replace_clips(tid: int, body: ReplaceClips):
    """Save the whole timeline at once (the editor autosaves this). All-or-nothing."""
    c = con()
    get_tl(c, tid)
    for k in body.clips:
        check_range(c, k.video_id, k.start, k.end)
        if not 0 <= k.track <= layers.MAX_TRACK:
            raise HTTPException(400, f"track must be 0..{layers.MAX_TRACK}")
    bad = layers.validate([{"track": k.track, "at": k.at, "start": k.start, "end": k.end} for k in body.clips])
    if bad:
        raise HTTPException(400, bad)
    with db.tx(c):
        c.execute("DELETE FROM timeline_clips WHERE timeline_id=?", (tid,))
        for i, k in enumerate(body.clips):
            c.execute("INSERT INTO timeline_clips(timeline_id,video_id,start_s,end_s,position,shot_id,track,at_s) VALUES(?,?,?,?,?,?,?,?)",
                      (tid, k.video_id, round(k.start, 2), round(k.end, 2), i, k.shot_id, k.track,
                       round(max(0.0, k.at or 0.0), 2) if k.track > 0 else None))
    touch(c, "timelines", tid)
    return timeline_dict(c, get_tl(c, tid))


class CommentIn(BaseModel):
    video_id: str
    at: float
    text: str
    scope: str = "moment"


class CommentPatch(BaseModel):
    text: str | None = None
    resolved: bool | None = None
    video_id: str | None = None
    at: float | None = None


def comment_dict(r):
    return {"id": r["id"], "video_id": r["video_id"], "at": r["at_s"], "scope": r["scope"], "text": r["text"],
            "resolved": bool(r["resolved"]), "created_at": r["created_at"]}


@app.get("/api/timelines/{tid}/comments")
def comments(tid: int):
    c = con()
    get_tl(c, tid)
    return [comment_dict(r) for r in c.execute("SELECT * FROM comments WHERE timeline_id=? ORDER BY id", (tid,))]


@app.post("/api/timelines/{tid}/comments")
def add_comment(tid: int, b: CommentIn):
    c = con()
    get_tl(c, tid)
    text = b.text.strip()
    if not text:
        raise HTTPException(400, "comment text required")
    if b.scope not in ("moment", "clip"):
        raise HTTPException(400, "scope must be moment or clip")
    v = c.execute("SELECT duration FROM videos WHERE id=?", (b.video_id,)).fetchone()
    if not v:
        raise HTTPException(404, "unknown video")
    if b.at < 0 or (v["duration"] and b.at > v["duration"] + 0.01):
        raise HTTPException(400, "timestamp outside the video")
    cur = c.execute("INSERT INTO comments(timeline_id,video_id,at_s,scope,text) VALUES(?,?,?,?,?)",
                    (tid, b.video_id, round(b.at, 2), b.scope, text))
    return comment_dict(c.execute("SELECT * FROM comments WHERE id=?", (cur.lastrowid,)).fetchone())


@app.patch("/api/timelines/{tid}/comments/{cid}")
def edit_comment(tid: int, cid: int, p: CommentPatch):
    c = con()
    r = c.execute("SELECT * FROM comments WHERE id=? AND timeline_id=?", (cid, tid)).fetchone()
    if not r:
        raise HTTPException(404)
    text = r["text"] if p.text is None else p.text.strip()
    if not text:
        raise HTTPException(400, "comment text required")
    vid, at = (p.video_id or r["video_id"]), (r["at_s"] if p.at is None else round(p.at, 2))
    v = c.execute("SELECT duration FROM videos WHERE id=?", (vid,)).fetchone()
    if not v or at < 0 or (v["duration"] and at > v["duration"] + 0.01):
        raise HTTPException(400, "invalid pin")
    c.execute("UPDATE comments SET text=?, resolved=?, video_id=?, at_s=? WHERE id=?",
              (text, int(r["resolved"] if p.resolved is None else p.resolved), vid, at, cid))
    return comment_dict(c.execute("SELECT * FROM comments WHERE id=?", (cid,)).fetchone())


@app.delete("/api/timelines/{tid}/comments/{cid}")
def delete_comment(tid: int, cid: int):
    con().execute("DELETE FROM comments WHERE id=? AND timeline_id=?", (cid, tid))
    return {"ok": True}


class ExportIn(BaseModel):
    height: int = 1080


@app.post("/api/timelines/{tid}/export")
def export_timeline(tid: int, body: ExportIn):
    if body.height not in exporter.SIZES:
        raise HTTPException(400, f"height must be one of {sorted(exporter.SIZES)}")
    c = con()
    t = get_tl(c, tid)
    rows = c.execute("SELECT k.*, v.native_id, v.url FROM timeline_clips k JOIN videos v ON v.id=k.video_id "
                     "WHERE k.timeline_id=? ORDER BY k.position, k.id", (tid,)).fetchall()
    if not rows:
        raise HTTPException(400, "timeline is empty")
    info = {r["video_id"]: (r["native_id"], r["url"]) for r in rows}
    segs = layers.flatten([{"video_id": r["video_id"], "start": r["start_s"], "end": r["end_s"], "track": r["track"],
                            "at": r["at_s"], "ref": r["id"]} for r in rows])
    clips = [{"gap": True, "start": 0.0, "end": s["t1"] - s["t0"]} if s["gap"] else
             {"gap": False, "video_id": s["video_id"], "native_id": info[s["video_id"]][0], "url": info[s["video_id"]][1],
              "start": s["start"], "end": s["end"]} for s in segs]
    return exporter.start(t["name"], clips, body.height)


@app.get("/api/exports/{jid}")
def export_status(jid: str):
    job = exporter.JOBS.get(jid)
    if job:
        return job
    f = exporter.EXPORT_DIR / f"{jid}.mp4"
    if f.exists():
        return {"id": jid, "status": "done", "progress": 1.0, "step": "cached", "file": f"/media/exports/{jid}.mp4", "error": None, "size": f.stat().st_size}
    raise HTTPException(404)


# ---- canvases -----------------------------------------------------------
import math
import re
import uuid

ITEM_KINDS = {"media", "note", "text"}
COLOR_RE = re.compile(r"^#[0-9a-fA-F]{3,8}$")


class CanvasItems(BaseModel):
    items: list[dict]


class CanvasAdd(BaseModel):
    kind: str = "media"
    video_id: str | None = None
    start: float | None = None
    end: float | None = None
    shot_id: int | None = None
    text: str = ""


def _num(v, lo, hi, name):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v < lo or v > hi:
        raise HTTPException(400, f"item.{name} must be a number in [{lo}, {hi}]")
    return round(float(v), 2)


def clean_item(c, it: dict) -> dict:
    if not isinstance(it, dict) or it.get("kind") not in ITEM_KINDS:
        raise HTTPException(400, "item.kind must be media, note or text")
    iid = it.get("id")
    if not isinstance(iid, str) or not 1 <= len(iid) <= 40:
        raise HTTPException(400, "item.id must be a short string")
    out = {"id": iid, "kind": it["kind"], "x": _num(it.get("x"), -1e6, 1e6, "x"), "y": _num(it.get("y"), -1e6, 1e6, "y"),
           "w": _num(it.get("w"), 20, 6000, "w"), "h": _num(it.get("h"), 20, 6000, "h")}
    if it["kind"] == "media":
        v = c.execute("SELECT duration FROM videos WHERE id=?", (it.get("video_id"),)).fetchone()
        if not v:
            raise HTTPException(400, "item.video_id is not a known video")
        dur = v["duration"] or 1e9
        start, end = _num(it.get("start"), 0, dur + 0.01, "start"), _num(it.get("end"), 0, dur + 0.01, "end")
        if end - start < 0.1:
            raise HTTPException(400, "item range too short")
        out.update(video_id=it["video_id"], start=start, end=end)
        if isinstance(it.get("shot_id"), int):
            out["shot_id"] = it["shot_id"]
    else:
        text = it.get("text", "")
        if not isinstance(text, str) or len(text) > 2000:
            raise HTTPException(400, "item.text must be a string up to 2000 chars")
        out["text"] = text
        col = it.get("color")
        if isinstance(col, str) and COLOR_RE.match(col):
            out["color"] = col
        if it["kind"] == "text":
            out["size"] = _num(it.get("size", 28), 8, 400, "size")
    return out


def canvas_dict(r):
    items = json.loads(r["items"] or "[]")
    return {"id": r["id"], "name": r["name"], "items": items, "created_at": r["created_at"],
            "updated_at": r["updated_at"] or r["created_at"]}


def get_cv(c, cid):
    r = c.execute("SELECT * FROM canvases WHERE id=?", (cid,)).fetchone()
    if not r:
        raise HTTPException(404)
    return r


@app.get("/api/canvases")
def canvases():
    c = con()
    return [canvas_dict(r) for r in c.execute("SELECT * FROM canvases ORDER BY id")]


@app.post("/api/canvases")
def create_canvas(b: NameIn):
    if not b.name.strip():
        raise HTTPException(400, "name required")
    c = con()
    cur = c.execute("INSERT INTO canvases(name) VALUES(?)", (b.name.strip(),))
    return canvas_dict(get_cv(c, cur.lastrowid))


@app.patch("/api/canvases/{cid}")
def rename_canvas(cid: int, b: NameIn):
    c = con()
    get_cv(c, cid)
    if not b.name.strip():
        raise HTTPException(400, "name required")
    c.execute("UPDATE canvases SET name=? WHERE id=?", (b.name.strip(), cid))
    touch(c, "canvases", cid)
    return canvas_dict(get_cv(c, cid))


@app.delete("/api/canvases/{cid}")
def delete_canvas(cid: int):
    con().execute("DELETE FROM canvases WHERE id=?", (cid,))
    return {"ok": True}


@app.post("/api/canvases/{cid}/duplicate")
def duplicate_canvas(cid: int):
    c = con()
    r = get_cv(c, cid)
    cur = c.execute("INSERT INTO canvases(name, items) VALUES(?,?)", (f"{r['name']} copy", r["items"]))
    c.execute("INSERT INTO canvas_comments(canvas_id,item_id,at_s,text,resolved,created_at) "
              "SELECT ?,item_id,at_s,text,resolved,created_at FROM canvas_comments WHERE canvas_id=?", (cur.lastrowid, cid))
    return canvas_dict(get_cv(c, cur.lastrowid))


# ---- canvas comments: pinned to an item (and, for video tiles, a timestamp), or to the whole canvas ----
class CvCommentIn(BaseModel):
    item_id: str | None = None
    at: float | None = None
    text: str


class CvCommentPatch(BaseModel):
    text: str | None = None
    resolved: bool | None = None
    at: float | None = None


def cvc_dict(r):
    return {"id": r["id"], "item_id": r["item_id"], "at": r["at_s"], "text": r["text"],
            "resolved": bool(r["resolved"]), "created_at": r["created_at"]}


def _clean_comment_text(t: str) -> str:
    t = (t or "").strip()
    if not t or len(t) > 2000:
        raise HTTPException(400, "comment must be 1-2000 characters")
    return t


@app.get("/api/canvases/{cid}/comments")
def canvas_comments(cid: int):
    c = con()
    get_cv(c, cid)
    return [cvc_dict(r) for r in c.execute("SELECT * FROM canvas_comments WHERE canvas_id=? ORDER BY id", (cid,))]


@app.post("/api/canvases/{cid}/comments")
def add_canvas_comment(cid: int, b: CvCommentIn):
    c = con()
    get_cv(c, cid)
    at = None
    if b.at is not None:
        if not math.isfinite(b.at) or b.at < 0:
            raise HTTPException(400, "at must be a non-negative number")
        at = round(b.at, 2)
    cur = c.execute("INSERT INTO canvas_comments(canvas_id,item_id,at_s,text) VALUES(?,?,?,?)",
                    (cid, b.item_id, at, _clean_comment_text(b.text)))
    touch(c, "canvases", cid)
    return cvc_dict(c.execute("SELECT * FROM canvas_comments WHERE id=?", (cur.lastrowid,)).fetchone())


@app.patch("/api/canvases/{cid}/comments/{kid}")
def patch_canvas_comment(cid: int, kid: int, p: CvCommentPatch):
    c = con()
    r = c.execute("SELECT * FROM canvas_comments WHERE id=? AND canvas_id=?", (kid, cid)).fetchone()
    if not r:
        raise HTTPException(404)
    text = _clean_comment_text(p.text) if p.text is not None else r["text"]
    at = r["at_s"] if p.at is None else round(max(0.0, p.at), 2)
    c.execute("UPDATE canvas_comments SET text=?, resolved=?, at_s=? WHERE id=?",
              (text, int(r["resolved"] if p.resolved is None else p.resolved), at, kid))
    return cvc_dict(c.execute("SELECT * FROM canvas_comments WHERE id=?", (kid,)).fetchone())


@app.delete("/api/canvases/{cid}/comments/{kid}")
def delete_canvas_comment(cid: int, kid: int):
    con().execute("DELETE FROM canvas_comments WHERE id=? AND canvas_id=?", (kid, cid))
    return {"ok": True}


@app.put("/api/canvases/{cid}/items")
def save_canvas(cid: int, body: CanvasItems):
    """The canvas editor autosaves the whole document. All-or-nothing."""
    c = con()
    get_cv(c, cid)
    if len(body.items) > 2000:
        raise HTTPException(400, "too many items")
    items = [clean_item(c, it) for it in body.items]
    if len({i["id"] for i in items}) != len(items):
        raise HTTPException(400, "duplicate item ids")
    c.execute("UPDATE canvases SET items=? WHERE id=?", (json.dumps(items), cid))
    touch(c, "canvases", cid)
    return canvas_dict(get_cv(c, cid))


@app.post("/api/canvases/{cid}/items")
def append_item(cid: int, a: CanvasAdd):
    """Add one item with an automatic position (used by 'Add to canvas' on Home)."""
    c = con()
    r = get_cv(c, cid)
    items = json.loads(r["items"] or "[]")
    if a.kind == "media":
        if not a.video_id:
            raise HTTPException(400, "video_id required")
        shot = c.execute("SELECT * FROM shots WHERE id=?", (a.shot_id,)).fetchone() if a.shot_id else None
        v = c.execute("SELECT duration FROM videos WHERE id=?", (a.video_id,)).fetchone()
        if not v:
            raise HTTPException(404, "unknown video")
        start, end = (a.start, a.end) if a.start is not None and a.end is not None else (shot["start_s"], shot["end_s"]) if shot else (0, v["duration"])
        if not shot:
            shot = c.execute("SELECT * FROM shots WHERE video_id=? AND keyframe_path IS NOT NULL AND start_s<=? ORDER BY start_s DESC LIMIT 1",
                             (a.video_id, start)).fetchone()
        ar = (shot["kf_w"] / shot["kf_h"]) if shot and shot["kf_w"] and shot["kf_h"] else 16 / 9
        w = 320
        it = {"id": uuid.uuid4().hex[:12], "kind": "media", "w": w, "h": round(w / ar, 2), "video_id": a.video_id,
              "start": round(start, 2), "end": round(end, 2)}
        if a.shot_id:
            it["shot_id"] = a.shot_id
    else:
        it = {"id": uuid.uuid4().hex[:12], "kind": a.kind if a.kind in ("note", "text") else "note", "w": 220, "h": 160,
              "text": a.text[:2000], "color": "#ffd24a"}
        if it["kind"] == "text":
            it.update(size=28, h=44, w=300)
    if items:
        last = items[-1]
        x, y = last["x"] + last["w"] + 24, last["y"]
        if x > min(i["x"] for i in items) + 1500:
            x, y = min(i["x"] for i in items), max(i["y"] + i["h"] for i in items) + 24
    else:
        x, y = 0, 0
    it.update(x=round(x, 2), y=round(y, 2))
    items.append(it)
    c.execute("UPDATE canvases SET items=? WHERE id=?", (json.dumps(items), cid))
    touch(c, "canvases", cid)
    return canvas_dict(get_cv(c, cid))


app.mount("/media", StaticFiles(directory=config.DATA_DIR), name="media")

if FRONTEND.exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND / "assets"), name="assets")

    @app.get("/{path:path}")
    def spa(path: str):
        if path.startswith(("api/", "media/")):
            raise HTTPException(404)  # never answer a mistyped API path with the HTML app shell
        f = FRONTEND / path
        return FileResponse(f if f.is_file() else FRONTEND / "index.html")
