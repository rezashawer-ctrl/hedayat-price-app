import { PRODUCTS, ORIGINAL_PRICES } from './layout.js';
import { createRenderer } from './renderer.js';
import { digitsOnly, toPersianDigits, toLatinDigits } from './digits.js';
import { MONTHS, todayJalali, monthLength, formatJalali } from './jalali.js';
import { jpegToPdf } from './pdf.js';
import { validatePriceSubmission } from './price-validation.js';

const $ = (id) => document.getElementById(id);

const state = {
  prices: [...ORIGINAL_PRICES],
  date: todayJalali(),
};
// Provenance is kept separately from the separator-free integer strings. A
// value can reach an export only with a valid, explicit confirmation record.
const priceSources = ORIGINAL_PRICES.map((value) => ({
  source: value ? 'original' : 'manual', kind: 'general', confirmed: true,
  reviewResolved: true, evidence: {}, confidence: undefined,
}));
const priceDrafts = Array(PRODUCTS.length).fill('');
let renderer = null;
let lastDraw = null;
let rafPending = false;

// ------------------------------------------------------------------ helpers
let toastTimer = 0;
function toast(msg, ms = 5000) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
function show(el, text) { el.textContent = text; el.hidden = !text; }
function showPriceError(text) { show($('priceError'), text); }
const dateText = () => formatJalali(state.date);
const fileStem = () => `hedayat-price-${toLatinDigits(dateText()).replace(/\//g, '-')}`;

function scheduleRender() {
  if (!renderer || rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    lastDraw = renderer.render({ prices: state.prices, dateText: dateText() });
    window.__hedayat.lastDraw = lastDraw;
    $('dateShown').textContent = dateText();
  });
}

// ------------------------------------------------------------------ price form
const priceInputs = [];
const manualProvenance = () => ({
  source: 'manual', kind: 'general', confirmed: true, reviewResolved: true, evidence: {}, confidence: undefined,
});
function buildPriceFields() {
  const host = $('priceFields');
  PRODUCTS.forEach((name, i) => {
    const wrap = document.createElement('div');
    wrap.className = 'price';
    const label = document.createElement('label');
    label.htmlFor = `price${i}`;
    label.textContent = `${toPersianDigits(i + 1)} ـ ${name}`;
    const input = document.createElement('input');
    input.type = 'text';
    input.id = `price${i}`;
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.placeholder = 'قیمت کامل (تومان)';
    input.value = toPersianDigits(state.prices[i]);
    input.addEventListener('input', () => {
      const raw = input.value;
      const normalized = toLatinDigits(raw).trim();

      // Only a genuinely empty input is an explicit clear. Junk such as "abc"
      // is a malformed draft, not permission to erase the last confirmed price.
      // Keep invalid text visible instead of silently stripping it into digits.
      if (!normalized) {
        priceDrafts[i] = '';
        state.prices[i] = '';
        priceSources[i] = manualProvenance();
        input.value = '';
        input.removeAttribute('aria-invalid');
        showPriceError('');
        scheduleRender();
        return;
      }
      const check = validatePriceSubmission({
        value: normalized, source: 'manual', stage: 'apply', kind: 'general',
        confirmed: true, reviewResolved: true,
      });
      if (check.ok) {
        priceDrafts[i] = '';
        state.prices[i] = check.price;
        priceSources[i] = manualProvenance();
        input.value = toPersianDigits(check.price);
        input.removeAttribute('aria-invalid');
        showPriceError('');
        scheduleRender();
      } else {
        priceDrafts[i] = raw;
        input.setAttribute('aria-invalid', 'true');
        showPriceError(`قیمت ${toPersianDigits(i + 1)} معتبر نیست: ${check.note}`);
      }
    });
    wrap.append(label, input);
    host.append(wrap);
    priceInputs.push(input);
  });
}
function setPrices(arr, source = 'manual') {
  arr.forEach((v, i) => {
    const normalized = toLatinDigits(v ?? '').trim();
    if (!normalized) {
      state.prices[i] = '';
      priceDrafts[i] = '';
      priceSources[i] = manualProvenance();
      priceInputs[i].value = '';
      priceInputs[i].removeAttribute('aria-invalid');
      return;
    }
    const check = validatePriceSubmission({
      value: normalized, source, stage: 'apply', kind: 'general',
      confirmed: true, reviewResolved: true,
    });
    if (check.ok) {
      state.prices[i] = check.price;
      priceDrafts[i] = '';
      priceSources[i] = source === 'original'
        ? { source: 'original', kind: 'general', confirmed: true, reviewResolved: true, evidence: {}, confidence: undefined }
        : manualProvenance();
      priceInputs[i].value = toPersianDigits(check.price);
      priceInputs[i].removeAttribute('aria-invalid');
    } else {
      // Keep the old confirmed value visible in state, but make the invalid
      // draft impossible to export silently.
      priceDrafts[i] = normalized;
      priceInputs[i].value = toPersianDigits(digitsOnly(normalized));
      priceInputs[i].setAttribute('aria-invalid', 'true');
    }
  });
  showPriceError(priceDrafts.some(Boolean) ? 'برخی قیمت‌ها ناقص یا نامعتبرند؛ پیش از خروجی آن‌ها را اصلاح یا خالی کنید.' : '');
  scheduleRender();
}

