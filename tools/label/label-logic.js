// Pure logic of the local labelling tool (no DOM, no network, no fs). Used by the browser UI, the
// local server (validation) and the Node tests.
//
// Data model (one JSON file per sheet photo, kept in training-data/sheets/<id>.json):
//   { version, id, imageSha256, imageName, writer, date, notes, createdAt, updatedAt,
//     split: 'train'|'val'|'test'|null,
//     prices: [24 strings, '' = no price],          // the ground truth typed by a human
//     cells: [24 x { index, empty, emptyReason, status, flags[], figures, pieces:[...] }] }
//   piece = { kind, bbox:[x0,y0,x1,y1] (cell pixels), label: '0'..'9'|'comma'|'noise'|null,
//             status: 'auto'|'verified'|'unlabeled', flags: ['glued'|'unreadable'|'struck'], crop: dataURL|'' }
// "figures" = the digits a human wrote left-to-right before the comma (e.g. 702 for 702,000). It is a
// proposal used for auto-labelling; it is never forced on the segmentation.

import { expectedFiguresFor } from '../../js/price-groups.js';

export const VERSION = 1;
export const CELLS = 24;
export const DIGITS = '0123456789'.split('');
export const PIECE_LABELS = [...DIGITS, 'comma', 'noise'];
export const PIECE_FLAGS = ['glued', 'unreadable', 'struck'];
export const CELL_FLAGS = ['unreadable', 'struck', 'glued', 'review'];
export const PIECE_KINDS = ['digit', 'zero', 'comma', 'separator-ambiguous', 'tail-zero', 'tail-mark', 'noise'];
export const SPLITS = ['train', 'val', 'test'];

const FA = '۰۱۲۳۴۵۶۷۸۹', AR = '٠١٢٣٤٥٦٧٨٩';
export function toLatin(s) {
  return String(s ?? '').replace(/[۰-۹٠-٩]/g, (d) => String(FA.includes(d) ? FA.indexOf(d) : AR.indexOf(d)));
}

// ---------------------------------------------------------------- prices
/**
 * Parses 24 prices typed by a human: whitespace/newline separated; "702,000" / "۷۰۲٬۰۰۰" / "702000" accepted;
 * "-", "—", "خالی", "_" mean "no price in this cell". Returns {prices:[24], errors:[], warnings:[]}.
 * Short numbers (<4 digits) are NOT silently multiplied: they are kept and reported as warnings.
 */
