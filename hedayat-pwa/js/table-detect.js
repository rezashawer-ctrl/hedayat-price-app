// Table detection + perspective correction for photographed price sheets.
// Pure functions on {width, height, data: Uint8ClampedArray|Uint8Array} grayscale images, so they run
// identically in the browser (canvas -> gray) and in Node (tests). Fully offline, no dependencies.

/** Canvas / ImageBitmap-backed canvas -> grayscale image. (Browser only.) */
export function grayFromCanvas(canvas) {
  const w = canvas.width, h = canvas.height;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) out[j] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  return { width: w, height: h, data: out };
}

/** Bilinear downscale so the long side is <= maxSide. Returns {img, scale} (scale = new/old). */
export function limitSize(img, maxSide = 1600) {
  const long = Math.max(img.width, img.height);
  if (long <= maxSide) return { img, scale: 1 };
  const s = maxSide / long;
  const w = Math.round(img.width * s), h = Math.round(img.height * s);
  const out = new Uint8ClampedArray(w * h);
  // area-ish average (box) for quality when shrinking a lot
  const inv = 1 / s;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * inv), y1 = Math.min(img.height, Math.max(y0 + 1, Math.floor((y + 1) * inv)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * inv), x1 = Math.min(img.width, Math.max(x0 + 1, Math.floor((x + 1) * inv)));
      let sum = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { sum += img.data[yy * img.width + xx]; n++; }
      out[y * w + x] = sum / n;
    }
  }
  return { img: { width: w, height: h, data: out }, scale: w / img.width };
}

// ---------------------------------------------------------------- morphology helpers
function slide(src, dst, w, h, k, horizontal, isMax) {
  const r = k >> 1;
  const len = horizontal ? w : h, lines = horizontal ? h : w;
  const stride = horizontal ? 1 : w, lineStride = horizontal ? w : 1;
  for (let l = 0; l < lines; l++) {
    const base = l * lineStride;
    for (let i = 0; i < len; i++) {
      const a = Math.max(0, i - r), b = Math.min(len - 1, i + r);
      let v = src[base + a * stride];
      if (isMax) for (let j = a + 1; j <= b; j++) { const t = src[base + j * stride]; if (t > v) v = t; }
      else for (let j = a + 1; j <= b; j++) { const t = src[base + j * stride]; if (t < v) v = t; }
      dst[base + i * stride] = v;
    }
  }
}

/** Grayscale closing with a k x k square (removes dark structures thinner than k). */
export function closing(data, w, h, k) {
  const a = new Uint8ClampedArray(w * h), b = new Uint8ClampedArray(w * h);
  slide(data, a, w, h, k, true, true); slide(a, b, w, h, k, false, true);     // dilate
  slide(b, a, w, h, k, true, false); slide(a, b, w, h, k, false, false);      // erode
  return b;
}

function boxBlur(data, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    let sum = 0, n = 0;
    const row = y * w;
    for (let x = 0; x <= Math.min(r, w - 1); x++) { sum += data[row + x]; n++; }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / n;
      const add = x + r + 1, rem = x - r;
      if (add < w) { sum += data[row + add]; n++; }
      if (rem >= 0) { sum -= data[row + rem]; n--; }
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0, n = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) { sum += tmp[y * w + x]; n++; }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / n;
      const add = y + r + 1, rem = y - r;
      if (add < h) { sum += tmp[add * w + x]; n++; }
      if (rem >= 0) { sum -= tmp[rem * w + x]; n--; }
    }
  }
  return out;
}

/**
 * Illumination normalisation: divides by a smooth estimate of the paper brightness, so shadows,
 * gradients and under-exposed photos all end up with "paper ~ 230, ink dark".
 */
export function normalizeIllumination(img, k) {
  const { width: w, height: h, data } = img;
  const paper = closing(data, w, h, k);                      // ink removed -> paper only
  const bg = boxBlur(paper, w, h, Math.max(8, Math.round(Math.max(w, h) / 14)));
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(255, (data[i] * 230) / Math.max(20, bg[i]));
  return { width: w, height: h, data: out };
}

