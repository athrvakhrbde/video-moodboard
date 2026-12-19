from pathlib import Path

import numpy as np
from PIL import Image


def dominant_colors(path: Path, k: int = 5) -> list[dict]:
    im = Image.open(path).convert("RGB")
    im.thumbnail((128, 128))
    q = im.quantize(colors=k, method=Image.Quantize.MEDIANCUT)
    pal = q.getpalette()[: k * 3]
    counts = np.bincount(np.asarray(q).ravel(), minlength=k)[:k]
    total = counts.sum()
    out = []
    for i in np.argsort(-counts):
        if counts[i] == 0:
            continue
        r, g, b = pal[i * 3: i * 3 + 3]
        out.append({"hex": f"#{r:02x}{g:02x}{b:02x}", "pct": round(float(counts[i] / total), 3)})
    return out
