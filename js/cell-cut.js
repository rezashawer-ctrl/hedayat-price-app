// Cuts the 24 price cells out of a rectified (perspective-corrected, illumination-normalised) table
// and splits every cell into digit candidates. Pure functions on {width,height,data} grayscale images.
//
// Layout (per the user's sample): 3 vertical sections side by side, 8 rows each, 24 products:
//   rightmost section = rows 1-8, middle = rows 9-16, leftmost = rows 17-24  (RTL reading order).
import { inkMap, labelComponents } from './table-detect.js';

export const GRID = {
  sections: 3,
  rows: 8,
  // Where is the price column inside one section, counted from the LEFT edge of that section?
  // Persian sheets are RTL (name on the right, price on its left) -> price is the left column of a pair.
  // Used only when a section has more than one column. Overridable per call.
  priceColumnFromLeft: 0,
};

/** Product index (0..23) of cell (section s counted from the RIGHT, row r from the top). */
export const productIndex = (sectionFromRight, row, rows = GRID.rows) => sectionFromRight * rows + row;

// ---------------------------------------------------------------- line detection
function groupRuns(flags, minGap = 2) {
  const runs = [];
  let s = -1, last = -10;
  for (let i = 0; i < flags.length; i++) {
    if (!flags[i]) continue;
    if (s < 0) s = i; else if (i - last > minGap) { runs.push([s, last]); s = i; }
    last = i;
  }
  if (s >= 0) runs.push([s, last]);
  return runs.map(([a, b]) => ({ a, b, c: (a + b) / 2 }));
}

/**
 * Finds table rules. A rule is a row/column where a large fraction of the table's span is ink
 * (rules are the only long straight dark things). Returns {h:[centres], v:[centres]}.
 */
export function findRules(rect, k = 9, minFrac = 0.45) {
  const { width: w, height: h } = rect;
  const { ink } = inkMap(rect, k);
  const rowSum = new Float32Array(h), colSum = new Float32Array(w);
  // longest-run based, so that text lines (many short runs) don't look like rules
  for (let y = 0; y < h; y++) { let run = 0, best = 0; for (let x = 0; x < w; x++) { if (ink[y * w + x]) { run++; if (run > best) best = run; } else run = 0; } rowSum[y] = best / w; }
  for (let x = 0; x < w; x++) { let run = 0, best = 0; for (let y = 0; y < h; y++) { if (ink[y * w + x]) { run++; if (run > best) best = run; } else run = 0; } colSum[x] = best / h; }
  // tolerate slightly broken / hand-drawn rules: use a looser per-line criterion with gap bridging
  const hs = new Uint8Array(h), vs = new Uint8Array(w);
  for (let y = 0; y < h; y++) hs[y] = bridgedCover(ink, w, y * w, 1, w) >= minFrac ? 1 : 0;
  for (let x = 0; x < w; x++) vs[x] = bridgedCover(ink, h, x, w, h) >= minFrac ? 1 : 0;
  return { h: groupRuns(hs).map((r) => r.c), v: groupRuns(vs).map((r) => r.c), rowSum, colSum };
}

// fraction of a line covered by ink when gaps <= 6px are bridged
function bridgedCover(ink, len, base, stride, total) {
  let cov = 0, gap = 0, started = false, pend = 0;
  for (let i = 0; i < len; i++) {
    if (ink[base + i * stride]) { if (started) cov += pend; cov++; pend = 0; gap = 0; started = true; }
    else if (started) { gap++; if (gap <= 6) pend++; else pend = 0; }
  }
  return cov / total;
}

// ---------------------------------------------------------------- cell cutting
/**
 * Returns {cells:[{index,row,section,x0,y0,x1,y1}] (24, product order), rules, info}.
 * Throws an Error (Persian message) if the grid is not 3 sections x 8 rows.
 */
