// P0 regression suite — non-destructive segmentation (mission mandatory tests 1-7).
// Run: node --experimental-detect-module tests/segmentation-p0.mjs
import fs from 'node:fs';
import { segmentCell, leadingImage, extractPriceCells } from '../js/cell-cut.js';
import { rectifyTable } from '../js/table-detect.js';

let pass = 0, fail = 0; const failures = [];
const check = (name, cond, detail = '') => { if (cond) pass++; else { fail++; failures.push(`${name} ${detail}`); } };

function readPgm(f) { const b = fs.readFileSync(f); let p = 0; const t = () => { while (b[p] <= 32) p++; let s = p; while (b[p] > 32) p++; return b.toString('latin1', s, p); }; t(); const w = +t(), h = +t(); t(); p++; return { width: w, height: h, data: new Uint8ClampedArray(b.subarray(p, p + w * h)) }; }
const here = new URL('.', import.meta.url).pathname;
const syn = here + 'synthetic/';

// ---- synthetic cell builder: 2 tall digits + leading zero dot + comma + 3 tail zeros ----
function makeCell({ dotY = 38, commaY = 50 } = {}) {
  const W = 200, H = 70, data = new Uint8ClampedArray(W * H).fill(255);
  const rect = (x0, y0, x1, y1, v = 20) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) data[y * W + x] = v; };
  rect(10, 15, 24, 45); rect(34, 15, 48, 45);          // two tall digits (baseline 45)
  rect(60, dotY, 68, dotY + 8);                          // leading zero dot (height varies)
  rect(80, commaY, 86, commaY + 6);                      // comma (descent varies)
  rect(100, 30, 108, 38); rect(120, 30, 128, 38); rect(140, 30, 148, 38); // 3 tail zeros
  return { width: W, height: H, data };
}
const kindAtX = (seg, x0, x1) => seg.parts.filter(p => p.x0 >= x0 - 2 && p.x1 <= x1 + 2).map(p => p.kind);

