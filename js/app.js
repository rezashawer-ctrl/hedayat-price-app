import { PRODUCTS, ORIGINAL_PRICES } from './layout.js';
import { createRenderer } from './renderer.js';
import { digitsOnly, toPersianDigits, toLatinDigits } from './digits.js';
import { MONTHS, todayJalali, monthLength, formatJalali, isValid } from './jalali.js';
import { jpegToPdf } from './pdf.js';

const $ = (id) => document.getElementById(id);

const state = {
  prices: [...ORIGINAL_PRICES],
  date: todayJalali(),
};
let renderer = null;
let lastDraw = null;
let rafPending = false;
const STORAGE_KEY = 'hedayat-price-state-v1';

// Prices and date are kept in this device's browser storage so the next night starts from
// the last registered prices instead of the original poster.
function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (Array.isArray(data.prices) && data.prices.length === PRODUCTS.length) {
      state.prices = data.prices.map((v) => digitsOnly(v).slice(0, 10));
    }
    if (data.date && isValid(Number(data.date.y), Number(data.date.m), Number(data.date.d))) {
      state.date = { y: Number(data.date.y), m: Number(data.date.m), d: Number(data.date.d) };
    }
  } catch { /* storage unavailable or bad data: use defaults */ }
}
function persistState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ prices: state.prices, date: state.date }));
  } catch { /* storage unavailable: keep working without persistence */ }
}
loadSavedState();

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
const dateText = () => formatJalali(state.date);
const fileStem = () => `hedayat-price-${toLatinDigits(dateText()).replace(/\//g, '-')}`;