function draftSourceAndValue(row) {
  const source = row.source === 'manual' ? 'manual' : 'ocr';
  return { source, value: source === 'manual' ? (row.draft ?? row.price) : row.price };
}
function evidenceKey(evidence = {}) {
  return JSON.stringify({
    imageReviewed: evidence.imageReviewed === true,
    separator: evidence.separator || 'missing',
    tailZeros: evidence.tailZeros || 'missing',
  });
}

/** Active OCR/table edits are drafts too; an old confirmed poster must not
 *  make an unapplied or subsequently edited review row exportable. */
function validateOpenDrafts() {
  const reviewed = $('ocrReviewed')?.checked === true;
  const ocrEvidence = {
    imageReviewed: reviewed,
    separator: reviewed ? 'confirmed' : 'missing',
    tailZeros: reviewed ? 'confirmed' : 'missing',
  };
  for (const row of ocrRows) {
    if (!(row.price || row.draft)) continue;
    if (row.product < 0) return `ردیف OCR «${row.lineText}» محصول انتخاب‌شده ندارد؛ خروجی متوقف شد.`;
    const { source, value } = draftSourceAndValue(row);
    const check = validatePriceSubmission({
      value, source, stage: 'apply', kind: 'general', confidence: row.confidence,
      confirmed: true, reviewResolved: reviewed, evidence: ocrEvidence,
    });
    if (!check.ok) return `ردیف OCR «${row.lineText}» هنوز معتبر/تأییدشده نیست؛ خروجی متوقف شد. ${check.note}`;
    const applied = row.applied;
    if (!applied || applied.product !== row.product || applied.source !== source ||
        applied.value !== check.price || applied.reviewed !== reviewed ||
        state.prices[row.product] !== check.price) {
      return `ردیف OCR «${row.lineText}» پس از آخرین اعمال تغییر کرده یا اعمال نشده است؛ خروجی متوقف شد.`;
    }
  }
  if (cellData) {
    for (let i = 0; i < cellData.cells.length; i++) {
      const cell = cellData.cells[i];
      const row = cellData.rows[i];
      if (!row || !(row.price || row.draft)) continue;
      const { source, value } = draftSourceAndValue(row);
      const check = validatePriceSubmission({
        value, source, stage: 'apply', kind: 'cell', confidence: row.confidence,
        confirmed: true, reviewResolved: row.reviewResolved === true, evidence: row.evidence || {},
      });
      if (!check.ok) return `خانهٔ ${toPersianDigits(cell.index + 1)} هنوز معتبر/تأییدشده نیست؛ خروجی متوقف شد. ${check.note}`;
      const applied = row.applied;
      if (!applied || applied.index !== cell.index || applied.source !== source ||
          applied.value !== check.price || applied.reviewResolved !== (row.reviewResolved === true) ||
          state.prices[cell.index] !== check.price ||
          evidenceKey(applied.evidence) !== evidenceKey(row.evidence)) {
        return `خانهٔ ${toPersianDigits(cell.index + 1)} پس از آخرین اعمال تغییر کرده یا اعمال نشده است؛ خروجی متوقف شد.`;
      }
    }
  }
  return '';
}

