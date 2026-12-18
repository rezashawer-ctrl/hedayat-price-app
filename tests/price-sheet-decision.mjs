import assert from 'node:assert/strict';
import { decideCellPrice } from '../js/price-sheet.js';
import { validatePriceSubmission } from '../js/price-validation.js';

let assertions = 0;
const equal = (actual, expected, message) => { assertions++; assert.equal(actual, expected, message); };
const ok = (value, message) => { assertions++; assert.ok(value, message); };

const complete = {
  leading: 3, comma: true, tailZeros: 3,
  separatorStatus: 'heuristic', tailZerosStatus: 'heuristic',
};
const clean = { needsReview: false, flags: [] };
const evidence = { imageReviewed: true, separator: 'confirmed', tailZeros: 'confirmed' };
const human = { reviewResolved: true, evidence };
const decide = (overrides = {}) => decideCellPrice({
  text: '702', confidence: 90, structure: complete, segmentation: clean, ...overrides,
});

// Geometry/component counts alone never produce an automatic price.
equal(decide().price, '', 'heuristic structure without human image review is not a proposal');
equal(decide({ structure: { ...complete, separatorStatus: 'confirmed' } }).price, '',
  'an injected confirmed label without evidence is not sufficient');
equal(decide({ confirmation: human }).price, '702000', 'human crop review plus valid OCR can propose');
equal(decide({ text: '۷۰۲', confirmation: human }).price, '702000', 'Persian leading digits normalize');
equal(decide({ text: '٧٠٢', confirmation: human }).price, '702000', 'Arabic-Indic leading digits normalize');

for (const tailZeros of [0, 1, 2, 4]) {
  equal(decide({ structure: { ...complete, tailZeros }, confirmation: human }).price, '',
    `tailZeros=${tailZeros} must not produce an automatic price`);
}
for (const leading of [0, 1, 2, 4, 6]) {
  equal(decide({ structure: { ...complete, leading }, confirmation: human }).price, '',
    `leading=${leading} must not produce an automatic price`);
}
equal(decide({ structure: { ...complete, comma: false }, confirmation: human }).price, '');
for (const separatorStatus of ['heuristic', 'inferred', 'ambiguous', 'missing', undefined]) {
  // Even a geometry status is only a hint; without human evidence it fails.
  equal(decide({ structure: { ...complete, separatorStatus } }).price, '',
    `separatorStatus=${separatorStatus} must not auto-approve`);
}
for (const confidence of [undefined, null, NaN, Infinity, '90', '', true, false, [], [90], -1, 101, 64.99]) {
  equal(decide({ confidence, confirmation: human }).price, '',
    `invalid/low confidence=${String(confidence)} must fail closed`);
}
equal(decide({ confidence: 65, confirmation: human }).price, '702000');
equal(decide({ confidence: 100, confirmation: human }).price, '702000');
for (const text of ['70', '7020', '702000', '702,000', 'x7-0x2', '７０２']) {
  equal(decide({ text, confirmation: human }).price, '', `malformed leading OCR rejected: ${text}`);
}
equal(decide({ segmentation: { needsReview: true, flags: [] }, confirmation: human }).price, '');
equal(decide({ segmentation: { needsReview: false, flags: ['split-glued'] }, confirmation: human }).price, '');
equal(decide({ segmentation: { needsReview: false, flags: ['merged-fragments'] }, confirmation: human }).price, '');
for (const missing of ['imageReviewed', 'separator', 'tailZeros']) {
  const incompleteEvidence = { ...evidence, [missing]: missing === 'imageReviewed' ? false : 'missing' };
  equal(decide({ confirmation: { reviewResolved: true, evidence: incompleteEvidence } }).price, '',
    `missing cell evidence ${missing} fails closed`);
}
equal(decide({ confirmation: { reviewResolved: false, evidence } }).price, '');

// Apply is a second gate: a proposal-time check cannot be bypassed later.
const applyBase = {
  value: '702000', source: 'ocr', stage: 'apply', kind: 'cell', confidence: 90,
  confirmed: true, reviewResolved: true, evidence,
};
equal(validatePriceSubmission(applyBase).price, '702000');
for (const confidence of [undefined, null, '90', 64.99, 101, NaN]) {
  equal(validatePriceSubmission({ ...applyBase, confidence }).ok, false, `cell apply confidence ${String(confidence)}`);
}
equal(validatePriceSubmission({ ...applyBase, confirmed: false }).code, 'confirmation');
equal(validatePriceSubmission({ ...applyBase, reviewResolved: false }).code, 'review');
equal(validatePriceSubmission({ ...applyBase, evidence: {} }).code, 'review');
for (const value of ['702', '70', '7020', '702000000', '702,00', '702,0000']) {
  equal(validatePriceSubmission({ ...applyBase, value }).ok, false, `cell apply malformed ${value}`);
}
// A human may correct a cell manually, but still must inspect the actual crop.
equal(validatePriceSubmission({
  value: '۷۰۲٬۰۰۰', source: 'manual', stage: 'apply', kind: 'cell',
  confirmed: true, reviewResolved: true, evidence,
}).price, '702000');
equal(validatePriceSubmission({
  value: '702000', source: 'manual', stage: 'apply', kind: 'cell',
  confirmed: true, reviewResolved: true, evidence: {},
}).code, 'review');
ok(true, 'cell decision and apply scenarios executed');

console.log(`price-sheet-decision: ${assertions} assertions passed`);
