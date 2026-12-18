// Offline Persian OCR: Tesseract.js (WASM) + the Persian model (fas.traineddata.gz), both shipped
// inside this app (vendor/tesseract). Nothing is fetched from a CDN and no image leaves the device.
import { toLatinDigits } from './digits.js';
import { PRODUCTS } from './layout.js';
import { normalizeOcrPrice, validatePriceSubmission } from './price-validation.js';

const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
let tesseractPromise = null;
let workerPromise = null;
let progressCb = () => {};

function loadTesseractScript() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (!tesseractPromise) {
    tesseractPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = BASE + 'tesseract.min.js';
      s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('موتور OCR بارگذاری نشد')));
      s.onerror = () => { tesseractPromise = null; reject(new Error('فایل موتور OCR پیدا نشد (آفلاین بودن و نصب ناقص؟)')); };
      document.head.appendChild(s);
    });
  }
  return tesseractPromise;
}

async function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const T = await loadTesseractScript();
      return T.createWorker('fas', 1, {
        workerPath: BASE + 'worker.min.js',
        corePath: BASE + 'core',
        langPath: BASE + 'lang',
        gzip: false,              // model shipped uncompressed: avoids .gz / Content-Encoding pitfalls on some hosts & download managers
        cacheMethod: 'none',      // do not write anything to IndexedDB; the service worker cache is used instead
        workerBlobURL: false,
        logger: (m) => progressCb(m),
      });
    })().catch((e) => { workerPromise = null; throw e; });
  }
  return workerPromise;
}

/** Decode (honouring EXIF rotation), downscale/upscale and grayscale+stretch the photo for OCR. */
export async function prepareImage(file, mode = 'gray') {
  let bmp;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch (e) {
    throw new Error('این فرمت تصویر قابل خواندن نیست. JPEG، PNG یا WebP انتخاب کنید.');
  }
  const longSide = Math.max(bmp.width, bmp.height);
  const scale = longSide > 2600 ? 2600 / longSide : longSide < 1400 ? Math.min(2, 1400 / longSide) : 1;
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  const id = g.getImageData(0, 0, w, h);
  const d = id.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
    d[i] = d[i + 1] = d[i + 2] = y; hist[y]++;
  }
  // percentile contrast stretch (1%..99%)
  const total = w * h; let acc = 0, lo = 0, hi = 255;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= total * 0.01) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= total * 0.01) { hi = v; break; } }
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / span));
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  if (mode === 'binary') {
    // Otsu threshold: removes light-grey table rules / shading that touch the digits.
    const h2 = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 4) h2[d[i] | 0]++;
    let sum = 0; for (let v = 0; v < 256; v++) sum += v * h2[v];
    let wB = 0, sumB = 0, best = 0, thr = 128;
    for (let v = 0; v < 256; v++) {
      wB += h2[v]; if (!wB) continue;
      const wF = total - wB; if (!wF) break;
      sumB += v * h2[v];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = v; }
    }
    for (let i = 0; i < d.length; i += 4) { const v = d[i] > thr ? 255 : 0; d[i] = d[i + 1] = d[i + 2] = v; }
  }
  g.putImageData(id, 0, 0);
  return c;
}

