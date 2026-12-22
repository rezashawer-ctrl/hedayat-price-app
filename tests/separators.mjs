// Independent tests for handwritten price separators and three-digit grouping.
// Builds small synthetic grayscale cells (no real photos, no external data) and checks:
//   - glued digits are split into digits, not a separator
//   - faint / thick / short-dash separators are detected, never sent to the digit model
//   - no separator (3 figures + 3 zeros, and a full 6-digit number) stores the plain integer
//   - an ambiguous mark between groups sends the price to human review
//   - price is stored as an integer without separators; formatting is display-only
// Run: node tests/separators.mjs
import { segmentCell, leadingImage } from '../js/cell-cut.js';
import { decideCellPrice } from '../js/price-sheet.js';
import { priceInteger, isThreeDigitGrouping, groupDigits, expectedFiguresFor, assemblePrice } from '../js/price-groups.js';
import { formatPrice } from '../js/digits.js';
import * as L from '../tools/label/label-logic.js';

let pass = 0, fail = 0;
const t = (name, cond, detail = '') => { if (cond) pass++; else fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };

const W = 160, H = 48, PAPER = 235, INK = 35;
const newCell = () => ({ width: W, height: H, data: new Uint8ClampedArray(W * H).fill(PAPER) });
function otsuOf(img) {
  const hist = new Uint32Array(256); for (const v of img.data) hist[v | 0]++;
  const total = img.data.length; let sum = 0; for (let v = 0; v < 256; v++) sum += v * hist[v];
  let wB = 0, sB = 0, best = -1, thr = 128;
  for (let v = 0; v < 256; v++) {
    wB += hist[v]; if (!wB) continue; const wF = total - wB; if (!wF) break;
    sB += v * hist[v]; const mB = sB / wB, mF = (sum - sB) / wF;
    const bt = wB * wF * (mB - mF) * (mB - mF); if (bt > best) { best = bt; thr = v; }
  }
  return thr;
}
function rect(img, x0, y0, x1, y1, v = INK) {
  for (let y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++)
    for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) img.data[y * W + x] = v;
}
// tall digit-like stroke: 10 px wide, 16 px tall, baseline y = 30
const digit = (img, x, v = INK) => rect(img, x, 14, x + 9, 29, v);
const dot = (img, x, v = INK) => rect(img, x, 20, x + 3, 23, v);        // mid-height zero dot
const comma = (img, x, v = INK, w = 4, h = 10) => rect(img, x, 29 - 2, x + w - 1, 29 - 2 + h, v); // hangs below baseline

function baseDigits(img, xs = [10, 26, 42]) { xs.forEach((x) => digit(img, x)); }
const tailDots = (img, xs) => xs.forEach((x) => dot(img, x));

// ---------------------------------------------------------------- 1) glued digits
{
  const img = newCell();
  digit(img, 10); digit(img, 20); digit(img, 38);     // first two touch (glued pair)
  comma(img, 56); tailDots(img, [72, 92, 112]);
  const seg = segmentCell(img);
  const st = seg.structure;
  const digits = seg.parts.filter((p) => p.kind === 'digit').length;
  t('glued digits: pair is split into 3 digits', digits === 3 && st.leading === 3, `digits=${digits} leading=${st.leading} flags=${seg.flags}`);
  t('glued digits: separator stays a separator', st.separator === 'confirmed' && seg.parts.filter((p) => p.kind === 'comma').length === 1);
  t('glued digits: grouping is three-digit, tail complete', st.grouping === 'three-digit' && st.tailZeros === 3 && !seg.needsReview, JSON.stringify(st));
}

// ---------------------------------------------------------------- 2) faint separator
{
  const img = newCell();
  baseDigits(img);
  tailDots(img, [74, 94, 114]);
  const mainThr = Math.min(200, Math.max(90, otsuOf(img) * 0.92));
  comma(img, 60, Math.min(230, Math.round(mainThr + 10)), 4, 10); // faint grey comma, below baseline

  const seg = segmentCell(img);
  const st = seg.structure;
  t('faint separator: detected as separator (not digit)', st.separator === 'confirmed' && st.leading === 3 && st.tailZeros === 3, JSON.stringify(st));
  t('faint separator: grouping is three-digit and clean', st.grouping === 'three-digit' && !seg.needsReview, JSON.stringify(seg.flags));
  const d = decideCellPrice({ empty: false, structure: st }, { text: '298', confidence: 90 });
  t('faint separator: integer price has no separator', d.price === '298000' && !/[,٬،.\-]/.test(d.price), d.price);
}

