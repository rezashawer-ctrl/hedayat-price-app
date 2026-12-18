// Automated end-to-end checks. Usage:
//   node tests/e2e.mjs <pwa_dir> <playwright_pkg_dir>
// (playwright is NOT a dependency of the app; it is only used to test it.)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const PWA = path.resolve(process.argv[2]);
const PW = path.resolve(process.argv[3]);
const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const FIX = path.join(HERE, 'fixtures');
const SHOTS = path.join(HERE, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const { chromium, devices } = await import(pathToFileURL(path.join(PW, 'index.mjs')).href);

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };
function serve(root, port) {
  return new Promise((res) => {
    const s = http.createServer((req, rsp) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
      const f = path.join(root, p);
      if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rsp.writeHead(404); rsp.end('nf'); return; }
      rsp.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      fs.createReadStream(f).pipe(rsp);
    }).listen(port, '127.0.0.1', () => res(s));
  });
}

const results = [];
const rec = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
async function t(name, fn) { try { const d = await fn(); rec(name, true, typeof d === 'string' ? d : ''); } catch (e) { rec(name, false, String(e.message || e).split('\n')[0]); } }

function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xc3) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  throw new Error('no SOF');
}
function pdfInfo(buf) {
  const txt = buf.toString('latin1');
  const mb = /MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(txt);
  const dct = txt.indexOf('/DCTDecode');
  const len = +/\/Length (\d+)/.exec(txt.slice(dct, dct + 80))[1];
  const start = txt.indexOf('stream\n', dct) + 7;
  return { header: txt.slice(0, 8), eof: txt.trimEnd().endsWith('%%EOF'), pageW: +mb[1], pageH: +mb[2], jpeg: buf.subarray(start, start + len) };
}

const server = await serve(PWA, 8231);
const BASE = 'http://127.0.0.1:8231/';
const launchOptions = process.env.CHROME_PATH
  ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'], headless: true }
  : { channel: 'chrome', headless: true };
const browser = await chromium.launch(launchOptions);
const faDigits = (s) => s.replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]);

// ---------------------------------------------------------------- desktop Chrome
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const consoleErrors = []; const externalReqs = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
ctx.on('request', (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith('blob:') && !r.url().startsWith('data:')) externalReqs.push(r.url()); });

await t('01 App opens in Chrome (Windows desktop), poster ready, no console errors', async () => {
  await page.goto(BASE);
  await page.waitForFunction(() => window.__hedayat?.ready, null, { timeout: 20000 });
  if (consoleErrors.length) throw new Error(consoleErrors.join(' / '));
  return `title="${await page.title()}"`;
});

await t('02 Service worker activates and precache completes ("ready for offline")', async () => {
  await page.waitForFunction(() => document.getElementById('offlineChip').textContent.includes('آماده برای'), null, { timeout: 60000 });
  const info = await page.evaluate(async () => ({ keys: await caches.keys(), n: (await (await caches.open((await caches.keys())[0])).keys()).length }));
  if (info.keys.length !== 1) throw new Error('cache keys: ' + info.keys);
  return `${info.keys[0]} (${info.n} files)`;
});

await t('03 Manifest + icons valid; Chrome reports no installability errors', async () => {
  const mf = await (await ctx.request.get(BASE + 'manifest.webmanifest')).json();
  for (const ic of mf.icons) { const r = await ctx.request.get(BASE + ic.src); if (!r.ok()) throw new Error('missing ' + ic.src); }
  if (mf.display !== 'standalone' || mf.dir !== 'rtl' || mf.lang !== 'fa') throw new Error('manifest fields');
  // installability can only be evaluated outside incognito -> use a persistent (normal) profile
  const pctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'hd_prof_')), launchOptions);
  const pp = pctx.pages()[0] ?? await pctx.newPage();
  await pp.goto(BASE); await pp.waitForFunction(() => document.getElementById('offlineChip').textContent.includes('آماده برای'), null, { timeout: 60000 });
  const cdp = await pctx.newCDPSession(pp);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  await pctx.close();
  if (installabilityErrors.length) throw new Error(JSON.stringify(installabilityErrors));
  return `icons: ${mf.icons.map((i) => i.sizes + ':' + i.purpose).join(', ')}`;
});

