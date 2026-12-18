import assert from 'node:assert/strict';
import { decideCellPrice } from '../js/price-sheet.js';

const complete = { leading: 3, comma: true, tailZeros: 3, separatorStatus: 'confirmed' };
const clean = { needsReview: false, flags: [] };
const decide = (overrides = {}) => decideCellPrice({
  text: '702',
  confidence: 90,
  structure: complete,
  segmentation: clean,
  ...overrides,
});

assert.deepEqual(decide(), {
  price: '702000',
  note: 'ساختار کامل و خوانش سه رقم تأیید شد؛ قیمت پیشنهادی را با تصویر مقایسه کنید.',
});

for (const tailZeros of [0, 1, 2, 4]) {
  assert.equal(decide({ structure: { ...complete, tailZeros } }).price, '',
    `tailZeros=${tailZeros} must not produce an automatic price`);
}
assert.equal(decide({ structure: { ...complete, comma: false } }).price, '');
for (const separatorStatus of ['heuristic', 'inferred', 'ambiguous', 'missing', undefined]) {
  const structure = { ...complete, separatorStatus };
  assert.equal(decide({ structure }).price, '',
    `separatorStatus=${separatorStatus} must not produce an automatic price`);
}
assert.equal(decide({ structure: { ...complete, leading: 2 } }).price, '');
assert.equal(decide({ confidence: 64.99 }).price, '');
assert.equal(decide({ confidence: 65 }).price, '702000');
assert.equal(decide({ text: '70' }).price, '');
assert.equal(decide({ text: '7020' }).price, '');
assert.equal(decide({ segmentation: { needsReview: true, flags: [] } }).price, '');
assert.equal(decide({ segmentation: { needsReview: false, flags: ['split-glued'] } }).price, '');

console.log('price-sheet-decision: 18 assertions passed');