// ---------------------------------------------------------------- 3) thick separator
{
  const img = newCell();
  baseDigits(img);
  comma(img, 58, INK, 8, 12);                          // bold/thick comma
  tailDots(img, [76, 96, 116]);
  const seg = segmentCell(img);
  const st = seg.structure;
  t('thick separator: bold mark is separator, not a digit and not split', st.separator === 'confirmed' && st.leading === 3 && seg.parts.filter((p) => p.kind === 'comma').length === 1, JSON.stringify(st));
  t('thick separator: three digits + three tail zeros', seg.parts.filter((p) => p.kind === 'digit').length === 3 && st.tailZeros === 3 && st.grouping === 'three-digit', JSON.stringify(seg.parts.map((p) => p.kind)));
}

// ---------------------------------------------------------------- 3b) short dash separator
{
  const img = newCell();
  baseDigits(img);
  rect(img, 56, 26, 67, 28, INK);                      // short horizontal dash near baseline
  tailDots(img, [76, 96, 116]);
  const seg = segmentCell(img);
  const st = seg.structure;
  t('short dash separator: detected as separator, not digit', st.separator === 'confirmed' && st.leading === 3 && st.grouping === 'three-digit' && st.tailZeros === 3, JSON.stringify(st));
}

// ---------------------------------------------------------------- 4) no separator
{
  const img = newCell();
  baseDigits(img);
  tailDots(img, [60, 80, 100]);                        // 3 figures + 3 zeros, no separator mark
  const seg = segmentCell(img);
  const st = seg.structure;
  t('no separator (3 figures + zeros): no separator is invented', st.separator === 'absent' && st.separators === 0 && st.grouping === 'none', JSON.stringify(st));
  t('no separator (3 figures + zeros): tail zeros are still digits of the value', st.leading === 3 && st.tailZeros === 3 && st.tailComplete, JSON.stringify(st));
  const d = decideCellPrice({ empty: false, structure: st }, { text: '298', confidence: 90 });
  t('no separator (3 figures + zeros): integer price 298000', d.price === '298000' && /جداکننده/.test(d.note), `${d.price} | ${d.note}`);
}
{
  const img = newCell();
  [6, 20, 34, 48, 62, 76].forEach((x) => digit(img, x)); // full 6-digit number, no separator/tail dots
  const seg = segmentCell(img);
  const st = seg.structure;
  t('no separator (6 tall digits): all six digits are figures', st.separator === 'absent' && st.leading === 6 && st.tailZeros === 0, JSON.stringify(st));
  const d = decideCellPrice({ empty: false, structure: st }, { text: '298000', confidence: 90 });
  t('no separator (6 tall digits): integer price 298000', d.price === '298000' && /جداکننده/.test(d.note), `${d.price} | ${d.note}`);
}

// ---------------------------------------------------------------- 5) ambiguous mark between groups
{
  const img = newCell();
  digit(img, 10); digit(img, 26);
  rect(img, 42, 21, 52, 22, INK);                      // mid-height horizontal mark: not clear zero, not clear separator
  digit(img, 60);
  comma(img, 82); tailDots(img, [98, 118, 138]);
  const seg = segmentCell(img);
  const st = seg.structure;
  const amb = seg.parts.some((p) => p.kind === 'separator-ambiguous');
  t('ambiguous separator: mark is flagged, not treated as a digit', amb && st.separator === 'ambiguous' && seg.needsReview, JSON.stringify(st));
  t('ambiguous separator: grouping is ambiguous', st.grouping === 'ambiguous' && st.leading === 3, JSON.stringify(st));
  const d = decideCellPrice({ empty: false, structure: st }, { text: '298', confidence: 99 });
  t('ambiguous separator: price goes to human review (empty proposal)', d.price === '' && /تأیید انسانی/.test(d.note), d.note);
}

