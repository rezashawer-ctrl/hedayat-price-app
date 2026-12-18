"""Small CNN for Persian digits 0-9, pure numpy (CPU, no downloads, no framework).

Architecture (kept tiny so it runs in plain JavaScript on phones, ~15k parameters, ~60 KB):
  input  1x28x28  (ink = 1, background = 0, digit fitted in 20x20 and centred, see data.py)
  conv3x3(1->8)  + ReLU + maxpool2   -> 8x13x13
  conv3x3(8->16) + ReLU + maxpool2   -> 16x5x5   (11 -> floor(11/2) = 5, last row/col dropped)
  flatten (C,H,W order) -> dense(400->32) + ReLU -> dense(32->10) -> softmax
There is NO reject class: unreadable / struck-out samples are handled by a confidence threshold at
inference time (see report.json "reject" table), never by inventing labelled "reject" data.
The exact same forward pass is implemented in js/digit-model.js (parity-tested).
"""
import base64, json
import numpy as np

ARCH = dict(conv1=(8, 1, 3), conv2=(16, 8, 3), hidden=32, classes=10, input=28)


def init_params(rng, arch=ARCH):
    f1, c1, k1 = arch['conv1']; f2, c2, k2 = arch['conv2']
    flat = f2 * 5 * 5
    he = lambda fan_in, shape: (rng.standard_normal(shape) * np.sqrt(2.0 / fan_in)).astype(np.float32)
    return {
        'conv1.w': he(c1 * k1 * k1, (f1, c1, k1, k1)), 'conv1.b': np.zeros(f1, np.float32),
        'conv2.w': he(c2 * k2 * k2, (f2, c2, k2, k2)), 'conv2.b': np.zeros(f2, np.float32),
        'fc1.w': he(flat, (arch['hidden'], flat)), 'fc1.b': np.zeros(arch['hidden'], np.float32),
        'fc2.w': he(arch['hidden'], (arch['classes'], arch['hidden'])), 'fc2.b': np.zeros(arch['classes'], np.float32),
    }


def _im2col(x, k):
    N, C, H, W = x.shape; oh, ow = H - k + 1, W - k + 1
    cols = np.empty((N, C, k, k, oh, ow), x.dtype)
    for i in range(k):
        for j in range(k):
            cols[:, :, i, j] = x[:, :, i:i + oh, j:j + ow]
    return cols.transpose(0, 4, 5, 1, 2, 3).reshape(N * oh * ow, C * k * k), (N, oh, ow)


def _col2im(dcols, xshape, k):
    N, C, H, W = xshape; oh, ow = H - k + 1, W - k + 1
    d = dcols.reshape(N, oh, ow, C, k, k).transpose(0, 3, 4, 5, 1, 2)
    dx = np.zeros(xshape, dcols.dtype)
    for i in range(k):
        for j in range(k):
            dx[:, :, i:i + oh, j:j + ow] += d[:, :, i, j]
    return dx


def _conv_fwd(x, w, b):
    F, C, k, _ = w.shape
    cols, (N, oh, ow) = _im2col(x, k)
    out = cols @ w.reshape(F, -1).T + b
    return out.reshape(N, oh, ow, F).transpose(0, 3, 1, 2), (cols, x.shape)


def _conv_bwd(dout, w, cache):
    cols, xshape = cache; F, C, k, _ = w.shape
    dm = dout.transpose(0, 2, 3, 1).reshape(-1, F)
    dw = (dm.T @ cols).reshape(w.shape); db = dm.sum(0)
    return _col2im(dm @ w.reshape(F, -1), xshape, k), dw, db


def _pool_fwd(x):
    N, C, H, W = x.shape; h2, w2 = H // 2, W // 2
    v = x[:, :, :h2 * 2, :w2 * 2].reshape(N, C, h2, 2, w2, 2)
    out = v.max(axis=(3, 5))
    mask = (v == out[:, :, :, None, :, None]); mask = mask / mask.sum(axis=(3, 5), keepdims=True)
    return out, (mask, x.shape)


def _pool_bwd(dout, cache):
    mask, xshape = cache; N, C, H, W = xshape; h2, w2 = H // 2, W // 2
    dv = mask * dout[:, :, :, None, :, None]
    dx = np.zeros(xshape, dout.dtype); dx[:, :, :h2 * 2, :w2 * 2] = dv.reshape(N, C, h2 * 2, w2 * 2)
    return dx


