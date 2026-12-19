"""Render a timeline to MP4. Only the clipped ranges are read: ffmpeg seeks inside each remote
stream, re-encodes that slice frame-accurately to a common format, and the slices are joined.
Nothing but the final file is kept. Identical timelines + settings reuse the cached file."""
import hashlib
import json
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from . import config, sources

EXPORT_DIR = config.DATA_DIR / "exports"
EXPORT_DIR.mkdir(parents=True, exist_ok=True)
JOBS: dict[str, dict] = {}
_lock = threading.Lock()
SIZES = {720: (1280, 720), 1080: (1920, 1080)}


def job_id(clips: list[dict], height: int) -> str:
    key = json.dumps([["gap" if c.get("gap") else c["video_id"], round(c["start"], 2), round(c["end"], 2)] for c in clips] + [height])
    return hashlib.sha1(key.encode()).hexdigest()[:12]


def pick_audio(info: dict) -> dict | None:
    fs = [f for f in info.get("formats", []) if f.get("url") and f.get("acodec") not in (None, "none")
          and f.get("vcodec") in (None, "none") and f.get("protocol") in ("https", "http")]
    return max(fs, key=lambda f: (f.get("abr") or 0)) if fs else None


def start(name: str, clips: list[dict], height: int = 1080) -> dict:
    """clips: [{video_id, native_id, url, start, end}]. Returns the job dict (maybe already done)."""
    jid = job_id(clips, height)
    out = EXPORT_DIR / f"{jid}.mp4"
    with _lock:
        job = JOBS.get(jid)
        if job and job["status"] in ("running", "done") and (job["status"] == "running" or out.exists()):
            return job
        if out.exists():
            job = JOBS[jid] = {"id": jid, "status": "done", "progress": 1.0, "step": "cached", "file": f"/media/exports/{jid}.mp4",
                               "name": name, "error": None, "size": out.stat().st_size}
            return job
        job = JOBS[jid] = {"id": jid, "status": "running", "progress": 0.0, "step": "starting", "file": None,
                           "name": name, "error": None, "size": 0}
    threading.Thread(target=_run, args=(job, clips, height, out), daemon=True).start()
    return job


def _run(job, clips, height, out: Path):
    w, h = SIZES[height]
    tmp = Path(tempfile.mkdtemp(prefix="moodboard-export-"))
    try:
        infos: dict[str, dict] = {}
        n = len(clips)
        segs = []
        for i, c in enumerate(clips):
            job["step"] = f"clip {i + 1}/{n}"
            if c.get("gap"):  # nothing on any layer here: black + silence
                dur = c["end"] - c["start"]
                seg = tmp / f"seg{i:04d}.mp4"
                r = subprocess.run(["ffmpeg", "-y", "-v", "error", "-nostdin", "-f", "lavfi", "-i", f"color=c=black:s={w}x{h}:r=30",
                                    "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", f"{dur:.3f}", "-c:v", "libx264", "-preset", "veryfast",
                                    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-shortest", str(seg)], capture_output=True, text=True, timeout=300)
                if r.returncode != 0:
                    raise RuntimeError(f"gap {i + 1} failed: {r.stderr[-300:]}")
                segs.append(seg)
                job["progress"] = (i + 1) / (n + 1)
                continue
            if c["video_id"] not in infos:
                info = sources.extract(c["url"])
                infos[c["video_id"]] = {"v": sources.pick_stream(info, height), "a": pick_audio(info)}
            v, a = infos[c["video_id"]]["v"], infos[c["video_id"]]["a"]
            dur = c["end"] - c["start"]
            seg = tmp / f"seg{i:04d}.mp4"
            vf = (f"scale={w}:{h}:force_original_aspect_ratio=decrease,"
                  f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p")
            cmd = ["ffmpeg", "-y", "-v", "error", "-nostdin", "-ss", f"{c['start']:.3f}", "-i", v["url"]]
            if a:
                cmd += ["-ss", f"{c['start']:.3f}", "-i", a["url"]]
            else:  # no audio stream: keep segments uniform with silence
                cmd += ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]
            cmd += ["-t", f"{dur:.3f}", "-map", "0:v:0", "-map", "1:a:0", "-vf", vf, "-af", "aresample=48000",
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "160k", "-ac", "2",
                    "-shortest", "-movflags", "+faststart", str(seg)]
            r = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
            if r.returncode != 0 or not seg.exists() or seg.stat().st_size == 0:
                raise RuntimeError(f"clip {i + 1} failed: {r.stderr[-300:]}")
            segs.append(seg)
            job["progress"] = (i + 1) / (n + 1)
        job["step"] = "joining"
        lst = tmp / "list.txt"
        lst.write_text("".join(f"file '{s}'\n" for s in segs))
        part = out.with_suffix(".part.mp4")
        r = subprocess.run(["ffmpeg", "-y", "-v", "error", "-nostdin", "-f", "concat", "-safe", "0", "-i", str(lst),
                            "-c", "copy", "-movflags", "+faststart", str(part)], capture_output=True, text=True, timeout=600)
        if r.returncode != 0:
            raise RuntimeError(f"join failed: {r.stderr[-300:]}")
        part.replace(out)  # atomic
        job.update(status="done", progress=1.0, step="done", file=f"/media/exports/{job['id']}.mp4", size=out.stat().st_size)
    except Exception as e:
        job.update(status="failed", error=f"{type(e).__name__}: {e}"[:500], step="failed")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
