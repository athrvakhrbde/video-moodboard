"""Keyframe extraction by seeking inside the remote stream (nothing but the JPEG is saved)."""
import os
import subprocess
from pathlib import Path


def extract_keyframe(stream_url: str, t: float, out: Path, headers: dict | None = None,
                     max_height: int = 720):
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".part.jpg")
    cmd = ["ffmpeg", "-v", "error", "-nostdin", "-y", "-ss", f"{t:.3f}"]
    if headers:
        cmd += ["-headers", "".join(f"{k}: {v}\r\n" for k, v in headers.items())]
    cmd += ["-i", stream_url, "-frames:v", "1", "-vf", f"scale=-2:'min({max_height},ih)'",
            "-q:v", "3", "-f", "image2", str(tmp)]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    if r.returncode != 0 or not tmp.exists() or tmp.stat().st_size == 0:
        raise RuntimeError(f"keyframe @ {t:.2f}s failed: {r.stderr[-300:]}")
    os.replace(tmp, out)  # atomic: a half-written file never looks finished
