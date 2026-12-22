// UI of the local labelling tool. Talks ONLY to the same-origin local server (127.0.0.1).
import { grayFromCanvas, rectifyTable } from '/js/table-detect.js';
import { extractPriceCells } from '/js/cell-cut.js';
import * as L from '/label/label-logic.js';

const $ = (id) => document.getElementById(id);
let rec = null;            // the sheet record being edited
let dirty = false;
let imageBlob = null;

const api = async (method, url, body, headers = {}) => {
  const r = await fetch(url, { method, headers, body });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* not json */ }
  if (!r.ok) { const e = new Error((j && j.error) || `HTTP ${r.status}`); e.details = j && j.details; throw e; }
  return j;
};
const sha256 = async (blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((b) => b.toString(16).padStart(2, '0')).join('');
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

function grayCanvas(img, scale = 1) {
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  const g = c.getContext('2d'); const id = g.createImageData(img.width, img.height);
  for (let i = 0, j = 0; i < img.data.length; i++, j += 4) { id.data[j] = id.data[j + 1] = id.data[j + 2] = img.data[i]; id.data[j + 3] = 255; }
  g.putImageData(id, 0, 0);
  if (scale === 1) return c;
  const o = document.createElement('canvas'); o.width = Math.round(img.width * scale); o.height = Math.round(img.height * scale);
  const og = o.getContext('2d'); og.imageSmoothingEnabled = false; og.drawImage(c, 0, 0, o.width, o.height); return o;
}
function cropPng(img, [x0, y0, x1, y1], pad = 2) {
  const X0 = Math.max(0, x0 - pad), Y0 = Math.max(0, y0 - pad), X1 = Math.min(img.width - 1, x1 + pad), Y1 = Math.min(img.height - 1, y1 + pad);
  const w = X1 - X0 + 1, h = Y1 - Y0 + 1, out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = img.data[(Y0 + y) * img.width + X0 + x];
  return grayCanvas({ width: w, height: h, data: out }).toDataURL('image/png');
}

// ------------------------------------------------------------------ list / stats
async function refreshList() {
  const list = await api('GET', '/api/sheets');
  const host = $('sheetList'); host.textContent = '';
  if (!list.length) host.textContent = 'هنوز برگه‌ای ذخیره نشده است.';
  for (const s of list) {
    const d = document.createElement('div'); d.className = 'it';
    d.append(Object.assign(document.createElement('span'), { textContent: `${s.id} — نویسنده: ${s.writer} — ${s.cellsVerified}/24 خانه تأییدشده — ${s.trainable} رقم قابل‌آموزش` }));
    const o = Object.assign(document.createElement('button'), { textContent: 'باز کردن' });
    o.onclick = () => openSaved(s.id);
    d.append(o); host.append(d);
  }
  const r = await api('GET', '/api/stats');
  const st = r.stats, rd = r.readiness;
  $('statsLine').textContent = `برگه: ${st.sheets} | نویسنده: ${st.writers} | ارقام قابل‌آموزش: ${st.trainable} | ضعیف‌ترین رقم: ${rd.weakestDigit[0]} (${rd.weakestDigit[1]} از ${L.TARGETS.minTrainablePerDigit})`
    + (r.split.independent ? '' : ' | آزمون مستقل هنوز ممکن نیست');
}

// ------------------------------------------------------------------ new sheet
const ready = () => $('file').files[0] && $('writer').value.trim() && $('consent').checked;
const checkPrices = () => {
  const r = L.parsePrices($('prices').value);
  const box = $('priceMsg'); box.textContent = '';
  for (const e of r.errors) box.append(Object.assign(document.createElement('div'), { className: 'e', textContent: e }));
  for (const w of r.warnings) box.append(Object.assign(document.createElement('div'), { className: 'w', textContent: w }));
  return r;
};
const updateBtn = () => { $('processBtn').disabled = !ready() || !$('prices').value.trim(); };
for (const id of ['file', 'writer', 'prices', 'date']) $(id).addEventListener('input', () => { if (id === 'prices') checkPrices(); updateBtn(); });
$('file').addEventListener('change', updateBtn);
$('consent').addEventListener('change', updateBtn);

$('processBtn').addEventListener('click', async () => {
  const pr = checkPrices();
  if (pr.errors.length) { $('procMsg').textContent = 'ابتدا خطاهای قیمت را رفع کنید.'; return; }
  const file = $('file').files[0];
  $('procMsg').textContent = 'در حال پردازش…'; $('processBtn').disabled = true;
  try {
    imageBlob = file;
    const sha = await sha256(file);
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const s = Math.max(bmp.width, bmp.height) > 2400 ? 2400 / Math.max(bmp.width, bmp.height) : 1;
    const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * s); cv.height = Math.round(bmp.height * s);
    cv.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0, cv.width, cv.height); bmp.close?.();
    const R = rectifyTable(grayFromCanvas(cv));
    const X = extractPriceCells(R.rectified);
    const id = slug($('sheetId').value) || `${slug($('writer').value) || 'w'}-${new Date().toISOString().slice(0, 10)}-${sha.slice(0, 6)}`;
    const cells = X.cells.map((c) => {
      const base = L.cellFromSegmentation(c.index, c.seg, c.seg.parts.map((p) => cropPng(c.image, [p.x0, p.y0, p.x1, p.y1])));
      base.image = grayCanvas(c.image).toDataURL('image/png');
      base.imageSize = [c.image.width, c.image.height];
      return base;
    });
    rec = {
      version: L.VERSION, id, imageSha256: sha, imageName: file.name, writer: $('writer').value.trim(), date: $('date').value.trim(), notes: '',
      consent: true, split: null, prices: pr.prices, cells: L.labelCells(cells, pr.prices),
    };
    rec.cells.forEach((c, i) => { c.image = cells[i].image; c.imageSize = cells[i].imageSize; });
    dirty = true; showEditor();
    $('procMsg').textContent = 'برش انجام شد. خانه‌ها را بررسی و تأیید کنید، سپس ذخیره بزنید.';
  } catch (e) {
    $('procMsg').textContent = `خطا: ${e.message}`;
  } finally { updateBtn(); }
});