/** Fail closed before any JPG/PDF/share rendering, including direct state edits. */
function validateExport() {
  const draftIndex = priceDrafts.findIndex((d) => String(d ?? '').trim());
  if (draftIndex >= 0) return { ok: false, note: `قیمت ${toPersianDigits(draftIndex + 1)} هنوز ناقص یا نامعتبر است؛ خروجی متوقف شد.` };
  for (let i = 0; i < state.prices.length; i++) {
    const value = state.prices[i];
    if (!value) continue;
    const p = priceSources[i] || {};
    const check = validatePriceSubmission({
      value, source: p.source, stage: 'apply', kind: p.kind || 'general',
      confidence: p.confidence, confirmed: p.confirmed === true,
      reviewResolved: p.reviewResolved === true, evidence: p.evidence || {},
    });
    if (!check.ok || check.price !== value) {
      return { ok: false, note: `قیمت ${toPersianDigits(i + 1)} تأیید معتبر ندارد؛ خروجی متوقف شد. ${check.note}` };
    }
  }
  const openDraftError = validateOpenDrafts();
  if (openDraftError) return { ok: false, note: openDraftError };
  return { ok: true, note: '' };
}
function assertExportReady() {
  const check = validateExport();
  if (!check.ok) throw new Error(check.note);
}

// ------------------------------------------------------------------ date
function fillDateSelects() {
  const ySel = $('dateY'), mSel = $('dateM'), dSel = $('dateD');
  const cur = todayJalali().y;
  const from = Math.min(1400, state.date.y), to = Math.max(cur + 10, state.date.y);
  for (let y = from; y <= to; y++) ySel.add(new Option(toPersianDigits(y), y));
  MONTHS.forEach((n, i) => mSel.add(new Option(`${toPersianDigits(i + 1)} - ${n}`, i + 1)));
  const syncDays = () => {
    const len = monthLength(state.date.y, state.date.m);
    dSel.length = 0;
    for (let d = 1; d <= len; d++) dSel.add(new Option(toPersianDigits(d), d));
    if (state.date.d > len) state.date.d = len;
    dSel.value = state.date.d;
  };
  const push = () => { ySel.value = state.date.y; mSel.value = state.date.m; syncDays(); scheduleRender(); };
  ySel.addEventListener('change', () => { state.date.y = +ySel.value; push(); });
  mSel.addEventListener('change', () => { state.date.m = +mSel.value; push(); });
  dSel.addEventListener('change', () => { state.date.d = +dSel.value; scheduleRender(); });
  $('dateToday').addEventListener('click', () => { state.date = todayJalali(); push(); });
  push();
}

// ------------------------------------------------------------------ export
async function getJpeg() {
  assertExportReady();
  lastDraw = renderer.render({ prices: state.prices, dateText: dateText() }); // make sure canvas is current
  return renderer.toJpegBlob(0.95);
}
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
async function exportJpg() {
  try { saveBlob(await getJpeg(), `${fileStem()}.jpg`); toast('تصویر JPG ذخیره شد.'); }
  catch (e) { toast(`خطا در ساخت JPG: ${e.message}`); }
}
async function exportPdf() {
  try {
    const jpg = await getJpeg();
    const bytes = new Uint8Array(await jpg.arrayBuffer());
    saveBlob(jpegToPdf(bytes, renderer.width, renderer.height), `${fileStem()}.pdf`);
    toast('فایل PDF ذخیره شد.');
  } catch (e) { toast(`خطا در ساخت PDF: ${e.message}`); }
}
async function sharePoster() {
  try {
    const blob = await getJpeg();
    const file = new File([blob], `${fileStem()}.jpg`, { type: 'image/jpeg' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: 'لیست قیمت هدایت', text: 'لیست قیمت زیبا مرغ هدایت دزفول' });
    } else {
      saveBlob(blob, file.name);
      toast('اشتراک‌گذاری مستقیم در این مرورگر پشتیبانی نمی‌شود؛ JPG ذخیره شد. آن را از گالری یا Files در پیام‌رسان ارسال کنید.', 9000);
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('اشتراک‌گذاری ممکن نشد. از «دریافت JPG» استفاده کنید و فایل را از گالری ارسال کنید.', 8000);
  }
}