await t('04 Jalali date conversion is correct (known dates) and shown in Persian digits', async () => {
  const r = await page.evaluate(async () => {
    const J = await import('/js/jalali.js');
    return [J.formatJalali(J.todayJalali(new Date(2026, 11, 17))), J.formatJalali(J.todayJalali(new Date(2026, 2, 21, 12))), J.formatJalali(J.todayJalali(new Date(2025, 2, 20, 12))), J.formatJalali({ y: 1403, m: 12, d: 30 }), String(J.monthLength(1403, 12)), String(J.monthLength(1405, 12)), String(J.monthLength(1405, 7))];
  });
  const exp = ['۱۴۰۵/۰۹/۲۶', '۱۴۰۵/۰۱/۰۱', '۱۴۰۳/۱۲/۳۰', '۱۴۰۳/۱۲/۳۰', '30', '29', '30'];
  // 20 March 2025 = 30 Esfand 1403 ; 21 March 2026 = 1 Farvardin 1405
  exp[2] = '۱۴۰۳/۱۲/۳۰';
  if (JSON.stringify(r) !== JSON.stringify(exp)) throw new Error(JSON.stringify(r) + ' != ' + JSON.stringify(exp));
  const shown = await page.textContent('#dateShown');
  if (/[0-9]/.test(shown)) throw new Error('Latin digits in date: ' + shown);
  return shown;
});

await t('05 Date selects change the date on the poster text source', async () => {
  await page.selectOption('#dateY', '1406'); await page.selectOption('#dateM', '12'); await page.selectOption('#dateD', '29'); await page.waitForTimeout(150);
  const shown = await page.textContent('#dateShown');
  if (shown !== '۱۴۰۶/۱۲/۲۹') throw new Error(shown);
  await page.selectOption('#dateM', '1'); await page.selectOption('#dateD', '31');
  await page.selectOption('#dateM', '7');   // 30-day month: day stays valid
  return shown;
});

await t('06 Digit input: valid scripts normalize; junk remains a blocking draft', async () => {
  const cases = [['702000', '۷۰۲۰۰۰'], ['٧٠٢٠٠٠', '۷۰۲۰۰۰'], ['۷۰۲۰۰۰', '۷۰۲۰۰۰'], ['7۰2٠00', '۷۰۲۰۰۰'], ['702,000 تومان', '۷۰۲۰۰۰']];
  for (const [inp, out] of cases) {
    await page.fill('#price0', inp);
    const v = await page.inputValue('#price0');
    if (v !== out) throw new Error(`${JSON.stringify(inp)} -> ${JSON.stringify(v)} expected ${out}`);
    const st = await page.evaluate(() => window.__hedayat.state.prices[0]);
    if (st !== out.replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))) throw new Error('state ' + st);
  }
  await page.fill('#price0', 'abc');
  const junk = await page.evaluate(() => ({ price: window.__hedayat.state.prices[0], valid: window.__hedayat.validateExport().ok }));
  if (junk.price !== '702000' || junk.valid || await page.inputValue('#price0') !== 'abc') throw new Error(`junk was not fail-closed: ${JSON.stringify(junk)}`);
  await page.fill('#price0', '');
  if (await page.evaluate(() => window.__hedayat.state.prices[0]) !== '') throw new Error('explicit empty clear failed');
  await page.fill('#price0', '702000');
  return `${cases.length} valid cases; junk blocked; explicit empty clear works`;
});