def forward(P, x, train=False):
    """x: (N,1,28,28) float32. Returns logits (N,10) and a cache for backward."""
    c = {}
    a1, c['c1'] = _conv_fwd(x, P['conv1.w'], P['conv1.b']); r1 = np.maximum(a1, 0); c['a1'] = a1
    p1, c['p1'] = _pool_fwd(r1)
    a2, c['c2'] = _conv_fwd(p1, P['conv2.w'], P['conv2.b']); r2 = np.maximum(a2, 0); c['a2'] = a2
    p2, c['p2'] = _pool_fwd(r2)
    flat = p2.reshape(p2.shape[0], -1); c['flat'] = flat; c['p2shape'] = p2.shape
    h = flat @ P['fc1.w'].T + P['fc1.b']; c['h'] = h; hr = np.maximum(h, 0); c['hr'] = hr
    return hr @ P['fc2.w'].T + P['fc2.b'], c


def softmax(z):
    z = z - z.max(axis=1, keepdims=True); e = np.exp(z); return e / e.sum(axis=1, keepdims=True)


def loss_and_grads(P, x, y, sample_w=None, l2=1e-4):
    """Weighted cross-entropy. Returns loss, grads."""
    N = len(y); sw = np.ones(N, np.float32) if sample_w is None else sample_w.astype(np.float32)
    z, c = forward(P, x, True); p = softmax(z)
    nll = -np.log(np.clip(p[np.arange(N), y], 1e-12, None))
    denom = sw.sum()
    loss = float((nll * sw).sum() / denom) + 0.5 * l2 * sum(float((v ** 2).sum()) for k, v in P.items() if k.endswith('.w'))
    dz = p.copy(); dz[np.arange(N), y] -= 1; dz *= (sw / denom)[:, None]
    G = {}
    G['fc2.w'] = dz.T @ c['hr']; G['fc2.b'] = dz.sum(0)
    dh = (dz @ P['fc2.w']) * (c['h'] > 0)
    G['fc1.w'] = dh.T @ c['flat']; G['fc1.b'] = dh.sum(0)
    dp2 = (dh @ P['fc1.w']).reshape(c['p2shape'])
    dr2 = _pool_bwd(dp2, c['p2']) * (c['a2'] > 0)
    dp1, G['conv2.w'], G['conv2.b'] = _conv_bwd(dr2, P['conv2.w'], c['c2'])
    dr1 = _pool_bwd(dp1, c['p1']) * (c['a1'] > 0)
    _, G['conv1.w'], G['conv1.b'] = _conv_bwd(dr1, P['conv1.w'], c['c1'])
    for k in G:
        if k.endswith('.w'): G[k] = G[k] + l2 * P[k]
    return loss, G


class Adam:
    def __init__(self, P, lr=2e-3, b1=0.9, b2=0.999, eps=1e-8):
        self.lr, self.b1, self.b2, self.eps, self.t = lr, b1, b2, eps, 0
        self.m = {k: np.zeros_like(v) for k, v in P.items()}; self.v = {k: np.zeros_like(v) for k, v in P.items()}

    def step(self, P, G, lr=None):
        self.t += 1; lr = lr or self.lr
        for k in P:
            self.m[k] = self.b1 * self.m[k] + (1 - self.b1) * G[k]; self.v[k] = self.b2 * self.v[k] + (1 - self.b2) * G[k] ** 2
            mh = self.m[k] / (1 - self.b1 ** self.t); vh = self.v[k] / (1 - self.b2 ** self.t)
            P[k] -= (lr * mh / (np.sqrt(vh) + self.eps)).astype(np.float32)


def predict_proba(P, x, bs=512):
    out = []
    for i in range(0, len(x), bs): out.append(softmax(forward(P, x[i:i + bs])[0]))
    return np.concatenate(out) if out else np.zeros((0, 10), np.float32)


# ---------------------------------------------------------------- save / load
def save_npz(path, P): np.savez(path, **P)
def load_npz(path):
    z = np.load(path); return {k: z[k].astype(np.float32) for k in z.files}


def export_json(path, P, meta):
    """Single self-contained JSON (weights as base64 float32, little endian) read by js/digit-model.js."""
    doc = dict(format='hedayat-digit-cnn', formatVersion=1, arch=ARCH, input=dict(shape=[1, 28, 28], ink=1, background=0, fit=20),
               classes=list('0123456789'), meta=meta, weights={})
    for k, v in P.items():
        a = np.ascontiguousarray(v, dtype='<f4')
        doc['weights'][k] = dict(shape=list(a.shape), b64=base64.b64encode(a.tobytes()).decode('ascii'))
    with open(path, 'w', encoding='utf-8') as f: json.dump(doc, f, ensure_ascii=False)
    return doc