/**
 * Black-hat ink map: dark strokes thinner than k stand out whatever their absolute brightness.
 * Wide dark regions (table top outside the sheet, shadow edges) are NOT ink. Returns {ink: Uint8Array 0/1, strength}.
 */
export function inkMap(norm, k, fixedThreshold = null) {
  const { width: w, height: h, data } = norm;
  const c = closing(data, w, h, k);
  const bh = new Uint8ClampedArray(w * h);
  const hist = new Uint32Array(256);
  for (let i = 0; i < bh.length; i++) { const v = Math.max(0, c[i] - data[i]); bh[i] = v; hist[v]++; }
  let thr = fixedThreshold;
  if (thr == null) {
    // Otsu on the black-hat histogram, clamped to sane values
    const total = bh.length; let sum = 0; for (let v = 0; v < 256; v++) sum += v * hist[v];
    let wB = 0, sB = 0, best = -1; thr = 40;
    for (let v = 0; v < 256; v++) {
      wB += hist[v]; if (!wB) continue; const wF = total - wB; if (!wF) break;
      sB += v * hist[v]; const mB = sB / wB, mF = (sum - sB) / wF;
      const bt = wB * wF * (mB - mF) * (mB - mF);
      if (bt > best) { best = bt; thr = v; }
    }
    thr = Math.max(22, Math.min(80, thr));
  }
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < ink.length; i++) ink[i] = bh[i] > thr ? 1 : 0;
  return { ink, threshold: thr };
}

/** 8-connected labelling. Returns {labels:Int32Array, comps:[{id,count,x0,y0,x1,y1}]}. */
export function labelComponents(bin, w, h) {
  const labels = new Int32Array(w * h);
  const comps = [];
  const stack = new Int32Array(w * h);
  let id = 0;
  for (let s = 0; s < bin.length; s++) {
    if (!bin[s] || labels[s]) continue;
    id++;
    let sp = 0; stack[sp++] = s; labels[s] = id;
    const c = { id, count: 0, x0: w, y0: h, x1: -1, y1: -1 };
    while (sp) {
      const p = stack[--sp];
      const x = p % w, y = (p - x) / w;
      c.count++;
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (bin[q] && !labels[q]) { labels[q] = id; stack[sp++] = q; }
        }
      }
    }
    comps.push(c);
  }
  return { labels, comps };
}

function dilate3(bin, w, h) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!bin[y * w + x]) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h) out[yy * w + xx] = 1;
    }
  }
  return out;
}

// ---------------------------------------------------------------- table quad
/**
 * Finds the 4 corners of the table: the largest connected network of thin dark lines (the table
 * rules), then its extreme points. Works for rotation < 45deg and ordinary phone perspective.
 * Returns {quad:[TL,TR,BR,BL] each {x,y}, areaFrac} or null.
 */
export function findTableQuad(img, norm, k) {
  const { width: w, height: h } = img;
  const { ink } = inkMap(norm, k);
  // bridge tiny gaps in hand-drawn / faint rules
  const joined = dilate3(dilate3(ink, w, h), w, h);
  const { labels, comps } = labelComponents(joined, w, h);
  if (!comps.length) return null;
  let best = comps[0];
  for (const c of comps) if (c.count > best.count) best = c;
  const id = best.id;
  let tl = null, tr = null, br = null, bl = null;
  let sMin = Infinity, sMax = -Infinity, dMin = Infinity, dMax = -Infinity;
  for (let y = best.y0; y <= best.y1; y++) {
    for (let x = best.x0; x <= best.x1; x++) {
      if (labels[y * w + x] !== id || !ink[y * w + x]) continue;   // use the un-dilated ink for sharp corners
      const s = x + y, d = x - y;
      if (s < sMin) { sMin = s; tl = { x, y }; }
      if (s > sMax) { sMax = s; br = { x, y }; }
      if (d > dMax) { dMax = d; tr = { x, y }; }
      if (d < dMin) { dMin = d; bl = { x, y }; }
    }
  }
  if (!tl || !tr || !br || !bl) return null;
  const quad = [tl, tr, br, bl];
  const area = Math.abs(polyArea(quad));
  return { quad, areaFrac: area / (w * h), bbox: best };
}

