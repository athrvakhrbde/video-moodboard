"""Resolve a YouTube/X URL to metadata + transient stream URLs. Nothing is downloaded."""
import re
from urllib.parse import urlparse

import yt_dlp


def platform_of(url: str) -> str:
    host = urlparse(url).netloc.lower()
    if "youtube.com" in host or "youtu.be" in host:
        return "youtube"
    if host.endswith("x.com") or host.endswith("twitter.com"):
        return "x"
    raise ValueError(f"unsupported url: {url}")


def read_urls(path) -> list[str]:
    seen, out = set(), []
    for line in open(path):
        line = line.split("#", 1)[0].strip()
        if line and line not in seen:
            seen.add(line)
            out.append(line)
    return out


def extract(url: str) -> dict:
    opts = {"quiet": True, "no_warnings": True, "skip_download": True, "noplaylist": True}
    with yt_dlp.YoutubeDL(opts) as ydl:
        return ydl.extract_info(url, download=False)


def native_id(url: str, info: dict) -> str:
    return str(info["id"])


def _score(f):
    # Prefer plain https (seekable, no manifest), avc1 (decodes everywhere), mp4.
    proto = 0 if f.get("protocol") in ("https", "http") else 1
    avc = 0 if (f.get("vcodec") or "").startswith("avc1") else 1
    mp4 = 0 if f.get("ext") == "mp4" else 1
    return (proto, avc, mp4, -(f.get("height") or 0), -(f.get("tbr") or 0))


def pick_stream(info: dict, max_height: int) -> dict:
    """Best video stream with height <= max_height (falls back to the smallest)."""
    fs = [
        f for f in info.get("formats", [])
        if f.get("url") and f.get("vcodec") not in (None, "none") and f.get("height")
        and f.get("protocol") in ("https", "http", "m3u8", "m3u8_native")
    ]
    ok = [f for f in fs if f["height"] <= max_height]
    pool = ok or sorted(fs, key=lambda f: f["height"])[:1]
    # among candidates keep the tallest height first, then apply preferences
    top = max(f["height"] for f in pool)
    pool = [f for f in pool if f["height"] == top]
    return sorted(pool, key=_score)[0]
