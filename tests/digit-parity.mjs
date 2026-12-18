// Parity test: JavaScript inference (js/digit-model.js) must equal the Python network (tools/train/cnn.py).
// Run: node tests/digit-parity.mjs <model.npz> <model.json>     (python side is invoked to produce reference probabilities)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadDigitModel, classifyDigit, readCellFigures } from '../js/digit-model.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const npz = process.argv[2], json = process.argv[3];
if (!npz || !json) { console.log('usage: node tests/digit-parity.mjs <model.npz> <model.json>'); process.exit(2); }

let pass = 0, fail = 0;
const t = (name, ok, d = '') => { (ok ? pass++ : fail++); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${d ? ' — ' + d : ''}`); };

// deterministic pseudo-random 28x28 inputs
let s = 12345; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
const inputs = Array.from({ length: 24 }, () => Float32Array.from({ length: 784 }, () => (rnd() > 0.82 ? rnd() : 0)));
const tmpIn = path.join(process.env.TEMP || '.', 'hedayat-parity-in.json');
fs.writeFileSync(tmpIn, JSON.stringify(inputs.map((a) => Array.from(a))));
const py = `
import sys, json, numpy as np
sys.path.insert(0, r'${path.join(root, 'tools', 'train').replace(/\\/g, '\\\\')}')
import cnn
P = cnn.load_npz(r'${npz.replace(/\\/g, '\\\\')}')
x = np.array(json.load(open(r'${tmpIn.replace(/\\/g, '\\\\')}')), np.float32).reshape(-1, 1, 28, 28)
print(json.dumps(cnn.predict_proba(P, x).tolist()))
`;
const ref = JSON.parse(execFileSync('python', ['-c', py], { encoding: 'utf8', maxBuffer: 1 << 26 }));

const model = loadDigitModel(JSON.parse(fs.readFileSync(json, 'utf8')));
let worst = 0, same = 0;
inputs.forEach((x, i) => {
  const r = classifyDigit(model, x);
  for (let k = 0; k < 10; k++) worst = Math.max(worst, Math.abs(r.probs[k] - ref[i][k]));
  if (r.digit === ref[i].indexOf(Math.max(...ref[i]))) same++;
});
t('JS probabilities equal Python probabilities', worst < 1e-4, `max abs difference ${worst.toExponential(2)}`);
t('same predicted digit on all inputs', same === inputs.length, `${same}/${inputs.length}`);
t('probabilities sum to 1', Math.abs(classifyDigit(model, inputs[0]).probs.reduce((a, b) => a + b, 0) - 1) < 1e-5);

// readCellFigures: never proposes a price when a figure is untrusted or the count is wrong
const seg = (n, comma = true) => ({ parts: Array.from({ length: n }, () => ({ kind: 'digit', bin28: inputs[0] })).concat(comma ? [{ kind: 'comma', bin28: inputs[0] }] : []), structure: { comma, tailZeros: comma ? 3 : 0 } });
const strict = readCellFigures(model, seg(3), { threshold: 1.1 });
t('threshold above 1 => nothing trusted => no price proposed, guess still shown', strict.price === '' && strict.guess.length >= 3 && !strict.allTrusted);
const wrongCount = readCellFigures(model, seg(2), { threshold: 0 });
t('wrong figure count => no price proposed', wrongCount.price === '' && !wrongCount.countOk);
const loose = readCellFigures(model, seg(3), { threshold: 0 });
t('trusted + right count + ",000" tail => price proposed with tail', /^\d{3}000$/.test(loose.price), loose.price);
const t0 = performance.now(); for (let i = 0; i < 100; i++) classifyDigit(model, inputs[i % 24]); const ms = (performance.now() - t0) / 100;
t('speed (Node, informational)', true, `${ms.toFixed(2)} ms per digit; ~${(ms * 70).toFixed(0)} ms for 24 cells of ~3 digits`);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