// ------------------------------------------------------------------ photo + OCR
let photoFile = null;
let photoUrl = null;
let ocrRows = [];
let ocrModule = null;

function onFilePicked(file) {
  $('ocrResult').hidden = true; show($('ocrError'), '');
  if (photoUrl) { URL.revokeObjectURL(photoUrl); photoUrl = null; }
  photoFile = null;
  $('photoPreview').hidden = true; $('ocrBtn').disabled = true; $('tableBtn').disabled = true; $('cellResult').hidden = true; cellData = null; show($('fileName'), '');
  if (!file) return;
  if (file.type && !file.type.startsWith('image/')) { show($('ocrError'), 'فایل انتخاب‌شده تصویر نیست. JPEG، PNG یا WebP انتخاب کنید.'); return; }
  photoFile = file;
  photoUrl = URL.createObjectURL(file);
  const img = $('photoPreview');
  img.onerror = () => { show($('ocrError'), 'این تصویر نمایش داده نمی‌شود؛ فرمت آن پشتیبانی نمی‌شود (JPEG/PNG/WebP).'); $('ocrBtn').disabled = true; $('tableBtn').disabled = true; };
  img.src = photoUrl; img.hidden = false;
  show($('fileName'), `${file.name} — ${(file.size / 1024).toFixed(0)} کیلوبایت`);
  $('ocrBtn').disabled = false; $('tableBtn').disabled = false;
}

const STATUS_FA = {
  'preparing image': 'آماده‌سازی تصویر…',
  'loading engine': 'بارگذاری موتور OCR…',
  'loading tesseract core': 'بارگذاری موتور OCR…',
  'initializing tesseract': 'راه‌اندازی موتور…',
  'loading language traineddata': 'بارگذاری مدل زبان فارسی…',
  'initializing api': 'راه‌اندازی…',
  'recognizing text': 'در حال تشخیص متن…',
};

function renderOcrRows() {
  const host = $('ocrRows');
  host.textContent = '';
  ocrRows.forEach((r, ri) => {
    const row = document.createElement('div');
    row.className = 'ocr-row';
    const src = document.createElement('div');
    src.className = 'src'; src.textContent = r.lineText;
    const ctl = document.createElement('div');
    ctl.className = 'ctl';
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', 'محصول');
    sel.add(new Option('— بدون محصول (نادیده گرفته شود) —', -1));
    PRODUCTS.forEach((p, i) => sel.add(new Option(`${toPersianDigits(i + 1)} ـ ${p}`, i)));
    sel.value = r.product;
    sel.addEventListener('change', () => { r.product = +sel.value; });
    const inp = document.createElement('input');
    inp.type = 'text'; inp.inputMode = 'numeric'; inp.setAttribute('aria-label', 'قیمت');
    inp.value = toPersianDigits(r.price || r.draft || '');
    inp.addEventListener('input', () => {
      // A correction is manual provenance, even if it happens to equal the OCR
      // proposal. Keep the raw entry for strict group validation at apply time.
      r.source = 'manual';
      r.draft = inp.value;
      r.price = digitsOnly(inp.value);
      // Preserve the actual draft for validation and for the operator; do not
      // silently turn malformed text into a different, plausible number.
      r.applied = null;
    });
    ctl.append(sel, inp);
    row.append(src, ctl);
    if (r.note) { const w = document.createElement('div'); w.className = 'warn'; w.textContent = r.note; row.append(w); }
    host.append(row);
  });
}

