"""Synthetic phone-photo generator for the table/cell-cutting tests (no handwriting model needed).
Draws a 3-section x 8-row price table (each section = name column + price column), then simulates a
phone photo: rotation, perspective, desk background, uneven lighting/shadow, darkness, blur, noise.
Outputs, per case, in tests/synthetic/: <name>.png, <name>.pgm (grayscale for Node), <name>.json
(truth: 24 prices + centre of every price cell in photo coordinates, product order 1..24).
Usage: python tools/make-synthetic.py
"""
import json, math, os, random
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = os.path.join(os.path.dirname(__file__), '..', 'tests', 'synthetic')
os.makedirs(OUT, exist_ok=True)
FA = '۰۱۲۳۴۵۶۷۸۹'
# Use the OFL font shipped with the app so the test works on Linux/macOS too.
FONT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', 'fonts', 'Vazirmatn-Regular.woff2'))
if not os.path.exists(FONT):
    raise FileNotFoundError(f'Packaged test font not found: {FONT}')

PRICES = ['702000', '506000', '741000', '535000', '507000', '522000', '527000', '542000',
          '398000', '413000', '700000', '505000', '410000', '450000', '465000', '325000',
          '398000', '294000', '405000', '298000', '405000', '298000', '540000', '380000']

def fa(s): return ''.join(FA[int(c)] for c in s)

