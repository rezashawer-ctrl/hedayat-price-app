"""Evaluate a digit model on REAL labelled sheets (writer-independent split).

  python tools/eval/evaluate.py --model training-data/models/smoke-synthetic-only/model.npz
  python tools/eval/evaluate.py --model <model.npz> --split test --threshold 0.8
  python tools/eval/evaluate.py --no-model          # data readiness + split report only

Reads ONLY local private data from <data-dir>/sheets/*.json (default training-data/).
Writes the report to <data-dir>/eval/<name>/ (private, ignored by Git) or --out.
Nothing is uploaded and no app file is changed.

What is measured on the held-out writers:
  * per-digit accuracy + confusion matrix (verified, unflagged digit/zero pieces)
  * full-price accuracy (every figure of a cell correct, including the ",000" tail)
  * wrong-price rate (a price was proposed and it is wrong)
  * needs-review rate (abstained: low confidence, count mismatch, flagged, unusable crop)
  * per-writer breakdown
If no independent test writers exist, the report says explicitly that NO real-world
accuracy claim is possible. Synthetic data is never used here.
"""
import argparse
import json
import os
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'train'))
import cnn, data  # noqa: E402

DIGITS = data.DIGITS
THRESHOLDS = (0.5, 0.7, 0.8, 0.9, 0.95)


def expected_figures(price):
    if not price:
        return ''
    return price[:-3] if len(price) > 3 and price.endswith('000') else price

def expected_figures_for(price, has_separator=False, has_tail=False):
    if not price:
        return ''
    if (has_separator or has_tail) and len(price) > 3 and price.endswith('000'):
        return price[:-3]
    return price

def three_digit_groups_ok(groups):
    if not groups or any((not isinstance(n, int) or n <= 0) for n in groups):
        return False
    if groups[0] > 3:
        return False
    return all(n == 3 for n in groups[1:])


def writer_key(w):
    return str(w or '').strip().lower()


def load_sheets(data_dir):
    d = os.path.join(data_dir, 'sheets')
    out = []
    if not os.path.isdir(d):
        return out
    for f in sorted(os.listdir(d)):
        if not f.endswith('.json'):
            continue
        try:
            with open(os.path.join(d, f), encoding='utf-8') as fh:
                s = json.load(fh)
            if isinstance(s, dict) and isinstance(s.get('cells'), list) and isinstance(s.get('prices'), list):
                out.append(s)
        except Exception:
            continue
    return out


def decode_crop(p):
    if not p.get('crop'):
        return None
    try:
        return data.to_bin28(data._decode_png(p['crop']))
    except Exception:
        return None


def predict(model, xs):
    if not xs:
        return np.zeros((0, 10), np.float32)
    x = np.stack(xs)[:, None].astype(np.float32)
    return cnn.predict_proba(model, x)


def read_cell(cell, price, model, threshold):
    """Reads one cell from its stored segmentation pieces. Returns status/correct/predicted.

    Separators are NOT model input: only pieces with kind 'digit' or 'zero' are decoded and sent to
    the digit model. A separator mark that cannot be classified with certainty, an incompatible
    three-digit grouping, or an incomplete trailing "000" group sends the cell to human review.
    """
    pieces = cell.get('pieces', [])
    figs = [p for p in pieces if p.get('kind') in ('digit', 'zero')]
    tail = [p for p in pieces if p.get('kind') == 'tail-zero']
    kinds_all = [p.get('kind') for p in pieces]
    res = dict(index=cell.get('index'), truth=price, predicted='', status='', reason='', correct=None, minConfidence=None)
    if not price:
        if figs:
            res.update(status='needs-review', reason='unexpected-ink')
        else:
            res.update(status='no-price', reason='empty')
        return res
    cflags = set(cell.get('flags') or [])
    if cflags & {'unreadable', 'struck', 'review'}:
        res.update(status='needs-review', reason='cell-flagged')
        return res
    if any(set(p.get('flags') or []) & {'unreadable', 'struck', 'glued'} for p in figs):
        res.update(status='needs-review', reason='piece-flagged')
        return res
    if any(k in ('separator-ambiguous', 'tail-mark') for k in kinds_all):
        res.update(status='needs-review', reason='separator-ambiguous')
        return res
    has_sep = 'comma' in kinds_all
    existing_tail = len(tail)
    if has_sep and existing_tail > 0 and existing_tail != 3:
        res.update(status='needs-review', reason='tail-incomplete')
        return res
    if not has_sep and existing_tail > 0 and existing_tail != 3:
        res.update(status='needs-review', reason='tail-incomplete')
        return res
    if has_sep:
        # validate three-digit grouping from the written pieces (separator never counts as a digit)
        ordered = sorted(pieces, key=lambda p: (p.get('bbox') or [0])[0])
        groups, n = [], 0
        for p in ordered:
            k = p.get('kind')
            if k == 'comma':
                groups.append(n); n = 0
            elif k in ('digit', 'zero', 'tail-zero'):
                n += 1
        groups.append(n)
        if not three_digit_groups_ok(groups):
            res.update(status='needs-review', reason='grouping-invalid')
            return res
    want = expected_figures_for(price, has_sep, existing_tail > 0)
    if len(figs) != len(want):
        res.update(status='needs-review', reason='count-mismatch')
        return res
    xs = [decode_crop(p) for p in figs]
    if any(x is None for x in xs):
        res.update(status='needs-review', reason='crop-unusable')
        return res
    probs = predict(model, xs)
    confs = probs.max(1)
    preds = probs.argmax(1)
    res['minConfidence'] = float(confs.min())
    if float(confs.min()) < threshold:
        res.update(status='needs-review', reason='low-confidence')
        return res
    digits = ''.join(str(int(d)) for d in preds)
    pred = digits + ('0' * existing_tail)
    res.update(status='answered', reason='', predicted=pred, correct=(pred == price))
    return res