async function runOcr(mode = 'gray') {
  if (!photoFile) return;
  const btn = $('ocrBtn');
  btn.disabled = true; show($('ocrError'), ''); $('ocrResult').hidden = true;
  const box = $('ocrProgress'), bar = $('ocrBar'), st = $('ocrStatus');
  box.hidden = false; bar.style.width = '2%'; st.textContent = 'شروع…';
  try {
    ocrModule ??= await import('./ocr.js');
    window.__hedayat.ocr = ocrModule;
    const res = await ocrModule.recognize(photoFile, ({ status, progress }) => {
      st.textContent = STATUS_FA[status] || status;
      bar.style.width = `${Math.max(2, Math.round((progress || 0) * 100))}%`;
    }, mode);
    $('ocrRaw').textContent = res.text || '(متنی شناسایی نشد)';
    ocrRows = ocrModule.proposeRows(res.lines);
    const reviewed = $('ocrReviewed');
    if (reviewed) reviewed.checked = false;
    if (!ocrRows.length) {
      show($('ocrError'), 'هیچ قیمتی در عکس شناسایی نشد. عکس را واضح‌تر و بدون سایه بگیرید، یا قیمت‌ها را دستی وارد کنید.');
      $('ocrResult').hidden = false; $('ocrRows').textContent = '';
    } else {
      renderOcrRows(); $('ocrResult').hidden = false;
      const matched = ocrRows.filter((r) => r.product >= 0).length;
      toast(`${toPersianDigits(ocrRows.length)} ردیف قیمت شناسایی شد (${toPersianDigits(matched)} مورد با نام محصول تطبیق داده شد). لطفاً بررسی و تأیید کنید.`, 7000);
    }
  } catch (e) {
    show($('ocrError'), `خطای OCR: ${e && e.message ? e.message : e}`);
  } finally {
    box.hidden = true; btn.disabled = !photoFile;
  }
}

function applyOcr() {
  const chosen = ocrRows.filter((r) => r.product >= 0 && (r.price || r.draft));
  if (!chosen.length) { show($('ocrError'), 'هیچ ردیفی با محصول و قیمت انتخاب نشده است.'); return; }
  const reviewed = $('ocrReviewed')?.checked === true;
  const evidence = {
    imageReviewed: reviewed,
    separator: reviewed ? 'confirmed' : 'missing',
    tailZeros: reviewed ? 'confirmed' : 'missing',
  };
  const seen = new Map();
  // Validate every selected row before changing any state (atomic apply).
  for (const r of chosen) {
    if (seen.has(r.product)) {
      show($('ocrError'), `برای «${PRODUCTS[r.product]}» بیش از یک ردیف انتخاب شده است؛ فقط یکی را نگه دارید.`);
      return;
    }
    const source = r.source === 'manual' ? 'manual' : 'ocr';
    const value = source === 'manual' ? (r.draft ?? r.price) : r.price;
    const check = validatePriceSubmission({
      value, source, stage: 'apply', kind: 'general', confidence: r.confidence,
      confirmed: true, reviewResolved: reviewed, evidence,
    });
    if (!check.ok) {
      show($('ocrError'), `ردیف «${r.lineText}» اعمال نشد: ${check.note}`);
      return;
    }
    seen.set(r.product, {
      row: r,
      price: check.price,
      provenance: { source, kind: 'general', confidence: r.confidence, confirmed: true, reviewResolved: reviewed, evidence: { ...evidence } },
    });
  }
  show($('ocrError'), '');
  for (const [p, entry] of seen) {
    state.prices[p] = entry.price;
    priceSources[p] = entry.provenance;
    priceDrafts[p] = '';
    priceInputs[p].value = toPersianDigits(entry.price);
    priceInputs[p].removeAttribute('aria-invalid');
    entry.row.applied = { product: p, source: entry.provenance.source, value: entry.price, reviewed };
  }
  scheduleRender();
  toast(`${toPersianDigits(seen.size)} قیمت پس از بازبینی و تأیید در فرم اعمال شد.`);
}

