// Node test for table detection + 24-cell cutting on synthetic photos (tests/synthetic) and any real
// photos placed in samples/ (png/jpg need the optional `sharp`-free path: only .pgm is read here;
// real photos are converted by tools/to-pgm.py first, see below).
// Run: python tools/make-synthetic.py && node tests/cells.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rectifyTable, applyH } from '../js/table-detect.js';
import { cutCells, extractPriceCells } from '../js/cell-cut.js';
import { decideCellPrice } from '../js/price-sheet.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dirs = [path.join(root, 'tests', 'synthetic'), path.join(root, 'samples')];
const outDir = path.join(root, 'tests', 'cells-out');
fs.mkdirSync(outDir, { recursive: true });

function readPgm(file) {
  const b = fs.readFileSync(file);
  let p = 0; const tok = () => { while (b[p] <= 32) p++; let s = p; while (b[p] > 32) p++; return b.toString('latin1', s, p); };
  tok(); const w = +tok(), h = +tok(); tok(); p++;
  return { width: w, height: h, data: new Uint8ClampedArray(b.subarray(p, p + w * h)) };
}
function writePgm(file, img) {
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`P5\n${img.width} ${img.height}\n255\n`), Buffer.from(img.data)]));
}

// real photos: cells that are written as a dash (no price). Prices are all 3 figures + ,000.
const EXPECT_EMPTY = { real1: [24], real2: [23, 24] };
let total = 0, bad = 0;
const summary = [];
for (const dir of dirs) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.pgm')).sort()) {
    const name = f.replace('.pgm', '');
    const truthFile = path.join(dir, name + '.json');
    const truth = fs.existsSync(truthFile) ? JSON.parse(fs.readFileSync(truthFile, 'utf8')) : null;
    const gray = readPgm(path.join(dir, f));
    const t0 = Date.now();
    const rec = { name, ok: false, msg: '' };
    try {
      const R = rectifyTable(gray);
      const cut = cutCells(R.rectified);
      const full = extractPriceCells(R.rectified);
      rec.ms = Date.now() - t0;
      rec.rect = [R.rectified.width, R.rectified.height];
      rec.cells = cut.cells.length;
      rec.rules = [cut.rules.h.length - 1, cut.rules.v.length - 1];
      // ground truth check: centre of each price cell (photo coords) must lie inside its cut cell
      let hit = 0; const miss = [];
      if (truth) {
        // photo -> rectified: invert H via solving using work-space scale
        const Hinv = invert3(R.H);
        for (const c of cut.cells) {
          const [tx, ty] = truth.centres[String(c.index)];
          const p = applyH(Hinv, tx * R.scale, ty * R.scale);
          if (p.x > c.x0 && p.x < c.x1 && p.y > c.y0 && p.y < c.y1) hit++; else miss.push(c.index + 1);
        }
        rec.truthHit = `${hit}/24`; rec.miss = miss;
      }
      // segmentation structure: every price is 3 written figures (+ comma/zeros tail); empty cells = dash/blank
      const expectEmpty = truth ? [] : (EXPECT_EMPTY[name] || []);
      const badStruct = [];
      full.cells.forEach((c) => {
        const i = c.index;
        const shouldBeEmpty = truth ? false : expectEmpty.includes(i + 1);
        if (shouldBeEmpty) { if (!c.seg.empty) badStruct.push(`#${i + 1} not empty`); }
        else if (c.seg.empty || c.seg.structure.leading !== 3) badStruct.push(`#${i + 1} leading=${c.seg.structure.leading}${c.seg.empty ? ' empty:' + c.seg.emptyReason : ''}`);
      });
      // figure pieces must never overlap (a split digit must not leave a duplicate piece)
      full.cells.forEach((c) => {
        const figs = c.seg.parts.filter((p) => p.kind === 'digit' || p.kind === 'zero');
        for (let a = 0; a < figs.length; a++) for (let b = a + 1; b < figs.length; b++) {
          const A = figs[a], B = figs[b];
          const ow = Math.min(A.x1, B.x1) - Math.max(A.x0, B.x0) + 1, oh = Math.min(A.y1, B.y1) - Math.max(A.y0, B.y0) + 1;
          if (ow > 1 && oh > 1) badStruct.push(`#${c.index + 1} overlapping figures`);
        }
      });
      rec.structure = badStruct.length ? badStruct : 'all 24 ok';
      rec.digitsPerCell = full.cells.map((c) => c.seg.empty ? 0 : c.seg.structure.leading);
      rec.ok = cut.cells.length === 24 && (!truth || hit === 24) && !badStruct.length;
      // dump for the contact-sheet script
      writePgm(path.join(outDir, name + '.rect.pgm'), R.rectified);
      fs.writeFileSync(path.join(outDir, name + '.cells.json'), JSON.stringify({
        cells: cut.cells, rules: cut.rules, digits: full.cells.map((c) => c.seg.parts.map((p) => [p.x0, p.y0, p.x1, p.y1, p.kind])), empty: full.cells.map((c) => c.seg.empty ? c.seg.emptyReason : ''),
      }));
    } catch (e) { rec.msg = e.message; }
    total++; if (!rec.ok) bad++;
    summary.push(rec);
    console.log(rec.ok ? 'PASS' : 'FAIL', name, JSON.stringify({ ...rec, digitsPerCell: undefined }));
  }
}
fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 1));
// decision rule: never propose a price when the digit count or confidence is uncertain
const cell = (structure, empty = false) => ({ empty, emptyReason: empty ? 'dash' : '', structure });
const st3 = { leading: 3, comma: true, tailZeros: 3 };
const cases = [
  ['count mismatch -> no price', cell(st3), { text: '12', confidence: 90 }, '', /نمی‌خواند/],
  ['low confidence -> no price', cell(st3), { text: '702', confidence: 60 }, '', /اطمینان OCR کم/],
  ['no text -> no price', cell(st3), { text: '', confidence: 0 }, '', /خوانده نشد/],
  ['empty cell -> no price', cell(st3, true), { text: '702', confidence: 99 }, '', /خط تیره/],
  ['count ok + confident + tail -> price', cell(st3), { text: '702', confidence: 70 }, '702000', /پیشنهاد OCR/],
  ['count ok + confident, no tail -> raw price', cell({ leading: 3, comma: false, tailZeros: 0 }), { text: '702', confidence: 70 }, '702', /ساختار/],
];
let decBad = 0;
for (const [name, c, r, wantPrice, noteRe] of cases) {
  const d = decideCellPrice(c, r);
  if (d.price !== wantPrice || !noteRe.test(d.note)) { decBad++; console.log('FAIL decision:', name, JSON.stringify(d)); }
}
if (!decBad) console.log(`PASS price decision rule (${cases.length} cases)`);
console.log(`\n${total - bad}/${total} cases passed`);
process.exit(bad || decBad ? 1 : 0);

function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
}