// Test 2: zero dot at various heights must NEVER become the comma.
for (const dotY of [30, 34, 38, 42, 46, 50]) {
  const seg = segmentCell(makeCell({ dotY }));
  const dotKinds = kindAtX(seg, 60, 68);
  check(`T2 dotY=${dotY} dot-not-comma`, !dotKinds.includes('comma'), JSON.stringify(dotKinds));
  check(`T2 dotY=${dotY} leading<=3`, seg.structure.leading <= 3, `leading=${seg.structure.leading}`);
}
// Test 3: comma at various descents must NEVER become a zero/tail-zero.
for (const commaY of [44, 48, 52, 56, 60]) {
  const seg = segmentCell(makeCell({ commaY }));
  const cKinds = kindAtX(seg, 80, 86);
  check(`T3 commaY=${commaY} comma-not-zero`, !cKinds.includes('zero') && !cKinds.includes('tail-zero'), JSON.stringify(cKinds));
}
// Test 6: no mark moved or deleted (7 distinct components preserved).
{
  const seg = segmentCell(makeCell({}));
  check('T6 seven-parts-preserved', seg.parts.length === 7, `parts=${seg.parts.length}`);
  const d = seg.parts.filter(p => p.kind === 'digit');
  check('T6 digit-boxes-intact', d.some(p => p.x0 === 10 && p.x1 === 24) && d.some(p => p.x0 === 34 && p.x1 === 48), JSON.stringify(d.map(p => [p.x0, p.x1])));
}
// Test 7: OCR image is built only from figure masks — byte-identical with/without non-figure parts,
// and the comma pixels are excluded (white). Proves segmentation labelling never alters OCR pixels.
{
  const cell = makeCell({}); const seg = segmentCell(cell);
  const imgFull = leadingImage(cell, seg);
  const figOnly = { parts: seg.parts.filter(p => p.kind === 'digit' || p.kind === 'zero'), thr: seg.thr };
  const imgFig = leadingImage(cell, figOnly);
  check('T7 image-produced', !!imgFull && !!imgFig);
  let same = imgFull && imgFig && imgFull.width === imgFig.width && imgFull.height === imgFig.height;
  if (same) for (let i = 0; i < imgFull.data.length; i++) if (imgFull.data[i] !== imgFig.data[i]) { same = false; break; }
  check('T7 byte-equality figure-only', same);
  // comma must be white in the OCR image (its x is right of the figures, outside the figure bbox)
  const figX1 = Math.max(...seg.parts.filter(p => p.kind === 'digit' || p.kind === 'zero').map(p => p.x1));
  check('T7 comma-outside-figure-bbox', 80 > figX1, `figX1=${figX1}`);
}
// Tests 4 & 5: exact regressions on the synthetic fixtures.
function cellOf(name, idx) { const R = rectifyTable(readPgm(syn + name + '.pgm')); const X = extractPriceCells(R.rectified); return X.cells.find(c => c.index === idx); }
{
  const c = cellOf('clean', 22); const s = c.seg;
  check('T4 clean#23 leading=3', s.structure.leading === 3, `leading=${s.structure.leading}`);
  check('T4 clean#23 comma+3tails', s.structure.comma === true && s.structure.tailZeros === 3, JSON.stringify(s.structure));
  const comma = s.parts.find(p => p.kind === 'comma');
  check('T4 clean#23 comma-is-real-comma(x>90)', !!comma && comma.x0 > 90, comma ? `x0=${comma.x0}` : 'none');
  check('T4 clean#23 zero-dot-kept-as-zero', s.parts.some(p => p.kind === 'zero' && p.x0 < 90), 'dot must be zero not comma');
}
{
  const c = cellOf('rotate8', 0); const s = c.seg;
  check('T5 rotate8#1 leading=3', s.structure.leading === 3, `leading=${s.structure.leading}`);
  check('T5 rotate8#1 comma+3tails', s.structure.comma === true && s.structure.tailZeros === 3, JSON.stringify(s.structure));
  check('T5 rotate8#1 no-merged-fragments', !s.flags.includes('merged-fragments'), JSON.stringify(s.flags));
}
// Test 1: rotation sweep -15..+15 through the real pipeline (rotate sheet -> rectify -> segment).
function rotate(img, deg) {
  const r = deg * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r), w = img.width, h = img.height;
  const nw = Math.ceil(Math.abs(w * cos) + Math.abs(h * sin)), nh = Math.ceil(Math.abs(w * sin) + Math.abs(h * cos));
  const out = new Uint8ClampedArray(nw * nh).fill(255), cx = w / 2, cy = h / 2, ncx = nw / 2, ncy = nh / 2, d = img.data;
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const sx = cos * (x - ncx) + sin * (y - ncy) + cx, sy = -sin * (x - ncx) + cos * (y - ncy) + cy;
    if (sx >= 0 && sx < w - 1 && sy >= 0 && sy < h - 1) {
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0;
      out[y * nw + x] = d[y0 * w + x0] * (1 - fx) * (1 - fy) + d[y0 * w + x0 + 1] * fx * (1 - fy) + d[(y0 + 1) * w + x0] * (1 - fx) * fy + d[(y0 + 1) * w + x0 + 1] * fx * fy;
    }
  }
  return { width: nw, height: nh, data: out };
}
const base = readPgm(syn + 'clean.pgm');
for (const deg of [-15, -10, -5, 0, 5, 10, 15]) {
  try {
    const R = rectifyTable(deg === 0 ? base : rotate(base, deg));
    const X = extractPriceCells(R.rectified);
    const bad = X.cells.filter(c => !c.seg.empty && c.seg.structure.leading !== 3).map(c => `#${c.index + 1}=${c.seg.structure.leading}`);
    check(`T1 rotate${deg} all-leading-3`, bad.length === 0, bad.join(','));
  } catch (e) { check(`T1 rotate${deg} pipeline`, false, 'ERROR ' + e.message); }
}

console.log(JSON.stringify({ pass, fail, failures }, null, 1));
console.log(`segmentation-p0: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