// ------------------------------------------------------------------ table -> 24 cells -> proposals
let cellData = null;   // {cells:[{index, thumb, empty, ...}], rows:[{price, note, include}]}
let sheetModule = null;

function renderCellRows() {
  const host = $('cellRows');
  host.textContent = '';
  cellData.cells.forEach((c, i) => {
    const r = cellData.rows[i];
    const box = document.createElement('div');
    box.className = 'cell-row' + (c.empty ? ' is-empty' : '');
    const head = document.createElement('div');
    head.className = 'cell-head';
    head.textContent = `${toPersianDigits(c.index + 1)} ـ ${PRODUCTS[c.index]}`;
    const cv = document.createElement('canvas');          // the cropped cell, exactly what was read
    cv.width = c.thumb.width; cv.height = c.thumb.height;
    cv.getContext('2d').drawImage(c.thumb, 0, 0);
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', `تصویر خانهٔ قیمت ${PRODUCTS[c.index]}`);
    const inp = document.createElement('input');
    inp.type = 'text'; inp.inputMode = 'numeric'; inp.autocomplete = 'off';
    inp.setAttribute('aria-label', `قیمت ${PRODUCTS[c.index]}`);
    inp.placeholder = 'قیمت کامل (تومان) — خالی = بدون تغییر';
    inp.value = toPersianDigits(r.price || r.draft || '');
    const warn = document.createElement('div');
    warn.className = 'warn'; warn.textContent = r.note || '';
    inp.addEventListener('input', () => {
      r.source = 'manual';
      r.draft = inp.value;
      r.price = digitsOnly(inp.value);
      r.autoFilled = false;
      r.applied = null;
      // Keep malformed/incomplete text visible; applyCells validates the raw
      // draft rather than a sanitized substitute.
      r.note = 'ورود دستی است؛ تصویر خانه و ساختار قیمت را نیز تأیید کنید.';
      warn.textContent = r.note;
    });
    const review = document.createElement('label');
    review.className = 'cell-confirm';
    const reviewBox = document.createElement('input');
    reviewBox.type = 'checkbox';
    reviewBox.checked = r.reviewResolved === true;
    reviewBox.setAttribute('aria-label', `تأیید تصویر و ساختار قیمت ${PRODUCTS[c.index]}`);
    const reviewText = document.createElement('span');
    reviewText.textContent = 'تصویر خانه را دیده‌ام؛ جداکننده و دقیقاً سه صفر انتهایی را تأیید می‌کنم.';
    review.append(reviewBox, reviewText);
    reviewBox.addEventListener('change', () => {
      r.reviewResolved = reviewBox.checked;
      r.applied = null;
      r.evidence = {
        imageReviewed: reviewBox.checked,
        separator: reviewBox.checked ? 'confirmed' : 'missing',
        tailZeros: reviewBox.checked ? 'confirmed' : 'missing',
      };
      // Checking the crop is the only production path that can turn an OCR
      // leading-digit reading into a cell proposal. Geometry never does it alone.
      if (reviewBox.checked && r.source === 'ocr' && !r.price && r.raw) {
        const decision = sheetModule.decideCellPrice({
          text: r.raw, confidence: r.confidence, structure: r.structure,
          segmentation: r.segmentation,
          confirmation: { reviewResolved: true, evidence: r.evidence },
        });
        if (decision.price) {
          r.price = decision.price; r.draft = ''; r.autoFilled = true;
          inp.value = toPersianDigits(r.price);
        }
        r.note = decision.note; warn.textContent = r.note;
      } else if (!reviewBox.checked && r.autoFilled) {
        r.price = ''; r.draft = ''; r.autoFilled = false; inp.value = '';
      }
    });
    box.append(head, cv, inp, review, warn);
    host.append(box);
  });
}

