// Layout data: every coordinate below was MEASURED on the original poster bitmap
// (assets/poster-original.jpg, 1024 x 1503 px) by detecting the gold capsule pixels.
// Nothing here is estimated: x0/y0/x1/y1 are inclusive pixel bounds of each capsule.
// See tools/measure-capsules.py for the script that produced these numbers.

export const POSTER = { width: 1024, height: 1503, src: 'assets/poster-original.jpg' };

export const PRODUCTS = [
  'فیله سینه فله', 'فیله ۷۰۰ گرمی', 'فیله ویژه فله', 'فیله ویژه ۷۰۰ گرمی',
  'سینه با استخوان فله', 'سینه با استخوان ظرفی', 'سینه با استخوان بدون پوست فله', 'سینه با استخوان بدون پوست ظرفی',
  'ران با پوست فله', 'ران با پوست ظرفی', 'فیله ران فله', 'فیله ران ۷۰۰ گرمی',
  'ران بدون پوست فله', 'ساق ران فله', 'ساق ران ظرفی', 'گوشواره ۴۰۰ گرمی',
  'کتف بال فله', 'کتف بال ۷۰۰ گرمی', 'بال فله', 'بال ۷۰۰ گرمی',
  'کتف فله', 'کتف ۷۰۰ گرمی', 'بوقلمون', 'بلدرچین',
];

// Prices printed on the original poster (toman). Row 24 is empty on the original.
export const ORIGINAL_PRICES = [
  '702000', '506000', '741000', '535000', '507000', '522000', '527000', '542000',
  '398000', '413000', '700000', '505000', '410000', '450000', '465000', '325000',
  '398000', '294000', '405000', '298000', '405000', '298000', '540000', '',
];

// Capsule boxes, index 0..15 = right table (rows 1-16), 16..23 = left table (rows 17-24).
const R = [
  [542, 441, 672, 477], [542, 484, 673, 519], [542, 526, 673, 560], [542, 568, 673, 601],
  [542, 610, 673, 645], [542, 653, 673, 689], [542, 698, 673, 733], [542, 741, 673, 776],
  [542, 785, 673, 820], [542, 829, 673, 865], [542, 874, 673, 910], [542, 919, 673, 955],
  [543, 964, 673, 1000], [542, 1010, 673, 1045], [542, 1055, 673, 1091], [542, 1100, 673, 1136],
];
const L = [
  [42, 440, 173, 482], [41, 493, 173, 535], [42, 548, 173, 592], [42, 605, 173, 645],
  [42, 662, 173, 704], [42, 716, 173, 761], [42, 777, 173, 817], [42, 835, 173, 875],
];

export const CAPSULES = [...R, ...L].map(([x0, y0, x1, y1]) => ({
  x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1, cx: (x0 + x1 + 1) / 2, cy: (y0 + y1 + 1) / 2,
}));

// Row 24 (index 23) of the ORIGINAL poster is an empty gold capsule. It is used as the
// clean "blank" texture that covers the old number of every other capsule.
export const BLANK_CAPSULE_INDEX = 23;

// How far inside the capsule outline the cover patch starts (keeps the original rim/shadow).
export const COVER_INSET = 2;

// Date pill at the top. The digits (x 319..486, y 36..70 on the original) are replaced;
// the word «تاریخ» and the calendar icon are untouched.
export const DATE = {
  cover: { x0: 312, y0: 34, x1: 490, y1: 77 },   // area repainted (digits only)
  leftSample: { x0: 303, x1: 310 },              // clean blue strips used to repaint it
  rightSample: { x0: 492, x1: 497 },
  center: { x: 401, y: 53.5 },
  maxWidth: 172,
  digitHeight: 28,
  color: '#f0ab2a',
};

export const PRICE_STYLE = {
  color: '#15110a',
  padX: 13,            // minimum horizontal padding inside capsule
  digitHeightRatio: 0.56, // digit height / capsule height
  maxDigitHeight: 25,
};