def digit_items(sheets):
    items = []
    for s in sheets:
        for c in s.get('cells', []):
            cflags = set(c.get('flags') or [])
            for p in c.get('pieces', []):
                if p.get('label') not in tuple(DIGITS):
                    continue
                if p.get('status') != 'verified':
                    continue
                if p.get('flags'):
                    continue
                if cflags & {'unreadable', 'struck', 'review'}:
                    continue
                if p.get('kind') not in ('digit', 'zero'):
                    continue
                x = decode_crop(p)
                if x is None:
                    continue
                items.append(dict(x=x, y=int(p['label']), sheet=s['id'], writer=writer_key(s.get('writer')),
                                  cell=c.get('index'), piece=p))
    return items


def digit_metrics(items, model):
    out = dict(n=len(items), accuracy=None, per_digit={d: dict(n=0, correct=0, accuracy=None) for d in DIGITS},
               confusion=[[0] * 10 for _ in range(10)])
    if not items:
        return out
    x = np.stack([it['x'] for it in items])[:, None].astype(np.float32)
    y = np.array([it['y'] for it in items], np.int64)
    p = cnn.predict_proba(model, x)
    pred = p.argmax(1)
    cm = out['confusion']
    for t, q in zip(y, pred):
        cm[int(t)][int(q)] += 1
    for d in range(10):
        n = int((y == d).sum())
        c = int(cm[d][d])
        out['per_digit'][str(d)] = dict(n=n, correct=c, accuracy=(c / n if n else None))
    out['accuracy'] = float((pred == y).mean())
    return out


def price_metrics(sheets, model, threshold):
    rows = []
    for s in sheets:
        prices = s.get('prices') or []
        for c in s.get('cells', []):
            i = c.get('index')
            price = prices[i] if isinstance(i, int) and 0 <= i < len(prices) else ''
            r = read_cell(c, price, model, threshold)
            r['sheet'] = s['id']
            r['writer'] = writer_key(s.get('writer'))
            rows.append(r)
    priced = [r for r in rows if r['truth']]
    answered = [r for r in priced if r['status'] == 'answered']
    correct = [r for r in answered if r['correct']]
    wrong = [r for r in answered if not r['correct']]
    review = [r for r in priced if r['status'] == 'needs-review']
    reasons = {}
    for r in review:
        reasons[r['reason']] = reasons.get(r['reason'], 0) + 1
    empty = [r for r in rows if not r['truth']]
    false_ink = [r for r in empty if r['status'] == 'needs-review']
    n = len(priced)
    return dict(
        threshold=threshold, cells=len(rows), pricedCells=n, answered=len(answered), correct=len(correct), wrong=len(wrong),
        needsReview=len(review), emptyCells=len(empty), falseInk=len(false_ink),
        fullPriceAccuracy=(len(correct) / n if n else None),
        accuracyWhenAnswered=(len(correct) / len(answered) if answered else None),
        wrongPriceRate=(len(wrong) / n if n else None),
        wrongPriceRateWhenAnswered=(len(wrong) / len(answered) if answered else None),
        needsReviewRate=(len(review) / n if n else None),
        reviewReasons=reasons, rows=rows,
    )