function scheduleRender() {
  persistState();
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
    input.placeholder = 'قیمت (تومان)';
    input.value = toPersianDigits(state.prices[i]);
    input.addEventListener('input', () => {
      const before = input.value.slice(0, input.selectionStart ?? input.value.length);
      const digitsBeforeCaret = digitsOnly(before).length;
      const d = digitsOnly(input.value).slice(0, 10);
      state.prices[i] = d;
      const shown = toPersianDigits(d);
      if (input.value !== shown) {
        input.value = shown;
        try { input.setSelectionRange(digitsBeforeCaret, digitsBeforeCaret); } catch { /* ignore */ }
      }
      scheduleRender();
    });
    wrap.append(label, input);
    host.append(wrap);
    priceInputs.push(input);
  });
}
function setPrices(arr) {
  arr.forEach((v, i) => { state.prices[i] = digitsOnly(v); priceInputs[i].value = toPersianDigits(state.prices[i]); });
  scheduleRender();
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

// ------------------------------------------------------------------ percent tools
function parsePercent(raw) {
  const s = toLatinDigits(raw).replace(/[٫،]/g, '.').replace(/[^0-9.]/g, '');
  if (!s || (s.match(/\./g) || []).length > 1) return NaN;
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
}
function scalePrices(prices, factor) {
  return prices.map((v) => {
    const d = digitsOnly(v);
    if (!d) return '';
    return String(Math.round(Number(d) * factor));
  });
}
let lastFocus = null;
function openModal(modalId, inputId, errorId) {
  lastFocus = document.activeElement;
  const m = $(modalId);
  show($(errorId), '');
  $(inputId).value = '';
  m.hidden = false;
  setTimeout(() => $(inputId).focus(), 0);
}
function closeModal(modalId) {
  $(modalId).hidden = true;
  if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
  lastFocus = null;
}
function applyIncrease() {
  const pct = parsePercent($('increasePercent').value);
  if (!(pct > 0 && pct <= 1000)) { show($('increaseError'), 'درصد را بزرگ‌تر از ۰ و حداکثر ۱۰۰۰ وارد کنید.'); return; }
  if (!state.prices.some((p) => digitsOnly(p))) { show($('increaseError'), 'هیچ قیمتی برای افزایش وجود ندارد.'); return; }
  setPrices(scalePrices(state.prices, 1 + pct / 100));
  closeModal('increaseModal');
  toast(`همهٔ قیمت‌ها ${toPersianDigits(String(pct))}٪ افزایش یافتند و ذخیره شدند.`);
}
async function applyDiscount() {
  const pct = parsePercent($('discountPercent').value);
  if (!(pct > 0 && pct <= 100)) { show($('discountError'), 'درصد تخفیف را بزرگ‌تر از ۰ و حداکثر ۱۰۰ وارد کنید.'); return; }
  if (!state.prices.some((p) => digitsOnly(p))) { show($('discountError'), 'هیچ قیمتی برای تخفیف وجود ندارد.'); return; }
  if (!renderer) { show($('discountError'), 'پوستر آماده نیست؛ دوباره تلاش کنید.'); return; }
  const btn = $('discountApply');
  btn.disabled = true;
  const discounted = scalePrices(state.prices, 1 - pct / 100);
  try {
    // Draw the discounted prices on the same canvas, export them, then put the real prices back.
    renderer.render({ prices: discounted, dateText: dateText() });
    const blob = await renderer.toJpegBlob(0.95);
    saveBlob(blob, 'خروجی تخفیف دار.jpg');
    closeModal('discountModal');
    toast(`خروجی تخفیف دار با ${toPersianDigits(String(pct))}٪ تخفیف ذخیره شد. قیمت‌های اصلی تغییر نکردند.`);
  } catch (e) {
    show($('discountError'), `خطا در ساخت تصویر تخفیف: ${e && e.message ? e.message : e}`);
  } finally {
    btn.disabled = false;
    lastDraw = renderer.render({ prices: state.prices, dateText: dateText() });
    window.__hedayat.lastDraw = lastDraw;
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
    inp.value = toPersianDigits(r.price);
    inp.addEventListener('input', () => { r.price = digitsOnly(inp.value); inp.value = toPersianDigits(r.price); });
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
  const chosen = ocrRows.filter((r) => r.product >= 0 && r.price);
  if (!chosen.length) { show($('ocrError'), 'هیچ ردیفی با محصول و قیمت انتخاب نشده است.'); return; }
  const seen = new Map();
  for (const r of chosen) {
    if (seen.has(r.product)) {
      show($('ocrError'), `برای «${PRODUCTS[r.product]}» بیش از یک ردیف انتخاب شده است؛ فقط یکی را نگه دارید.`);
      return;
    }
    seen.set(r.product, r.price);
  }
  show($('ocrError'), '');
  for (const [p, price] of seen) { state.prices[p] = price; priceInputs[p].value = toPersianDigits(price); }
  scheduleRender();
  toast(`${toPersianDigits(seen.size)} قیمت در فرم اعمال شد. پیش‌نمایش پوستر را بررسی کنید.`);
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
    inp.placeholder = 'قیمت (تومان) — خالی = بدون تغییر';
    inp.value = toPersianDigits(r.price);
    inp.addEventListener('input', () => {                 // manual correction always possible
      r.price = digitsOnly(inp.value).slice(0, 10);
      inp.value = toPersianDigits(r.price);
    });
    box.append(head, cv, inp);
    if (r.note) { const w = document.createElement('div'); w.className = 'warn'; w.textContent = r.note; box.append(w); }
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
    cellData = { cells: ext.cells, rows: ext.cells.map(() => ({ price: '', note: '' })) };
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
    props.forEach((p, i) => { cellData.rows[i].price = p.price; cellData.rows[i].note = p.note; });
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
  let n = 0;
  cellData.cells.forEach((c, i) => {
    const r = cellData.rows[i];
    if (!r.price) return;                                  // empty = leave the current value alone
    state.prices[c.index] = r.price; priceInputs[c.index].value = toPersianDigits(r.price); n++;
  });
  if (!n) { show($('ocrError'), 'هیچ قیمتی برای اعمال وجود ندارد.'); return; }
  show($('ocrError'), '');
  scheduleRender();
  toast(`${toPersianDigits(n)} قیمت در فرم اعمال شد. پیش‌نمایش پوستر را بررسی کنید.`);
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
window.__hedayat = { state, lastDraw: null, ready: false };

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
  $('resetOriginal').addEventListener('click', () => setPrices(ORIGINAL_PRICES));
  $('clearAll').addEventListener('click', () => setPrices(PRODUCTS.map(() => '')));
  $('btnJpg').addEventListener('click', exportJpg);
  $('btnPdf').addEventListener('click', exportPdf);
  $('btnShare').addEventListener('click', sharePoster);
  $('btnDiscount').addEventListener('click', () => openModal('discountModal', 'discountPercent', 'discountError'));
  $('discountCancel').addEventListener('click', () => closeModal('discountModal'));
  $('discountApply').addEventListener('click', applyDiscount);
  $('discountPercent').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyDiscount(); } });
  $('increaseBtn').addEventListener('click', () => openModal('increaseModal', 'increasePercent', 'increaseError'));
  $('increaseCancel').addEventListener('click', () => closeModal('increaseModal'));
  $('increaseApply').addEventListener('click', applyIncrease);
  $('increasePercent').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyIncrease(); } });
  $('increaseModal').addEventListener('click', (e) => { if (e.target === $('increaseModal')) closeModal('increaseModal'); });
  $('discountModal').addEventListener('click', (e) => { if (e.target === $('discountModal')) closeModal('discountModal'); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('increaseModal').hidden) closeModal('increaseModal');
    if (!$('discountModal').hidden) closeModal('discountModal');
  });
  setupPwa();
  try {
    renderer = await createRenderer($('poster'));
    window.__hedayat.renderer = renderer;
    window.__hedayat.ready = true;
    scheduleRender();
  } catch (e) {
    show($('loadError'), `خطا در بارگذاری پوستر: ${e.message}`);
    ['btnJpg', 'btnPdf', 'btnShare', 'btnDiscount'].forEach((id) => { $(id).disabled = true; });
  }
}
init();

