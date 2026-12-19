"""Shot detection: system ffmpeg decodes the remote stream, PySceneDetect finds the cuts.

We pipe frames instead of letting PySceneDetect open the URL because OpenCV's
bundled ffmpeg can't open signed HTTPS stream URLs. Nothing touches disk.
"""
import subprocess

import numpy as np
from scenedetect import ContentDetector, FrameTimecode

from . import config


def detect_shots(stream_url: str, fps: float, width: int, height: int,
                 duration: float, headers: dict | None = None,
                 limit_seconds: float | None = None) -> list[tuple[float, float]]:
    fps = float(fps)
    w = 320
    h = max(2, int(round(height * w / width / 2)) * 2)
    cmd = ["ffmpeg", "-v", "error", "-nostdin"]
    if headers:
        cmd += ["-headers", "".join(f"{k}: {v}\r\n" for k, v in headers.items())]
    cmd += ["-i", stream_url]
    if limit_seconds:
        cmd += ["-t", str(limit_seconds)]
    cmd += ["-an", "-vf", f"scale={w}:{h}", "-r", f"{fps:.6f}",
            "-pix_fmt", "bgr24", "-f", "rawvideo", "-"]

    min_len = max(1, round(fps * config.DETECT_MIN_SCENE_SEC))
    det = ContentDetector(threshold=config.DETECT_THRESHOLD, min_scene_len=min_len)
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    size = w * h * 3
    cuts: list[float] = []
    n = 0
    while True:
        buf = proc.stdout.read(size)
        if len(buf) < size:
            break
        frame = np.frombuffer(buf, np.uint8).reshape(h, w, 3)
        tc = FrameTimecode(n, fps)
        cuts += [c.seconds for c in det.process_frame(tc, frame)]
        n += 1
    proc.stdout.close()
    err = proc.stderr.read().decode(errors="replace")
    if proc.wait() != 0 or n == 0:
        raise RuntimeError(f"ffmpeg decode failed after {n} frames: {err[-400:]}")
    cuts += [c.seconds for c in det.post_process(FrameTimecode(n, fps))]

    end = min(duration, n / fps) if not limit_seconds else n / fps
    bounds = [0.0] + sorted({round(c, 3) for c in cuts if 0 < c < end}) + [end]
    return [(a, b) for a, b in zip(bounds, bounds[1:]) if b - a > 0.05]
