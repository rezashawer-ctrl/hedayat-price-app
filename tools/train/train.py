"""Train an EXPERIMENTAL Persian-digit CNN (pure numpy, CPU).

  python tools/train/train.py --name smoke --epochs 40
  python tools/train/train.py --no-synthetic --real-weight 1          # real data only
  python tools/train/train.py --synthetic-weight 0.3 --real-weight 3  # both, real counts 10x more per sample
  python tools/train/train.py --init training-data/models/smoke/model.npz --epochs 10   # continue / fine-tune
  python tools/train/train.py --eval-only training-data/models/smoke/model.npz         # evaluate a saved model

Output (never inside the app, never overwrites the app's model): training-data/models/<name>/
  model.npz, model.json (for js/digit-model.js), report.json, report.md, errors/ (misclassified samples)

What the numbers mean (printed and written into the report, on purpose):
  * REAL held-out accuracy exists only when real verified data from >= 3 writers is available (split by writer).
  * Otherwise the only held-out figure is a SYNTHETIC hold-out from the same generator = optimistic, NOT
    an estimate of accuracy on handwriting. The report then says so explicitly and claims no accuracy.
  * No "reject" class is trained. Unreadable/struck samples are never fed in; at inference a confidence threshold
    decides when to abstain (threshold table in the report is measured on the held-out set that exists).
"""
import argparse, json, math, os, sys, time
import numpy as np
from PIL import Image, ImageFilter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cnn, data

DIGITS = data.DIGITS


# ---------------------------------------------------------------- augmentation (training only)
def augment(x28, rng):
    im = Image.fromarray((x28 * 255).astype(np.uint8))
    a = math.radians(rng.uniform(-10, 10)); s = rng.uniform(0.88, 1.12); sx = s * rng.uniform(0.92, 1.08)
    sh = rng.uniform(-0.15, 0.15); tx, ty = rng.uniform(-2, 2), rng.uniform(-2, 2)
    c, sn = math.cos(a), math.sin(a)
    m = (c / sx, (-sn + sh) / sx, 14 - 14 * c / sx + 14 * (sn - sh) / sx - tx, sn / s, c / s, 14 - 14 * sn / s - 14 * c / s - ty)
    im = im.transform((28, 28), Image.AFFINE, m, resample=Image.BILINEAR)
    r = rng.random()
    if r < 0.25: im = im.filter(ImageFilter.MaxFilter(3))
    elif r < 0.45: im = im.filter(ImageFilter.MinFilter(3))
    if rng.random() < 0.35: im = im.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 1.1)))
    o = np.asarray(im, np.float32) / 255
    o = o * rng.uniform(0.6, 1.0)
    if rng.random() < 0.5: o = o + rng.normal(0, 0.05, o.shape)
    return np.clip(o, 0, 1).astype(np.float32)


# ---------------------------------------------------------------- evaluation
def evaluate(P, x, y):
    p = cnn.predict_proba(P, x); pred = p.argmax(1); conf = p.max(1)
    cm = np.zeros((10, 10), int)
    for t, q in zip(y, pred): cm[t, q] += 1
    per = {}
    for d in range(10):
        n = int((y == d).sum()); per[str(d)] = dict(n=n, correct=int(cm[d, d]), accuracy=(cm[d, d] / n if n else None))
    return dict(n=int(len(y)), accuracy=float((pred == y).mean()) if len(y) else None, per_digit=per, confusion=cm.tolist(),
                reject=reject_table(pred, conf, y)), p


def reject_table(pred, conf, y):
    rows = []
    for t in (0.0, 0.5, 0.7, 0.8, 0.9, 0.95, 0.99):
        keep = conf >= t
        rows.append(dict(threshold=t, answered=float(keep.mean()) if len(y) else None,
                         accuracy_when_answered=float((pred[keep] == y[keep]).mean()) if keep.any() else None))
    return rows


