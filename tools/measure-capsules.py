import sys
sys.path.insert(0, r"C:\Users\IT-Man\AppData\Local\Temp\hd_pylib")
import numpy as np
from PIL import Image
im = np.array(Image.open(r"C:\Users\IT-Man\Downloads\pic_price\src\assets\poster-original.jpg").convert("RGB")).astype(int)
r, g, b = im[..., 0], im[..., 1], im[..., 2]
gold = (r > 120) & (g > 85) & (b < 130) & (r - b > 60) & (r >= g)
H, W = gold.shape

def segments(mask1d, minlen):
    out = []; s = None
    for i, v in enumerate(mask1d):
        if v and s is None: s = i
        if not v and s is not None:
            if i - s >= minlen: out.append((s, i - 1))
            s = None
    if s is not None and len(mask1d) - s >= minlen: out.append((s, len(mask1d) - 1))
    return out

def column(x0, x1, y0, y1, label):
    sub = gold[y0:y1, x0:x1]
    rows = sub.mean(axis=1) > 0.45
    segs = segments(rows, 20)
    res = []
    for (a, b_) in segs:
        band = gold[y0 + a:y0 + b_ + 1, x0:x1]
        cols = band.mean(axis=0) > 0.30
        cs = segments(cols, 40)
        if not cs: continue
        cx0, cx1 = cs[0][0], cs[-1][1]
        res.append((x0 + cx0, y0 + a, x0 + cx1, y0 + b_))
    print(label, len(res))
    for i, (xa, ya, xb, yb) in enumerate(res):
        print(i, "x", xa, xb, "y", ya, yb, "w", xb - xa + 1, "h", yb - ya + 1, "cx", (xa + xb) / 2, "cy", (ya + yb) / 2)
    return res

R = column(530, 700, 430, 1150, "RIGHT")
L = column(30, 200, 430, 880, "LEFT")