// ---------------------------------------------------------------- 6) separator is never model input
{
  const img = newCell();
  baseDigits(img);
  comma(img, 60); tailDots(img, [74, 94, 114]);
  const seg = segmentCell(img);
  const figs = seg.parts.filter((p) => p.kind === 'digit' || p.kind === 'zero');
  const lead = leadingImage(img, seg, 4);
  const minX = Math.min(...figs.map((p) => p.x0)), maxX = Math.max(...figs.map((p) => p.x1));
  t('separator/tail pieces are not in the digit-model input', lead.width === maxX - minX + 1 + 8, `lead.width=${lead.width} digits=${maxX - minX + 1}`);
  // dark pixels of the separator/tail must not appear in the cleaned leading image
  let darkOutside = 0;
  for (const p of seg.parts.filter((q) => q.kind === 'comma' || q.kind === 'tail-zero')) {
    for (let y = p.y0; y <= p.y1; y++) for (let x = p.x0; x <= p.x1; x++) {
      const ox = x - minX + 4, oy = y - Math.min(...figs.map((q) => q.y0)) + 4;
      if (ox >= 0 && ox < lead.width && oy >= 0 && oy < lead.height && lead.data[oy * lead.width + ox] < 160) darkOutside++;
    }
  }
  t('separator pixels are absent from the model image', darkOutside === 0, `dark=${darkOutside}`);
}

// ---------------------------------------------------------------- 7) integer storage + display-only formatting
{
  t('price stored as integer without separator', priceInteger('۲۹۸٬۰۰۰') === '298000' && priceInteger('298,000') === '298000' && priceInteger('298-000') === '298000');
  t('display formatting adds separator only in the UI helper', formatPrice('298000') === '۲۹۸.۰۰۰');
  t('three-digit grouping validator', isThreeDigitGrouping([3, 3]) && isThreeDigitGrouping([1, 3, 3]) && isThreeDigitGrouping([2, 3])
    && !isThreeDigitGrouping([3, 2]) && !isThreeDigitGrouping([4, 3]) && !isThreeDigitGrouping([0, 3]));
  t('groups are right aligned in threes', JSON.stringify(groupDigits('1298000')) === JSON.stringify(['1', '298', '000']));
  t('expected figures: tail stripped only with separator/tail evidence', expectedFiguresFor('298000', { hasSeparator: true }) === '298'
    && expectedFiguresFor('298000', { hasSeparator: false, hasTail: false }) === '298000'
    && expectedFiguresFor('1298000', { hasSeparator: true, hasTail: true }) === '1298');
  t('assembled price is plain integer', assemblePrice('298', 3) === '298000' && assemblePrice('298', 0) === '298');
  const parsed = L.parsePrices('۲۹۸٬۰۰۰ ' + Array(23).fill('-').join(' '));
  t('label tool stores typed price without separators', parsed.errors.length === 0 && parsed.prices[0] === '298000');
  // auto-label: no separator + 6 digits means 6 figures, not 3 + tail guess
  const seg6 = { empty: false, emptyReason: '', flags: [], parts: [0, 1, 2, 3, 4, 5].map((i) => ({ kind: 'digit', x0: i * 10, y0: 0, x1: i * 10 + 8, y1: 9, glued: false })) };
  const cell6 = L.autoLabelCell(L.cellFromSegmentation(0, seg6), '298000');
  t('auto-label: no separator + 6 digits labels all 6 digits', cell6.status === 'auto' && cell6.pieces.filter(L.isFigure).map((p) => p.label).join('') === '298000', cell6.status);
}

// ---------------------------------------------------------------- 8) decision rule for grouping errors
{
  const stInvalid = { leading: 3, separator: 'confirmed', grouping: 'invalid', tailZeros: 3, tailComplete: true };
  const d1 = decideCellPrice({ empty: false, structure: stInvalid }, { text: '298', confidence: 99 });
  t('invalid three-digit grouping -> human review', d1.price === '' && /تأیید انسانی/.test(d1.note), d1.note);
  const stShortTail = { leading: 3, separator: 'confirmed', grouping: 'three-digit', tailZeros: 2, tailComplete: false };
  const d2 = decideCellPrice({ empty: false, structure: stShortTail }, { text: '298', confidence: 99 });
  t('incomplete tail group -> human review (no guessed 000)', d2.price === '' && /تأیید انسانی/.test(d2.note), d2.note);
  const d3 = decideCellPrice({ empty: false, structure: { leading: 3, separator: 'confirmed', grouping: 'three-digit', tailZeros: 3, tailComplete: true } }, { text: '298', confidence: 90 });
  t('confirmed grouping + 3 tail zeros -> integer proposal', d3.price === '298000', d3.price);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
