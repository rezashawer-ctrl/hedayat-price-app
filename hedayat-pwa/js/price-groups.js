// Price grouping helpers: three-digit groups, separator-aware expectations and integer storage.
// Pure functions, no DOM, no network. Used by cell-cut.js, price-sheet.js, digit-model.js and tests.
//
// Rule: a price is stored as an INTEGER STRING with no separators (e.g. "298000").
// Separators (comma, short dash, ...) are only formatting marks between three-digit groups.
// They are never digits and are never sent to the digit model.

/** Right-aligned three-digit groups of a digit string. "1298000" -> ["1","298","000"]. */
export function groupDigits(digits) {
  const d = String(digits ?? '').replace(/\D/g, '');
  if (!d) return [];
  const out = [];
  for (let end = d.length; end > 0; end -= 3) out.unshift(d.slice(Math.max(0, end - 3), end));
  return out;
}

/**
 * True when the group lengths are compatible with three-digit grouping:
 * every group except the leftmost has exactly 3 digits, and the leftmost has 1..3 digits.
 * Examples: [3] true, [3,3] true, [1,3,3] true, [2,3] true, [4,3] false, [3,2] false, [0,3] false.
 */
export function isThreeDigitGrouping(groups) {
  if (!Array.isArray(groups) || !groups.length) return false;
  if (groups.some((n) => !Number.isInteger(n) || n <= 0)) return false;
  if (groups[0] > 3) return false;
  return groups.slice(1).every((n) => n === 3);
}

/** Strips every formatting separator and returns the integer digit string. */
export function priceInteger(text) {
  return String(text ?? '').replace(/[^\d۰-۹٠-٩]/g, '').replace(/[۰-۹٠-٩]/g, (d) => {
    const fa = '۰۱۲۳۴۵۶۷۸۹', ar = '٠١٢٣٤٥٦٧٨٩';
    return String(fa.includes(d) ? fa.indexOf(d) : ar.indexOf(d));
  });
}

/**
 * Figures expected from the digit model for a ground-truth price.
 * When the cell has a separator or tail-zero pieces, the trailing "000" is the printed-style
 * tail and only the leading figures are read by the model. Without separator and without tail
 * pieces, the whole price is read as digits (no guess about a missing tail).
 */
export function expectedFiguresFor(price, { hasSeparator = false, hasTail = false } = {}) {
  if (!price) return '';
  if ((hasSeparator || hasTail) && price.length > 3 && price.endsWith('000')) return price.slice(0, -3);
  return price;
}

/** Builds the stored integer string from read digits and tail-zero pieces. */
export function assemblePrice(digits, tailZeros = 0) {
  return String(digits ?? '') + '0'.repeat(Math.max(0, tailZeros | 0));
}