export function cutCells(rect, opts = {}) {
  const sections = opts.sections ?? GRID.sections, rows = opts.rows ?? GRID.rows;
  const rules = findRules(rect, opts.k ?? 9, opts.minFrac ?? 0.45);
  let H = rules.h.slice(), V = rules.v.slice();

  // One missing OUTER horizontal rule (text touching it, or cut off by the photo frame): the image border
  // stands in for it, but ONLY when the resulting row has the same height as the others (+-30%), so a
  // missing rule in the middle of the table is never papered over.
  let hEdgeAdded = null;
  if (!opts.noEdgeFallback && H.length - 1 === rows - 1) {
    const gaps = H.slice(1).map((v, i) => v - H[i]).sort((a, b) => a - b), med = gaps[gaps.length >> 1];
    const top = H[0], bottom = rect.height - 1 - H[H.length - 1];
    const ok = (g) => g >= med * 0.7 && g <= med * 1.3;
    if (bottom >= top && ok(bottom)) { H.push(rect.height - 1); hEdgeAdded = 'bottom'; }
    else if (ok(top)) { H.unshift(0); hEdgeAdded = 'top'; }
  }
  // keep only 8 rows: if a header row exists the extra interval is the top one(s)
  if (H.length - 1 < rows) throw new Error(`فقط ${H.length - 1} ردیف در جدول تشخیص داده شد (انتظار ${rows}).`);
  if (H.length - 1 > rows) H = H.slice(H.length - 1 - rows);
  if (V.length - 1 < sections) throw new Error(`فقط ${V.length - 1} ستون در جدول تشخیص داده شد.`);

  // A table edge cut off by the photo frame loses its outer rule. If exactly one column is
  // missing (count % sections === sections-1), the image border stands in for it, on the side
  // that is farther from the first/last detected rule.
  let edgeAdded = null;
  if (!opts.noEdgeFallback && (V.length - 1) % sections === sections - 1) {
    const gapL = V[0], gapR = rect.width - 1 - V[V.length - 1];
    if (gapR >= gapL) { V.push(rect.width - 1); edgeAdded = 'right'; } else { V.unshift(0); edgeAdded = 'left'; }
  }

  const colsTotal = V.length - 1;
  if (colsTotal % sections) throw new Error(`تعداد ستون‌های جدول (${colsTotal}) بر ${sections} بخش بخش‌پذیر نیست.`);
  const per = colsTotal / sections;
  const priceCol = opts.priceColumnFromLeft ?? (per > 1 ? GRID.priceColumnFromLeft : 0);
  const inset = opts.inset ?? 3;

  const cells = [];
  // sectionsLTR[0] is the LEFTMOST section = rows 17-24 = sectionFromRight 2
  for (let sl = 0; sl < sections; sl++) {
    const col = sl * per + priceCol;
    const x0 = V[col] + inset, x1 = V[col + 1] - inset;
    const sectionFromRight = sections - 1 - sl;
    for (let r = 0; r < rows; r++) {
      const y0 = H[r] + inset, y1 = H[r + 1] - inset;
      cells.push({ index: productIndex(sectionFromRight, r, rows), row: r, section: sectionFromRight,
        x0: Math.round(x0), y0: Math.round(y0), x1: Math.round(x1), y1: Math.round(y1) });
    }
  }
  cells.sort((a, b) => a.index - b.index);
  return { cells, rules: { h: H, v: V }, info: { columnsPerSection: per, priceColumnFromLeft: priceCol, edgeAdded, hEdgeAdded } };
}

export function cropGray(img, c) {
  const w = c.x1 - c.x0, h = c.y1 - c.y0;
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = img.data[(c.y0 + y) * img.width + c.x0 + x];
  return { width: w, height: h, data: out };
}

// ---------------------------------------------------------------- digit segmentation
function otsu(data) {
  const hist = new Uint32Array(256); for (const v of data) hist[v | 0]++;
  const total = data.length; let sum = 0; for (let v = 0; v < 256; v++) sum += v * hist[v];
  let wB = 0, sB = 0, best = -1, thr = 128;
  for (let v = 0; v < 256; v++) {
    wB += hist[v]; if (!wB) continue; const wF = total - wB; if (!wF) break;
    sB += v * hist[v]; const mB = sB / wB, mF = (sum - sB) / wF;
    const bt = wB * wF * (mB - mF) * (mB - mF); if (bt > best) { best = bt; thr = v; }
  }
  return thr;
}
const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

