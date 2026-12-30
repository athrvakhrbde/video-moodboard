"""Patterns: a library of still images. Each is a file plus a JSON sidecar in DATA_DIR/patterns, mirrored to the
private dataset (under library/patterns, which fetch_library already pulls at boot)."""
import hashlib
import io
import json
import re
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from PIL import Image, ImageOps
from pydantic import BaseModel

from . import colorfam, colors, config, persist

DIR = config.DATA_DIR / "patterns"
MAX_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 50_000_000
MAX_SIDE = 2400
GROUPS = ("", "rings")  # "" is the main patterns section
router = APIRouter(prefix="/api/patterns")
_deleted: set[str] = set()  # so that fetch() does not bring back what was just deleted


def _public(m: dict) -> dict:
    return {**m, "image": f"/media/patterns/{m['file']}", "families": colorfam.families_of(m["colors"])}


def _load(pid: str) -> dict:
    path = DIR / f"{pid}.json"
    if not re.fullmatch(r"[0-9a-f]{16}", pid) or not path.is_file():
        raise HTTPException(404)
    return json.loads(path.read_text())


def _sync(add=(), remove=()) -> str | None:
    """Queue files for the dataset (persist batches the commits). Warns while backups are failing."""
    if not persist.enabled():
        return None
    persist.queue(add={f"library/patterns/{p.name}": p.read_bytes() for p in add},
                  remove=[f"library/patterns/{n}" for n in remove])
    if persist.failing:
        return "Saved here, not backed up yet. It will be retried; it is lost if the server restarts first."
    return None


def fetch():
    """Download the patterns this disk doesn't have. Runs after startup: there are too many to hold the boot."""
    try:
        from huggingface_hub import HfApi, hf_hub_download
        there = set(HfApi(token=persist.TOKEN).list_repo_files(persist.REPO, repo_type="dataset"))
        DIR.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=config.DATA_DIR) as tmp:
            def get(name):
                return Path(hf_hub_download(persist.REPO, f"library/patterns/{name}", repo_type="dataset",
                                            token=persist.TOKEN, local_dir=tmp))

            def one(path):
                side = Path(path).name
                if (DIR / side).exists() or side in _deleted:
                    return
                try:
                    meta_path = get(side)
                    image = json.loads(meta_path.read_text())["file"]
                    image_path = get(image)
                    if side not in _deleted:
                        image_path.replace(DIR / image)  # image first: a listed pattern always has one
                        meta_path.replace(DIR / side)
                except Exception as e:  # one bad file must not stop the rest
                    print("could not fetch", side, e, flush=True)

            with ThreadPoolExecutor(8) as pool:
                list(pool.map(one, sorted(f for f in there if f.startswith("library/patterns/") and f.endswith(".json"))))
        print("patterns fetched", flush=True)
    except Exception as e:
        print("pattern fetch failed:", e, flush=True)


def start_fetch():
    if persist.enabled():
        threading.Thread(target=fetch, daemon=True).start()


def save(data: bytes, name: str, group: str = "", top: bool = False) -> dict:
    if group not in GROUPS:
        raise HTTPException(400, "Unknown section.")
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
    _deleted.discard(f"{pid}.json")
    if (DIR / f"{pid}.json").is_file():
        return {**_public(_load(pid)), "duplicate": True}
    im.thumbnail((MAX_SIDE, MAX_SIDE))  # re-encoding also drops EXIF metadata
    DIR.mkdir(parents=True, exist_ok=True)
    path = DIR / f"{pid}.{'png' if alpha else 'jpg'}"
    im.save(path, **({} if alpha else {"quality": 90}))
    meta = {"id": pid, "name": name.strip()[:120] or "Untitled", "file": path.name, "w": im.width, "h": im.height,
            "colors": colors.dominant_colors(path), "created_at": time.time()}
    if group:
        meta["group"] = group
    if top and group == "rings":
        meta["top"] = True  # a stone, face or ornament on top, not the same all the way round
    side = DIR / f"{pid}.json"
    side.write_text(json.dumps(meta))
    return {**_public(meta), "warning": _sync(add=(path, side))}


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
async def add_pattern(request: Request, name: str = "", group: str = "", top: bool = False):
    data = bytearray()
    async for chunk in request.stream():  # the image is the raw request body
        data += chunk
        if len(data) > MAX_BYTES:
            raise HTTPException(413, "Images can be up to 20 MB.")
    return await run_in_threadpool(save, bytes(data), name, group, top)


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
    return {**_public(meta), "warning": _sync(add=(side,))}


@router.delete("/{pid}")
def delete(pid: str):
    meta = _load(pid)
    names = (meta["file"], f"{pid}.json")
    _deleted.add(f"{pid}.json")
    for n in names:
        (DIR / n).unlink(missing_ok=True)
    return {"ok": True, "warning": _sync(remove=names)}
