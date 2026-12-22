"""Training-data loader. STRICT: nothing is guessed.

REAL samples come only from training-data/sheets/*.json and only when ALL of these hold:
  - piece.status == 'verified' (a human confirmed it; 'auto' proposals are never used)
  - piece.label is one of '0'..'9'
  - piece has no flags (glued / unreadable / struck) and its cell has no 'unreadable' / 'struck' flag
  - piece.kind is 'digit' or 'zero'  (a Persian zero is a small dot and is a real class)
  - the PNG crop decodes
SYNTHETIC samples come from training-data/synthetic-sample/<digit>/*.png (font based, OFL). They are
only ever used as extra TRAINING data (never in validation/test) and their weight is a parameter.

Split of real data: by WRITER (see label-logic.js splitSheets, same algorithm in Python), never by sample.
"""
import glob, io, json, os, base64
import numpy as np
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DEFAULT_DIR = os.path.join(ROOT, 'training-data')
DIGITS = '0123456789'


def to_bin28(gray, fit=20, size=28):
    """grayscale ink-dark crop (uint8) -> float32 28x28, ink=1. Same convention as segmentation's bin28:
    stroke mask, tight box, scaled to fit 20x20 preserving aspect, centred. Returns None if no ink."""
    a = np.asarray(gray, np.float32)
    lo, hi = np.percentile(a, 2), np.percentile(a, 98)
    if hi - lo < 25: return None                       # flat crop: no stroke to read
    ink = np.clip((hi - a) / (hi - lo), 0, 1)           # dark pixels -> 1
    ink = np.where(ink > 0.35, ink, 0.0)
    ys, xs = np.where(ink > 0)
    if len(xs) < 3: return None
    ink = ink[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    h, w = ink.shape; s = fit / max(h, w)
    im = Image.fromarray((ink * 255).astype(np.uint8)).resize((max(1, round(w * s)), max(1, round(h * s))), Image.BILINEAR)
    out = np.zeros((size, size), np.float32); oh, ow = im.height, im.width
    oy, ox = (size - oh) // 2, (size - ow) // 2
    out[oy:oy + oh, ox:ox + ow] = np.asarray(im, np.float32) / 255
    return out


def _decode_png(data_url):
    return Image.open(io.BytesIO(base64.b64decode(data_url.split(',', 1)[1]))).convert('L')


def load_real(data_dir=DEFAULT_DIR):
    """Returns (items, report). item = dict(x28, y, sheet, writer, cell, piece). report lists every exclusion reason."""
    items, rep = [], dict(sheets=0, pieces_seen=0, used=0, excluded={}, per_digit_used={d: 0 for d in DIGITS}, sheets_detail=[])
    def skip(reason): rep['excluded'][reason] = rep['excluded'].get(reason, 0) + 1
    for f in sorted(glob.glob(os.path.join(data_dir, 'sheets', '*.json'))):
        with open(f, encoding='utf-8') as fh: s = json.load(fh)
        rep['sheets'] += 1; used_here = 0
        for c in s.get('cells', []):
            cflags = set(c.get('flags') or [])
            for j, p in enumerate(c.get('pieces', [])):
                rep['pieces_seen'] += 1
                if p.get('label') not in tuple(DIGITS): skip('no digit label (comma/noise/unlabeled)'); continue
                if p.get('status') != 'verified': skip('not verified (auto proposal)'); continue
                if p.get('flags'): skip('piece flagged ' + '/'.join(sorted(p['flags']))); continue
                if cflags & {'unreadable', 'struck', 'review'}: skip('cell flagged unreadable/struck/review'); continue
                if p.get('kind') not in ('digit', 'zero'): skip('kind ' + str(p.get('kind'))); continue
                if not p.get('crop'): skip('no crop stored'); continue
                try: x = to_bin28(_decode_png(p['crop']))
                except Exception: x = None
                if x is None: skip('crop unusable (flat / undecodable)'); continue
                items.append(dict(x=x, y=int(p['label']), sheet=s['id'], writer=str(s.get('writer', '')).strip().lower(), cell=c['index'], piece=j))
                rep['used'] += 1; rep['per_digit_used'][p['label']] += 1; used_here += 1
        rep['sheets_detail'].append(dict(id=s['id'], writer=s.get('writer'), used=used_here))
    return items, rep


def load_synthetic(data_dir=DEFAULT_DIR, limit_per_digit=None):
    items = []
    for d in DIGITS:
        files = sorted(glob.glob(os.path.join(data_dir, 'synthetic-sample', d, '*.png')))[:limit_per_digit]
        for f in files:
            a = np.asarray(Image.open(f).convert('L'), np.float32) / 255
            man = os.path.join(data_dir, 'synthetic-sample', 'manifest.json')
            ink_dark = False
            if os.path.exists(man):
                with open(man, encoding='utf-8') as fh: ink_dark = json.load(fh).get('ink') == 'dark-on-white'
            if ink_dark: a = 1 - a
            items.append(dict(x=a.astype(np.float32), y=int(d), sheet='synthetic', writer='synthetic', cell=-1, piece=-1, src=os.path.relpath(f, data_dir)))
    return items


# ---------------------------------------------------------------- split by writer (mirror of label-logic.js)
def _hash32(s):
    h = 2166136261
    for ch in s:
        h ^= ord(ch); h = (h * 16777619) & 0xFFFFFFFF
    return h


def split_by_writer(items, seed='hedayat', test_frac=0.2, val_frac=0.15, lock_test=None):
    """Returns (assignment {writer: 'train'|'val'|'test'}, info). Whole writers go to one split, so no sheet and no
    writer is ever shared between training and evaluation. With fewer than 3 writers an independent test set is
    impossible -> everything stays 'train' and info['independent_test'] is False (no accuracy may be claimed)."""
    sheets_of = {}
    for it in items: sheets_of.setdefault(it['writer'], set()).add(it['sheet'])
    writers = sorted(sheets_of)
    info = dict(writers=len(writers), sheets=sum(len(v) for v in sheets_of.values()), independent_test=False, independent_val=False, notes=[])
    if len(writers) < 3:
        info['notes'].append(f'Only {len(writers)} writer(s): an independent test set is impossible. Everything is used for training; '
                             'held-out figures (if any) are NOT an estimate of real-world accuracy.')
        return {w: 'train' for w in writers}, info
    order = sorted(writers, key=lambda w: _hash32(seed + w))
    total = info['sheets']; a = {}; tn = vn = 0
    for w in order:
        if lock_test and w in lock_test: a[w] = 'test'; tn += len(sheets_of[w])
    for w in order:
        if w in a: continue
        if not lock_test and tn < test_frac * total: a[w] = 'test'; tn += len(sheets_of[w])
        elif vn < val_frac * total and len(writers) >= 4: a[w] = 'val'; vn += len(sheets_of[w])
        else: a[w] = 'train'
    if 'train' not in a.values():
        last = order[-1]; a[last] = 'train'; info['notes'].append('one writer moved back to train to keep training data')
    info['independent_test'] = 'test' in a.values()
    info['independent_val'] = 'val' in a.values()
    return a, info


def stack(items):
    if not items: return np.zeros((0, 1, 28, 28), np.float32), np.zeros(0, np.int64)
    return np.stack([it['x'] for it in items])[:, None].astype(np.float32), np.array([it['y'] for it in items], np.int64)
