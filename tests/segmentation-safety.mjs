import assert from 'node:assert/strict';
import { segmentCell, leadingImage } from '../js/cell-cut.js';
import { labelComponents } from '../js/table-detect.js';
import { decideCellPrice } from '../js/price-sheet.js';

let assertions = 0;
const equal = (actual, expected, message) => { assertions++; assert.equal(actual, expected, message); };
const ok = (value, message) => { assertions++; assert.ok(value, message); };
const W = 180, H = 60;
const image = (background = 255) => ({ width: W, height: H, data: new Uint8ClampedArray(W * H).fill(background) });
function rect(im, x0, y0, x1, y1, value = 20) {
  for (let y = Math.max(0, y0); y <= Math.min(im.height - 1, y1); y++) {
    for (let x = Math.max(0, x0); x <= Math.min(im.width - 1, x1); x++) im.data[y * im.width + x] = value;
  }
}
function baseCell({ separator = 'dot', tails = 3, background = 255, speck = false, rule = false, connected = false, broken = false, close = false } = {}) {
  const im = image(background);
  // Three tall leading figures; their shape is deliberately simple so this
  // test exercises segmentation policy rather than a font/OCR accuracy claim.
  for (const x of [12, 38, 64]) rect(im, x, 10, x + 12, 40, 25);
  if (rule) { rect(im, 0, 0, W - 1, 2, 30); rect(im, 0, H - 3, W - 1, H - 1, 30); }
  if (speck) rect(im, 90, 15, 92, 17, 20); // separator-like speck, not a confirmed separator
  const tailX = close ? [104, 109, 114, 119] : [104, 126, 148, 170];
  if (separator !== 'missing') {
    if (separator === 'dot') rect(im, 86, 44, 90, 48, 20);
    else if (separator === 'line') rect(im, 82, 45, 96, 47, 20);
    else if (separator === 'thick') rect(im, 82, 40, 96, 50, 20);
    else if (separator === 'speck') rect(im, 86, 44, 88, 46, 20);
  }
  for (let i = 0; i < tails; i++) {
    const x = tailX[i] ?? 170;
    if (broken) { rect(im, x, 25, x + 2, 29, 20); rect(im, x + 5, 25, x + 7, 29, 20); }
    else rect(im, x, 25, x + (close ? 5 : 7), 30, 20);
  }
  if (connected && tails > 0) rect(im, 90, 27, tailX[0] + 7, 29, 20);
  // Light/shadow variation is still just pixels; no status may be promoted.
  if (background < 255) for (let i = 0; i < im.data.length; i++) im.data[i] = Math.max(0, im.data[i] - (i % W) * 0.25);
  return im;
}

const scenarios = [
  ['dot-separator-complete', {}],
  ['line-separator', { separator: 'line' }],
  ['thick-separator', { separator: 'thick' }],
  ['separator-like-speck', { separator: 'speck', speck: true }],
  ['table-rules', { rule: true }],
  ['connected-zeros', { connected: true }],
  ['broken-zeros', { broken: true }],
  ['close-zeros', { close: true, tails: 4 }],
  ['light-shadow', { background: 190 }],
  ['missing-separator', { separator: 'missing' }],
  ['zero-tail-zeros', { tails: 0 }],
  ['one-tail-zero', { tails: 1 }],
  ['two-tail-zeros', { tails: 2 }],
  ['four-tail-zeros', { tails: 4 }],
];
const results = [];
for (const [name, options] of scenarios) {
  const cell = baseCell(options);
  const seg = segmentCell(cell);
  const decision = decideCellPrice({ text: '702', confidence: 90, structure: seg.structure, segmentation: seg });
  const reviewedDecision = decideCellPrice({
    text: '702', confidence: 90, structure: seg.structure, segmentation: seg,
    confirmation: { reviewResolved: true, evidence: { imageReviewed: true, separator: 'confirmed', tailZeros: 'confirmed' } },
  });
  const record = {
    name,
    empty: seg.empty,
    leading: seg.structure.leading,
    comma: seg.structure.comma,
    tailZeros: seg.structure.tailZeros,
    separatorStatus: seg.structure.separatorStatus,
    tailZerosStatus: seg.structure.tailZerosStatus,
    flags: seg.flags,
    needsReview: seg.needsReview,
    automaticPriceWithoutHuman: decision.price,
    automaticPriceWithHuman: reviewedDecision.price,
  };
  results.push(record);
  console.log(JSON.stringify(record));
  ok(seg.structure.separatorStatus !== 'confirmed', `${name}: geometry cannot confirm separator`);
  ok(seg.structure.tailZerosStatus !== 'confirmed', `${name}: geometry cannot confirm tail zeros`);
  equal(decision.price, '', `${name}: no automatic price without human evidence`);
  if (seg.flags.length > 0 || !seg.structure.comma || seg.structure.tailZeros !== 3 || seg.structure.leading !== 3) {
    equal(reviewedDecision.price, '', `${name}: suspicious/incomplete structure stays blocked even with a checkbox`);
  }
}
// The clean synthetic control is allowed only after the explicit human evidence.
const cleanSeg = segmentCell(baseCell());
equal(decideCellPrice({
  text: '702', confidence: 90, structure: cleanSeg.structure, segmentation: cleanSeg,
  confirmation: { reviewResolved: true, evidence: { imageReviewed: true, separator: 'confirmed', tailZeros: 'confirmed' } },
}).price, '702000', 'clean control requires and accepts explicit human evidence');

// Direct mask test: an unselected separator inside the selected digit's bbox
// must remain white in leadingImage, rather than leaking into OCR pixels.
const maskCell = { width: 30, height: 30, data: new Uint8ClampedArray(30 * 30).fill(255) };
for (let x = 2; x <= 20; x++) { maskCell.data[2 * 30 + x] = 0; maskCell.data[20 * 30 + x] = 0; }
for (let y = 2; y <= 20; y++) { maskCell.data[y * 30 + 2] = 0; maskCell.data[y * 30 + 20] = 0; }
for (let y = 10; y <= 12; y++) for (let x = 10; x <= 12; x++) maskCell.data[y * 30 + x] = 0;
const bin = new Uint8Array(30 * 30);
for (let i = 0; i < bin.length; i++) bin[i] = maskCell.data[i] < 128 ? 1 : 0;
const { labels, comps } = labelComponents(bin, 30, 30);
const outer = comps.find((c) => c.x0 === 2 && c.y0 === 2);
const inner = comps.find((c) => c.x0 === 10 && c.y0 === 10);
ok(outer && inner, 'mask fixture has distinct outer and inner components');
const part = (c, kind) => ({
  x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, kind,
  _part: { ...c, cx0: 0, cx1: 30, ids: new Set([c.id]) }, _labels: labels,
});
const masked = leadingImage(maskCell, { parts: [part(outer, 'digit'), part(inner, 'comma')], thr: 128 }, 0);
ok(masked, 'masked leading image produced');
equal(masked.data[(10 - outer.y0) * masked.width + (10 - outer.x0)], 255, 'inner separator pixel is excluded');
ok(masked.data[(2 - outer.y0) * masked.width + (2 - outer.x0)] < 255, 'selected digit pixel is retained');
equal(leadingImage(maskCell, { parts: [{ kind: 'digit' }], thr: 128 }), null, 'missing mask provenance fails closed');

console.log(`segmentation-safety: ${assertions} assertions passed across ${results.length} pixel scenarios`);