/** Runs OCR. onProgress({status, progress 0..1}). Returns {text, lines:[{text,confidence}], confidence}. */
export async function recognize(file, onProgress = () => {}, mode = 'gray', psm = 3) {
  progressCb = (m) => onProgress({ status: m.status, progress: m.progress ?? 0 });
  onProgress({ status: 'preparing image', progress: 0 });
  const canvas = await prepareImage(file, mode);
  onProgress({ status: 'loading engine', progress: 0 });

  // Tesseract.js reports some init failures only as unhandled rejections / worker errors and
  // may never settle its own promise, so watch for those and for a global timeout.
  let onRej, timer;
  const watchdog = new Promise((_, reject) => {
    onRej = (ev) => { ev.preventDefault?.(); reject(new Error(String(ev.reason && ev.reason.message ? ev.reason.message : ev.reason || 'خطای نامشخص موتور OCR'))); };
    window.addEventListener('unhandledrejection', onRej);
    timer = setTimeout(() => reject(new Error('زمان پردازش OCR بیش از حد طول کشید')), 5 * 60 * 1000);
  });
  try {
    const data = await Promise.race([
      (async () => {
        const worker = await getWorker();
        await worker.setParameters({ tessedit_pageseg_mode: String(psm), preserve_interword_spaces: '1' });
        return (await worker.recognize(canvas)).data;
      })(),
      watchdog,
    ]);
    const lines = (data.lines || []).map((l) => ({ text: (l.text || '').trim(), confidence: l.confidence ?? 0 })).filter((l) => l.text);
    return { text: data.text || '', lines, confidence: data.confidence ?? 0 };
  } catch (e) {
    resetWorker();
    throw e;
  } finally {
    window.removeEventListener('unhandledrejection', onRej);
    clearTimeout(timer);
  }
}

/**
 * Reads many small single-line canvases (one per price cell) with the SAME offline Tesseract worker.
 * Digits only (Persian digits are accepted too). Returns [{text, confidence}] in input order.
 * Additive helper: recognize() above is unchanged.
 */
export async function recognizeCanvases(canvases, onProgress = () => {}) {
  const worker = await getWorker();
  await worker.setParameters({
    tessedit_pageseg_mode: '7',
    tessedit_char_whitelist: '0123456789۰۱۲۳۴۵۶۷۸۹',
    preserve_interword_spaces: '0',
  });
  const out = [];
  for (let i = 0; i < canvases.length; i++) {
    onProgress({ status: 'recognizing text', progress: i / canvases.length });
    if (!canvases[i]) { out.push({ text: '', confidence: 0 }); continue; }
    try {
      const { data } = await worker.recognize(canvases[i]);
      // Keep the OCR token intact for the shared validator. Stripping non-digits
      // here could turn junk or a malformed separator into a valid price.
      out.push({ text: toLatinDigits((data.text || '').trim()), confidence: data.confidence ?? 0 });
    } catch { out.push({ text: '', confidence: 0 }); }
  }
  await worker.setParameters({ tessedit_pageseg_mode: '3', tessedit_char_whitelist: '' }).catch(() => {});
  return out;
}

function resetWorker() {
  const p = workerPromise;
  workerPromise = null;
  p?.then((w) => w.terminate()).catch(() => {});
}

// ---------------------------------------------------------------- parsing