async function runTable() {
  if (!photoFile) return;
  const btn = $('tableBtn');
  btn.disabled = true; show($('ocrError'), ''); $('cellResult').hidden = true;
  const box = $('ocrProgress'), bar = $('ocrBar'), st = $('ocrStatus');
  box.hidden = false; bar.style.width = '2%'; st.textContent = 'تشخیص جدول و برش خانه‌ها…';
  try {
    sheetModule ??= await import('./price-sheet.js');
    const ext = await sheetModule.extractCells(photoFile);
    cellData = {
      cells: ext.cells,
      rows: ext.cells.map(() => ({ price: '', draft: '', note: '', source: 'ocr', reviewResolved: false, evidence: {} })),
    };
    window.__hedayat.cells = cellData;
    // show the cropped cells immediately, then fill in proposals with the offline OCR engine
    renderCellRows(); $('cellResult').hidden = false;
    $('cellSummary').textContent = 'در حال خواندن اعداد…';
    ocrModule ??= await import('./ocr.js');
    window.__hedayat.ocr = ocrModule;
    const props = await sheetModule.readCells(ext.cells, ocrModule, ({ status, progress }) => {
      st.textContent = STATUS_FA[status] || status;
      bar.style.width = `${Math.max(2, Math.round((progress || 0) * 100))}%`;
    });
    props.forEach((p, i) => {
      cellData.rows[i] = { ...cellData.rows[i], ...p, draft: '', source: 'ocr', reviewResolved: false, evidence: {} };
    });
    renderCellRows();
    const filled = cellData.rows.filter((r) => r.price).length;
    const empties = cellData.cells.filter((c) => c.empty).length;
    $('cellSummary').textContent = `۲۴ خانه بریده شد؛ ${toPersianDigits(filled)} عدد پیشنهاد شد و ${toPersianDigits(empties)} خانه خالی/خط‌تیره است. هر عدد را با تصویر خانه مقایسه و در صورت نیاز اصلاح کنید.`;
  } catch (e) {
    show($('ocrError'), e && e.message ? e.message : String(e));
  } finally {
    box.hidden = true; btn.disabled = !photoFile;
  }
}

function applyCells() {
  if (!cellData) return;
  const pending = cellData.cells.map((c, i) => ({ c, r: cellData.rows[i] }))
    .filter(({ r }) => r.price || r.draft);
  if (!pending.length) { show($('ocrError'), 'هیچ قیمتی برای اعمال وجود ندارد.'); return; }
  const accepted = [];
  // Atomic: a single unreviewed/incomplete cell blocks the whole batch.
  for (const { c, r } of pending) {
    const source = r.source === 'manual' ? 'manual' : 'ocr';
    const value = source === 'manual' ? (r.draft ?? r.price) : r.price;
    const check = validatePriceSubmission({
      value, source, stage: 'apply', kind: 'cell', confidence: r.confidence,
      confirmed: true, reviewResolved: r.reviewResolved === true, evidence: r.evidence || {},
    });
    if (!check.ok) {
      show($('ocrError'), `خانهٔ ${toPersianDigits(c.index + 1)} اعمال نشد: ${check.note}`);
      return;
    }
    accepted.push({ c, r, price: check.price, provenance: {
      source, kind: 'cell', confidence: r.confidence, confirmed: true,
      reviewResolved: true, evidence: { ...(r.evidence || {}) },
    } });
  }
  show($('ocrError'), '');
  for (const { c, r, price, provenance } of accepted) {
    state.prices[c.index] = price;
    priceSources[c.index] = provenance;
    priceDrafts[c.index] = '';
    priceInputs[c.index].value = toPersianDigits(price);
    priceInputs[c.index].removeAttribute('aria-invalid');
    r.applied = {
      index: c.index, source: provenance.source, value: price,
      reviewResolved: true, evidence: { ...(r.evidence || {}) },
    };
  }
  scheduleRender();
  toast(`${toPersianDigits(accepted.length)} قیمت پس از بازبینی تصویر در فرم اعمال شد.`);
}

