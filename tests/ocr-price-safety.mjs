import assert from 'node:assert/strict';
import { extractPrice, proposeRows } from '../js/ocr.js';

// Incomplete OCR fragments must never be expanded or accepted as prices.
for (const value of ['298', '۲۹۸', '298,00', '۲۹۸٬۰۰', '298,0000', '۲۹۸٬۰۰۰۰', '1234', '12345', '1234567890']) {
  assert.equal(extractPrice(value), null, `incomplete/malformed value rejected: ${value}`);
}

assert.deepEqual(extractPrice('قیمت ۲۹۸٬۰۰۰'), {
  digits: '298000',
  note: 'عدد کامل از متن OCR استخراج شد؛ پیش از اعمال، رقم‌ها را با تصویر تطبیق دهید.',
});
assert.equal(extractPrice('قیمت 298000')?.digits, '298000');
assert.equal(extractPrice('1405/09/26'), null);

const low = proposeRows([{ text: 'مرغ ۲۹۸٬۰۰۰', confidence: 0 }]);
assert.equal(low.length, 1);
assert.equal(low[0].price, '');
assert.match(low[0].note, /اطمینان OCR پایین/);

const high = proposeRows([{ text: 'مرغ ۲۹۸٬۰۰۰', confidence: 85 }]);
assert.equal(high.length, 1);
assert.equal(high[0].price, '298000');

console.log('ocr-price-safety: 17 assertions passed');