async function openSaved(id) {
  rec = await api('GET', `/api/sheets/${encodeURIComponent(id)}`);
  imageBlob = null; dirty = false; showEditor();
  $('consentEdit').checked = rec.consent === true;
}

// ------------------------------------------------------------------ editor
function setCell(i, next) { rec.cells[i] = { ...next, image: rec.cells[i].image, imageSize: rec.cells[i].imageSize }; dirty = true; renderCell(i); }
const STATUS_FA = { auto: 'خودکار (تأیید نشده)', verified: 'تأییدشده', edited: 'اصلاح‌شده', 'count-mismatch': 'تعداد رقم نمی‌خواند', 'missing-ink': 'قیمت دارد ولی خانه خالی دیده شد', 'unexpected-ink': 'قیمت ندارد ولی نوشته دارد', 'no-price': 'بدون قیمت', unlabeled: 'برچسب‌نخورده' };
const KIND_FA = { digit: 'رقم', zero: 'صفر', comma: 'جداکننده', 'separator-ambiguous': 'جداکنندهٔ مبهم', 'tail-zero': 'صفر انتها', 'tail-mark': 'علامت', noise: 'نویز' };
const KIND_CLS = { digit: 'digit', zero: 'zero', comma: 'comma', 'separator-ambiguous': 'comma', 'tail-zero': 'tail', 'tail-mark': 'tail', noise: 'noise' };

