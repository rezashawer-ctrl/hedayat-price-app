"""Tests for tools/train/data.py strictness + writer split, using a TEMP folder (never the real training-data).
Run: python tests/train_data.py
"""
import base64, io, json, os, sys, tempfile
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'tools', 'train'))
import data

ok = True
def check(name, cond, detail=''):
    global ok; print(('PASS ' if cond else 'FAIL ') + name + (' - ' + detail if detail else '')); ok &= bool(cond)

def crop_png(flat=False):
    im = Image.new('L', (24, 30), 235)
    if not flat: ImageDraw.Draw(im).line([(6, 4), (18, 26)], fill=40, width=3)
    b = io.BytesIO(); im.save(b, 'PNG'); return 'data:image/png;base64,' + base64.b64encode(b.getvalue()).decode()

def piece(label, status='verified', flags=(), kind='digit', crop=None):
    return dict(kind=kind, bbox=[0, 0, 5, 5], label=label, status=status, flags=list(flags), crop=crop if crop is not None else crop_png())

def sheet(sid, writer, cells):
    return dict(version=1, id=sid, writer=writer, imageSha256='0' * 64, prices=[''] * 24,
                cells=[dict(index=i, empty=False, flags=c.get('flags', []), pieces=c['pieces'], status='x') for i, c in enumerate(cells)])

d = tempfile.mkdtemp(); os.makedirs(os.path.join(d, 'sheets'))
cells = [
    dict(pieces=[piece('7'), piece('0', kind='zero'), piece('2')]),                                  # 3 usable
    dict(pieces=[piece('5', status='auto'), piece('6', status='unlabeled')]),                         # not verified -> excluded
    dict(pieces=[piece('4', flags=['glued']), piece('3', flags=['struck']), piece('8', flags=['unreadable'])]),  # flagged -> excluded
    dict(flags=['unreadable'], pieces=[piece('9')]),                                                  # cell flagged -> excluded
    dict(pieces=[piece('comma', kind='comma'), piece('noise', kind='noise'), piece(None, status='unlabeled')]),  # not digits -> excluded
    dict(pieces=[piece('1', crop=crop_png(flat=True)), piece('1', crop='')]),                         # unusable crop -> excluded
    dict(pieces=[piece('3', kind='tail-zero')]),                                                      # wrong kind -> excluded
]
json.dump(sheet('s-a1', 'Ali', cells), open(os.path.join(d, 'sheets', 's-a1.json'), 'w', encoding='utf-8'))
items, rep = data.load_real(d)
check('only verified, unflagged digit/zero pieces are used', rep['used'] == 3 and [i['y'] for i in items] == [7, 0, 2], str(rep['excluded']))
check('every exclusion has a reason and nothing is guessed', sum(rep['excluded'].values()) + rep['used'] == rep['pieces_seen'])
check('auto-only proposal is excluded', 'not verified (auto proposal)' in rep['excluded'])
check('flags exclude pieces and whole cells', any('flagged' in k for k in rep['excluded']))
check('per-digit counts match', rep['per_digit_used']['7'] == 1 and rep['per_digit_used']['5'] == 0)

# writer split
def many(writers, n):
    out = []
    for w in writers:
        for k in range(n):
            out += [dict(x=np.zeros((28, 28), np.float32), y=1, sheet=f'{w}-{k}', writer=w, cell=0, piece=0)] * 2
    return out
its = many(['a', 'b'], 4)
asg, info = data.split_by_writer(its)
check('< 3 writers: no independent test, all train, explicit note', not info['independent_test'] and set(asg.values()) == {'train'} and info['notes'])
its = many(['a', 'b', 'c', 'd', 'e', 'f'], 3)
asg, info = data.split_by_writer(its)
check('>= 3 writers: independent test exists', info['independent_test'] and 'train' in asg.values())
byw = {}
for it in its: byw.setdefault(it['writer'], set()).add(asg[it['writer']])
check('no writer (hence no sheet) in two splits', all(len(v) == 1 for v in byw.values()))
sheets_split = {}
for it in its: sheets_split.setdefault(it['sheet'], set()).add(asg[it['writer']])
check('no sheet in two splits', all(len(v) == 1 for v in sheets_split.values()))
check('deterministic', data.split_by_writer(its)[0] == asg)
asg2, _ = data.split_by_writer(its + many(['g', 'h'], 3), lock_test={w for w, s in asg.items() if s == 'test'})
check('locked test writers stay in test', all(asg2[w] == 'test' for w, s in asg.items() if s == 'test'))
check('new writers never join a locked test set', all(asg2[w] != 'test' for w in ('g', 'h')))
sys.exit(0 if ok else 1)
