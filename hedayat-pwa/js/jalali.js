// Jalali (Shamsi) date helpers built on the vendored, offline copy of jalaali-js.
import { toJalaali, jalaaliMonthLength, isValidJalaaliDate } from '../vendor/jalaali.js';
import { toPersianDigits } from './digits.js';

export const MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];

export function todayJalali(now = new Date()) {
  const { jy, jm, jd } = toJalaali(now);
  return { y: jy, m: jm, d: jd };
}

export function monthLength(y, m) {
  return jalaaliMonthLength(y, m);
}

export function isValid(y, m, d) {
  return isValidJalaaliDate(y, m, d);
}

/** {y:1405,m:9,d:5} -> "۱۴۰۵/۰۹/۰۵" */
export function formatJalali({ y, m, d }) {
  const p2 = (n) => String(n).padStart(2, '0');
  return toPersianDigits(`${y}/${p2(m)}/${p2(d)}`);
}
