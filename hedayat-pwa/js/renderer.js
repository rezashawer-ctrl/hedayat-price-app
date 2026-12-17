// Single rendering pipeline. The on-screen preview, the JPG, the PDF and the share file are ALL
// produced from the one canvas this module draws, so they cannot differ.
import { POSTER, CAPSULES, BLANK_CAPSULE_INDEX, COVER_INSET, DATE, PRICE_STYLE } from './layout.js';
import { formatPrice } from './digits.js';

const FONT_FAMILY = 'HedayatNum';
const REF_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('بارگذاری تصویر اصلی پوستر ناموفق بود'));
    img.src = src;
  });
}

function pillPath(ctx, x, y, w, h) {
  const r = Math.min(h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + r, y + h);
  ctx.arc(x + r, y + r, r, Math.PI / 2, Math.PI * 1.5);
  ctx.closePath();
}

export async function createRenderer(canvas) {
  canvas.width = POSTER.width;
  canvas.height = POSTER.height;
  const ctx = canvas.getContext('2d', { alpha: false });

  const [img] = await Promise.all([
    loadImage(POSTER.src),
    (async () => {
      const face = new FontFace(FONT_FAMILY, 'url(fonts/Vazirmatn-Black.woff2)', { weight: '900' });
      await face.load();
      document.fonts.add(face);
    })(),
  ]);
  if (img.naturalWidth !== POSTER.width || img.naturalHeight !== POSTER.height) {
    throw new Error(`ابعاد پوستر اصلی ${img.naturalWidth}x${img.naturalHeight} است، نه ${POSTER.width}x${POSTER.height}`);
  }

  // Vertical metrics of the digit glyphs (identical for every price, so all rows share one baseline).
  ctx.font = `900 100px ${FONT_FAMILY}`;
  const refM = ctx.measureText(REF_DIGITS);
  const refAsc = refM.actualBoundingBoxAscent / 100;
  const refDesc = refM.actualBoundingBoxDescent / 100;
  const digitRatio = refAsc + refDesc;

  /** Font size + position for `text` so it is centred in the box and never wider than maxW. */
  function fit(text, targetDigitH, maxW, cx, cy) {
    let size = targetDigitH / digitRatio;
    ctx.font = `900 ${size}px ${FONT_FAMILY}`;
    const w = ctx.measureText(text).width;
    if (w > maxW) {
      size *= maxW / w;
      ctx.font = `900 ${size}px ${FONT_FAMILY}`;
    }
    const width = ctx.measureText(text).width;
    const baseline = cy + ((refAsc - refDesc) / 2) * size;
    return {
      size, baseline, width, cx,
      box: { x0: cx - width / 2, x1: cx + width / 2, y0: baseline - refAsc * size, y1: baseline + refDesc * size },
    };
  }

  function priceLayout(raw, cap) {
    const text = formatPrice(raw);
    if (!text) return null;
    const targetH = Math.min(cap.h * PRICE_STYLE.digitHeightRatio, PRICE_STYLE.maxDigitHeight);
    const maxW = cap.w - 2 * (COVER_INSET + PRICE_STYLE.padX);
    return { text, ...fit(text, targetH, maxW, cap.cx, cap.cy) };
  }

  function coverCapsule(cap) {
    const tpl = CAPSULES[BLANK_CAPSULE_INDEX];
    const i = COVER_INSET;
    const dx = cap.x0 + i, dy = cap.y0 + i, dw = cap.w - 2 * i, dh = cap.h - 2 * i;
    ctx.save();
    pillPath(ctx, dx, dy, dw, dh);
    ctx.clip();
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, tpl.x0 + i, tpl.y0 + i, tpl.w - 2 * i, tpl.h - 2 * i, dx, dy, dw, dh);
    ctx.restore();
  }

  function coverDate() {
    const { cover, leftSample, rightSample } = DATE;
    const h = cover.y1 - cover.y0 + 1;
    ctx.save();
    ctx.imageSmoothingQuality = 'high';
    ctx.beginPath();
    ctx.rect(cover.x0, cover.y0, cover.x1 - cover.x0 + 1, h);
    ctx.clip();
    const w = cover.x1 - cover.x0 + 1;
    for (let k = 0; k < w; k++) {
      const x = cover.x0 + k;
      const t = w > 1 ? k / (w - 1) : 0;
      ctx.globalAlpha = 1;
      ctx.drawImage(img, leftSample.x0, cover.y0, leftSample.x1 - leftSample.x0 + 1, h, x, cover.y0, 1, h);
      ctx.globalAlpha = t;
      ctx.drawImage(img, rightSample.x0, cover.y0, rightSample.x1 - rightSample.x0 + 1, h, x, cover.y0, 1, h);
    }
    ctx.restore();
  }

  /**
   * state = { prices: string[24] (digits in any numeral system), dateText: string }
   * Returns the text boxes that were drawn (used by the automated overlap checks).
   */
  function render(state) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, 0, 0);
    const boxes = [];
    CAPSULES.forEach((cap, idx) => {
      coverCapsule(cap);
      const lay = priceLayout(state.prices[idx], cap);
      if (!lay) { boxes.push(null); return; }
      ctx.save();
      ctx.direction = 'ltr';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = PRICE_STYLE.color;
      ctx.font = `900 ${lay.size}px ${FONT_FAMILY}`;
      ctx.fillText(lay.text, lay.cx, lay.baseline);
      ctx.restore();
      boxes.push(lay.box);
    });

    coverDate();
    const dt = (state.dateText || '').trim();
    let dateBox = null;
    if (dt) {
      const maxW = DATE.cover.x1 - DATE.cover.x0 - 4;
      const lay = fit(dt, DATE.digitHeight, Math.min(maxW, DATE.maxWidth), (DATE.cover.x0 + DATE.cover.x1 + 1) / 2, DATE.center.y);
      ctx.save();
      ctx.direction = 'ltr';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = DATE.color;
      ctx.font = `900 ${lay.size}px ${FONT_FAMILY}`;
      ctx.fillText(dt, lay.cx, lay.baseline);
      ctx.restore();
      dateBox = lay.box;
    }
    return { boxes, dateBox };
  }

  /** JPEG of the current canvas. The one and only export source. */
  function toJpegBlob(quality = 0.95) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('ساخت تصویر ممکن نشد'))), 'image/jpeg', quality);
    });
  }

  return { render, toJpegBlob, width: POSTER.width, height: POSTER.height };
}
