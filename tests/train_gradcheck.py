"""Gradient check + learning smoke test for tools/train/cnn.py (pure numpy).
Run: python tests/train_gradcheck.py
"""
import os, sys
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'tools', 'train'))
import cnn

rng = np.random.default_rng(0)
ok = True
def check(name, cond, detail=''):
    global ok
    print(('PASS ' if cond else 'FAIL ') + name + (' - ' + detail if detail else '')); ok &= bool(cond)

# float64 copy for accurate numerical gradients
P = {k: v.astype(np.float64) for k, v in cnn.init_params(rng).items()}
x = rng.random((3, 1, 28, 28))
y = np.array([1, 4, 7])
w = np.array([1.0, 2.0, 0.5])
loss, G = cnn.loss_and_grads(P, x, y, w, l2=1e-3)
worst = 0.0
for name in P:
    flat = P[name].reshape(-1)
    idx = rng.choice(flat.size, size=min(6, flat.size), replace=False)
    for i in idx:
        old = flat[i]; eps = 1e-5
        flat[i] = old + eps; lp, _ = cnn.loss_and_grads(P, x, y, w, l2=1e-3)
        flat[i] = old - eps; lm, _ = cnn.loss_and_grads(P, x, y, w, l2=1e-3)
        flat[i] = old
        num = (lp - lm) / (2 * eps); ana = G[name].reshape(-1)[i]
        worst = max(worst, abs(num - ana) / max(1e-6, abs(num) + abs(ana)))
check('analytic gradients match numerical (all layers)', worst < 1e-4, f'worst relative error {worst:.2e}')

# it can learn: 10 fixed random prototypes (1 per class) + noise
protos = (rng.random((10, 1, 28, 28)) > 0.8).astype(np.float32)
P32 = cnn.init_params(np.random.default_rng(1)); opt = cnn.Adam(P32, lr=3e-3)
for step in range(150):
    yy = rng.integers(0, 10, 64); xx = np.clip(protos[yy] + rng.normal(0, 0.15, (64, 1, 28, 28)), 0, 1).astype(np.float32)
    _, g = cnn.loss_and_grads(P32, xx, yy); opt.step(P32, g)
yy = rng.integers(0, 10, 500); xx = np.clip(protos[yy] + rng.normal(0, 0.15, (500, 1, 28, 28)), 0, 1).astype(np.float32)
acc = float((cnn.predict_proba(P32, xx).argmax(1) == yy).mean())
check('network learns a trivial task', acc > 0.95, f'accuracy {acc:.3f}')

# save/load/export round trip
import tempfile
d = tempfile.mkdtemp(); cnn.save_npz(os.path.join(d, 'm.npz'), P32); Q = cnn.load_npz(os.path.join(d, 'm.npz'))
check('npz save/load exact', all(np.array_equal(P32[k], Q[k]) for k in P32))
doc = cnn.export_json(os.path.join(d, 'm.json'), P32, {'t': 1})
n_params = sum(int(np.prod(v['shape'])) for v in doc['weights'].values())
check('export json has all 8 tensors', len(doc['weights']) == 8, f'{n_params} parameters = {n_params * 4 / 1024:.1f} KB as float32')
sys.exit(0 if ok else 1)