export function parsePrices(text) {
  const toks = toLatin(text).split(/[\s;؛]+/).filter(Boolean);
  const errors = [], warnings = [], prices = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (/^[-–—_]+$/.test(t) || t === 'خالی' || t === 'x' || t === 'X') { prices.push(''); continue; }
    const d = t.replace(/[,٬،.\/']/g, '');
    if (!/^\d+$/.test(d)) { errors.push(`مورد ${i + 1}: «${t}» عدد معتبر نیست.`); prices.push(''); continue; }
    const n = d.replace(/^0+(?=\d)/, '');
    if (n.length < 4) warnings.push(`مورد ${i + 1}: «${t}» کمتر از ۴ رقم است؛ همان‌طور که وارد شد ذخیره می‌شود.`);
    if (n.length > 8) warnings.push(`مورد ${i + 1}: «${t}» بیش از ۸ رقم است.`);
    prices.push(n);
  }
  if (toks.length !== CELLS) errors.push(`تعداد قیمت‌ها ${toks.length} است؛ باید دقیقاً ${CELLS} مورد باشد (برای خانه خالی «-» بنویسید).`);
  return { prices: prices.slice(0, CELLS).concat(Array(Math.max(0, CELLS - prices.length)).fill('')), errors, warnings };
}

/**
 * The digits expected to be WRITTEN as figures for a price. In the company sheet "702000" is written
 * "702,000": the trailing 000 is the printed-style tail. This is only the default proposal; when the
 * number of segmented figures differs, the cell is flagged instead of being forced.
 */
export function expectedFigures(price) {
  if (!price) return '';
  return price.length > 3 && price.endsWith('000') ? price.slice(0, -3) : price;
}

// ---------------------------------------------------------------- records
const figureKinds = new Set(['digit', 'zero']);
export const isFigure = (p) => figureKinds.has(p.kind);

/** Builds a cell record from segmentation output (pure data, no pixels). */
export function cellFromSegmentation(index, seg, crops = []) {
  return {
    index,
    empty: !!seg.empty, emptyReason: seg.emptyReason || '',
    status: 'unlabeled', flags: [...(seg.flags || [])], figures: '',
    pieces: seg.parts.map((p, i) => ({
      kind: p.kind, bbox: [p.x0, p.y0, p.x1, p.y1],
      label: p.kind === 'comma' ? 'comma' : p.kind === 'noise' ? 'noise' : null,
      status: p.kind === 'comma' || p.kind === 'noise' ? 'auto' : 'unlabeled',
      flags: p.glued ? ['glued'] : [], crop: crops[i] || '',
    })),
  };
}

/**
 * Proposes piece labels from the typed price. Returns the cell with status:
 *   'auto'          figure count matches -> labels proposed (user still confirms)
 *   'count-mismatch' pieces and digits differ in number -> nothing proposed, human decides
 *   'no-price'      price '' and the cell is empty (consistent)
 *   'unexpected-ink' price '' but the cell contains figures
 *   'missing-ink'   price typed but the cell was found empty
 */
export function autoLabelCell(cell, price) {
  const c = JSON.parse(JSON.stringify(cell));
  const figs = c.pieces.filter(isFigure);
  c.price = price || '';
  if (!price) { c.status = c.empty || !figs.length ? 'no-price' : 'unexpected-ink'; c.figures = ''; return c; }
  const hasSeparator = c.pieces.some((p) => p.kind === 'comma' || p.kind === 'separator-ambiguous');
  const hasTail = c.pieces.some((p) => p.kind === 'tail-zero');
  const want = expectedFiguresFor(price, { hasSeparator, hasTail });
  c.figures = want;
  if (c.empty || !figs.length) { c.status = 'missing-ink'; return c; }
  if (figs.length !== want.length) { c.status = 'count-mismatch'; return c; }
  figs.forEach((p, i) => {
    if (p.status === 'verified') return;                  // never overwrite a human decision
    p.label = want[i]; p.status = 'auto';
  });
  c.status = 'auto';
  return c;
}

export function labelCells(cells, prices) { return cells.map((c, i) => autoLabelCell(c, prices[i])); }

/** Human confirms a cell: every labelled, non-rejected figure piece becomes 'verified'. */
export function verifyCell(cell) {
  const c = JSON.parse(JSON.stringify(cell));
  for (const p of c.pieces) if (p.label !== null && p.label !== undefined) p.status = 'verified';
  c.status = 'verified';
  return c;
}

/** Re-opens a cell for review: keeps the labels but marks them unverified (not trainable until confirmed again). */
export function reopenCell(cell) {
  const c = JSON.parse(JSON.stringify(cell));
  for (const p of c.pieces) if (p.status === 'verified') p.status = 'auto';
  c.status = 'unlabeled';
  return c;
}

export function setPieceLabel(cell, pieceIndex, label) {
  if (label !== null && !PIECE_LABELS.includes(label)) throw new Error(`برچسب نامعتبر: ${label}`);
  const c = JSON.parse(JSON.stringify(cell));
  const p = c.pieces[pieceIndex];
  if (!p) throw new Error('قطعه پیدا نشد.');
  p.label = label; p.status = label === null ? 'unlabeled' : 'verified';
  if (c.status === 'verified') c.status = 'edited';
  return c;
}

export function togglePieceFlag(cell, pieceIndex, flag, on) {
  if (!PIECE_FLAGS.includes(flag)) throw new Error(`پرچم نامعتبر: ${flag}`);
  const c = JSON.parse(JSON.stringify(cell));
  const p = c.pieces[pieceIndex];
  if (!p) throw new Error('قطعه پیدا نشد.');
  const s = new Set(p.flags); if (on) s.add(flag); else s.delete(flag);
  p.flags = [...s];
  return c;
}

/** Removes a wrong label (the piece stays, unlabeled) — the "delete label" action. */
export function clearPieceLabel(cell, pieceIndex) { return setPieceLabel(cell, pieceIndex, null); }

/** Should this piece be used to train a digit classifier? Only verified, clean, single digits in a clean cell. */
export function trainable(p, cell = null) {
  if (cell && (cell.flags || []).some((f) => f === 'unreadable' || f === 'struck' || f === 'review')) return false;
  return p.status === 'verified' && DIGITS.includes(p.label) && !p.flags.length;
}

// ---------------------------------------------------------------- validation
export function validateSheet(r) {
  const e = [];
  if (!r || typeof r !== 'object') return ['رکورد معتبر نیست.'];
  if (r.version !== VERSION) e.push(`نسخه ساختار باید ${VERSION} باشد.`);
  if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id)) e.push('شناسه فقط حروف لاتین، عدد، - و _ (حداکثر ۶۴).');
  if (typeof r.imageSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(r.imageSha256)) e.push('imageSha256 نامعتبر است.');
  if (typeof r.writer !== 'string' || !r.writer.trim()) e.push('کد مستعار نویسنده الزامی است (برای جداسازی درست آموزش و آزمون).');
  else if (!/^[^\s]{1,40}$/.test(r.writer.trim())) e.push('کد نویسنده باید یک شناسهٔ مستعار بدون فاصله و حداکثر ۴۰ نویسه باشد (نام واقعی ننویسید).');
  if (r.consent !== true) e.push('رضایت صاحب تصویر برای استفاده در آموزش OCR ثبت نشده است (consent=true).');
  if (r.split != null && !SPLITS.includes(r.split)) e.push('split نامعتبر است.');
  if (!Array.isArray(r.prices) || r.prices.length !== CELLS || r.prices.some((p) => typeof p !== 'string' || !/^\d{0,10}$/.test(p))) e.push('prices باید ۲۴ رشته عددی باشد.');
  if (!Array.isArray(r.cells) || r.cells.length !== CELLS) e.push('cells باید ۲۴ مورد باشد.');
  else r.cells.forEach((c, i) => {
    if (c.index !== i) e.push(`خانه ${i + 1}: index نادرست.`);
    if (!Array.isArray(c.pieces)) { e.push(`خانه ${i + 1}: pieces ندارد.`); return; }
    c.pieces.forEach((p, j) => {
      const at = `خانه ${i + 1} قطعه ${j + 1}`;
      if (!PIECE_KINDS.includes(p.kind)) e.push(`${at}: kind نامعتبر.`);
      if (!Array.isArray(p.bbox) || p.bbox.length !== 4 || p.bbox.some((n) => !Number.isFinite(n))) e.push(`${at}: bbox نامعتبر.`);
      if (p.label != null && !PIECE_LABELS.includes(p.label)) e.push(`${at}: label نامعتبر.`);
      if (!['auto', 'verified', 'unlabeled'].includes(p.status)) e.push(`${at}: status نامعتبر.`);
      if (!Array.isArray(p.flags) || p.flags.some((f) => !PIECE_FLAGS.includes(f))) e.push(`${at}: flags نامعتبر.`);
      if (p.crop && !/^data:image\/png;base64,[A-Za-z0-9+/=]*$/.test(p.crop)) e.push(`${at}: crop باید PNG داده‌ای باشد.`);
    });
  });
  return e;
}