def draw_sheet(prices, W=1500, H=1000, line=4, jitter=True, rng=random):
    """Returns (PIL L image, cell centres dict index->(x,y)) in sheet coordinates."""
    im = Image.new('L', (W, H), 236)
    d = ImageDraw.Draw(im)
    mx, my = 40, 40
    tw, th = W - 2 * mx, H - 2 * my
    rows, sections = 8, 3
    secw = tw / sections
    rowh = th / rows
    namew = secw * 0.5
    # outer + row rules + section rules + name/price divider
    for r in range(rows + 1):
        y = my + r * rowh
        d.line([(mx, y), (mx + tw, y)], fill=40, width=line)
    for s in range(sections + 1):
        x = mx + s * secw
        d.line([(x, my), (x, my + th)], fill=40, width=line)
    for s in range(sections):
        x = mx + s * secw + namew
        d.line([(x, my), (x, my + th)], fill=40, width=line)
    font = ImageFont.truetype(FONT, int(rowh * 0.40))   # 6 digits must fit inside the price column
    namefont = ImageFont.truetype(FONT, int(rowh * 0.32))
    centres = {}
    for sl in range(sections):               # sl = left-to-right; leftmost section = rows 17-24
        secR = sections - 1 - sl
        # RTL sheet: name column on the right of a section, price column on its left
        px0 = mx + sl * secw
        for r in range(rows):
            idx = secR * rows + r
            y0 = my + r * rowh
            txt = fa(prices[idx][:-3]) + ',' + fa('000')   # real format: 3 figures + comma + 3 zeros
            # real-ish hand variation: per-digit size/vertical jitter + slight ink weight
            tile = Image.new('L', (int(secw - namew), int(rowh)), 255)
            td = ImageDraw.Draw(tile)
            widths = [td.textlength(ch, font=font) for ch in txt]
            gap = rng.uniform(2, 7)
            total = sum(widths) + gap * (len(txt) - 1)
            x = (tile.width - total) / 2 + rng.uniform(-6, 6)
            for ch, wch in zip(txt, widths):
                dy = rng.uniform(-5, 5) if jitter else 0
                td.text((x, rowh * 0.14 + dy), ch, font=font, fill=rng.randint(15, 60))
                x += wch + gap
            tile = tile.rotate(rng.uniform(-3, 3) if jitter else 0, resample=Image.BICUBIC, fillcolor=255)
            im.paste(tile, (int(px0 + line), int(y0 + line // 2 + 1)), None) if False else None
            # paste with min() so the rules stay intact
            region = im.crop((int(px0 + line), int(y0 + line), int(px0 + line) + tile.width - line, int(y0 + line) + tile.height - line))
            sub = tile.crop((line, line, tile.width, tile.height)).crop((0, 0, region.width, region.height))
            im.paste(Image.fromarray(np.minimum(np.asarray(region), np.asarray(sub))), (int(px0 + line), int(y0 + line)))
            # name column: filler bars (names are not under test)
            nx0 = px0 + (secw - namew) + 14
            d.rectangle([nx0, y0 + rowh * 0.4, nx0 + namew * rng.uniform(0.45, 0.8), y0 + rowh * 0.6], fill=90)
            centres[idx] = (px0 + (secw - namew) / 2, y0 + rowh / 2)
    return im, centres

def photo(sheet, centres, *, rot=0, persp=0.0, dark=1.0, shadow=0.0, blur=0.0, noise=3.0, seed=0, size=(1600, 1200), margin=0.1, hand_wobble=False):
    rng = np.random.default_rng(seed)
    W, H = size
    # desk background
    bg = (rng.normal(90, 6, (H, W))).clip(0, 255).astype(np.float32)
    # place the sheet with a quad (src corners -> dst corners)
    sw, sh = sheet.size
    scale = min(W * (1 - 2 * margin) / sw, H * (1 - 2 * margin) / sh)
    cw, ch = sw * scale, sh * scale
    cx, cy = W / 2, H / 2
    pts = [(-cw / 2, -ch / 2), (cw / 2, -ch / 2), (cw / 2, ch / 2), (-cw / 2, ch / 2)]
    a = math.radians(rot)
    dst = []
    for i, (x, y) in enumerate(pts):
        xr, yr = x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a)
        # perspective: far (top) edge shrinks / shifts
        k = persp
        yr_f = (yr / ch + 0.5)
        sx = 1 - k * (1 - yr_f)              # top narrower
        dst.append((cx + xr * sx + (k * 40 if i in (0, 3) else -k * 40 if False else 0), cy + yr * (1 - 0.0 * k)))
    # build perspective coefficients dst->src
    src = [(0, 0), (sw, 0), (sw, sh), (0, sh)]
    A, B = [], []
    for (X, Y), (x, y) in zip(dst, src):
        A.append([X, Y, 1, 0, 0, 0, -x * X, -x * Y]); B.append(x)
        A.append([0, 0, 0, X, Y, 1, -y * X, -y * Y]); B.append(y)
    coef = np.linalg.solve(np.array(A, float), np.array(B, float))
    warped = sheet.transform((W, H), Image.PERSPECTIVE, tuple(coef), resample=Image.BICUBIC, fillcolor=0)
    mask = Image.new('L', sheet.size, 255).transform((W, H), Image.PERSPECTIVE, tuple(coef), resample=Image.BILINEAR, fillcolor=0)
    w_arr = np.asarray(warped, np.float32); m = np.asarray(mask, np.float32) / 255
    img = bg * (1 - m) + w_arr * m
    # lighting: gradient + soft shadow blob, global darkness
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    light = 1.0 - shadow * (0.5 * xx / W + 0.25 * yy / H)
    if shadow:
        blob = np.exp(-(((xx - W * 0.7) / (W * 0.22)) ** 2 + ((yy - H * 0.35) / (H * 0.3)) ** 2))
        light -= shadow * 0.45 * blob
    img = img * light.clip(0.2, 1.2) * dark
    im = Image.fromarray(img.clip(0, 255).astype(np.uint8))
    if blur: im = im.filter(ImageFilter.GaussianBlur(blur))
    arr = np.asarray(im, np.float32) + rng.normal(0, noise, (H, W))
    im = Image.fromarray(arr.clip(0, 255).astype(np.uint8))
    # truth centres in photo coordinates (sheet -> photo via inverse of coef)
    Mx = np.array([[coef[0], coef[1], coef[2]], [coef[3], coef[4], coef[5]], [coef[6], coef[7], 1]])
    Minv = np.linalg.inv(Mx)  # src -> dst
    truth = {}
    for idx, (x, y) in centres.items():
        v = Minv @ np.array([x, y, 1.0]); truth[idx] = (float(v[0] / v[2]), float(v[1] / v[2]))
    return im, truth

CASES = [
    dict(name='clean',        rot=0,   persp=0.0,  dark=1.0,  shadow=0.0, blur=0.0, noise=2),
    dict(name='rotate8',      rot=8,   persp=0.0,  dark=1.0,  shadow=0.0, blur=0.0, noise=3),
    dict(name='rotate-12',    rot=-12, persp=0.05, dark=0.9,  shadow=0.2, blur=0.6, noise=4),
    dict(name='persp-shadow', rot=3,   persp=0.18, dark=0.8,  shadow=0.6, blur=0.8, noise=5),
    dict(name='dark-blur',    rot=-5,  persp=0.12, dark=0.45, shadow=0.4, blur=1.2, noise=7),
    dict(name='strong',       rot=15,  persp=0.22, dark=0.6,  shadow=0.7, blur=1.0, noise=6),
]

if __name__ == '__main__':
    for i, c in enumerate(CASES):
        rng = random.Random(100 + i)
        sheet, centres = draw_sheet(PRICES, rng=rng)
        im, truth = photo(sheet, centres, rot=c['rot'], persp=c['persp'], dark=c['dark'], shadow=c['shadow'],
                          blur=c['blur'], noise=c['noise'], seed=i)
        base = os.path.join(OUT, c['name'])
        im.save(base + '.png')
        w, h = im.size
        with open(base + '.pgm', 'wb') as f:
            f.write(f'P5\n{w} {h}\n255\n'.encode()); f.write(np.asarray(im, np.uint8).tobytes())
        json.dump({'prices': PRICES, 'centres': {str(k): v for k, v in truth.items()}, 'case': c},
                  open(base + '.json', 'w'), indent=1)
        print('wrote', c['name'], im.size)