// A "part" = a set of connected-component ids, optionally clipped to a column range [cx0, cx1].
function mkPart(labels, w, ids, box, cx0, cx1) {
  let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, count = 0;
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = Math.max(box.x0, cx0); x <= Math.min(box.x1, cx1); x++) {
      if (!ids.has(labels[y * w + x])) continue;
      count++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  return count ? { ids, box, cx0, cx1, x0, y0, x1, y1, count } : null;
}
const pw = (p) => p.x1 - p.x0 + 1, ph = (p) => p.y1 - p.y0 + 1;

/**
 * Splits one price cell into ordered pieces (left -> right, the reading order of Persian digits).
 * Piece kinds:
 *   'digit'      a digit-sized stroke group (may be a glued pair that was split)
 *   'zero'       a small dot BETWEEN digits  = Persian zero (۰), e.g. the middle of ۷۰۲
 *   'comma'      first mark after the last digit (thousands separator)
 *   'tail-zero'  the marks after the comma (the "۰۰۰" of "۷۰۲,۰۰۰")
 *   'tail-mark'  a lone mark after the last digit (comma or zeros; ambiguous)
 *   'noise'      stray mark before the first digit (ignored)
 * Returns {parts, empty, emptyReason, structure:{digits, zeros, comma, tailZeros, leading}, refH, thr}.
 * `leading` = number of digit+zero pieces before the comma, i.e. the number of figures written.
 */
