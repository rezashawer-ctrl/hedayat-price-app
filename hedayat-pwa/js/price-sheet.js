// Browser glue for the "photo of the handwritten table" flow:
//   photo -> grayscale -> table detection + perspective fix -> 24 price cells -> per-cell reading.
// Everything runs on-device; nothing is uploaded. The reading step proposes numbers only; the UI
// shows each cell's crop next to the proposal and the user confirms/corrects before anything is applied.
import { grayFromCanvas, rectifyTable } from './table-detect.js';
import { extractPriceCells, leadingImage } from './cell-cut.js';
import { toLatinDigits } from './digits.js';
import { validatePriceSubmission } from './price-validation.js';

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
 * Decide whether a segmented cell is safe to propose as a complete price.
 * The expected handwriting is exactly 3 leading figures + separator + 3 tail zeros.
 * Fail closed: uncertain structure, segmentation flags, or weak OCR confidence => review.
 */
export function decideCellPrice({ text = '', confidence, structure = {}, segmentation = {}, confirmation = {} }) {
  // Do not sanitize arbitrary OCR text into digits: x7-0x2 is not 702.
  const digits = toLatinDigits(text).trim();
  const flags = Array.isArray(segmentation.flags) ? segmentation.flags : [];
  const review = segmentation.needsReview === true || flags.length > 0;
  const completeStructure = structure.leading === 3 && structure.comma === true && structure.tailZeros === 3;
  const validOCR = /^\d{3}$/.test(digits);
  const evidence = confirmation.evidence || {
    imageReviewed: confirmation.imageReviewed === true,
    separator: confirmation.separatorConfirmed === true ? 'confirmed' : 'missing',
    tailZeros: confirmation.tailZerosConfirmed === true ? 'confirmed' : 'missing',
  };

  if (!validOCR) {
    return { price: '', note: 'سه رقم ابتدایی با اطمینان کافی خوانده نشد؛ لطفاً قیمت را از روی تصویر وارد کنید.' };
  }
  if (!completeStructure) {
    return { price: '', note: 'ساختار قیمت کامل نیست؛ جداکننده و دقیقاً سه صفر انتهایی باید از روی تصویر بازبینی شوند.' };
  }
  if (review) {
    return { price: '', note: 'قطعه‌بندی این خانه دارای هشدار است؛ پیشنهاد خودکار متوقف شد و بازبینی لازم است.' };
  }
  const check = validatePriceSubmission({
    value: digits + '000', source: 'ocr', stage: 'proposal', kind: 'cell', confidence,
    reviewResolved: confirmation.reviewResolved === true,
    evidence,
  });
  return check.ok
    ? { price: check.price, note: 'خوانش سه رقم و بازبینی تصویر تأیید شد؛ پیش از اعمال، قیمت را با تصویر مقایسه کنید.' }
    : { price: '', note: check.note };
}

/**
 * Step 2: proposes a price for every cell using the offline Tesseract worker.
 * Incomplete or uncertain prices are never expanded to thousands automatically.
 */
export async function readCells(cells, ocrModule, onProgress = () => {}) {
  const jobs = cells.map((c) => (c.empty ? null : leadingImage(c.image, c.seg)));
  const canv = jobs.map((j) => (j ? readerCanvas(j) : null));
  const read = await ocrModule.recognizeCanvases(canv, onProgress);
  return cells.map((c, i) => {
    const r = read[i] || { text: '', confidence: 0 };
    let decision = { price: '', note: '' };
    if (c.empty) {
      decision.note = c.emptyReason === 'dash' ? 'در عکس خط تیره یا خالی است؛ قیمتی ثبت نشد.' : 'خانه خالی است.';
    } else {
      decision = decideCellPrice({
        text: r.text,
        confidence: r.confidence,
        structure: c.structure,
        segmentation: c.seg,
        confirmation: c.confirmation || {},
      });
    }
    return {
      index: c.index, price: decision.price, note: decision.note,
      confidence: r.confidence, raw: r.text || '', source: 'ocr',
      structure: c.structure || {}, segmentation: c.seg || {},
      reviewResolved: false, evidence: {},
    };
  });
}
