"""Patterns: a library of still images. Each is a file plus a JSON sidecar in DATA_DIR/patterns, mirrored to the
private dataset (under library/patterns, which fetch_library already pulls at boot)."""
import hashlib
import io
import json
import re
import threading
import time

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from PIL import Image, ImageOps
from pydantic import BaseModel

from . import colorfam, colors, config, persist

DIR = config.DATA_DIR / "patterns"
MAX_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 50_000_000
MAX_SIDE = 2400
_lock = threading.Lock()  # one dataset commit at a time
router = APIRouter(prefix="/api/patterns")


def _public(m: dict) -> dict:
    return {**m, "image": f"/media/patterns/{m['file']}", "families": colorfam.families_of(m["colors"])}


def _load(pid: str) -> dict:
    path = DIR / f"{pid}.json"
    if not re.fullmatch(r"[0-9a-f]{16}", pid) or not path.is_file():
        raise HTTPException(404)
    return json.loads(path.read_text())


def _sync(add=(), remove=(), message="patterns") -> str | None:
    """Mirror files to the dataset. Returns a warning instead of failing: the local copy is already saved."""
    if not persist.enabled():
        return None
    try:
        from huggingface_hub import CommitOperationAdd, CommitOperationDelete, HfApi
        ops = [CommitOperationAdd(f"library/patterns/{p.name}", p.read_bytes()) for p in add]
        ops += [CommitOperationDelete(f"library/patterns/{n}") for n in remove]
        with _lock:
            HfApi(token=persist.TOKEN).create_commit(persist.REPO, ops, repo_type="dataset", commit_message=message)
    except Exception as e:
        print("pattern sync failed:", e, flush=True)
        return "Saved here, but not backed up: it may be lost when the server restarts."
    return None


def save(data: bytes, name: str) -> dict:
    try:
        im = Image.open(io.BytesIO(data))
        if im.format not in ("JPEG", "PNG", "WEBP", "GIF"):
            raise ValueError
        if im.width * im.height > MAX_PIXELS:
            raise HTTPException(400, "That image is too large.")
        im = ImageOps.exif_transpose(im)
        alpha = im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info
        im = im.convert("RGBA" if alpha else "RGB")
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(400, "Only JPEG, PNG, WebP or GIF images can be added.")
    pid = hashlib.sha256(data).hexdigest()[:16]
    if (DIR / f"{pid}.json").is_file():
        return {**_public(_load(pid)), "duplicate": True}
    im.thumbnail((MAX_SIDE, MAX_SIDE))  # re-encoding also drops EXIF metadata
    DIR.mkdir(parents=True, exist_ok=True)
    path = DIR / f"{pid}.{'png' if alpha else 'jpg'}"
    im.save(path, **({} if alpha else {"quality": 90}))
    meta = {"id": pid, "name": name.strip()[:120] or "Untitled", "file": path.name, "w": im.width, "h": im.height,
            "colors": colors.dominant_colors(path), "created_at": time.time()}
    side = DIR / f"{pid}.json"
    side.write_text(json.dumps(meta))
    return {**_public(meta), "warning": _sync(add=(path, side), message=f"add pattern {pid}")}


@router.get("")
def list_patterns():
    items = []
    for f in DIR.glob("*.json"):
        try:
            items.append(_public(json.loads(f.read_text())))
        except Exception as e:  # one bad file must not hide the rest
            print("bad pattern", f.name, e, flush=True)
    return sorted(items, key=lambda m: -m["created_at"])


@router.post("")
async def add_pattern(request: Request, name: str = ""):
    data = bytearray()
    async for chunk in request.stream():  # the image is the raw request body
        data += chunk
        if len(data) > MAX_BYTES:
            raise HTTPException(413, "Images can be up to 20 MB.")
    return await run_in_threadpool(save, bytes(data), name)


class Rename(BaseModel):
    name: str


@router.patch("/{pid}")
def rename(pid: str, body: Rename):
    meta = _load(pid)
    if not body.name.strip():
        raise HTTPException(400, "name required")
    meta["name"] = body.name.strip()[:120]
    side = DIR / f"{pid}.json"
    side.write_text(json.dumps(meta))
    return {**_public(meta), "warning": _sync(add=(side,), message=f"rename pattern {pid}")}


@router.delete("/{pid}")
def delete(pid: str):
    meta = _load(pid)
    names = (meta["file"], f"{pid}.json")
    for n in names:
        (DIR / n).unlink(missing_ok=True)
    return {"ok": True, "warning": _sync(remove=names, message=f"delete pattern {pid}")}
