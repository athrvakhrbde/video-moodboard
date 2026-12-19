"""Plain colour maths (no ML): map a hex colour to a named family, and compare palettes."""
import colorsys

FAMILIES = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "brown", "black", "grey", "white"]
SWATCH = {"red": "#d33a2c", "orange": "#ee8a1f", "yellow": "#f1cf3a", "green": "#4c9a4a", "teal": "#2aa3a0",
          "blue": "#3b6fd4", "purple": "#8450c4", "pink": "#e47ab0", "brown": "#7a5233", "black": "#161616",
          "grey": "#8a8a8a", "white": "#f1f1ee"}


def family(hex_: str) -> str:
    r, g, b = (int(hex_[i:i + 2], 16) / 255 for i in (1, 3, 5))
    h, l, s = colorsys.rgb_to_hls(r, g, b)
    h *= 360
    if l < 0.13:
        return "black"
    if l > 0.88 and s < 0.5:
        return "white"
    if s < 0.14:
        return "grey" if l > 0.2 else "black"
    if h < 15 or h >= 345:
        name = "red"
    elif h < 40:
        name = "orange"
    elif h < 65:
        name = "yellow"
    elif h < 160:
        name = "green"
    elif h < 195:
        name = "teal"
    elif h < 255:
        name = "blue"
    elif h < 300:
        name = "purple"
    else:
        name = "pink"
    if name in ("orange", "red", "yellow") and l < 0.38 and s < 0.75:
        return "brown"
    if name == "red" and l > 0.7:
        return "pink"
    return name


def families_of(colors: list[dict], min_pct: float = 0.12) -> list[str]:
    out = []
    for c in colors:
        if c["pct"] >= min_pct:
            f = family(c["hex"])
            if f not in out:
                out.append(f)
    return out


def _lab(hex_: str):
    # sRGB -> CIE Lab (D65)
    def lin(v):
        v /= 255
        return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = (lin(int(hex_[i:i + 2], 16)) for i in (1, 3, 5))
    x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047
    y = 0.2126 * r + 0.7152 * g + 0.0722 * b
    z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883
    f = lambda t: t ** (1 / 3) if t > 0.008856 else 7.787 * t + 16 / 116
    fx, fy, fz = f(x), f(y), f(z)
    return (116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz))


def palette_distance(a: list[dict], b: list[dict]) -> float:
    """Weighted nearest-colour distance both ways (an earth-mover-ish approximation)."""
    if not a or not b:
        return float("inf")
    la = [(_lab(c["hex"]), c["pct"]) for c in a]
    lb = [(_lab(c["hex"]), c["pct"]) for c in b]

    def one_way(x, y):
        tot = 0.0
        for (p, w) in x:
            tot += w * min(sum((p[i] - q[i]) ** 2 for i in range(3)) ** 0.5 for q, _ in y)
        return tot
    return (one_way(la, lb) + one_way(lb, la)) / 2
