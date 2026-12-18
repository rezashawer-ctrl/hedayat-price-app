import assert from 'node:assert/strict';
import { extractPrice, proposeRows } from '../js/ocr.js';
import { formatPrice } from '../js/digits.js';
import {
  hasOcrConfidence,
  normalizeManualPrice,
  normalizeOcrPrice,
  validatePriceSubmission,
} from '../js/price-validation.js';

let assertions = 0;
const equal = (actual, expected, message) => { assertions++; assert.equal(actual, expected, message); };
const deepEqual = (actual, expected, message) => { assertions++; assert.deepEqual(actual, expected, message); };
const ok = (value, message) => { assertions++; assert.ok(value, message); };

// Incomplete OCR fragments must never be expanded or accepted as prices.
const rejected = [
  '298', '۲۹۸', '298,00', '۲۹۸٬۰۰', '298,0000', '۲۹۸٬۰۰۰۰',
  '1234', '12345', '1234567890', '۱۲۳۴۵۶۷۸۹۰',
  '298,000,00', '298,000,0000', '298,000,', '298,000/',
  'abc298000xyz', '298,000abc', '298 000 00', '298000 299000',
  '1405/09/26', '۱۴۰۵/۰۹/۲۶', '000000', '٠298000',
];
for (const value of rejected) {
  equal(extractPrice(value), null, `incomplete/malformed value rejected: ${value}`);
}

const accepted = new Map([
  ['قیمت ۲۹۸٬۰۰۰', '298000'],
  ['قیمت 298000', '298000'],
  ['۲۹۸۰۰۰', '298000'],
  ['٢٩٨٬٠٠٠', '298000'],
  ['298,000', '298000'],
  ['298 000', '298000'],
  ['298000تومان', '298000'],
  ['1234567', '1234567'],
  ['123456789', '123456789'],
  ['1,234,567', '1234567'],
]);
for (const [text, digits] of accepted) equal(extractPrice(text)?.digits, digits, `complete value accepted: ${text}`);
deepEqual(extractPrice('قیمت ۲۹۸٬۰۰۰'), {
  digits: '298000',
  note: 'عدد کامل از متن OCR استخراج شد؛ پیش از اعمال، رقم‌ها را با تصویر تطبیق دهید.',
});

// Confidence is a number, not a coercible value. Missing/invalid/low values fail closed.
const invalidConfidence = [undefined, null, NaN, Infinity, -Infinity, '85', '', true, false, [], [85], {}, -1, 101, 64.99];
for (const confidence of invalidConfidence) {
  const rows = proposeRows([{ text: 'مرغ ۲۹۸٬۰۰۰', confidence }]);
  equal(rows.length, 1, `row retained for review: ${String(confidence)}`);
  equal(rows[0].price, '', `invalid/low confidence cannot propose: ${String(confidence)}`);
  equal(hasOcrConfidence(confidence), false, `confidence predicate: ${String(confidence)}`);
}
for (const confidence of [65, 85, 100]) {
  const rows = proposeRows([{ text: 'مرغ ۲۹۸٬۰۰۰', confidence }]);
  equal(rows[0].price, '298000', `numeric confidence ${confidence} can propose`);
  equal(rows[0].source, 'ocr');
}
const low = proposeRows([{ text: 'مرغ ۲۹۸٬۰۰۰', confidence: 0 }]);
ok(low[0].note.includes('اطمینان OCR پایین'), 'low confidence explains manual review');

// The same law is enforced again at apply/export time, not only in proposeRows.
const applyBase = {
  value: '298000', source: 'ocr', stage: 'apply', kind: 'general', confidence: 85,
  confirmed: true, reviewResolved: true, evidence: { imageReviewed: true },
};
equal(validatePriceSubmission(applyBase).price, '298000');
for (const confidence of invalidConfidence) {
  equal(validatePriceSubmission({ ...applyBase, confidence }).ok, false, `apply rejects confidence ${String(confidence)}`);
}
equal(validatePriceSubmission({ ...applyBase, confirmed: false }).code, 'confirmation');
equal(validatePriceSubmission({ ...applyBase, reviewResolved: false }).code, 'review');
equal(validatePriceSubmission({ ...applyBase, evidence: {} }).code, 'review');
equal(validatePriceSubmission({ ...applyBase, value: '298' }).code, 'incomplete');
equal(validatePriceSubmission({ ...applyBase, value: '298,0000' }).code, 'incomplete');

// Deliberate manual entry is separate provenance and never multiplies fragments.
equal(normalizeOcrPrice('۲۹۸٬۰۰۰'), null, 'OCR normalizer does not strip separators');
equal(normalizeOcrPrice('۲۹۸۰۰۰'), '298000');
equal(normalizeManualPrice('۲۹۸٬۰۰۰'), '298000');
equal(normalizeManualPrice('298,000'), '298000');
equal(normalizeManualPrice('702,000 تومان'), '702000');
equal(normalizeManualPrice('298 000'), '298000');
equal(formatPrice('298000'), '۲۹۸.۰۰۰');
for (const value of ['۲۹۸٬۰۰', '298,0000', 'abc298000']) {
  equal(formatPrice(value), '', `renderer refuses malformed price: ${value}`);
}
for (const value of ['298', '۲۹۸', '298,00', '298,0000', '1234', '12345', '1234567890', 'abc298000']) {
  equal(normalizeManualPrice(value), null, `manual malformed value rejected: ${value}`);
  equal(validatePriceSubmission({
    value, source: 'manual', stage: 'apply', kind: 'general', confirmed: true, reviewResolved: true,
  }).ok, false, `manual apply rejected: ${value}`);
}
equal(validatePriceSubmission({
  value: '۲۹۸٬۰۰۰', source: 'manual', stage: 'apply', kind: 'general', confirmed: true, reviewResolved: true,
}).price, '298000');

console.log(`ocr-price-safety: ${assertions} assertions passed`);
