"""Builds visual check images from tests/cells-out (written by tests/cells.mjs):
  <case>.check.png : rectified table with the 24 cut boxes + product numbers + digit boxes
  <case>.cells.png : contact sheet of the 24 cut cells in product order (1..24), with digit boxes
Also converts real photos: python tools/check-cells.py --convert  (samples/*.jpg|png|webp -> samples/*.pgm)
"""
import json, os, sys, glob
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = os.path.join(os.path.dirname(__file__), '..')
OUT = os.path.join(ROOT, 'tests', 'cells-out')
FONT = ImageFont.truetype(r'C:\Windows\Fonts\tahoma.ttf', 16)

def read_pgm(p):
    b = open(p, 'rb').read(); parts = b.split(b'\n', 3)
    w, h = map(int, parts[1].split())
    return Image.fromarray(np.frombuffer(parts[3][:w * h], np.uint8).reshape(h, w))

if '--convert' in sys.argv:
    for f in glob.glob(os.path.join(ROOT, 'samples', '*')):
        if f.lower().endswith(('.jpg', '.jpeg', '.png', '.webp')):
            im = ImageOps.exif_transpose(Image.open(f)).convert('L')
            w, h = im.size
            with open(os.path.splitext(f)[0] + '.pgm', 'wb') as o:
                o.write(f'P5\n{w} {h}\n255\n'.encode()); o.write(np.asarray(im, np.uint8).tobytes())
            print('converted', f)
    sys.exit()

for jf in sorted(glob.glob(os.path.join(OUT, '*.cells.json'))):
    name = os.path.basename(jf)[:-len('.cells.json')]
    data = json.load(open(jf)); rect = read_pgm(os.path.join(OUT, name + '.rect.pgm')).convert('RGB')
    d = ImageDraw.Draw(rect)
    for y in data['rules']['h']: d.line([(0, y), (rect.width, y)], fill=(0, 120, 255), width=1)
    for x in data['rules']['v']: d.line([(x, 0), (x, rect.height)], fill=(0, 120, 255), width=1)
    for c in data['cells']:
        d.rectangle([c['x0'], c['y0'], c['x1'], c['y1']], outline=(255, 0, 0), width=3)
        d.text((c['x0'] + 4, c['y0'] + 2), str(c['index'] + 1), fill=(220, 0, 0), font=FONT)
    rect.save(os.path.join(OUT, name + '.check.png'))
    # contact sheet: 8 rows x 3 columns, right-to-left like the paper (col 0 = rows 1-8)
    cw = max(c['x1'] - c['x0'] for c in data['cells']); ch = max(c['y1'] - c['y0'] for c in data['cells'])
    gray = read_pgm(os.path.join(OUT, name + '.rect.pgm')).convert('RGB')
    S = 2; pad = 28
    sheet = Image.new('RGB', (3 * (cw * S + pad) + pad, 8 * (ch * S + pad) + pad), (255, 255, 255))
    sd = ImageDraw.Draw(sheet)
    for c in data['cells']:
        i = c['index']; secR, r = i // 8, i % 8
        col = 2 - (2 - secR) if False else secR          # section 0 (rows 1-8) shown first
        crop = gray.crop((c['x0'], c['y0'], c['x1'], c['y1'])).resize(((c['x1'] - c['x0']) * S, (c['y1'] - c['y0']) * S))
        cd = ImageDraw.Draw(crop)
        for p in data['digits'][i]:
            col_ = {'digit': (0, 160, 0), 'zero': (0, 90, 255), 'comma': (255, 140, 0), 'tail-zero': (255, 190, 0), 'tail-mark': (255, 140, 0), 'noise': (160, 160, 160)}.get(p[4], (200, 0, 200))
            cd.rectangle([p[0] * S, p[1] * S, p[2] * S, p[3] * S], outline=col_, width=2)
        x = pad + secR * (cw * S + pad); y = pad + r * (ch * S + pad)
        sheet.paste(crop, (x, y)); sd.text((x, y - 20), f'#{i + 1}', fill=(200, 0, 0), font=FONT)
    sheet.save(os.path.join(OUT, name + '.cells.png'))
    print('wrote', name)