export function segmentCell(cell, opts = {}) {
  const { width: w, height: h, data } = cell;
  const thr = Math.min(200, Math.max(90, otsu(data) * 0.92));
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < bin.length; i++) bin[i] = data[i] < thr ? 1 : 0;
  const { labels, comps } = labelComponents(bin, w, h);
  const flags = new Set();
  const out = (extra) => ({ flags: [...flags], needsReview: false, expectedFigures: null, figuresOk: true, parts: [], empty: true, emptyReason: '', structure: { digits: 0, zeros: 0, comma: false, tailZeros: 0, leading: 0, separatorStatus: 'missing', tailZerosStatus: 'missing' }, refH: 0, thr, ...extra });

  // 1) drop specks and leftovers of the table rules
  const minCount = Math.max(5, w * h * 0.0005);
  const byId = new Map(comps.map((c) => [c.id, c]));
  let parts = [];
  for (const c of comps) {
    const cw = c.x1 - c.x0 + 1, ch = c.y1 - c.y0 + 1;
    const touches = c.x0 <= 0 || c.y0 <= 0 || c.x1 >= w - 1 || c.y1 >= h - 1;
    if (c.count < minCount) continue;
    if (touches && ((cw >= w * 0.7 && ch <= 8) || (ch >= h * 0.7 && cw <= 8) || cw <= 3 || ch <= 3)) continue;
    parts.push(mkPart(labels, w, new Set([c.id]), c, 0, w));
  }
  parts = parts.filter(Boolean);

  // 2) is there a number at all?  (a dash "—" or a blank cell has nothing digit-tall)
  const flat = (p) => pw(p) > 2.2 * ph(p);                    // dash-like: much wider than tall
  const tall = parts.filter((p) => ph(p) >= h * 0.2 && !flat(p));
  if (!parts.length) return out({ emptyReason: 'blank' });
  if (!tall.length) return out({ emptyReason: parts.some(flat) ? 'dash' : 'no-digits', parts: finish(parts, labels, w, 'noise') });
  const hs = tall.map(ph).sort((a, b) => b - a);
  const refH = hs[Math.floor(hs.length * 0.25)];            // upper quartile: ignores broken-off fragments

  // 3) merge stroke fragments that sit above/below a digit (same x range)
  const isDigitLike = (p) => ph(p) >= refH * 0.6;
  let merged = true;
  while (merged) {
    merged = false;
    for (const m of parts.filter((p) => !isDigitLike(p))) {
      const host = parts.find((d) => d !== m && isDigitLike(d)
        && Math.min(m.x1, d.x1) - Math.max(m.x0, d.x0) >= 0.6 * pw(m)
        && Math.max(m.y0, d.y0) - Math.min(m.y1, d.y1) <= refH * 0.35 && pw(m) > refH * 0.18);
      if (host) {
        const ids = new Set([...host.ids, ...m.ids]);
        const box = { x0: Math.min(host.box.x0, m.box.x0), y0: Math.min(host.box.y0, m.box.y0), x1: Math.max(host.box.x1, m.box.x1), y1: Math.max(host.box.y1, m.box.y1) };
        parts = parts.filter((p) => p !== host && p !== m);
        parts.push(mkPart(labels, w, ids, box, 0, w));
        merged = true; break;
      }
    }
  }

  // 3b) a digit drawn in two touching pieces (e.g. the two arms of ۷) -> one digit
  parts.sort((a, b) => a.x0 - b.x0);
  for (let i = 0; i + 1 < parts.length;) {
    const a = parts[i], b = parts[i + 1];
    const gap = b.x0 - a.x1 - 1, mw = Math.max(a.x1, b.x1) - Math.min(a.x0, b.x0) + 1;
    const frag = (p) => isDigitLike(p) && pw(p) < refH * 0.75;
    if (gap <= 1 && mw <= refH * 1.1 && frag(a) && frag(b)) {
      const ids = new Set([...a.ids, ...b.ids]);
      const box = { x0: Math.min(a.box.x0, b.box.x0), y0: Math.min(a.box.y0, b.box.y0), x1: Math.max(a.box.x1, b.box.x1), y1: Math.max(a.box.y1, b.box.y1) };
      parts.splice(i, 2, mkPart(labels, w, ids, box, 0, w));
    } else i++;
  }

  // 4) split glued digits: a digit-like group much wider than a single digit
  const singles = parts.filter((p) => isDigitLike(p) && pw(p) <= refH * 1.1).map(pw);
  const digitW = singles.length ? median(singles) : refH * 0.7;
  const next = [];
  for (const p of parts) {
    if (!isDigitLike(p) || pw(p) <= Math.max(digitW * 1.45, refH * 1.15)) { next.push(p); continue; }
    const pcs = splitByProfile(p, Math.min(4, Math.max(2, Math.round(pw(p) / digitW))), labels, w);
    pcs.forEach((q) => { q.glued = true; });
    next.push(...pcs); flags.add('split-glued');
  }
  parts = next.sort((a, b) => a.x0 - b.x0);

  // 5) classify. A comma hangs BELOW the digits' baseline; zeros are small dots at mid height.
  const wide = parts.filter((p) => isDigitLike(p) && pw(p) >= refH * 0.6);
  const baseY = wide.length ? median(wide.map((p) => p.y1)) : median(parts.map((p) => p.y1));
  const commaLike = (p) => pw(p) <= refH * 0.6 && ph(p) <= refH * 0.85 && p.y1 >= baseY + Math.max(2, refH * 0.12);
  const tag = parts.map((p) => (isDigitLike(p) && !commaLike(p) ? 'digit' : 'mark'));
  const first = tag.indexOf('digit'), last = tag.lastIndexOf('digit');
  if (first < 0) return out({ emptyReason: 'no-digits', parts: finish(parts, labels, w, 'noise'), refH });
  const kinds = tag.slice();
  const tailIdx = [];
  tag.forEach((k, i) => {
    if (k !== 'mark') return;
    if (i < first) kinds[i] = 'noise';
    else if (i < last) kinds[i] = commaLike(parts[i]) ? 'noise' : 'zero';
    else tailIdx.push(i);
  });
  // Marks after the last digit = [zeros of the figures] + comma + [tail zeros "000"].
  // The comma is the mark that hangs lowest (largest bottom edge); a zero dot sits at mid height.
  let separatorStatus = tailIdx.length ? 'ambiguous' : 'missing';
  if (tailIdx.length) {
    let at = tailIdx.findIndex((i) => commaLike(parts[i]));
    if (at >= 0) separatorStatus = 'heuristic';
    if (at < 0 && tailIdx.length >= 2) {
      const bots = tailIdx.map((i) => parts[i].y1), top = Math.max(...bots);
      const second = Math.max(...bots.filter((_, j) => j !== bots.indexOf(top)));
      if (top >= second + 1) { at = bots.indexOf(top); separatorStatus = 'inferred'; }
    }
    if (at < 0) {
      at = tailIdx.length >= 4 ? tailIdx.length - 4 : tailIdx.length >= 2 ? 0 : -1;
      if (at >= 0) separatorStatus = 'inferred';
    }
    tailIdx.forEach((i, k) => { kinds[i] = at < 0 ? 'tail-mark' : k < at ? 'zero' : k === at ? 'comma' : 'tail-zero'; });
  }

  // 6) figure count. HINT, not a rule: when the number of figures differs from the expected one,
  //    try the plausible repair (merge touching fragments / split a too-wide piece). Set
  //    opts.expectedFigures = null to disable; whatever remains wrong is flagged for review.
  const expected = opts.expectedFigures === undefined ? 3 : opts.expectedFigures;
  let figs = parts.filter((_, i) => kinds[i] === 'digit' || kinds[i] === 'zero');
  if (expected) figs = fitFigureCount(figs, expected, refH, labels, w, flags);
  const seq = parts.map((p, i) => ({ p, kind: kinds[i] })).filter((x) => x.kind !== 'digit' && x.kind !== 'zero');
  figs.forEach((p) => seq.push({ p, kind: ph(p) >= refH * 0.6 ? 'digit' : 'zero' }));
  seq.sort((a, b) => a.p.x0 - b.p.x0);

  // 7) strike-through suspicion: a horizontal run much longer than one digit across the figures
  if (figs.length >= 2) {
    const fx0 = Math.min(...figs.map((p) => p.x0)), fx1 = Math.max(...figs.map((p) => p.x1));
    const fy0 = Math.min(...figs.map((p) => p.y0)), fy1 = Math.max(...figs.map((p) => p.y1));
    const medW = median(figs.filter((p) => ph(p) >= refH * 0.6).map(pw)) || refH * 0.7;
    let best = 0;
    for (let y = fy0; y <= fy1; y++) { let run = 0; for (let x = fx0; x <= fx1; x++) { if (bin[y * w + x]) { run++; if (run > best) best = run; } else run = 0; } }
    if (best >= Math.max(2.2 * medW, 0.7 * (fx1 - fx0 + 1))) flags.add('struck?');
  }

  const res = finish(seq.map((x) => x.p), labels, w, seq.map((x) => x.kind));
  const cnt = (k) => seq.filter((x) => x.kind === k).length;
  const leading = cnt('digit') + cnt('zero');
  if (expected && leading !== expected) flags.add('count-mismatch');

  // Conservative review flags for structures that can look numerically
  // plausible while actually being connected/broken marks or a guessed rule.
  // They are intentionally not repairs: a human must inspect the crop.
  const tailParts = seq.filter((x) => x.kind === 'tail-zero').map((x) => x.p);
  const commaParts = seq.filter((x) => x.kind === 'comma').map((x) => x.p);
  if (cnt('tail-zero') !== 3) flags.add('tail-count-mismatch');
  if (tailParts.length) {
    const widths = tailParts.map(pw).sort((a, b) => a - b);
    const typical = median(widths);
    if (Math.max(...widths) > Math.max(2 * typical, refH * 0.7)) flags.add('connected-tail');
  }
  if (commaParts.some((p) => pw(p) > refH * 0.35 || ph(p) > refH * 0.3)) flags.add('separator-shape');
  if (separatorStatus !== 'heuristic') flags.add('separator-unconfirmed');
  const tailReview = flags.has('tail-count-mismatch') || flags.has('connected-tail');
  return {
    parts: res, empty: false, emptyReason: '', refH, thr, flags: [...flags], expectedFigures: expected || null,
    figuresOk: !expected || leading === expected,
    needsReview: flags.size > 0,
    structure: {
      digits: cnt('digit'), zeros: cnt('zero'), comma: cnt('comma') > 0,
      tailZeros: cnt('tail-zero'), leading, separatorStatus,
      // Counts/geometry are hints only. Only the human review UI may later
      // attach separate confirmed evidence; this producer never says confirmed.
      tailZerosStatus: tailReview ? 'ambiguous' : (cnt('tail-zero') === 3 ? 'heuristic' : (tailIdx.length ? 'ambiguous' : 'missing')),
    },
  };
}

