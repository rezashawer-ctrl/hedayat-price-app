// Shared, pure price-safety rules for OCR proposals, human corrections and exports.
// The automatic OCR path is intentionally narrower than a deliberate manual entry.
import { toLatinDigits } from './digits.js';

export const MIN_OCR_CONFIDENCE = 65;

/** Tesseract confidence must be a finite number in its documented 0..100 range. */
export function isValidConfidence(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

export function hasOcrConfidence(value) {
  return isValidConfidence(value) && value >= MIN_OCR_CONFIDENCE;
}

/**
 * Canonical automatic-OCR amount. General OCR may read an explicit 6..9 digit
 * amount; a handwritten table cell must be exactly three figures followed by 000.
 * No punctuation is removed here: malformed input must not become valid by cleanup.
 */
export function normalizeOcrPrice(value, kind = 'general') {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const raw = toLatinDigits(value).trim();
  if (!/^[1-9]\d{5,8}$/.test(raw)) return null;
  if (kind === 'cell' && !/^[1-9]\d{2}000$/.test(raw)) return null;
  if (kind !== 'general' && kind !== 'cell') return null;
  return raw;
}

/**
 * Parse a deliberate human entry without repairing malformed groups. Separators
 * are display/input syntax only; the returned value is always separator-free.
 * Empty is handled by the caller (an empty capsule is allowed, an empty price is not).
 */
export function normalizeManualPrice(value, kind = 'general') {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  let raw = toLatinDigits(value).trim();
  raw = raw.replace(/\s*تومان\s*$/, '').trim();
  let digits = raw;
  if (!/^\d+$/.test(raw)) {
    // One or two explicit three-digit groups; the same separator must be used.
    const spaced = /^(\d{1,3})(?: (\d{3})){1,2}$/.exec(raw);
    const grouped = /^(\d{1,3})([.,٬،٫])(\d{3})(?:\2(\d{3}))?$/.exec(raw);
    if (spaced) digits = raw.replace(/ /g, '');
    else if (grouped) digits = grouped[1] + grouped[3] + (grouped[4] || '');
    else return null;
  }
  return normalizeOcrPrice(digits, kind);
}

const FAILURES = {
  confidence: 'اطمینان OCR پایین، نامعتبر یا خارج از بازه است؛ قیمت خودکار پیشنهاد یا اعمال نشد.',
  incomplete: 'قیمت ساختار کامل و معتبر ندارد؛ رقم‌های ناقص یا گروه‌بندی نادرست پذیرفته نمی‌شود.',
  confirmation: 'قیمت پیش از تأیید صریح کاربر قابل اعمال نیست.',
  review: 'بازبینی تصویر و تأیید جداکننده/صفرهای انتهایی هنوز تکمیل نشده است.',
  source: 'منبع یا مرحلهٔ اعتبارسنجی قیمت نامعتبر است.',
};

function hasCellEvidence(evidence) {
  return evidence?.imageReviewed === true &&
    evidence?.separator === 'confirmed' &&
    evidence?.tailZeros === 'confirmed';
}

/**
 * Single entry point for the common price law.
 *
 * proposal: automatic OCR only; strict numeric confidence and strict amount.
 * apply:    explicit human confirmation and completed review are mandatory.
 *           source="ocr" rechecks confidence and image evidence; source="manual"
 *           is a deliberate human entry and never inherits an OCR guess.
 * kind="cell" additionally requires human image evidence for the separator and
 * exactly three tail zeros. Geometry alone can never supply that evidence.
 */
export function validatePriceSubmission({
  value,
  source = 'ocr',
  stage = 'proposal',
  kind = 'general',
  confidence,
  confirmed = false,
  reviewResolved = false,
  evidence = {},
} = {}) {
  const fail = (code) => ({ ok: false, price: '', code, note: FAILURES[code] || FAILURES.source });
  if (!['general', 'cell'].includes(kind)) return fail('source');

  if (stage === 'proposal') {
    if (source !== 'ocr') return fail('source');
    if (!hasOcrConfidence(confidence)) return fail('confidence');
    if (kind === 'cell' && (reviewResolved !== true || !hasCellEvidence(evidence))) return fail('review');
    const price = normalizeOcrPrice(value, kind);
    return price
      ? { ok: true, price, code: 'ok', note: 'پیشنهاد OCR معتبر است؛ پیش از اعمال، تأیید کاربر لازم است.' }
      : fail('incomplete');
  }

  if (stage !== 'apply' || !['ocr', 'manual', 'original'].includes(source)) return fail('source');
  if (confirmed !== true) return fail('confirmation');
  if (reviewResolved !== true) return fail('review');

  if (source === 'ocr') {
    // Do not let a later apply button bypass the confidence gate at proposal time.
    if (!hasOcrConfidence(confidence)) return fail('confidence');
    if (evidence?.imageReviewed !== true) return fail('review');
    if (kind === 'cell' && !hasCellEvidence(evidence)) return fail('review');
  } else if (kind === 'cell' && !hasCellEvidence(evidence)) {
    // Even a manually typed cell price needs the writer's separator/tail zeros
    // to be checked against the actual crop, not inferred from component count.
    return fail('review');
  }

  const price = source === 'ocr'
    ? normalizeOcrPrice(value, kind)
    : normalizeManualPrice(value, kind);
  return price
    ? { ok: true, price, code: 'ok', note: 'قیمت پس از تأیید صریح کاربر معتبر شد.' }
    : fail('incomplete');
}
