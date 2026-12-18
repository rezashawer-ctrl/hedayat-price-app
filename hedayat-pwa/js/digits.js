// Digit helpers: Persian (۰-۹), Arabic-Indic (٠-٩) and ASCII digits are all accepted on input;
// everything shown on the poster is Persian.

const FA = '۰۱۲۳۴۵۶۷۸۹';
const AR = '٠١٢٣٤٥٦٧٨٩';

/** Any digit style -> ASCII digits (other characters untouched). */
export function toLatinDigits(s) {
  return String(s ?? '').replace(/[۰-۹٠-٩]/g, (d) => {
    const i = FA.indexOf(d);
    return String(i >= 0 ? i : AR.indexOf(d));
  });
}

/** Any digit style -> Persian digits (other characters untouched). */
export function toPersianDigits(s) {
  return toLatinDigits(s).replace(/[0-9]/g, (d) => FA[+d]);
}

/** Keep digits only, return as ASCII string. "۷۰۲٬۰۰۰" -> "702000" */
export function digitsOnly(s) {
  return toLatinDigits(s).replace(/[^0-9]/g, '');
}

/**
 * "702000" -> "۷۰۲.۰۰۰" (thousands separated by dots, exactly like the printed poster).
 * Rendering is not a validation bypass: malformed/grouped input is not silently
 * stripped into a different number. Callers must store canonical digits first.
 */
export function formatPrice(raw) {
  const latin = toLatinDigits(raw).trim();
  if (!/^\d*$/.test(latin)) return '';
  const d = latin.replace(/^0+(?=\d)/, '');
  if (!d) return '';
  return toPersianDigits(d.replace(/\B(?=(\d{3})+(?!\d))/g, '.'));
}