function renderCell(i) {
  const c = rec.cells[i];
  let box = document.getElementById(`cell${i}`);
  if (!box) { box = document.createElement('div'); box.id = `cell${i}`; $('cells').append(box); }
  box.className = `cell s-${c.status}${(c.flags || []).some((f) => f === 'unreadable' || f === 'struck') ? ' flagged' : ''}`;
  box.textContent = '';
  const head = document.createElement('div'); head.className = 'cell-head';
  const price = rec.prices[i];
  head.append(Object.assign(document.createElement('b'), { textContent: `#${i + 1}  ${price ? price.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : '— (بدون قیمت)'}` }),
    Object.assign(document.createElement('span'), { className: 'badge', textContent: STATUS_FA[c.status] || c.status }));
  box.append(head);
  if (c.image) { const im = new Image(); im.className = 'cellimg'; im.src = c.image; im.alt = `خانه ${i + 1}`; box.append(im); }
  if (c.status === 'count-mismatch') box.append(Object.assign(document.createElement('div'), { className: 'warn', textContent: `قیمت ${L.expectedFigures(price).length} رقم نوشته‌شده می‌خواهد ولی ${c.pieces.filter(L.isFigure).length} قطعه جدا شد. برچسب‌ها را دستی بدهید یا خانه را «ناخوانا» علامت بزنید.` }));
  const pcs = document.createElement('div'); pcs.className = 'pieces';
  c.pieces.forEach((p, j) => {
    const pe = document.createElement('div'); pe.className = `piece p-${p.status}`;
    if (p.crop) { const im = new Image(); im.src = p.crop; pe.append(im); }
    pe.append(Object.assign(document.createElement('div'), { className: 'kind', textContent: `${KIND_FA[p.kind] || p.kind}${p.label != null ? ' ← ' + (p.label === 'comma' ? '،' : p.label === 'noise' ? 'نویز' : p.label) : ''}` }));
    if (L.isFigure(p) || p.label !== null || p.kind === 'separator-ambiguous') {
      const keys = document.createElement('div'); keys.className = 'keys';
      for (const d of L.DIGITS) { const b = Object.assign(document.createElement('button'), { type: 'button', textContent: d }); if (p.label === d) b.className = 'on'; b.onclick = () => setCell(i, L.setPieceLabel(rec.cells[i], j, d)); keys.append(b); }
      for (const [lab, txt] of [['comma', '،'], ['noise', '✕']]) { const b = Object.assign(document.createElement('button'), { type: 'button', textContent: txt, title: lab }); if (p.label === lab) b.className = 'on'; b.onclick = () => setCell(i, L.setPieceLabel(rec.cells[i], j, lab)); keys.append(b); }
      const clr = Object.assign(document.createElement('button'), { type: 'button', textContent: 'حذف برچسب', title: 'برچسب اشتباه پاک شود' }); clr.onclick = () => setCell(i, L.clearPieceLabel(rec.cells[i], j));
      pe.append(keys, clr);
    }
    const fl = document.createElement('div'); fl.className = 'flags';
    for (const [f, t] of [['glued', 'چسبیده'], ['unreadable', 'ناخوانا'], ['struck', 'خط‌خورده']]) {
      const lb = document.createElement('label'); const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: p.flags.includes(f) });
      cb.onchange = () => setCell(i, L.togglePieceFlag(rec.cells[i], j, f, cb.checked)); lb.append(cb, t); fl.append(lb);
    }
    pe.append(fl); pcs.append(pe);
  });
  box.append(pcs);
  const cf = document.createElement('div'); cf.className = 'cell-flags';
  for (const [f, t] of [['unreadable', 'کل خانه ناخوانا'], ['struck', 'کل خانه خط‌خورده'], ['review', 'نیاز به بازبینی']]) {
    const lb = document.createElement('label'); const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: (c.flags || []).includes(f) });
    cb.onchange = () => { const s = new Set(c.flags || []); cb.checked ? s.add(f) : s.delete(f); setCell(i, { ...rec.cells[i], flags: [...s] }); }; lb.append(cb, t); cf.append(lb);
  }
  const vb = Object.assign(document.createElement('button'), { type: 'button', textContent: 'تأیید این خانه', className: 'primary' }); vb.onclick = () => setCell(i, L.verifyCell(rec.cells[i]));
  const rb = Object.assign(document.createElement('button'), { type: 'button', textContent: 'بازبینی دوباره' }); rb.onclick = () => setCell(i, L.reopenCell(rec.cells[i]));
  cf.append(vb, rb); box.append(cf);
}

function showEditor() {
  $('editor').hidden = false; $('cells').textContent = '';
  $('edTitle').textContent = `برگه: ${rec.id} — نویسنده: ${rec.writer}`;
  $('consentEdit').checked = rec.consent === true;
  rec.cells.forEach((_, i) => renderCell(i));
  $('editor').scrollIntoView();
}

$('verifyAll').addEventListener('click', () => { rec.cells.forEach((c, i) => { if (c.status === 'auto') rec.cells[i] = { ...L.verifyCell(c), image: c.image, imageSize: c.imageSize }; }); dirty = true; showEditor(); });

$('saveBtn').addEventListener('click', async () => {
  try {
    rec.consent = $('consentEdit').checked;
    const problems = L.validateSheet(rec);
    if (problems.length) { $('saveMsg').textContent = problems[0]; return; }
    if (imageBlob) {
      await api('PUT', `/api/images/${rec.imageSha256}`, imageBlob, { 'Content-Type': imageBlob.type || 'image/jpeg' });
      imageBlob = null;
    }
    await api('PUT', `/api/sheets/${encodeURIComponent(rec.id)}`, JSON.stringify(rec), { 'Content-Type': 'application/json' });
    dirty = false; $('saveMsg').textContent = `ذخیره شد: training-data/sheets/${rec.id}.json`; await refreshList();
  } catch (e) { $('saveMsg').textContent = `خطا: ${e.message}${e.details ? ' — ' + [].concat(e.details)[0] : ''}`; }
});
$('deleteBtn').addEventListener('click', async () => {
  if (!rec || !confirm(`برگهٔ «${rec.id}» به پوشهٔ trash منتقل شود؟ (پاک نمی‌شود)`)) return;
  try { await api('DELETE', `/api/sheets/${encodeURIComponent(rec.id)}`); $('saveMsg').textContent = 'به trash منتقل شد.'; $('editor').hidden = true; rec = null; await refreshList(); }
  catch (e) { $('saveMsg').textContent = `خطا: ${e.message}`; }
});
window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });
window.__label = { get rec() { return rec; }, L };
refreshList().catch((e) => { $('statsLine').textContent = `سرور محلی در دسترس نیست: ${e.message}`; });