export function sheetSummary(r) {
  const cells = r.cells || [];
  const pieces = cells.flatMap((c) => c.pieces || []);
  return {
    id: r.id, writer: r.writer, date: r.date || '', split: r.split || null, imageName: r.imageName || '',
    updatedAt: r.updatedAt || '', cellsVerified: cells.filter((c) => c.status === 'verified' || c.status === 'edited').length,
    cellsNeedingWork: cells.filter((c) => ['count-mismatch', 'missing-ink', 'unexpected-ink', 'unlabeled'].includes(c.status)).length,
    pieces: pieces.length, trainable: cells.reduce((n, c) => n + (c.pieces || []).filter((p) => trainable(p, c)).length, 0),
  };
}

// ---------------------------------------------------------------- split by writer
function hash32(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export const writerKey = (w) => String(w ?? '').trim().toLowerCase();

/**
 * Deterministic split BY WRITER so no writer (and therefore no sheet of that writer) is in two splits.
 *  - lock = {test:[writerKey...]}: writers already in the locked test set stay there; nobody else joins it.
 *  - With fewer than 3 writers an independent test set is impossible: returns independent=false and a
 *    warning; sheets are then split per sheet ONLY so the pipeline can be exercised (results not trustworthy).
 * Returns {assignment:{sheetId: split}, independent, warnings, writers:{key:{split, sheets}}}.
 */
export function splitSheets(sheets, { seed = 'hedayat', testFrac = 0.2, valFrac = 0.15, lock = null } = {}) {
  const warnings = [];
  const byW = new Map();
  for (const s of sheets) { const k = writerKey(s.writer); (byW.get(k) ?? byW.set(k, []).get(k)).push(s); }
  const keys = [...byW.keys()];
  const lockedTest = new Set((lock?.test || []).map(writerKey));
  const writers = {}, assignment = {};
  const total = sheets.length;
  if (keys.length < 3) {
    warnings.push(`فقط ${keys.length} نویسنده وجود دارد؛ آزمون مستقل ممکن نیست. تقسیم به‌ازای برگه انجام شد و نتیجهٔ آزمون قابل اعتماد نیست.`);
    const sorted = sheets.slice().sort((a, b) => hash32(seed + a.id) - hash32(seed + b.id));
    sorted.forEach((s, i) => {
      const r = (i + 0.5) / Math.max(1, sorted.length);
      assignment[s.id] = sorted.length < 3 ? 'train' : r > 1 - testFrac ? 'test' : r > 1 - testFrac - valFrac ? 'val' : 'train';
    });
    keys.forEach((k) => { writers[k] = { split: 'mixed', sheets: byW.get(k).length }; });
    return { assignment, independent: false, warnings, writers };
  }
  const order = keys.slice().sort((a, b) => hash32(seed + a) - hash32(seed + b));
  let testN = 0, valN = 0;
  const wsplit = {};
  for (const k of order) if (lockedTest.has(k)) { wsplit[k] = 'test'; testN += byW.get(k).length; }
  for (const k of order) {
    if (wsplit[k]) continue;
    if (!lock && testN < testFrac * total) { wsplit[k] = 'test'; testN += byW.get(k).length; continue; }
    if (valN < valFrac * total && keys.length >= 4) { wsplit[k] = 'val'; valN += byW.get(k).length; continue; }
    wsplit[k] = 'train';
  }
  if (!Object.values(wsplit).includes('train')) { const k = order[order.length - 1]; wsplit[k] = 'train'; warnings.push('برای نگه‌داشتن داده آموزش، یک نویسنده به train برگردانده شد.'); }
  if (!Object.values(wsplit).includes('test')) warnings.push('هنوز هیچ نویسنده‌ای در آزمون قرار نگرفته است.');
  for (const k of keys) { writers[k] = { split: wsplit[k], sheets: byW.get(k).length }; for (const s of byW.get(k)) assignment[s.id] = wsplit[k]; }
  return { assignment, independent: true, warnings, writers };
}

// ---------------------------------------------------------------- statistics
export function stats(sheets, assignment = {}) {
  const per = { all: {}, train: {}, val: {}, test: {} };
  for (const k of Object.keys(per)) for (const d of DIGITS) per[k][d] = 0;
  const out = { sheets: sheets.length, writers: new Set(sheets.map((s) => writerKey(s.writer))).size, cells: 0, cellsVerified: 0, cellsWithPrice: 0,
    pieces: 0, trainable: 0, autoOnly: 0, flagged: { glued: 0, unreadable: 0, struck: 0 }, mismatchCells: 0, perDigit: per, perSplitSheets: { train: 0, val: 0, test: 0, none: 0 } };
  for (const s of sheets) {
    const sp = assignment[s.id] || s.split || 'none';
    out.perSplitSheets[sp] = (out.perSplitSheets[sp] || 0) + 1;
    for (const c of s.cells) {
      out.cells++;
      if (c.status === 'verified' || c.status === 'edited') out.cellsVerified++;
      if (s.prices[c.index]) out.cellsWithPrice++;
      if (c.status === 'count-mismatch') out.mismatchCells++;
      for (const p of c.pieces) {
        out.pieces++;
        for (const f of p.flags) out.flagged[f]++;
        if (p.status === 'auto' && DIGITS.includes(p.label)) out.autoOnly++;
        if (trainable(p, c)) { out.trainable++; per.all[p.label]++; if (per[sp]) per[sp][p.label]++; }
      }
    }
  }
  return out;
}

/** Minimum quantities before a first fine-tuning attempt makes sense (engineering rule of thumb). */
export const TARGETS = { minTrainablePerDigit: 150, minSheets: 30, minWriters: 5, minTestSheets: 10 };
export function readiness(st) {
  const lowest = DIGITS.map((d) => [d, st.perDigit.all[d]]).sort((a, b) => a[1] - b[1]);
  return {
    sheetsOk: st.sheets >= TARGETS.minSheets, writersOk: st.writers >= TARGETS.minWriters,
    digitsOk: lowest[0][1] >= TARGETS.minTrainablePerDigit, weakestDigit: lowest[0],
    missingSheets: Math.max(0, TARGETS.minSheets - st.sheets), missingWriters: Math.max(0, TARGETS.minWriters - st.writers),
    missingPerDigit: Object.fromEntries(DIGITS.map((d) => [d, Math.max(0, TARGETS.minTrainablePerDigit - st.perDigit.all[d])])),
  };
}