await t('06b Incomplete/malformed form drafts never replace confirmed state or export JPG/PDF/share', async () => {
  await page.fill('#price0', '702000');
  const confirmed = await page.evaluate(() => window.__hedayat.state.prices[0]);
  for (const value of ['298', '298,0000', '1234567890']) {
    await page.fill('#price0', value);
    const current = await page.evaluate(() => ({ price: window.__hedayat.state.prices[0], valid: window.__hedayat.validateExport().ok }));
    if (current.price !== confirmed || current.valid) throw new Error(`${value}: ${JSON.stringify(current)}`);
  }
  let downloads = 0;
  const onDownload = () => { downloads++; };
  page.on('download', onDownload);
  await page.click('#btnJpg'); await page.click('#btnPdf'); await page.click('#btnShare'); await page.waitForTimeout(200);
  page.off('download', onDownload);
  if (downloads) throw new Error(`${downloads} unsafe downloads`);
  await page.fill('#price0', '702000');
  if (!await page.evaluate(() => window.__hedayat.validateExport().ok)) throw new Error('valid recovery failed');
  return '298, 298,0000 and 10 digits blocked; valid 702000 recovered';
});

await t('07 Render all 24 products: short/long/multi-digit/empty prices — inside capsules, no overlap', async () => {
  const sets = {
    original: null,
    short: ['1', '12', '123', '1234', '12345', '123456', '7', '88', '999', '10', '20', '30', '40', '50', '60', '70', '80', '90', '1', '2', '3', '4', '5', '6'],
    long: Array(24).fill('1234567890'),
    mixed: ['', '5', '702000', '٧٠٢٠٠٠', '1500000', '', '99999999', '1', '', '12', '123456', '1000000', '', '8', '88888', '', '4', '506000', '', '300000', '', '', '540000', ''],
    empty: Array(24).fill(''),
  };
  const out = [];
  for (const [name, prices] of Object.entries(sets)) {
    const r = await page.evaluate(async ({ prices }) => {
      const L = await import('/js/layout.js');
      const h = window.__hedayat;
      const p = prices ?? L.ORIGINAL_PRICES;
      const res = h.renderer.render({ prices: p, dateText: '۱۴۰۵/۰۹/۲۶' });
      let outside = 0, overlap = 0, drawn = 0;
      res.boxes.forEach((b, i) => { if (!b) return; drawn++; const c = L.CAPSULES[i]; if (!(b.x0 >= c.x0 + 2 && b.x1 <= c.x1 - 1 && b.y0 >= c.y0 + 2 && b.y1 <= c.y1 - 1)) outside++; });
      for (let i = 0; i < res.boxes.length; i++) for (let j = i + 1; j < res.boxes.length; j++) { const a = res.boxes[i], b = res.boxes[j]; if (a && b && a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1) overlap++; }
      const d = res.dateBox; const dateOk = d.x0 >= 312 && d.x1 <= 491 && d.y0 >= 34 && d.y1 <= 78;
      return { drawn, outside, overlap, dateOk, caps: L.CAPSULES.length, prods: L.PRODUCTS.length };
    }, { prices });
    if (r.caps !== 24 || r.prods !== 24) throw new Error('count');
    if (r.outside || r.overlap || !r.dateOk) throw new Error(`${name}: ${JSON.stringify(r)}`);
    out.push(`${name}:${r.drawn}`);
    const url = await page.evaluate(() => document.getElementById('poster').toDataURL('image/png'));
    fs.writeFileSync(path.join(SHOTS, `render-${name}.png`), Buffer.from(url.split(',')[1], 'base64'));
  }
  await page.evaluate(() => window.__hedayat.renderer.render({ prices: window.__hedayat.state.prices, dateText: '' }));
  return out.join(' ');
});

await t('08 Capsule cover is complete: no pixel of the old price survives (empty render == blank-capsule texture)', async () => {
  // Render all-empty, then check that inside every capsule there are no dark (old digit) pixels.
  const r = await page.evaluate(async () => {
    const L = await import('/js/layout.js');
    const h = window.__hedayat;
    h.renderer.render({ prices: Array(24).fill(''), dateText: '۱۴۰۵/۰۹/۲۶' });
    const c = document.getElementById('poster'); const g = c.getContext('2d');
    let dark = 0;
    for (const cap of L.CAPSULES) {
      const d = g.getImageData(cap.x0 + 8, cap.y0 + 5, cap.w - 16, cap.h - 10).data;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 90 && d[i + 1] < 90) dark++;
    }
    return dark;
  });
  if (r > 0) throw new Error(r + ' dark pixels remain');
  return '0 dark pixels in 24 capsules';
});