def per_writer(sheets, model, threshold):
    out = {}
    for w in sorted({writer_key(s.get('writer')) for s in sheets}):
        ws = [s for s in sheets if writer_key(s.get('writer')) == w]
        pm = price_metrics(ws, model, threshold)
        dm = digit_metrics(digit_items(ws), model)
        pm.pop('rows', None)
        out[w] = dict(sheets=len(ws), digits=dm, prices=pm)
    return out


def evaluate_split(sheets, model, threshold):
    dm = digit_metrics(digit_items(sheets), model)
    pm = price_metrics(sheets, model, threshold)
    rows = pm.pop('rows')
    return dict(
        sheets=len(sheets), writers=sorted({writer_key(s.get('writer')) for s in sheets}),
        digits=dm, prices=pm,
        thresholds=[{k: v for k, v in price_metrics(sheets, model, t).items() if k != 'rows'} for t in THRESHOLDS],
        perWriter=per_writer(sheets, model, threshold),
        cellRows=rows,
    )


def data_summary(data_dir, sheets):
    _, rep = data.load_real(data_dir)
    return dict(sheets=len(sheets), writers=len({writer_key(s.get('writer')) for s in sheets}),
                verifiedPieces=rep['used'], perDigitVerified=rep['per_digit_used'],
                excluded=rep['excluded'], sheetsDetail=rep['sheets_detail'])


