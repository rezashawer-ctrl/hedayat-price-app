"""Tests for tools/eval/evaluate.py (writer-independent evaluation, price metrics, per-writer report).
Uses a TEMP data folder and the local synthetic digit crops; never touches real training-data.
Run: python tests/eval.py
"""
import base64
import io
import json
import os
import subprocess
import sys
import tempfile

from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
EVAL = os.path.join(ROOT, 'tools', 'eval', 'evaluate.py')
MODEL = os.path.join(ROOT, 'training-data', 'models', 'smoke-synthetic-only', 'model.npz')
SYNTH = os.path.join(ROOT, 'training-data', 'synthetic-sample')

sys.path.insert(0, os.path.join(ROOT, 'tools', 'eval'))
import evaluate as E  # noqa: E402

ok = True


def check(name, cond, detail=''):
    global ok
    print(('PASS ' if cond else 'FAIL ') + name + (' - ' + detail if detail else ''))
    ok &= bool(cond)


def crop_for(d):
    f = os.path.join(SYNTH, str(d), f'{d}_000.png')
    im = Image.open(f).convert('L')
    b = io.BytesIO()
    im.save(b, 'PNG')
    return 'data:image/png;base64,' + base64.b64encode(b.getvalue()).decode()


CROPS = {str(d): crop_for(d) for d in range(10)}


def piece(label, kind, crop):
    return dict(kind=kind, bbox=[0, 0, 5, 5], label=label,
                status='verified' if label in tuple('0123456789') else 'auto',
                flags=[], crop=crop)


def make_sheet(sid, writer, prices, drop_figures=0, cell_flags=None):
    cells = []
    for i in range(24):
        price = prices[i] if i < len(prices) else ''
        pieces = []
        if price:
            figs = E.expected_figures(price)
            if drop_figures and i == 0:
                figs = figs[:-drop_figures]
            for ch in figs:
                pieces.append(piece(ch, 'zero' if ch == '0' else 'digit', CROPS[ch]))
            pieces.append(piece('comma', 'comma', CROPS['0']))
            for _ in range(3):
                pieces.append(piece(None, 'tail-zero', CROPS['0']))
        cells.append(dict(index=i, empty=not price, emptyReason='' if price else 'dash', status='verified',
                          flags=(cell_flags or {}).get(i, []), figures='', pieces=pieces))
    return dict(version=1, id=sid, imageSha256='0' * 64, imageName=sid + '.jpg', writer=writer, date='', notes='',
                consent=True, split=None, prices=prices, cells=cells)


def write_sheet(d, sheet):
    os.makedirs(os.path.join(d, 'sheets'), exist_ok=True)
    with open(os.path.join(d, 'sheets', sheet['id'] + '.json'), 'w', encoding='utf-8') as f:
        json.dump(sheet, f, ensure_ascii=False)


def run_cli(d, extra=()):
    out = os.path.join(d, 'eval-out')
    cmd = [sys.executable, EVAL, '--data-dir', d, '--out', out, '--model', MODEL, *extra]
    r = subprocess.run(cmd, capture_output=True, text=True)
    rep = None
    p = os.path.join(out, 'report.json')
    if os.path.exists(p):
        with open(p, encoding='utf-8') as f:
            rep = json.load(f)
    return r, rep


# ------------------------------------------------------------ no data
d0 = tempfile.mkdtemp()
r0, rep0 = run_cli(d0)
check('no real data: CLI succeeds and writes a report', r0.returncode == 0 and rep0 is not None, r0.stderr.strip()[:120])
check('no real data: explicit NO real-world accuracy claim', 'NO real-world accuracy claim' in rep0['claim'])
check('no real data: evaluation unavailable with a reason', rep0['evaluation']['available'] is False and rep0['evaluation']['reason'])
check('no real data: verified counts are zero', rep0['data']['verifiedPieces'] == 0 and all(v == 0 for v in rep0['data']['perDigitVerified'].values()))

# ------------------------------------------------------------ 3 writers -> independent test
d1 = tempfile.mkdtemp()
prices = ['702000', '506000', '741000']
for w in ('w1', 'w2', 'w3'):
    write_sheet(d1, make_sheet(f'{w}-s1', w, prices))
r1, rep1 = run_cli(d1)
ev = rep1['evaluation']
check('3 writers: independent test split exists', rep1['split']['info']['independent_test'] is True)
check('3 writers: evaluation available and independent', ev['available'] is True and ev['independent'] is True)
check('3 writers: claim is a real-world claim on independent writers', 'independent writers' in rep1['claim'])
assign = rep1['split']['assignment']
test_writers = [w for w, sp in assign.items() if sp == 'test']
check('3 writers: test writer is not in train', len(test_writers) == 1 and all(assign[w] != 'test' for w in assign if w != test_writers[0]))
check('3 writers: per-digit accuracy reported for all 10 digits', set(ev['digits']['per_digit']) == set('0123456789'))
check('3 writers: full-price, wrong-rate and needs-review-rate reported',
      all(k in ev['prices'] for k in ('fullPriceAccuracy', 'wrongPriceRate', 'needsReviewRate', 'accuracyWhenAnswered')))