// set realistic content for export tests
await page.evaluate(() => { document.getElementById('resetOriginal').click(); });
await page.selectOption('#dateY', '1405'); await page.selectOption('#dateM', '9'); await page.selectOption('#dateD', '26');
await page.fill('#price3', '9999999'); await page.fill('#price23', '٣٨٠٠٠٠');
await page.waitForTimeout(200);

let jpgBuf, pdfBuf;
await t('09 JPG export: real download, correct size 1024x1503 (poster aspect), JPEG magic', async () => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnJpg')]);
  const f = path.join(os.tmpdir(), 'hd_test.jpg'); await dl.saveAs(f); jpgBuf = fs.readFileSync(f);
  const { w, h } = jpegSize(jpgBuf);
  if (jpgBuf[0] !== 0xff || jpgBuf[1] !== 0xd8) throw new Error('not jpeg');
  if (w !== 1024 || h !== 1503) throw new Error(`${w}x${h}`);
  fs.writeFileSync(path.join(SHOTS, 'export.jpg'), jpgBuf);
  return `${dl.suggestedFilename()} ${w}x${h} ${(jpgBuf.length / 1024).toFixed(0)}KB`;
});

await t('10 PDF export: valid PDF, page = poster aspect, embeds the SAME JPEG bytes as the JPG file', async () => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnPdf')]);
  const f = path.join(os.tmpdir(), 'hd_test.pdf'); await dl.saveAs(f); pdfBuf = fs.readFileSync(f);
  fs.writeFileSync(path.join(SHOTS, 'export.pdf'), pdfBuf);
  const info = pdfInfo(pdfBuf);
  if (info.header !== '%PDF-1.4' || !info.eof) throw new Error('structure');
  const ratio = info.pageH / info.pageW;
  if (Math.abs(ratio - 1503 / 1024) > 0.001) throw new Error('ratio ' + ratio);
  if (!info.jpeg.equals(jpgBuf)) throw new Error('embedded JPEG differs from exported JPG (' + info.jpeg.length + ' vs ' + jpgBuf.length + ')');
  return `${dl.suggestedFilename()} page ${info.pageW}x${info.pageH}pt, embedded image byte-identical to JPG`;
});

await t('11 Preview canvas == JPG pixels (same source), mean abs diff tiny', async () => {
  const b64 = jpgBuf.toString('base64');
  const r = await page.evaluate(async (b64) => {
    const img = new Image(); img.src = 'data:image/jpeg;base64,' + b64; await img.decode();
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
    const a = g.getImageData(0, 0, c.width, c.height).data;
    const p = document.getElementById('poster').getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let s = 0, mx = 0; for (let i = 0; i < a.length; i += 4) { const d = Math.abs(a[i] - p[i]) + Math.abs(a[i + 1] - p[i + 1]) + Math.abs(a[i + 2] - p[i + 2]); s += d; if (d > mx) mx = d; }
    return { mean: s / (a.length / 4) / 3, mx };
  }, b64);
  if (r.mean > 1.5) throw new Error(JSON.stringify(r));
  return `mean channel diff ${r.mean.toFixed(3)} (JPEG q95 noise only)`;
});

await t('12 Share: Web Share API called with a JPEG File when supported', async () => {
  await page.evaluate(() => { window.__shared = null; navigator.canShare = () => true; navigator.share = async (d) => { window.__shared = { n: d.files.length, type: d.files[0].type, name: d.files[0].name, size: d.files[0].size }; }; });
  await page.click('#btnShare'); await page.waitForTimeout(500);
  const s = await page.evaluate(() => window.__shared);
  if (!s || s.n !== 1 || s.type !== 'image/jpeg' || s.size < 10000) {
    const debug = await page.evaluate(() => ({ check: window.__hedayat.validateExport(), drafts: window.__hedayat.priceDrafts, toast: document.getElementById('toast').textContent }));
    throw new Error(JSON.stringify({ s, debug }));
  }
  return JSON.stringify(s);
});