function normFa(s) {
  return toLatinDigits(s)
    .replace(/[يى]/g, 'ی')          // ي ى -> ی
    .replace(/ك/g, 'ک')                  // ك -> ک
    .replace(/[ۀة]/g, 'ه')          // ۀ ة -> ه
    .replace(/[أإآ]/g, 'ا')    // أ إ آ -> ا
    .replace(/ؤ/g, 'و')                  // ؤ -> و
    .replace(/[​-‏‪-‮]/g, '')  // ZWNJ & bidi marks
    .replace(/[ً-ْـ]/g, '')         // harakat, tatweel
    .replace(/[0-9]/g, ' ')
    .replace(/[^؀-ۿa-zA-Z\s]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function lev1(a, b) { // true when edit distance <= 1
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (a.length < b.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

const PRODUCT_TOKENS = PRODUCTS.map((p) => normFa(p).split(' ').filter(Boolean));

function similarity(lineTokens, prodTokens) {
  if (!lineTokens.length) return 0;
  const used = new Set();
  let matched = 0;
  for (const pt of prodTokens) {
    const k = lineTokens.findIndex((lt, i) => !used.has(i) && (lt === pt || (pt.length >= 4 && lt.length >= 4 && lev1(lt, pt))));
    if (k >= 0) { used.add(k); matched++; }
  }
  return (2 * matched) / (lineTokens.length + prodTokens.length);
}

function numericToken(token) {
  // Tesseract often attaches the currency unit to the amount. Only this known
  // unit is removable; arbitrary adjacent letters remain invalid.
  return toLatinDigits(token).trim().replace(/(?:تومان|تومن)$/, '').trim();
}

function parsePriceToken(token) {
  const raw = numericToken(token);
  if (!raw || !/^[0-9.,٬،٫\s\-/]+$/.test(raw)) return null;
  let digits = raw;
  if (!/^\d+$/.test(raw)) {
    // Spaces are accepted only as an explicit three-digit grouping. A sequence
    // such as "298 000 00" is rejected as a whole, never truncated to 298000.
    const spaced = /^(\d{1,3})(?: (\d{3})){1,2}$/.exec(raw);
    const grouped = /^(\d{1,3})([.,٬،٫])(\d{3})(?:\2(\d{3}))?$/.exec(raw);
    if (spaced) digits = raw.replace(/ /g, '');
    else if (grouped) digits = grouped[1] + grouped[3] + (grouped[4] || '');
    else return null;
  }
  return normalizeOcrPrice(digits);
}

/** Finds one unambiguous, complete price in a line. Returns {digits, note} or null. */
export function extractPrice(text) {
  const t = toLatinDigits(text)
    .replace(/\d+\s*(?:کیلوگرمی|کیلوگرم|کیلویی|کیلو|گرمی|گرم|عددی|بسته)/g, ' '); // weights/pack sizes
  // Validate maximal numeric tokens, not substrings. Thus abc298000xyz,
  // 298,000abc, 298,000,00 and 298,000/ cannot yield a partial valid price.
  const words = t.split(/\s+/).filter(Boolean);
  const candidates = [];
  for (let i = 0; i < words.length;) {
    const numeric = /^[0-9.,٬،٫\-/]+$/.test(numericToken(words[i]));
    if (!numeric) { i++; continue; }
    let end = i + 1;
    while (end < words.length && /^[0-9.,٬،٫\-/]+$/.test(numericToken(words[end]))) end++;
    const value = parsePriceToken(words.slice(i, end).join(' '));
    if (value) candidates.push(value);
    i = end;
  }
  // Multiple numeric amounts in one OCR line are ambiguous; do not guess which
  // one belongs to the product. Dates and short fragments simply yield no candidate.
  if (candidates.length !== 1) return null;
  return {
    digits: candidates[0],
    note: 'عدد کامل از متن OCR استخراج شد؛ پیش از اعمال، رقم‌ها را با تصویر تطبیق دهید.',
  };
}

/**
 * Turns OCR lines into proposed rows: {lineText, price, note, product (index or -1), score}.
 * Product assignment is only a PROPOSAL; the user confirms before anything is applied.
 */
export function proposeRows(lines) {
  const rows = [];
  for (const l of lines) {
    const p = extractPrice(l.text);
    if (!p) continue;
    const check = validatePriceSubmission({
      value: p.digits,
      source: 'ocr',
      stage: 'proposal',
      confidence: l.confidence,
    });
    rows.push({
      lineText: l.text,
      price: check.ok ? check.price : '',
      note: check.ok ? p.note : check.note,
      confidence: l.confidence,
      source: 'ocr',
      reviewResolved: false,
      evidence: {},
      product: -1,
      score: 0,
    });
  }
  // greedy unique assignment by similarity
  const cand = [];
  rows.forEach((r, ri) => {
    const lt = normFa(r.lineText).split(' ').filter(Boolean);
    PRODUCT_TOKENS.forEach((pt, pi) => { const s = similarity(lt, pt); if (s >= 0.6) cand.push({ ri, pi, s }); });
  });
  cand.sort((a, b) => b.s - a.s);
  const usedR = new Set(), usedP = new Set();
  for (const c of cand) {
    if (usedR.has(c.ri) || usedP.has(c.pi)) continue;
    usedR.add(c.ri); usedP.add(c.pi);
    rows[c.ri].product = c.pi; rows[c.ri].score = c.s;
  }
  return rows;
}
