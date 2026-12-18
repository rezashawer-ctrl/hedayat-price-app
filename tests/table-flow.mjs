// Real-browser table/crop/apply safety smoke. Usage:
//   node tests/table-flow.mjs <pwa_dir> <playwright_pkg_dir> <table-image>
// CHROME_PATH may point to a local Chromium executable. No real-world accuracy claim.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const PWA = path.resolve(process.argv[2] || '');
const PW = path.resolve(process.argv[3] || '');
const IMAGE = path.resolve(process.argv[4] || '');
if (!PWA || !PW || !IMAGE) throw new Error('usage: node tests/table-flow.mjs <pwa_dir> <playwright_pkg_dir> <table-image>');
const { chromium } = await import(pathToFileURL(path.join(PW, 'index.mjs')).href);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };
const server = http.createServer((req, rsp) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(PWA, p);
  if (!f.startsWith(PWA) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { rsp.writeHead(404); rsp.end('not found'); return; }
  rsp.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(f).pipe(rsp);
});
await new Promise((resolve) => server.listen(8233, '127.0.0.1', resolve));
const launchOptions = process.env.CHROME_PATH
  ? { executablePath: process.env.CHROME_PATH, args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'], headless: true }
  : { channel: 'chrome', headless: true };
const browser = await chromium.launch(launchOptions);
const page = await browser.newPage({ acceptDownloads: true });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
let summary;
try {
  await page.goto('http://127.0.0.1:8233/');
  await page.waitForFunction(() => window.__hedayat?.ready, null, { timeout: 20000 });
  await page.setInputFiles('#fileInput', IMAGE);
  await page.click('#tableBtn');
  await page.waitForFunction(() => {
    const rows = window.__hedayat.cells?.rows;
    return (rows?.length === 24 && rows.every((r) => Object.prototype.hasOwnProperty.call(r, 'raw'))) || !document.getElementById('ocrError').hidden;
  }, null, { timeout: 180000 });
  const rowCount = await page.locator('#cellRows .cell-row').count();
  assert.equal(rowCount, 24, await page.textContent('#ocrError'));
  assert.equal(await page.locator('#cellRows input[type=checkbox]').count(), 24);
  assert.equal(await page.locator('#cellRows canvas').count(), 24);
  const initial = await page.evaluate(() => ({
    proposals: window.__hedayat.cells.rows.filter((r) => r.price).length,
    rows: window.__hedayat.cells.rows.slice(0, 4).map((r) => ({ raw: r.raw, confidence: r.confidence, price: r.price, flags: r.segmentation?.flags || [] })),
  }));
  assert.equal(initial.proposals, 0, 'this fixture must start without automatic price proposals');
  assert.equal(await page.evaluate(() => window.__hedayat.validateExport().ok), true);
  const before = await page.evaluate(() => [...window.__hedayat.state.prices]);
  await page.click('#cellApply');
  assert.deepEqual(await page.evaluate(() => [...window.__hedayat.state.prices]), before, 'unreviewed table apply changed state');

  const first = page.locator('#cellRows .cell-row').nth(0);
  await first.locator('input[type=text]').fill('298');
  await first.locator('input[type=checkbox]').check();
  assert.equal(await page.evaluate(() => window.__hedayat.validateExport().ok), false, 'incomplete cell draft was exportable');
  await page.click('#cellApply');
  assert.deepEqual(await page.evaluate(() => [...window.__hedayat.state.prices]), before, 'incomplete cell changed state');
  const incompleteError = await page.textContent('#ocrError');
  assert.ok(incompleteError.includes('معتبر') || incompleteError.includes('ساختار'), incompleteError);

  await first.locator('input[type=text]').fill('777000');
  assert.equal(await page.evaluate(() => window.__hedayat.validateExport().ok), false, 'unapplied valid cell draft was exportable');
  await page.click('#cellApply');
  assert.equal(await page.evaluate(() => window.__hedayat.state.prices[0]), '777000');
  assert.equal(await page.evaluate(() => window.__hedayat.validateExport().ok), true);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btnJpg')]);
  assert.ok(download.suggestedFilename().endsWith('.jpg'));
  assert.deepEqual(errors, []);
  summary = { initial, incompleteError, appliedPrice: '777000', exportValid: true, jpg: download.suggestedFilename(), browserErrors: errors };
  console.log(JSON.stringify(summary, null, 2));
  console.log('table-flow: 24 crops, incomplete apply blocked, confirmed manual apply + JPG passed');
} finally {
  await browser.close();
  server.close();
}