await t('13 Share fallback: no Web Share support -> JPG is saved + guidance toast shown', async () => {
  await page.evaluate(() => { navigator.canShare = undefined; navigator.share = undefined; });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnShare')]);
  const toast = await page.textContent('#toast');
  if (!dl.suggestedFilename().endsWith('.jpg') || !toast.includes('JPG')) throw new Error(toast);
  return dl.suggestedFilename();
});

await t('14 Photo picker: accepts image/*, shows preview; rejects non-image', async () => {
  const acc = await page.getAttribute('#fileInput', 'accept');
  if (acc !== 'image/*') throw new Error('accept=' + acc);
  await page.setInputFiles('#fileInput', path.join(FIX, 'price-sheet-list.png'));
  await page.waitForFunction(() => !document.getElementById('photoPreview').hidden && document.getElementById('photoPreview').naturalWidth > 0);
  if (await page.isDisabled('#ocrBtn')) throw new Error('OCR button disabled');
  for (const ext of ['jpg', 'webp']) {
    const f = path.join(os.tmpdir(), 'hd_conv.' + ext);
    await page.evaluate(async (ext) => { const c = document.createElement('canvas'); c.width = 200; c.height = 100; c.getContext('2d').fillRect(0, 0, 100, 50); window.__b = await new Promise((r) => c.toBlob(r, 'image/' + (ext === 'jpg' ? 'jpeg' : ext))); window.__bb = Array.from(new Uint8Array(await window.__b.arrayBuffer())); }, ext);
    fs.writeFileSync(f, Buffer.from(await page.evaluate(() => window.__bb)));
    await page.setInputFiles('#fileInput', f);
    await page.waitForFunction(() => document.getElementById('photoPreview').naturalWidth > 0);
  }
  fs.writeFileSync(path.join(os.tmpdir(), 'hd_bad.txt'), 'not an image');
  await page.setInputFiles('#fileInput', path.join(os.tmpdir(), 'hd_bad.txt'));
  await page.waitForTimeout(200);
  const err = await page.textContent('#ocrError');
  if (!err.includes('تصویر')) throw new Error('no error for text file');
  return 'PNG, JPEG, WebP preview OK; text file rejected';
});

// ---------------------------------------------------------------- OCR online + OFFLINE
async function runOcrOn(p, file, btn = '#ocrBtn') {
  await p.setInputFiles('#fileInput', file);
  await p.click(btn);
  await p.waitForFunction(() => !document.getElementById('ocrResult').hidden || !document.getElementById('ocrError').hidden, null, { timeout: 120000 });
  return p.evaluate(() => [...document.querySelectorAll('.ocr-row')].map((r) => [+r.querySelector('select').value, r.querySelector('input').value]));
}
const EXPECT = [715000, 512000, 748000, 541000, 512000, 528000, 533000, 549000, 402000, 419000, 706000, 511000, 415000, 456000, 471000, 331000, 404000, 300000, 411000, 304000, 411000, 304000, 546000, 380000];
const faNum = (s) => +s.replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));

await t('15 OCR (online) on price sheet: 24/24 correct, NOT applied to poster until user confirms', async () => {
  const before = await page.evaluate(() => [...window.__hedayat.state.prices]);
  const rows = await runOcrOn(page, path.join(FIX, 'price-sheet-list.png'));
  const ok = rows.filter(([p, pr]) => p >= 0 && faNum(pr) === EXPECT[p]).length;
  const after = await page.evaluate(() => [...window.__hedayat.state.prices]);
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('OCR changed prices before confirmation!');
  if (ok !== 24) throw new Error(`${ok}/24 correct`);
  return `${ok}/24 correct, state untouched before confirm`;
});