// ------------------------------------------------------------------ PWA
function setupPwa() {
  let updating = false;
  const chip = $('offlineChip');
  if (!('serviceWorker' in navigator)) {
    chip.textContent = 'این مرورگر حالت آفلاین را پشتیبانی نمی‌کند'; chip.className = 'chip chip-err'; return;
  }
  const markReady = () => { chip.textContent = 'آماده برای استفاده آفلاین'; chip.className = 'chip chip-ok'; };
  navigator.serviceWorker.register('service-worker.js', { updateViaCache: 'none' }).then((reg) => {
    if (navigator.serviceWorker.controller && reg.active) markReady();
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw?.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) {
          $('updateBar').hidden = false;
          $('updateBtn').onclick = () => { updating = true; nw.postMessage({ type: 'SKIP_WAITING' }); };
        }
      });
    });
  }).catch((e) => { chip.textContent = 'ثبت حالت آفلاین ناموفق بود'; chip.className = 'chip chip-err'; console.error(e); });
  navigator.serviceWorker.ready.then(markReady);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (updating) { location.reload(); return; }   // user accepted the update -> load the new version
    markReady();                                    // first install took control of the page
  });

  let deferred = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; $('installBtn').hidden = false; });
  $('installBtn').addEventListener('click', async () => {
    if (!deferred) return;
    deferred.prompt(); await deferred.userChoice; deferred = null; $('installBtn').hidden = true;
  });
  window.addEventListener('appinstalled', () => { $('installBtn').hidden = true; toast('برنامه نصب شد.'); });

  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (ios && !standalone) $('iosHint').hidden = false;
  $('iosHintClose').addEventListener('click', () => { $('iosHint').hidden = true; });
}

// ------------------------------------------------------------------ init
window.__hedayat = {
  state, lastDraw: null, ready: false, priceSources, priceDrafts,
  validateExport,
};

async function init() {
  buildPriceFields();
  fillDateSelects();
  $('fileInput').addEventListener('change', (e) => onFilePicked(e.target.files && e.target.files[0]));
  $('fileLabel').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } });
  $('ocrBtn').addEventListener('click', () => runOcr('gray'));
  $('ocrRetry').addEventListener('click', () => runOcr('binary'));
  $('ocrApply').addEventListener('click', applyOcr);
  $('tableBtn').addEventListener('click', runTable);
  $('cellApply').addEventListener('click', applyCells);
  $('cellDiscard').addEventListener('click', () => { cellData = null; $('cellResult').hidden = true; show($('ocrError'), ''); });
  $('ocrSequential').addEventListener('click', () => {
    ocrRows.forEach((r, i) => { r.product = i < PRODUCTS.length ? i : -1; });
    renderOcrRows();
    toast('ردیف‌ها به ترتیب به محصولات اختصاص یافتند؛ قبل از تأیید حتماً بررسی کنید.');
  });
  $('ocrDiscard').addEventListener('click', () => { ocrRows = []; $('ocrResult').hidden = true; show($('ocrError'), ''); });
  $('resetOriginal').addEventListener('click', () => setPrices(ORIGINAL_PRICES, 'original'));
  $('clearAll').addEventListener('click', () => setPrices(PRODUCTS.map(() => '')));
  $('btnJpg').addEventListener('click', exportJpg);
  $('btnPdf').addEventListener('click', exportPdf);
  $('btnShare').addEventListener('click', sharePoster);
  setupPwa();
  try {
    renderer = await createRenderer($('poster'));
    window.__hedayat.renderer = renderer;
    window.__hedayat.ready = true;
    scheduleRender();
  } catch (e) {
    show($('loadError'), `خطا در بارگذاری پوستر: ${e.message}`);
    ['btnJpg', 'btnPdf', 'btnShare'].forEach((id) => { $(id).disabled = true; });
  }
}
init();