def write_md(r, path):
    L = [f"# OCR evaluation `{r['name']}`", '', f"**{r['claim']}**", '',
         f"- created {r['created']}; model: {r['model'] or 'none'}; threshold {r['threshold']}",
         f"- real sheets: {r['data']['sheets']}; writers: {r['data']['writers']}; verified pieces: {r['data']['verifiedPieces']}",
         f"- split: {json.dumps(r['split']['info'], ensure_ascii=False)}",
         f"- split assignment: {json.dumps(r['split']['assignment'], ensure_ascii=False)}", '',
         '## Verified real samples per digit', '',
         '| digit | ' + ' | '.join(DIGITS) + ' |', '|---|' + '---|' * 10,
         '| count | ' + ' | '.join(str(r['data']['perDigitVerified'][d]) for d in DIGITS) + ' |', '']
    ev = r.get('evaluation')
    if not ev or ev.get('available') is False:
        L += ['## Evaluation', '', f"Not available: {ev.get('reason') if ev else 'no model'}", '']
    else:
        d = ev['digits']
        L += ['## Digit accuracy (held-out writers)', '',
              f"overall accuracy: {'-' if d['accuracy'] is None else format(d['accuracy'], '.3f')} on n={d['n']}", '',
              '| digit | n | correct | accuracy |', '|---|---|---|---|']
        for k in DIGITS:
            p = d['per_digit'][k]
            L.append(f"| {k} | {p['n']} | {p['correct']} | {'-' if p['accuracy'] is None else format(p['accuracy'], '.3f')} |")
        L += ['', 'Confusion matrix (rows = true, columns = predicted):', '', '| |' + '|'.join(DIGITS) + '|', '|---|' + '---|' * 10]
        for i, row in enumerate(d['confusion']):
            L.append(f'| **{i}** |' + '|'.join(str(v) for v in row) + '|')
        p = ev['prices']
        fmt = lambda v: '-' if v is None else format(v, '.3f')
        L += ['', '## Full-price metrics (held-out writers)', '',
              f"- priced cells: {p['pricedCells']}; answered: {p['answered']}; correct: {p['correct']}; wrong: {p['wrong']}; needs review: {p['needsReview']}",
              f"- full-price accuracy: **{fmt(p['fullPriceAccuracy'])}**",
              f"- accuracy when answered: {fmt(p['accuracyWhenAnswered'])}",
              f"- wrong-price rate (all priced cells): **{fmt(p['wrongPriceRate'])}**",
              f"- wrong-price rate (when answered): {fmt(p['wrongPriceRateWhenAnswered'])}",
              f"- needs-review rate: **{fmt(p['needsReviewRate'])}**",
              f"- empty cells: {p['emptyCells']}; false ink: {p['falseInk']}; review reasons: {json.dumps(p['reviewReasons'], ensure_ascii=False)}", '',
              '| threshold | answered | full-price acc | wrong rate | needs-review rate |', '|---|---|---|---|---|']
        for t in ev['thresholds']:
            L.append(f"| {t['threshold']} | {t['answered']} | {fmt(t['fullPriceAccuracy'])} | {fmt(t['wrongPriceRate'])} | {fmt(t['needsReviewRate'])} |")
        L += ['', '## Per writer (held-out writers)', '', '| writer | sheets | digit acc | full-price acc | wrong rate | needs-review rate |', '|---|---|---|---|---|---|']
        for w, v in ev['perWriter'].items():
            L.append(f"| {w} | {v['sheets']} | {fmt(v['digits']['accuracy'])} | {fmt(v['prices']['fullPriceAccuracy'])} | {fmt(v['prices']['wrongPriceRate'])} | {fmt(v['prices']['needsReviewRate'])} |")
        L.append('')
    open(path, 'w', encoding='utf-8').write('\n'.join(L))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data-dir', default=data.DEFAULT_DIR)
    ap.add_argument('--model', default=None, help='model.npz (from tools/train/train.py)')
    ap.add_argument('--no-model', action='store_true', help='data readiness + split report only')
    ap.add_argument('--split', default='test', choices=['test', 'val', 'train', 'all'])
    ap.add_argument('--threshold', type=float, default=0.8)
    ap.add_argument('--seed', default='hedayat')
    ap.add_argument('--out', default=None)
    ap.add_argument('--name', default=None)
    a = ap.parse_args()

    sheets = load_sheets(a.data_dir)
    lock = None
    lf = os.path.join(a.data_dir, 'split-lock.json')
    if os.path.exists(lf):
        try:
            with open(lf, encoding='utf-8') as fh:
                lock = set(json.load(fh).get('test', []))
        except Exception:
            lock = None
    items = [dict(writer=writer_key(s.get('writer')), sheet=s['id']) for s in sheets]
    assign, info = data.split_by_writer(items, seed=a.seed, lock_test=lock)
    name = a.name or (os.path.splitext(os.path.basename(a.model))[0] if a.model else 'data') + '-' + time.strftime('%Y%m%d-%H%M%S')
    out = a.out or os.path.join(a.data_dir, 'eval', name)
    os.makedirs(out, exist_ok=True)

    report = dict(name=name, created=time.strftime('%Y-%m-%d %H:%M:%S'), model=a.model, threshold=a.threshold,
                  data=data_summary(a.data_dir, sheets),
                  split=dict(info=info, assignment=assign, lock=sorted(lock) if lock else []),
                  evaluation=None)
    model = None
    if not a.no_model and a.model:
        model = cnn.load_npz(a.model)

    eval_sheets = []
    reason = ''
    if a.no_model or not a.model:
        reason = 'no model given (--no-model)'
    elif a.split == 'all':
        eval_sheets = sheets
        if not info['independent_test']:
            reason = 'split=all is a pipeline check only: no independent test writers exist'
    else:
        eval_sheets = [s for s in sheets if assign.get(writer_key(s.get('writer'))) == a.split]
        if not eval_sheets:
            reason = f'no sheets in split "{a.split}"'
        elif a.split == 'test' and not info['independent_test']:
            reason = 'no independent test writers (need at least 3 writers)'
        elif a.split == 'val' and not info['independent_val']:
            reason = 'no independent validation writers (need at least 4 writers)'

    independent = bool(info['independent_test'] and a.split == 'test' and eval_sheets)
    if model is not None and eval_sheets and (independent or a.split == 'all'):
        ev = evaluate_split(eval_sheets, model, a.threshold)
        ev['available'] = True
        ev['independent'] = independent
        report['evaluation'] = ev
        report['claim'] = ('real-world accuracy measured on independent writers (test split)' if independent
                           else 'PIPELINE CHECK ONLY (split=all): NOT a real-world accuracy claim')
    else:
        report['evaluation'] = dict(available=False, reason=reason or 'no evaluation data')
        report['claim'] = 'NO real-world accuracy claim: ' + (reason or 'no independent real test set exists')

    with open(os.path.join(out, 'report.json'), 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    write_md(report, os.path.join(out, 'report.md'))

    print('claim:', report['claim'])
    print(f"data: {report['data']['sheets']} sheets, {report['data']['writers']} writers, {report['data']['verifiedPieces']} verified pieces")
    print('split:', json.dumps(info, ensure_ascii=False))
    ev = report['evaluation']
    if ev.get('available'):
        p = ev['prices']
        print(f"digits: accuracy {ev['digits']['accuracy']} (n={ev['digits']['n']})")
        print(f"price: full {p['fullPriceAccuracy']} | wrong rate {p['wrongPriceRate']} | needs-review rate {p['needsReviewRate']} | answered {p['answered']}/{p['pricedCells']}")
        for w, v in ev['perWriter'].items():
            print(f"  writer {w}: digit {v['digits']['accuracy']} | price {v['prices']['fullPriceAccuracy']} | wrong {v['prices']['wrongPriceRate']} | review {v['prices']['needsReviewRate']}")
    else:
        print('evaluation: not available —', ev.get('reason'))
    print('report:', os.path.join(out, 'report.md'))


if __name__ == '__main__':
    main()
