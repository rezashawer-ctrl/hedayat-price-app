// Browser glue for the "photo of the handwritten table" flow:
//   photo -> grayscale -> table detection + perspective fix -> 24 price cells -> per-cell reading.
// Everything runs on-device; nothing is uploaded. The reading step proposes numbers only; the UI
// shows each cell's crop next to the proposal and the user confirms/corrects before anything is applied.
import { grayFromCanvas, rectifyTable } from './table-detect.js';
import { extractPriceCells, leadingImage } from './cell-cut.js';

const MAX_DECODE = 2400;

async function decodeToCanvas(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new Error('این فرمت تصویر قابل خواندن نیست. JPEG، PNG یا WebP انتخاب کنید.'); }
  const long = Math.max(bmp.width, bmp.height);
  const s = long > MAX_DECODE ? MAX_DECODE / long : 1;
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c;
}

export function grayToCanvas(img, scale = 1) {
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const g = c.getContext('2d');
  const id = g.createImageData(img.width, img.height);
  for (let i = 0, j = 0; i < img.data.length; i++, j += 4) { id.data[j] = id.data[j + 1] = id.data[j + 2] = img.data[i]; id.data[j + 3] = 255; }
  g.putImageData(id, 0, 0);
  if (scale === 1) return c;
  const o = document.createElement('canvas');
  o.width = Math.round(img.width * scale); o.height = Math.round(img.height * scale);
  const og = o.getContext('2d'); og.imageSmoothingQuality = 'high'; og.drawImage(c, 0, 0, o.width, o.height);
  return o;
}

/** Image to feed the reader: tall enough for Tesseract's line model and with a white margin. */
function readerCanvas(img, targetH = 56) {
  const c = grayToCanvas(img);
  const s = Math.max(1, targetH / img.height);
  if (s === 1) return c;
  const o = document.createElement('canvas');
  o.width = Math.round(img.width * s); o.height = Math.round(img.height * s);
  const g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, o.width, o.height);
  return o;
}

/**
 * Step 1 (no OCR): finds the table and returns the 24 cells.
 * Returns {cells:[{index, image(gray), thumb(canvas), seg, empty, emptyReason, structure}], rectified, info}.
 * Throws an Error with a Persian message if the table / grid could not be found.
 */
export async function extractCells(file, opts = {}) {
  const canvas = await decodeToCanvas(file);
  const gray = grayFromCanvas(canvas);
  const R = rectifyTable(gray, { quad: opts.quad });
  const X = extractPriceCells(R.rectified);
  const cells = X.cells.map((c) => ({
    index: c.index, image: c.image, seg: c.seg, empty: c.seg.empty, emptyReason: c.seg.emptyReason, structure: c.seg.structure,
    thumb: grayToCanvas(c.image, 2),
  }));
  return { cells, rectified: R.rectified, quad: R.quad, scale: R.scale, info: X.info };
}

/**
 * Pure decision for one cell: should OCR propose a price, or ask for human confirmation?
 * A price is proposed ONLY when:
 *   - the number of read digits equals the number of written figures found by segmentation, AND
 *   - the OCR confidence is at least minConfidence (default 65: conservative, because Tesseract's
 *     confidence is not calibrated for handwriting).
 * Otherwise the price stays empty and the cell is marked "needs human confirmation".
 */
export function needsReviewForSeparator(st = {}) {
  if (st.separator === 'ambiguous' || st.grouping === 'ambiguous' || st.grouping === 'invalid') return 'ساختار جداکننده یا گروه‌بندی سه‌رقمی مبهم است؛ نیاز به تأیید انسانی دارد.';
  if (st.separator === 'confirmed' && st.tailZeros > 0 && st.tailZeros !== 3) return 'گروه صفرهای انتها کامل نیست؛ نیاز به تأیید انسانی دارد.';
  if (st.separator === 'absent' && st.tailZeros > 0 && st.tailZeros !== 3) return 'صفرهای انتها کامل نیست؛ نیاز به تأیید انسانی دارد.';
  return '';
}

export function decideCellPrice(c, r, minConfidence = 65) {
  const st0 = c.structure || {};
  const st = {
    ...st0,
    separator: st0.separator ?? (st0.comma ? 'confirmed' : 'absent'),
    grouping: st0.grouping ?? (st0.comma ? 'three-digit' : 'none'),
    tailComplete: st0.tailComplete ?? (st0.tailZeros >= 3),
  };
  const text = r.text || '';
  const conf = Math.round(r.confidence || 0);
  if (c.empty) return { price: '', note: c.emptyReason === 'dash' ? 'در عکس خط تیره یا خالی است؛ قیمتی ثبت نشد.' : 'خانه خالی است.' };
  if (!text) return { price: '', note: 'عدد خوانده نشد؛ نیاز به تأیید انسانی دارد.' };
  if (c.needsReview || (c.seg && c.seg.needsReview) || (c.flags || []).includes('review')) return { price: '', note: 'این خانه علامت نیاز به بازبینی دارد؛ نیاز به تأیید انسانی دارد.' };
  const sepNote = needsReviewForSeparator(st);
  if (sepNote) return { price: '', note: sepNote };
  if (st.leading && text.length !== st.leading) return { price: '', note: `تعداد رقم‌های خوانده‌شده (${text.length}) با شکل نوشته‌شده (${st.leading} رقم) نمی‌خواند؛ نیاز به تأیید انسانی دارد.` };
  if ((r.confidence || 0) < minConfidence) return { price: '', note: `اطمینان OCR کم است (${conf}٪)؛ نیاز به تأیید انسانی دارد.` };
  const tail = st.tailZeros > 0 ? '0'.repeat(Number(st.tailZeros)) : '';
  if (st.separator === 'confirmed' && st.tailZeros >= 3) return { price: text + tail, note: `پیشنهاد OCR (اطمینان ${conf}٪)؛ با تصویر خانه مقایسه کنید.` };
  if (st.separator === 'absent' && st.tailZeros >= 3) return { price: text + tail, note: `پیشنهاد OCR (اطمینان ${conf}٪)؛ جداکننده تشخیص داده نشد؛ با تصویر خانه مقایسه کنید.` };
  const noSep = st.separator === "absent" ? "جداکننده تشخیص داده نشد؛ " : "";
  return { price: text, note: `پیشنهاد OCR (اطمینان ${conf}٪)؛ ${noSep}ساختار «،۰۰۰» تشخیص داده نشد؛ بررسی کنید.` };
}

/**
 * Step 2: proposes a price for every cell using the offline Tesseract worker on the cleaned figures.
 * The expected written form in the company sheet is "three figures + ,000" (e.g. ۷۰۲,۰۰۰).
 * See decideCellPrice for the strict rule; nothing is applied automatically.
 */
export async function readCells(cells, ocrModule, onProgress = () => {}, opts = {}) {
  const minConfidence = opts.minConfidence ?? 65;
  const jobs = cells.map((c) => (c.empty ? null : leadingImage(c.image, c.seg)));
  const canv = jobs.map((j) => (j ? readerCanvas(j) : null));
  const read = await ocrModule.recognizeCanvases(canv, onProgress);
  return cells.map((c, i) => {
    const r = read[i];
    const d = decideCellPrice(c, r, minConfidence);
    return { index: c.index, price: d.price, note: d.note, confidence: r.confidence, raw: r.text };
  });
}