/** Cuts a part into n pieces at the thinnest vertical places (ink profile valleys). */
function splitByProfile(p, n, labels, w) {
  const prof = new Float32Array(pw(p));
  for (let y = p.y0; y <= p.y1; y++) for (let x = p.x0; x <= p.x1; x++) if (p.ids.has(labels[y * w + x])) prof[x - p.x0]++;
  const sm = prof.map((_, i) => (prof[Math.max(0, i - 1)] + prof[i] + prof[Math.min(prof.length - 1, i + 1)]) / 3);
  const step = pw(p) / n; const cuts = [];
  for (let k = 1; k < n; k++) {
    const e = k * step, lo = Math.max(1, Math.round(e - step * 0.3)), hi = Math.min(prof.length - 2, Math.round(e + step * 0.3));
    let best = Math.round(e), bv = Infinity;
    for (let i = lo; i <= hi; i++) { const v = sm[i] + Math.abs(i - e) * 0.15; if (v < bv) { bv = v; best = i; } }
    cuts.push(p.x0 + best);
  }
  let a = p.x0; const bounds = [];
  for (const c of cuts) { bounds.push([a, c - 1]); a = c; } bounds.push([a, p.x1]);
  return bounds.map(([a0, a1]) => mkPart(labels, w, p.ids, p.box, a0, a1)).filter(Boolean);
}