def save_errors(P, items, x, y, out_dir, tag, limit=60):
    """Misclassified samples -> PNG strip + JSON list so a human can inspect them."""
    os.makedirs(out_dir, exist_ok=True)
    p = cnn.predict_proba(P, x); pred = p.argmax(1); conf = p.max(1)
    bad = [i for i in range(len(y)) if pred[i] != y[i]]
    bad.sort(key=lambda i: -conf[i])                       # most confident mistakes first
    rows = [dict(index=i, true=int(y[i]), predicted=int(pred[i]), confidence=round(float(conf[i]), 4), sheet=items[i]['sheet'], writer=items[i]['writer'],
                 cell=items[i]['cell'], piece=items[i]['piece'], src=items[i].get('src', '')) for i in bad]
    with open(os.path.join(out_dir, f'{tag}_errors.json'), 'w', encoding='utf-8') as f: json.dump(rows, f, ensure_ascii=False, indent=1)
    if bad:
        sel = bad[:limit]; cols = 12; rws = math.ceil(len(sel) / cols)
        sheet = Image.new('L', (cols * 62, rws * 62), 255)
        for k, i in enumerate(sel):
            im = Image.fromarray(((1 - x[i, 0]) * 255).astype(np.uint8)).resize((56, 56), Image.NEAREST)
            sheet.paste(im, ((k % cols) * 62 + 3, (k // cols) * 62 + 3))
        sheet.save(os.path.join(out_dir, f'{tag}_errors.png'))
    return len(bad)


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data-dir', default=data.DEFAULT_DIR)
    ap.add_argument('--out', default=None, help='output root (default training-data/models)')
    ap.add_argument('--name', default=None)
    ap.add_argument('--epochs', type=int, default=40)
    ap.add_argument('--batch', type=int, default=64)
    ap.add_argument('--lr', type=float, default=3e-3)
    ap.add_argument('--seed', type=int, default=1)
    ap.add_argument('--no-real', action='store_true'); ap.add_argument('--no-synthetic', action='store_true')
    ap.add_argument('--real-weight', type=float, default=3.0, help='per-sample loss weight of real samples')
    ap.add_argument('--synthetic-weight', type=float, default=1.0, help='per-sample loss weight of synthetic samples')
    ap.add_argument('--synthetic-limit', type=int, default=None, help='max synthetic samples per digit')
    ap.add_argument('--synthetic-holdout', type=float, default=0.2, help='fraction of synthetic kept out (fixed by seed)')
    ap.add_argument('--no-augment', action='store_true')
    ap.add_argument('--init', default=None); ap.add_argument('--eval-only', default=None)
    a = ap.parse_args()

    rng = np.random.default_rng(a.seed); prng = np.random.default_rng(a.seed + 1000)
    lock = None
    lf = os.path.join(a.data_dir, 'split-lock.json')
    if os.path.exists(lf):
        with open(lf, encoding='utf-8') as fh: lock = set(json.load(fh).get('test', []))
    real, real_rep = ([], dict(sheets=0, pieces_seen=0, used=0, excluded={}, per_digit_used={d: 0 for d in DIGITS}, sheets_detail=[])) if a.no_real else data.load_real(a.data_dir)
    synth = [] if a.no_synthetic else data.load_synthetic(a.data_dir, a.synthetic_limit)

    # ---- split real data by writer
    assign, sinfo = data.split_by_writer(real, lock_test=lock)
    r_train = [it for it in real if assign.get(it['writer']) == 'train']
    r_val = [it for it in real if assign.get(it['writer']) == 'val']
    r_test = [it for it in real if assign.get(it['writer']) == 'test']
    # ---- synthetic: deterministic hold-out (training-time check only, never real-world evidence)
    idx = np.arange(len(synth)); rng.shuffle(idx); nh = int(len(synth) * a.synthetic_holdout) if synth else 0
    s_hold = [synth[i] for i in idx[:nh]]; s_train = [synth[i] for i in idx[nh:]]

    train = [(it, a.real_weight) for it in r_train] + [(it, a.synthetic_weight) for it in s_train]
    name = a.name or time.strftime('run-%Y%m%d-%H%M%S')
    out_root = a.out or os.path.join(a.data_dir, 'models'); out = os.path.join(out_root, name); os.makedirs(out, exist_ok=True)
    per_digit_train = {d: sum(1 for it, _ in train if it['y'] == int(d)) for d in DIGITS}

    print('=== data ===')
    print(f"real: {real_rep['used']} usable pieces from {real_rep['sheets']} sheets ({len(set(i['writer'] for i in real))} writers); excluded: {json.dumps(real_rep['excluded'], ensure_ascii=False)}")
    print('real verified per digit:', real_rep['per_digit_used'])
    print(f'synthetic: {len(synth)} (train {len(s_train)}, holdout {len(s_hold)})')
    print('split:', sinfo, '| real train/val/test =', len(r_train), len(r_val), len(r_test))
    for n in sinfo['notes']: print('NOTE:', n)

    if a.eval_only:
        P = cnn.load_npz(a.eval_only); train = []
    else:
        if not train: sys.exit('No training data: no verified real samples and no synthetic samples were found.')
        P = cnn.load_npz(a.init) if a.init else cnn.init_params(rng)
    t0 = time.time(); history = []
    if train:
        X = np.stack([it['x'] for it, _ in train])[:, None]; Y = np.array([it['y'] for it, _ in train]); W = np.array([w for _, w in train], np.float32)
        opt = cnn.Adam(P, lr=a.lr); steps_per = math.ceil(len(Y) / a.batch); total = a.epochs * steps_per; step = 0
        for ep in range(a.epochs):
            order = rng.permutation(len(Y)); losses = []
            for b in range(steps_per):
                ix = order[b * a.batch:(b + 1) * a.batch]
                xb = X[ix] if a.no_augment else np.stack([augment(X[i, 0], prng) for i in ix])[:, None]
                lr = a.lr * 0.5 * (1 + math.cos(math.pi * step / total)); step += 1
                loss, G = cnn.loss_and_grads(P, xb.astype(np.float32), Y[ix], W[ix]); opt.step(P, G, lr); losses.append(loss)
            history.append(float(np.mean(losses)))
            if ep % 5 == 0 or ep == a.epochs - 1: print(f'epoch {ep + 1:3d}/{a.epochs}  loss {history[-1]:.4f}  ({time.time() - t0:.0f}s)')
    train_secs = time.time() - t0

    # ---- evaluate on everything that was NOT trained on
    report = dict(name=name, created=time.strftime('%Y-%m-%d %H:%M:%S'), args={k: v for k, v in vars(a).items()}, trainSeconds=round(train_secs, 1), lossHistory=history,
                  data=dict(real=real_rep, split=sinfo, realTrain=len(r_train), realVal=len(r_val), realTest=len(r_test), syntheticTrain=len(s_train), syntheticHoldout=len(s_hold),
                            perDigitTrain=per_digit_train), evaluation={})
    cm_err = {}
    for tag, items, label in (('real_test', r_test, 'REAL, other writers (trustworthy only if enough writers/sheets)'), ('real_val', r_val, 'REAL validation, other writers'),
                              ('synthetic_holdout', s_hold, 'SYNTHETIC hold-out (same generator as training: optimistic, NOT real-world)')):
        if not items: report['evaluation'][tag] = dict(available=False, description=label); continue
        x, y = data.stack(items); ev, _ = evaluate(P, x, y); ev.update(available=True, description=label)
        ev['misclassified'] = save_errors(P, items, x, y, os.path.join(out, 'errors'), tag)
        report['evaluation'][tag] = ev
    ind = sinfo['independent_test'] and len(r_test) > 0
    report['claim'] = ('real-world accuracy measured on independent writers (see real_test)' if ind else
                       'NO real-world accuracy claim: no independent real test set exists. Figures below are pipeline checks only.')
    tr_x, tr_y = data.stack([it for it, _ in train]) if train else (None, None)
    if tr_x is not None and len(tr_y): ev, _ = evaluate(P, tr_x, tr_y); report['evaluation']['train_set(non-augmented, for overfitting check)'] = dict(accuracy=ev['accuracy'], n=ev['n'])

    cnn.save_npz(os.path.join(out, 'model.npz'), P)
    doc = cnn.export_json(os.path.join(out, 'model.json'), P, dict(name=name, experimental=True, claim=report['claim'], trainedOn=dict(real=len(r_train), synthetic=len(s_train))))
    report['model'] = dict(npz=os.path.relpath(os.path.join(out, 'model.npz'), a.data_dir), json=os.path.relpath(os.path.join(out, 'model.json'), a.data_dir),
                           npzBytes=os.path.getsize(os.path.join(out, 'model.npz')), jsonBytes=os.path.getsize(os.path.join(out, 'model.json')),
                           parameters=int(sum(v.size for v in P.values())))
    with open(os.path.join(out, 'report.json'), 'w', encoding='utf-8') as f: json.dump(report, f, ensure_ascii=False, indent=1)
    write_md(report, os.path.join(out, 'report.md'))
    print('\n=== result ===\n' + report['claim'])
    for tag, ev in report['evaluation'].items():
        if ev.get('available') is False: print(f'{tag}: not available'); continue
        print(f"{tag}: accuracy {ev['accuracy']:.3f} (n={ev['n']})" if ev.get('accuracy') is not None else f'{tag}: n/a')
    print(f"model: {report['model']['json']}  ({report['model']['jsonBytes'] / 1024:.0f} KB json, {report['model']['parameters']} parameters); trained in {train_secs:.0f}s")
    print('report:', os.path.join(out, 'report.md'))


def write_md(r, path):
    L = [f"# Experimental digit model `{r['name']}`", '', f"**{r['claim']}**", '',
         f"- trained {r['created']} in {r['trainSeconds']} s; parameters {r['model']['parameters']}; model.json {r['model']['jsonBytes'] / 1024:.0f} KB",
         f"- real verified pieces used: {r['data']['real']['used']} from {r['data']['real']['sheets']} sheets; synthetic train {r['data']['syntheticTrain']}, hold-out {r['data']['syntheticHoldout']}",
         f"- real split (by writer): train {r['data']['realTrain']}, val {r['data']['realVal']}, test {r['data']['realTest']}"]
    for n in r['data']['split']['notes']: L.append(f'- NOTE: {n}')
    L += ['', '## Verified real samples per digit', '', '| digit | ' + ' | '.join(DIGITS) + ' |', '|---|' + '---|' * 10,
          '| count | ' + ' | '.join(str(r['data']['real']['per_digit_used'][d]) for d in DIGITS) + ' |', '', f"Excluded real pieces: {json.dumps(r['data']['real']['excluded'], ensure_ascii=False)}", '']
    for tag, ev in r['evaluation'].items():
        if ev.get('available') is False: L += [f'## {tag}', 'not available (no data).', '']; continue
        if 'per_digit' not in ev: L += [f"## {tag}", f"accuracy {ev['accuracy']:.3f} on n={ev['n']}", '']; continue
        L += [f"## {tag}", ev['description'], '', f"accuracy **{ev['accuracy']:.3f}** on n={ev['n']}; misclassified {ev.get('misclassified', 0)} (saved in errors/)", '',
              '| digit | n | correct | accuracy |', '|---|---|---|---|']
        for d in DIGITS:
            p = ev['per_digit'][d]; L.append(f"| {d} | {p['n']} | {p['correct']} | {'-' if p['accuracy'] is None else format(p['accuracy'], '.3f')} |")
        L += ['', 'Confusion matrix (rows = true, columns = predicted):', '', '| |' + '|'.join(DIGITS) + '|', '|---|' + '---|' * 10]
        for i, row in enumerate(ev['confusion']): L.append(f'| **{i}** |' + '|'.join(str(v) for v in row) + '|')
        L += ['', 'Confidence threshold (abstain below it):', '', '| threshold | answered | accuracy when answered |', '|---|---|---|']
        for t in ev['reject']: L.append(f"| {t['threshold']} | {'-' if t['answered'] is None else format(t['answered'], '.2f')} | {'-' if t['accuracy_when_answered'] is None else format(t['accuracy_when_answered'], '.3f')} |")
        L.append('')
    open(path, 'w', encoding='utf-8').write('\n'.join(L))


if __name__ == '__main__':
    main()