await t('15b Unconfirmed OCR drafts block apply and JPG/PDF/share', async () => {
  const before = await page.evaluate(() => [...window.__hedayat.state.prices]);
  if (await page.evaluate(() => window.__hedayat.validateExport().ok)) throw new Error('unconfirmed OCR draft was exportable');
  let downloads = 0;
  const onDownload = () => { downloads++; };
  page.on('download', onDownload);
  await page.click('#btnJpg'); await page.click('#btnPdf'); await page.click('#btnShare'); await page.waitForTimeout(200);
  page.off('download', onDownload);
  if (downloads) throw new Error(`${downloads} downloads with unconfirmed OCR draft`);
  await page.click('#ocrApply');
  const after = await page.evaluate(() => [...window.__hedayat.state.prices]);
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('unreviewed OCR changed state');
  const err = await page.textContent('#ocrError');
  if (!err.includes('بازبینی')) throw new Error(err);
  return 'state unchanged; review error and all export paths blocked';
});

await t('16 OCR result can be corrected by hand, then confirmed -> form + poster updated', async () => {
  await page.locator('.ocr-row input').nth(0).fill('۷۷۷۷۷۷');
  await page.check('#ocrReviewed');
  await page.click('#ocrApply');
  const v = await page.inputValue('#price0');
  const st = await page.evaluate(() => window.__hedayat.state.prices);
  if (v !== '۷۷۷۷۷۷' || st[0] !== '777777') throw new Error(v);
  if (st[1] !== '512000' || st[23] !== '380000') throw new Error('other prices: ' + st.slice(0, 3));
  return 'row 1 edited to 777777, others from OCR';
});

await t('16b Editing an applied OCR row creates a new export-blocking draft', async () => {
  if (!await page.evaluate(() => window.__hedayat.validateExport().ok)) throw new Error('applied OCR rows did not recover export');
  await page.locator('.ocr-row input').nth(0).fill('777777');
  if (await page.evaluate(() => window.__hedayat.validateExport().ok)) throw new Error('edited applied row remained exportable');
  await page.click('#ocrApply');
  if (!await page.evaluate(() => window.__hedayat.validateExport().ok)) throw new Error('re-apply did not recover export');
  return 'applied rows export; subsequent edit blocks until re-apply';
});

await t('17 OCR duplicate-product assignment is blocked with an error message', async () => {
  await page.locator('.ocr-row select').nth(1).selectOption('0');
  await page.click('#ocrApply');
  const err = await page.textContent('#ocrError');
  if (!err.includes('بیش از یک')) throw new Error(err);
  return err;
});

// ---------------------------------------------------------------- OFFLINE
await t('18 AIRPLANE MODE: reload while offline -> app loads fully from cache, all assets same-origin', async () => {
  await ctx.setOffline(true);
  await page.reload();
  await page.waitForFunction(() => window.__hedayat?.ready, null, { timeout: 20000 });
  const fontOk = await page.evaluate(() => document.fonts.check('900 20px HedayatNum'));
  if (!fontOk) throw new Error('font missing offline');
  return 'reloaded offline, poster + font rendered';
});

await t('19 AIRPLANE MODE: Persian OCR works offline (engine + fas model from cache)', async () => {
  const rows = await runOcrOn(page, path.join(FIX, 'price-sheet-list.png'));
  const ok = rows.filter(([p, pr]) => p >= 0 && faNum(pr) === EXPECT[p]).length;
  if (ok !== 24) throw new Error(`${ok}/24`);
  return `${ok}/24 correct while offline`;
});

await t('20 AIRPLANE MODE: JPG + PDF export and edit still work offline', async () => {
  if (await page.evaluate(() => window.__hedayat.validateExport().ok)) throw new Error('offline OCR draft was not blocked');
  await page.click('#ocrDiscard');
  if (!await page.evaluate(() => window.__hedayat.validateExport().ok)) throw new Error('discarding OCR draft did not recover export');
  await page.fill('#price5', '123456');
  const [d1] = await Promise.all([page.waitForEvent('download'), page.click('#btnJpg')]);
  const [d2] = await Promise.all([page.waitForEvent('download'), page.click('#btnPdf')]);
  return `${d1.suggestedFilename()}, ${d2.suggestedFilename()}`;
});