/** Repairs the number of figures towards `k` (see segmentCell). Returns the new list of parts. */
function fitFigureCount(list, k, refH, labels, w, flags) {
  const figs = list.slice().sort((a, b) => a.x0 - b.x0);
  while (figs.length > k) {                                  // too many: join the closest fragments
    let best = -1, bestGap = Infinity;
    for (let i = 0; i + 1 < figs.length; i++) {
      const a = figs[i], b = figs[i + 1];
      if (Math.max(a.x1, b.x1) - Math.min(a.x0, b.x0) + 1 > refH * 1.3) continue;   // result would be too wide for one digit
      const gap = b.x0 - a.x1 - 1;
      if (gap < bestGap) { bestGap = gap; best = i; }
    }
    if (best < 0) break;
    const a = figs[best], b = figs[best + 1];
    const box = { x0: Math.min(a.box.x0, b.box.x0), y0: Math.min(a.box.y0, b.box.y0), x1: Math.max(a.box.x1, b.box.x1), y1: Math.max(a.box.y1, b.box.y1) };
    figs.splice(best, 2, mkPart(labels, w, new Set([...a.ids, ...b.ids]), box, Math.min(a.cx0, b.cx0), Math.max(a.cx1, b.cx1)));
    flags.add('merged-fragments');
  }
  while (figs.length < k) {                                  // too few: split the widest digit-like piece
    let wi = -1, wv = 0;
    figs.forEach((p, i) => { if (ph(p) >= refH * 0.6 && pw(p) > wv) { wv = pw(p); wi = i; } });
    if (wi < 0 || wv < refH * 1.1) break;
    const pcs = splitByProfile(figs[wi], 2, labels, w);
    if (pcs.length < 2) break;
    pcs.forEach((q) => { q.glued = true; });
    figs.splice(wi, 1, ...pcs);
    flags.add('split-glued');
  }
  return figs;
}
function finish(parts, labels, w, kinds) {
  return parts.map((p, i) => ({
    x0: p.x0, y0: p.y0, x1: p.x1, y1: p.y1, count: p.count,
    kind: Array.isArray(kinds) ? kinds[i] : kinds, glued: !!p.glued,
    bin28: toBin28(labels, w, p),
    _part: p,
    _labels: labels,
  }));
}