function polyArea(p) {
  let a = 0;
  for (let i = 0; i < p.length; i++) { const j = (i + 1) % p.length; a += p[i].x * p[j].y - p[j].x * p[i].y; }
  return a / 2;
}

// ---------------------------------------------------------------- homography
/** Solves the 3x3 homography H (row-major, h22=1) with dst = H * src for 4 point pairs. */
export function solveHomography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  // Gaussian elimination with partial pivoting
  const n = 8;
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r]; for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
    x[r] = s / A[r][r];
  }
  return [x[0], x[1], x[2], x[3], x[4], x[5], x[6], x[7], 1];
}

export function applyH(H, x, y) {
  const d = H[6] * x + H[7] * y + H[8];
  return { x: (H[0] * x + H[1] * y + H[2]) / d, y: (H[3] * x + H[4] * y + H[5]) / d };
}

/** Warps `img` into an outW x outH rectangle; Hout2src maps output coords -> source coords. */
export function warpGray(img, Hout2src, outW, outH) {
  const out = new Uint8ClampedArray(outW * outH);
  const { width: w, height: h, data } = img;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const p = applyH(Hout2src, x + 0.5, y + 0.5);
      const sx = p.x - 0.5, sy = p.y - 0.5;
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 + 1 >= w || y0 + 1 >= h) { out[y * outW + x] = 255; continue; }
      const fx = sx - x0, fy = sy - y0, i = y0 * w + x0;
      out[y * outW + x] = data[i] * (1 - fx) * (1 - fy) + data[i + 1] * fx * (1 - fy) + data[i + w] * (1 - fx) * fy + data[i + w + 1] * fx * fy;
    }
  }
  return { width: outW, height: outH, data: out };
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Full rectification. `quad` (optional) lets the caller (manual corners) override detection.
 * Returns {norm (full normalised photo), rectified, H (rect->work image), quad, work, scale, k}.
 */
export function rectifyTable(gray, opts = {}) {
  const maxSide = opts.maxSide ?? 1600;
  const { img: work, scale } = limitSize(gray, maxSide);
  const k = Math.max(9, (Math.round(Math.max(work.width, work.height) / 100)) | 1);
  // light denoise first: dark photos get amplified by the illumination division, and sensor noise
  // would otherwise turn the whole picture into one giant "ink" component.
  const smooth = { width: work.width, height: work.height, data: boxBlur(boxBlur(work.data, work.width, work.height, 1), work.width, work.height, 1) };
  const norm = normalizeIllumination(smooth, k * 2 + 1);
  let found = null;
  if (opts.quad) found = { quad: opts.quad.map((p) => ({ x: p.x * scale, y: p.y * scale })), areaFrac: 1, manual: true };
  else found = findTableQuad(work, norm, k);
  if (!found) throw new Error('جدول در تصویر پیدا نشد.');
  if (found.areaFrac < 0.12) throw new Error('جدول بسیار کوچک پیدا شد؛ نزدیک‌تر عکس بگیرید یا گوشه‌ها را دستی مشخص کنید.');
  const q = found.quad;
  const outW = Math.round((dist(q[0], q[1]) + dist(q[3], q[2])) / 2);
  const outH = Math.round((dist(q[0], q[3]) + dist(q[1], q[2])) / 2);
  if (outW < 200 || outH < 150) throw new Error('ابعاد جدول پیدا شده بسیار کوچک است.');
  const rect = [{ x: 0, y: 0 }, { x: outW, y: 0 }, { x: outW, y: outH }, { x: 0, y: outH }];
  const H = solveHomography(rect, q);                       // rectified -> work
  if (!H) throw new Error('محاسبه اصلاح پرسپکتیو ممکن نشد.');
  const rectified = warpGray(norm, H, outW, outH);
  return { rectified, H, quad: q, work, norm, scale, k, areaFrac: found.areaFrac, manual: !!found.manual };
}