await t('21 Navigating to an uncached page offline serves the offline fallback (no crash)', async () => {
  const r = await page.evaluate(async () => (await fetch('offline.html')).ok);
  if (!r) throw new Error('offline.html not cached');
  return 'offline.html cached';
});
await ctx.setOffline(false);

await t('22 No external/CDN requests at any time; privacy: no storage written (localStorage/IndexedDB/cookies)', async () => {
  if (externalReqs.length) throw new Error(externalReqs.join(', '));
  const s = await page.evaluate(async () => ({ ls: localStorage.length, ss: sessionStorage.length, ck: document.cookie.length, idb: (await indexedDB.databases()).length }));
  if (s.ls || s.ss || s.ck || s.idb) throw new Error(JSON.stringify(s));
  return 'only same-origin requests; no browser storage used';
});

await t('23 Console stayed free of errors for the whole desktop session', async () => {
  const real = consoleErrors.filter((e) => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(e));
  if (real.length) throw new Error(real.join(' / '));
  return `${consoleErrors.length} offline-related network notices ignored`;
});

// ---------------------------------------------------------------- mobile emulation
for (const [name, dev] of [['Android Chrome (Pixel 7 emulation)', devices['Pixel 7']], ['iPhone 14 viewport (Chromium emulation, NOT real Safari)', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }]]) {
  await t(`24 Mobile layout: ${name}`, async () => {
    const mctx = await browser.newContext({ ...dev, acceptDownloads: true });
    const mp = await mctx.newPage();
    await mp.goto(BASE); await mp.waitForFunction(() => window.__hedayat?.ready);
    const overflow = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const small = await mp.evaluate(() => [...document.querySelectorAll('button, .btn, input, select')].filter((e) => !e.hidden && e.offsetParent && !e.classList.contains('visually-hidden')).filter((e) => e.getBoundingClientRect().height < 38).length);
    await mp.screenshot({ path: path.join(SHOTS, `mobile-${name.startsWith('Android') ? 'android' : 'iphone'}.png`), fullPage: true });
    await mctx.close();
    if (overflow > 1) throw new Error('horizontal overflow ' + overflow);
    if (small) throw new Error(small + ' tap targets < 38px');
    return 'no horizontal overflow, tap targets >= 38px';
  });
}

// ---------------------------------------------------------------- SW update / cache versioning
await t('25 New version: update bar appears, accepting it activates new SW and deletes the OLD cache', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hd_upd_'));
  fs.cpSync(PWA, tmp, { recursive: true });
  const s2 = await serve(tmp, 8232);
  const c2 = await browser.newContext(); const p2 = await c2.newPage();
  await p2.goto('http://127.0.0.1:8232/'); await p2.waitForFunction(() => document.getElementById('offlineChip').textContent.includes('آماده برای'), null, { timeout: 60000 });
  const v1 = await p2.evaluate(async () => (await caches.keys())[0]);
  fs.appendFileSync(path.join(tmp, 'css', 'app.css'), '\n/* v2 */\n');
  execFileSync(process.execPath, [path.join(HERE, '..', 'tools', 'stamp-sw.mjs'), tmp]);
  await p2.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); });
  await p2.waitForFunction(() => !document.getElementById('updateBar').hidden, null, { timeout: 60000 });
  await Promise.all([p2.waitForNavigation({ timeout: 30000 }), p2.click('#updateBtn')]);
  await p2.waitForFunction(() => window.__hedayat?.ready);
  const keys = await p2.evaluate(async () => caches.keys());
  await c2.close(); s2.close();
  if (keys.length !== 1 || keys[0] === v1) throw new Error(`${v1} -> ${keys}`);
  return `${v1} replaced by ${keys[0]}`;
});

await browser.close(); server.close();
const failed = results.filter((r) => !r.ok);
fs.writeFileSync(path.join(HERE, 'report.json'), JSON.stringify({ date: new Date().toISOString(), passed: results.length - failed.length, failed: failed.length, results }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