/** Piece pixels -> 28x28 (digit in the central 20x20, aspect preserved). ink = 1. */
function toBin28(labels, w, p) {
  const cw = p.x1 - p.x0 + 1, ch = p.y1 - p.y0 + 1;
  const s = 20 / Math.max(cw, ch);
  const tw = Math.max(1, Math.round(cw * s)), th = Math.max(1, Math.round(ch * s));
  const out = new Float32Array(784);
  const ox = Math.floor((28 - tw) / 2), oy = Math.floor((28 - th) / 2);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    const sx0 = p.x0 + Math.floor(x / s), sx1 = Math.max(sx0 + 1, p.x0 + Math.floor((x + 1) / s));
    const sy0 = p.y0 + Math.floor(y / s), sy1 = Math.max(sy0 + 1, p.y0 + Math.floor((y + 1) / s));
    let on = 0, n = 0;
    for (let yy = sy0; yy < sy1 && yy <= p.y1; yy++) for (let xx = sx0; xx < sx1 && xx <= p.x1; xx++) {
      n++; if (xx >= p.cx0 && xx <= p.cx1 && p.ids.has(labels[yy * w + xx])) on++;
    }
    out[(oy + y) * 28 + ox + x] = n ? on / n : 0;
  }
  return out;
}

/**
 * Clean black-on-white picture of the written figures of a cell (digits + zeros, no table-rule
 * remnants, no comma/tail), padded, ready to hand to an OCR engine. Returns {width,height,data} or null.
 */
export function leadingImage(cell, seg, pad = 8) {
  const keep = seg.parts.filter((p) => p.kind === 'digit' || p.kind === 'zero');
  if (!keep.length || keep.some((p) => !p._part || !p._labels)) return null;
  const x0 = Math.min(...keep.map((p) => p.x0)), x1 = Math.max(...keep.map((p) => p.x1));
  const y0 = Math.min(...keep.map((p) => p.y0)), y1 = Math.max(...keep.map((p) => p.y1));
  const w = x1 - x0 + 1 + 2 * pad, h = y1 - y0 + 1 + 2 * pad;
  const out = new Uint8ClampedArray(w * h).fill(255);
  // Copy only the selected component mask, not its whole bounding box. The
  // latter can leak a separator, a table rule, or a neighbouring digit into OCR.
  const { width: cw, data } = cell;
  const contains = (p, x, y) => x >= p._part.cx0 && x <= p._part.cx1 &&
    p._part.ids.has(p._labels[y * cw + x]);
  let lo = 255;
  for (const p of keep) for (let y = p.y0; y <= p.y1; y++) for (let x = p.x0; x <= p.x1; x++) {
    if (contains(p, x, y)) lo = Math.min(lo, data[y * cw + x]);
  }
  const span = Math.max(40, seg.thr - lo);
  for (const p of keep) {
    for (let y = p.y0; y <= p.y1; y++) for (let x = p.x0; x <= p.x1; x++) {
      if (!contains(p, x, y)) continue;
      const g = data[y * cw + x];
      const v = Math.max(0, Math.min(255, ((g - lo) * 255) / span));
      const o = (y - y0 + pad) * w + (x - x0 + pad);
      if (v < out[o]) out[o] = v;
    }
  }
  return { width: w, height: h, data: out };
}

/** Convenience: whole pipeline from a rectified image -> 24 cells with their digit pieces. */
export function extractPriceCells(rect, opts = {}) {
  const { cells, rules, info } = cutCells(rect, opts);
  const result = cells.map((c) => ({ ...c, image: cropGray(rect, c) }));
  for (const c of result) c.seg = segmentCell(c.image, opts.seg || {});
  return { cells: result, rules, info };
}