check('3 writers: correct + wrong + needsReview == priced cells',
      ev['prices']['correct'] + ev['prices']['wrong'] + ev['prices']['needsReview'] == ev['prices']['pricedCells'])
check('3 writers: per-writer breakdown only for held-out writers', set(ev['perWriter']) == set(test_writers))
check('3 writers: threshold table present', len(ev['thresholds']) >= 4)
check('3 writers: report.md written', os.path.exists(os.path.join(d1, 'eval-out', 'report.md')))

# ------------------------------------------------------------ cell-level rules
model = E.cnn.load_npz(MODEL)
cell_ok = make_sheet('x', 'w', ['702000'])['cells'][0]
r = E.read_cell(cell_ok, '702000', model, 0.0)
check('threshold 0: cell is answered and predicted price has the ,000 tail', r['status'] == 'answered' and r['predicted'].endswith('000') and len(r['predicted']) == 6, str(r['predicted']))
r = E.read_cell(cell_ok, '702000', model, 1.1)
check('threshold above 1: cell needs review (low-confidence)', r['status'] == 'needs-review' and r['reason'] == 'low-confidence')
cell_mismatch = make_sheet('y', 'w', ['702000'], drop_figures=1)['cells'][0]
r = E.read_cell(cell_mismatch, '702000', model, 0.0)
check('figure count mismatch: needs review, no price proposed', r['status'] == 'needs-review' and r['reason'] == 'count-mismatch' and r['predicted'] == '')
cell_flagged = make_sheet('z', 'w', ['702000'], cell_flags={0: ['review']})['cells'][0]
r = E.read_cell(cell_flagged, '702000', model, 0.0)
check('cell flagged review: needs review', r['status'] == 'needs-review' and r['reason'] == 'cell-flagged')
cell_empty = make_sheet('e', 'w', [''])['cells'][0]
r = E.read_cell(cell_empty, '', model, 0.0)
check('empty cell with no ink: no-price (not counted as priced)', r['status'] == 'no-price')
cell_false_ink = make_sheet('f', 'w', ['702000'])['cells'][0]
r = E.read_cell(cell_false_ink, '', model, 0.0)
check('empty price but ink present: needs review (unexpected ink)', r['status'] == 'needs-review' and r['reason'] == 'unexpected-ink')

# ------------------------------------------------------------ separator handling
cell_sep = make_sheet("sep", "w", ["702000"])["cells"][0]
for p in cell_sep["pieces"]:
    if p["kind"] in ("comma", "tail-zero"):
        p["crop"] = ""
r = E.read_cell(cell_sep, "702000", model, 0.0)
check("separator/tail crops are not model input: cell still answered", r["status"] == "answered" and r["predicted"].endswith("000"), str(r["predicted"]))
cell_amb = make_sheet("amb", "w", ["702000"])["cells"][0]
for p in cell_amb["pieces"]:
    if p["kind"] == "comma":
        p["kind"] = "separator-ambiguous"
r = E.read_cell(cell_amb, "702000", model, 0.0)
check("ambiguous separator -> needs review, no price", r["status"] == "needs-review" and r["reason"] == "separator-ambiguous" and r["predicted"] == "")
cell_tail2 = make_sheet("tail2", "w", ["702000"])["cells"][0]
cell_tail2["pieces"] = [p for p in cell_tail2["pieces"] if not (p["kind"] == "tail-zero" and p is cell_tail2["pieces"][-1])]
r = E.read_cell(cell_tail2, "702000", model, 0.0)
check("incomplete tail group -> needs review (not guessed)", r["status"] == "needs-review" and r["reason"] == "tail-incomplete" and r["predicted"] == "")
cell_badg = make_sheet("badg", "w", ["702000"])["cells"][0]
fi = next(i for i, p in enumerate(cell_badg["pieces"]) if p["kind"] == "comma")
cell_badg["pieces"].insert(fi, dict(cell_badg["pieces"][0]))
r = E.read_cell(cell_badg, "702000", model, 0.0)
check("incompatible three-digit grouping (4,3) -> needs review", r["status"] == "needs-review" and r["reason"] == "grouping-invalid", r["reason"])
cell_nosep = make_sheet("nosep", "w", ["702000"])["cells"][0]
cell_nosep["pieces"] = [p for p in cell_nosep["pieces"] if p["kind"] not in ("comma", "tail-zero")]
for ch in "000":
    cell_nosep["pieces"].append(piece(ch, "zero", CROPS[ch]))
r = E.read_cell(cell_nosep, "702000", model, 0.0)
check("no separator + 6 digits -> plain 6-digit price (no tail guess)", r["status"] == "answered" and len(r["predicted"]) == 6, r["predicted"])

# ------------------------------------------------------------ --no-model readiness report
r2, rep2 = run_cli(d1, ['--no-model'])
check('--no-model: readiness report without evaluation', r2.returncode == 0 and rep2['evaluation']['available'] is False and rep2['data']['verifiedPieces'] > 0)

print('\n' + ('ALL PASS' if ok else 'SOME TESTS FAILED'))
sys.exit(0 if ok else 1)
