"""Synthetic Persian-digit sample generator (development tool).

Renders the ten Persian digits with FONTS WHOSE LICENSE ALLOWS IT and perturbs them to look like
hand-written / photographed digits (rotation, shear, stroke width, wobble, blur, noise, contrast).

  python tools/make-digits-synthetic.py [--per-digit 30] [--seed 1] [--out training-data/synthetic-sample]

Fonts used: ONLY the ones listed in FONTS below. Vazirmatn is SIL OFL 1.1 (fonts/LICENSE-Vazirmatn-OFL.txt),
which permits use, modification and redistribution of the font and of images rendered from it.
System fonts (Tahoma, Arial, ...) are proprietary and are deliberately NOT used here. To add another font,
check its license first and add it to FONTS with its license file/URL.

IMPORTANT (honesty note): these images are clean printed-style shapes with random distortion. They are
useful for pipeline tests and, at most, for pre-training. They are NOT a substitute for real handwriting;
never put them into the 'test' split used to measure real-world accuracy.

Output: <out>/<digit>/<digit>_<n>.png (28x28, ink = white on black like MNIST... see --ink-dark) and
<out>/manifest.json (every sample: label, font, parameters, seed), <out>/contact-sheet.png.
"""
import argparse, json, math, os, random, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
FONTS = [
    dict(name='Vazirmatn-Regular', path='fonts/Vazirmatn-Regular.woff2', license='SIL OFL 1.1', license_file='fonts/LICENSE-Vazirmatn-OFL.txt'),
    dict(name='Vazirmatn-Bold',    path='fonts/Vazirmatn-Bold.woff2',    license='SIL OFL 1.1', license_file='fonts/LICENSE-Vazirmatn-OFL.txt'),
    dict(name='Vazirmatn-Black',   path='fonts/Vazirmatn-Black.woff2',   license='SIL OFL 1.1', license_file='fonts/LICENSE-Vazirmatn-OFL.txt'),
]
FA = '۰۱۲۳۴۵۶۷۸۹'
SS = 4          # supersampling for smooth distortions


