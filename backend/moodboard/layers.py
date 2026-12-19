"""Layered timelines.

Track 0 is the base track: its clips play back to back in `position` order (magnetic, no gaps).
Tracks 1..MAX_TRACK are overlay layers: clips sit at an explicit time `at` and may leave gaps.
Where clips overlap in time, the highest track covers the ones below it (cut-away / B-roll model).
`flatten` turns that stack into one plain sequence of source ranges (plus black gaps) - exactly what
the preview player and the MP4 export both consume.
"""
MAX_TRACK = 5
EPS = 1e-6


def with_times(clips: list[dict]) -> list[dict]:
    """clips ordered by position, each {track, at (overlay only), start, end, ...}. Adds t0/t1."""
    t = 0.0
    out = []
    for c in clips:
        ln = c["end"] - c["start"]
        if c.get("track", 0) == 0:
            t0 = t
            t += ln
        else:
            t0 = float(c.get("at") or 0.0)
        out.append({**c, "t0": round(t0, 3), "t1": round(t0 + ln, 3)})
    return out


def duration(clips: list[dict]) -> float:
    return max((c["t1"] for c in with_times(clips)), default=0.0)


def validate(clips: list[dict]) -> str | None:
    """Overlay clips on the same track must not overlap."""
    by: dict[int, list[dict]] = {}
    for c in with_times(clips):
        if c.get("track", 0) > 0:
            by.setdefault(c["track"], []).append(c)
    for tr, lst in by.items():
        lst.sort(key=lambda c: c["t0"])
        for a, b in zip(lst, lst[1:]):
            if b["t0"] < a["t1"] - 0.011:
                return f"clips overlap on layer {tr + 1}"
    return None


def flatten(clips: list[dict]) -> list[dict]:
    """-> [{gap: False, video_id, start, end, t0, t1, ref} | {gap: True, t0, t1}] covering 0..duration with no overlap."""
    tc = with_times(clips)
    if not tc:
        return []
    cuts = sorted({0.0, *[c["t0"] for c in tc], *[c["t1"] for c in tc]})
    segs: list[dict] = []
    for a, b in zip(cuts, cuts[1:]):
        if b - a < EPS:
            continue
        cover = [c for c in tc if c["t0"] <= a + EPS and c["t1"] >= b - EPS]
        top = max(cover, key=lambda c: (c.get("track", 0), c["t0"]), default=None)
        if top is None:
            s = {"gap": True, "t0": a, "t1": b}
        else:
            s = {"gap": False, "video_id": top["video_id"], "ref": top.get("ref"), "t0": a, "t1": b,
                 "start": round(top["start"] + (a - top["t0"]), 3), "end": round(top["start"] + (b - top["t0"]), 3)}
        p = segs[-1] if segs else None
        if p and p["gap"] == s["gap"] and (s["gap"] or (p["ref"] == s["ref"] and abs(p["end"] - s["start"]) < 0.005)):
            p["t1"] = s["t1"]
            if not s["gap"]:
                p["end"] = s["end"]
        else:
            segs.append(s)
    return segs