def render(digit, font_path, rng, size=28):
    """One distorted sample as float32 array in [0,1] where 1 = ink. Returns (array, params)."""
    big = 112
    f = ImageFont.truetype(font_path, int(big * rng.uniform(0.62, 0.78)))
    canvas = Image.new('L', (big * 2, big * 2), 0)
    d = ImageDraw.Draw(canvas)
    bbox = d.textbbox((0, 0), FA[digit], font=f)
    w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
    d.text((big - w / 2 - bbox[0], big - h / 2 - bbox[1]), FA[digit], font=f, fill=255)
    # stroke width: erode/dilate a little (pen thickness)
    thick = rng.choice([-1, 0, 0, 1, 1, 2])
    for _ in range(abs(thick) * 2):
        canvas = canvas.filter(ImageFilter.MaxFilter(3) if thick > 0 else ImageFilter.MinFilter(3))
    # affine: rotation, shear, anisotropic scale
    rot = rng.uniform(-14, 14); shear = rng.uniform(-0.25, 0.25)
    sx, sy = rng.uniform(0.82, 1.15), rng.uniform(0.85, 1.15)
    a = math.radians(rot)
    c, s = math.cos(a), math.sin(a)
    M = np.array([[c / sx, (-s + shear) / sx], [s / sy, c / sy]])
    cx = cy = big
    off = (cx - (M[0, 0] * cx + M[0, 1] * cy), cy - (M[1, 0] * cx + M[1, 1] * cy))
    canvas = canvas.transform(canvas.size, Image.AFFINE, (M[0, 0], M[0, 1], off[0], M[1, 0], M[1, 1], off[1]), resample=Image.BICUBIC)
    # pen wobble: low-frequency displacement field
    arr = np.asarray(canvas, np.float32) / 255
    H, W = arr.shape
    amp = rng.uniform(0, 3.0)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    p1, p2, p3, p4 = (rng.uniform(0, 6.28) for _ in range(4))
    dx = amp * np.sin(yy / rng.uniform(18, 40) + p1) + amp * 0.5 * np.sin(xx / rng.uniform(15, 35) + p2)
    dy = amp * np.sin(xx / rng.uniform(18, 40) + p3) + amp * 0.5 * np.sin(yy / rng.uniform(15, 35) + p4)
    xs = np.clip((xx + dx).round().astype(int), 0, W - 1); ys = np.clip((yy + dy).round().astype(int), 0, H - 1)
    arr = arr[ys, xs]
    img = Image.fromarray((arr * 255).astype(np.uint8))
    blur = rng.uniform(0.0, 2.2)
    if blur: img = img.filter(ImageFilter.GaussianBlur(blur))
    # crop to ink box, 20x20 fit centred in 28x28 (same convention as segmentation's bin28)
    a2 = np.asarray(img, np.float32) / 255
    ys_, xs_ = np.where(a2 > 0.25)
    if len(xs_) == 0: return None, None
    crop = img.crop((xs_.min(), ys_.min(), xs_.max() + 1, ys_.max() + 1))
    k = 20 / max(crop.size)
    crop = crop.resize((max(1, round(crop.width * k)), max(1, round(crop.height * k))), Image.BILINEAR)
    out = Image.new('L', (size, size), 0)
    out.paste(crop, ((size - crop.width) // 2, (size - crop.height) // 2))
    o = np.asarray(out, np.float32) / 255
    contrast = rng.uniform(0.55, 1.0)
    o = o * contrast + rng.uniform(0, 0.12)
    o = np.clip(o + np.random.default_rng(rng.randrange(1 << 30)).normal(0, rng.uniform(0, 0.08), o.shape), 0, 1).astype(np.float32)
    return o, dict(rot=round(rot, 2), shear=round(shear, 3), sx=round(sx, 3), sy=round(sy, 3), thick=thick, wobble=round(amp, 2), blur=round(blur, 2), contrast=round(contrast, 2))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--per-digit', type=int, default=30)
    ap.add_argument('--seed', type=int, default=1)
    ap.add_argument('--out', default=os.path.join('training-data', 'synthetic-sample'))
    ap.add_argument('--ink-dark', action='store_true', help='save dark ink on white (default: white ink on black)')
    a = ap.parse_args()
    out = os.path.join(ROOT, a.out); os.makedirs(out, exist_ok=True)
    rng = random.Random(a.seed)
    fonts = []
    for fo in FONTS:
        p = os.path.join(ROOT, fo['path'])
        if not os.path.exists(p): print('missing font', p, file=sys.stderr); continue
        ImageFont.truetype(p, 20)           # fails loudly if Pillow cannot read it
        fonts.append((fo, p))
    if not fonts: sys.exit('no usable font found')
    manifest = dict(version=1, synthetic=True, seed=a.seed, perDigit=a.per_digit, ink='dark-on-white' if a.ink_dark else 'white-on-black',
                    note='Synthetic, font-based. Not real handwriting. Never use for the test split.',
                    fonts=[fo for fo, _ in fonts], samples=[])
    sheet = Image.new('L', (10 * 30 + 4, 8 * 30 + 4), 255)
    for dgt in range(10):
        os.makedirs(os.path.join(out, str(dgt)), exist_ok=True)
        n = 0; tries = 0
        while n < a.per_digit and tries < a.per_digit * 20:
            tries += 1
            fo, fp = rng.choice(fonts)
            arr, params = render(dgt, fp, rng)
            if arr is None: continue
            img = Image.fromarray((arr * 255).astype(np.uint8))
            if a.ink_dark: img = Image.eval(img, lambda v: 255 - v)
            name = f'{dgt}_{n:03d}.png'
            img.save(os.path.join(out, str(dgt), name))
            manifest['samples'].append(dict(file=f'{dgt}/{name}', label=dgt, font=fo['name'], **params))
            if n < 8: sheet.paste(Image.eval(img, lambda v: 255 - v) if not a.ink_dark else img, (2 + dgt * 30, 2 + n * 30))
            n += 1
    json.dump(manifest, open(os.path.join(out, 'manifest.json'), 'w'), indent=1)
    sheet.resize((sheet.width * 2, sheet.height * 2), Image.NEAREST).save(os.path.join(out, 'contact-sheet.png'))
    print(f'wrote {len(manifest["samples"])} samples to {out}')


if __name__ == '__main__':
    main()
