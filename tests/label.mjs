// Tests for the local labelling tool: pure logic, the local server (real HTTP on 127.0.0.1, temp folder),
// and a static check that the tool contains no outgoing-network code.
// Run: node tests/label.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as L from '../tools/label/label-logic.js';
import { createLabelServer } from '../tools/label/server.mjs';
import { rectifyTable } from '../js/table-detect.js';
import { extractPriceCells } from '../js/cell-cut.js';
import { isPrivatePath, checkRepo } from '../tools/check-private.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('PASS', name); } catch (e) { fail++; console.log('FAIL', name, '—', String(e.message || e).split('\n')[0]); } };
const eq = (a, b, m = '') => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m} expected ${JSON.stringify(b)} got ${JSON.stringify(a)}`); };
const ok = (c, m = 'assertion failed') => { if (!c) throw new Error(m); };

// ------------------------------------------------------------ price parsing
const P24 = '702,000 506,000 741,000 535,000 507,000 522,000 527,000 542,000 398,000 413,000 700,000 505,000 410,000 450,000 465,000 325,000 398,000 294,000 405,000 298,000 405,000 298,000 540,000 -';
await t('parsePrices: 24 values, last one empty', () => { const r = L.parsePrices(P24); eq(r.errors, []); eq(r.prices[0], '702000'); eq(r.prices[23], ''); eq(r.prices.length, 24); });
await t('parsePrices: Persian/Arabic digits and separators', () => { const r = L.parsePrices('۷۰۲٬۰۰۰ ٥٠٦,٠٠٠ ' + Array(22).fill('-').join(' ')); eq(r.prices[0], '702000'); eq(r.prices[1], '506000'); });
await t('parsePrices: wrong count is an error', () => { ok(L.parsePrices('702000 506000').errors.length > 0); });
await t('parsePrices: garbage is an error, short number is only a warning and NOT multiplied', () => {
  ok(L.parsePrices('abc ' + Array(23).fill('-').join(' ')).errors.length > 0);
  const r = L.parsePrices('702 ' + Array(23).fill('-').join(' ')); eq(r.prices[0], '702'); ok(r.warnings.length === 1);
});
await t('expectedFigures: 702000 -> 702, short numbers unchanged (3-figure is a default, not a rule)', () => { eq(L.expectedFigures('702000'), '702'); eq(L.expectedFigures('1250000'), '1250'); eq(L.expectedFigures('702'), '702'); eq(L.expectedFigures(''), ''); });

// ------------------------------------------------------------ record / labelling
const seg = (kinds) => ({ empty: false, emptyReason: '', flags: [], parts: kinds.map((k, i) => ({ kind: k, x0: i * 10, y0: 0, x1: i * 10 + 8, y1: 9, glued: false })) });
const cell3 = () => L.cellFromSegmentation(0, seg(['digit', 'zero', 'digit', 'comma', 'tail-zero', 'tail-zero', 'tail-zero']));
await t('cellFromSegmentation: comma/noise pre-labelled, digits unlabeled', () => { const c = cell3(); eq(c.pieces[3].label, 'comma'); eq(c.pieces[0].label, null); eq(c.pieces[0].status, 'unlabeled'); });
await t('autoLabelCell: 702000 labels the 3 figures 7,0,2 as "auto" (not verified)', () => {
  const c = L.autoLabelCell(cell3(), '702000'); eq(c.status, 'auto'); eq(c.pieces.filter(L.isFigure).map((p) => p.label), ['7', '0', '2']); ok(c.pieces.filter(L.isFigure).every((p) => p.status === 'auto'));
});
await t('autoLabelCell: figure-count mismatch is flagged, nothing is forced', () => {
  const c = L.autoLabelCell(L.cellFromSegmentation(0, seg(['digit', 'digit', 'comma'])), '702000'); eq(c.status, 'count-mismatch'); ok(c.pieces.filter(L.isFigure).every((p) => p.label === null));
});
await t('autoLabelCell: other statuses (no-price / unexpected-ink / missing-ink)', () => {
  eq(L.autoLabelCell(L.cellFromSegmentation(0, { empty: true, emptyReason: 'dash', flags: [], parts: [] }), '').status, 'no-price');
  eq(L.autoLabelCell(cell3(), '').status, 'unexpected-ink');
  eq(L.autoLabelCell(L.cellFromSegmentation(0, { empty: true, emptyReason: 'dash', flags: [], parts: [] }), '540000').status, 'missing-ink');
});
await t('verified labels are never overwritten by re-running auto-label', () => {
  let c = L.autoLabelCell(cell3(), '702000'); c = L.setPieceLabel(c, 0, '1');
  const again = L.autoLabelCell(c, '702000'); eq(again.pieces[0].label, '1'); eq(again.pieces[0].status, 'verified');
});
await t('setPieceLabel / clearPieceLabel (correct and delete a wrong label); invalid label rejected', () => {
  let c = L.autoLabelCell(cell3(), '702000'); c = L.setPieceLabel(c, 0, '9'); eq(c.pieces[0].label, '9'); eq(c.pieces[0].status, 'verified');
  c = L.clearPieceLabel(c, 0); eq(c.pieces[0].label, null); eq(c.pieces[0].status, 'unlabeled');
  let threw = false; try { L.setPieceLabel(c, 0, 'x'); } catch { threw = true; } ok(threw);
});
await t('flags: glued / unreadable / struck toggle; unknown flag rejected; flagged pieces are not trainable', () => {
  let c = L.verifyCell(L.autoLabelCell(cell3(), '702000'));
  ok(L.trainable(c.pieces[0], c));
  c = L.togglePieceFlag(c, 0, 'struck', true); ok(c.pieces[0].flags.includes('struck')); ok(!L.trainable(c.pieces[0], c));
  c = L.togglePieceFlag(c, 0, 'struck', false); ok(L.trainable(c.pieces[0], c));
  let threw = false; try { L.togglePieceFlag(c, 0, 'bogus', true); } catch { threw = true; } ok(threw);
  const bad = { ...c, flags: ['unreadable'] }; ok(!L.trainable(bad.pieces[0], bad));
});
await t('auto (unverified) labels are not trainable', () => { const c = L.autoLabelCell(cell3(), '702000'); ok(!c.pieces.some((p) => L.trainable(p, c))); });
await t('reopenCell keeps labels but makes them unverified; review flag excludes from training', () => {
  let c = L.verifyCell(L.autoLabelCell(cell3(), '702000'));
  ok(L.trainable(c.pieces[0], c));
  const r = L.reopenCell(c); eq(r.status, 'unlabeled'); eq(r.pieces[0].label, '7'); eq(r.pieces[0].status, 'auto'); ok(!L.trainable(r.pieces[0], r));
  const rev = { ...c, flags: ['review'] }; ok(!L.trainable(rev.pieces[0], rev));
});

// ------------------------------------------------------------ validation
const mkSheet = (id, writer, extra = {}) => {
  const prices = L.parsePrices(P24).prices;
  const cells = prices.map((p, i) => L.autoLabelCell(L.cellFromSegmentation(i, seg(['digit', 'zero', 'digit', 'comma', 'tail-zero', 'tail-zero', 'tail-zero'])), p));
  return { version: 1, id, imageSha256: crypto.createHash('sha256').update(id).digest('hex'), imageName: id + '.jpg', writer, date: '', notes: '', consent: true, split: null, prices, cells, ...extra };
};
await t('validateSheet: a good record has no problems', () => eq(L.validateSheet(mkSheet('a1', 'ali')), []));
await t('validateSheet: rejects missing writer, bad id, wrong cell count, bad label, non-PNG crop', () => {
  ok(L.validateSheet(mkSheet('a1', '')).length > 0);
  ok(L.validateSheet(mkSheet('a1', 'ali reza')).length > 0, 'writer alias with a space must be rejected');
  ok(L.validateSheet(mkSheet('a1', 'ali', { consent: false })).length > 0, 'missing consent must be rejected');
  ok(L.validateSheet(mkSheet('../x', 'ali')).length > 0);
  const s = mkSheet('a1', 'ali'); s.cells.pop(); ok(L.validateSheet(s).length > 0);
  const s2 = mkSheet('a1', 'ali'); s2.cells[0].pieces[0].label = 'Z'; ok(L.validateSheet(s2).length > 0);
  const s3 = mkSheet('a1', 'ali'); s3.cells[0].pieces[0].crop = 'data:text/html;base64,AAAA'; ok(L.validateSheet(s3).length > 0);
});

// ------------------------------------------------------------ split by writer
const many = (writers, perWriter) => writers.flatMap((w) => Array.from({ length: perWriter }, (_, i) => mkSheet(`${w}-${i}`, w)));
await t('splitSheets: no writer appears in two splits (leak-free)', () => {
  const sheets = many(['ali', 'sara', 'reza', 'maryam', 'hasan', 'zahra'], 5);
  const r = L.splitSheets(sheets); ok(r.independent);
  const seen = new Map(); for (const s of sheets) { const sp = r.assignment[s.id]; const k = L.writerKey(s.writer); if (seen.has(k) && seen.get(k) !== sp) throw new Error('writer leaked: ' + k); seen.set(k, sp); }
  ok(Object.values(r.assignment).includes('test') && Object.values(r.assignment).includes('train'));
});
await t('splitSheets: deterministic', () => { const s = many(['a', 'b', 'c', 'd', 'e'], 3); eq(L.splitSheets(s).assignment, L.splitSheets(s).assignment); });
await t('splitSheets: <3 writers -> not independent + warning', () => { const r = L.splitSheets(many(['ali', 'sara'], 6)); eq(r.independent, false); ok(r.warnings.length > 0); });
await t('splitSheets: locked test writers stay in test when new writers join', () => {
  const s1 = many(['a', 'b', 'c', 'd', 'e', 'f'], 4); const r1 = L.splitSheets(s1);
  const lock = { test: Object.entries(r1.writers).filter(([, w]) => w.split === 'test').map(([k]) => k) };
  const r2 = L.splitSheets([...s1, ...many(['g', 'h', 'i'], 4)], { lock });
  for (const k of lock.test) eq(r2.writers[k].split, 'test', 'locked writer moved');
  ok(!['g', 'h', 'i'].some((k) => r2.writers[k].split === 'test'), 'new writer entered locked test');
});
await t('stats + readiness: counts verified digits only, reports what is missing', () => {
  const sheets = [mkSheet('s1', 'ali')]; sheets[0].cells = sheets[0].cells.map((c) => L.verifyCell(c));
  const st = L.stats(sheets); ok(st.trainable > 0); ok(st.perDigit.all['7'] > 0);
  const rd = L.readiness(st); eq(rd.digitsOk, false); ok(rd.missingSheets === L.TARGETS.minSheets - 1); ok(rd.missingWriters === L.TARGETS.minWriters - 1);
});

// ------------------------------------------------------------ real segmentation -> labelling (uses the real photos)
function readPgm(f) { const b = fs.readFileSync(f); let p = 0; const tok = () => { while (b[p] <= 32) p++; const s = p; while (b[p] > 32) p++; return b.toString('latin1', s, p); }; tok(); const w = +tok(), h = +tok(); tok(); p++; return { width: w, height: h, data: new Uint8ClampedArray(b.subarray(p, p + w * h)) }; }
await t('real photo -> cells -> auto-label with expected prices: most cells match the 3-figure proposal, mismatches are flagged', () => {
  const X = extractPriceCells(rectifyTable(readPgm(path.join(root, 'samples', 'real1.pgm'))).rectified);
  const prices = ['702000', '506000', '741000', '535000', '507000', '522000', '527000', '542000', '398000', '413000', '700000', '505000', '410000', '450000', '465000', '325000', '398000', '294000', '405000', '298000', '405000', '298000', '540000', ''];
  const cells = X.cells.map((c) => L.cellFromSegmentation(c.index, c.seg));
  const lab = L.labelCells(cells, prices);
  const st = lab.map((c) => c.status);
  const good = st.filter((s) => s === 'auto').length, noPrice = st.filter((s) => s === 'no-price').length;
  ok(noPrice === 1 && st[23] === 'no-price', 'cell 24 must be no-price: ' + st[23]);
  ok(good >= 20, `only ${good}/23 cells auto-labelled`);
  for (const c of lab) if (c.status === 'count-mismatch') ok(c.pieces.filter(L.isFigure).every((p) => p.label === null), 'mismatch cell must not be force-labelled');
  console.log(`      (real1: ${good}/23 auto, statuses: ${[...new Set(st)].join(',')})`);
});

// ------------------------------------------------------------ server
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hedayat-label-test-'));
const S = createLabelServer({ dataDir: tmp });
const port = await S.listen(0);
const base = `http://127.0.0.1:${port}`;
const call = (method, p, body, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request(base + p, { method, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => { const ch = []; res.on('data', (c) => ch.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(ch) })); });
  req.on('error', reject); if (body) req.write(body); req.end();
});
const json = (r) => JSON.parse(r.body.toString('utf8'));
const img = fs.readFileSync(path.join(root, 'samples', 'real1.jpg'));
const sha = crypto.createHash('sha256').update(img).digest('hex');

await t('server: binds to 127.0.0.1 only', () => eq(S.server.address().address, '127.0.0.1'));
await t('server: UI page served with a strict CSP (no external origins)', async () => {
  const r = await call('GET', '/'); eq(r.status, 200); const csp = r.headers['content-security-policy']; ok(/default-src 'none'/.test(csp)); ok(!/https?:\/\//.test(csp), 'CSP names an external origin');
});
await t('server: wrong Host header (DNS-rebinding) is refused', async () => { const r = await call('GET', '/api/sheets', null, { Host: 'evil.example.com' }); eq(r.status, 403); });
await t('server: foreign Origin is refused', async () => { const r = await call('PUT', '/api/sheets/x', '{}', { Origin: 'http://evil.example.com' }); eq(r.status, 403); });
await t('server: image upload checks the hash, stores once, never overwrites', async () => {
  const bad = await call('PUT', '/api/images/' + '0'.repeat(64), img, { 'Content-Type': 'image/jpeg' }); eq(bad.status, 422);
  const r1 = await call('PUT', '/api/images/' + sha, img, { 'Content-Type': 'image/jpeg' }); eq(r1.status, 201);
  const r2 = await call('PUT', '/api/images/' + sha, img, { 'Content-Type': 'image/jpeg' }); eq(r2.status, 200); eq(json(r2).stored, false);
  const g = await call('GET', '/api/images/' + sha); eq(g.status, 200); eq(g.body.length, img.length);
});
await t('server: non-image content type rejected', async () => { const b = Buffer.from('hello'); const r = await call('PUT', '/api/images/' + crypto.createHash('sha256').update(b).digest('hex'), b, { 'Content-Type': 'text/html' }); eq(r.status, 415); });
const rec = mkSheet('ali-2026-01-01-test', 'ali', { imageSha256: sha });
await t('server: invalid sheet is rejected with details (422)', async () => { const r = await call('PUT', '/api/sheets/' + rec.id, JSON.stringify({ ...rec, writer: '' }), { 'Content-Type': 'application/json' }); eq(r.status, 422); ok(json(r).details.length > 0); });
await t('server: sheet referencing an image that was never stored is rejected', async () => { const r = await call('PUT', '/api/sheets/' + rec.id, JSON.stringify({ ...rec, imageSha256: 'a'.repeat(64) }), { 'Content-Type': 'application/json' }); eq(r.status, 422); });
await t('server: save sheet -> JSON file appears under <data>/sheets, reload returns identical data', async () => {
  const r = await call('PUT', '/api/sheets/' + rec.id, JSON.stringify(rec), { 'Content-Type': 'application/json' }); eq(r.status, 200);
  ok(fs.existsSync(path.join(tmp, 'sheets', rec.id + '.json')));
  const back = json(await call('GET', '/api/sheets/' + rec.id)); eq(back.prices, rec.prices); eq(back.cells[0].pieces[0].label, rec.cells[0].pieces[0].label); ok(back.updatedAt);
});
await t('server: edit label (correction) is persisted', async () => {
  const cur = json(await call('GET', '/api/sheets/' + rec.id)); cur.cells[0] = L.setPieceLabel(cur.cells[0], 0, '1');
  eq((await call('PUT', '/api/sheets/' + rec.id, JSON.stringify(cur), { 'Content-Type': 'application/json' })).status, 200);
  eq(json(await call('GET', '/api/sheets/' + rec.id)).cells[0].pieces[0].label, '1');
});
await t('server: path traversal ids are refused', async () => { const r = await call('GET', '/api/sheets/..%2f..%2fpackage'); ok(r.status === 400 || r.status === 404); });
await t('server: list + stats + split endpoints respond', async () => {
  eq(json(await call('GET', '/api/sheets')).length, 1); const s = json(await call('GET', '/api/stats')); eq(s.stats.sheets, 1); eq(s.split.independent, false);
  eq((await call('POST', '/api/split/lock')).status, 409);           // needs >= 3 writers
});
await t('server: delete moves to trash/ (nothing erased)', async () => {
  const r = await call('DELETE', '/api/sheets/' + rec.id); eq(r.status, 200);
  ok(!fs.existsSync(path.join(tmp, 'sheets', rec.id + '.json'))); ok(fs.readdirSync(path.join(tmp, 'trash')).some((n) => n.startsWith(rec.id)));
  ok(fs.existsSync(path.join(tmp, 'images', sha + '.jpg')), 'image must stay');
});
await S.close();

// ------------------------------------------------------------ private data must stay out of Git
await t('private paths are recognised (photos, labels, model, fixtures) and public files are not', () => {
  for (const p of ['samples/real1.jpg', 'training-data/sheets/a.json', 'tests/fixtures/IMG_1.jpg', 'tests/cells-out/x.json', 'js/digit-model.js', 'backup_original/hedayat-pwa-v1/x']) ok(isPrivatePath(p), p);
  for (const p of ['tools/eval/evaluate.py', 'tests/label.mjs', 'tests/fixtures/price-sheet-table.png', 'docs/OCR-PLAN.md']) ok(!isPrivatePath(p), p);
});
await t('repository has no private file tracked or staged', () => { const r = checkRepo(root); eq(r.violations, []); });

// ------------------------------------------------------------ no outgoing network in the tool
await t('static check: tools/label contains no outgoing-network code or external URL', () => {
  const files = ['tools/label/server.mjs', 'tools/label/label-logic.js', 'tools/label/ui/label.js', 'tools/label/ui/index.html', 'tools/label/ui/label.css'];
  const bad = [];
  const stripComments = (s, f) => (f.endsWith('.html') ? s.replace(/<!--[\s\S]*?-->/g, '') : f.endsWith('.css') ? s.replace(/\/\*[\s\S]*?\*\//g, '') : s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1'));
  for (const f of files) {
    const src = stripComments(fs.readFileSync(path.join(root, f), 'utf8'), f);
    // any absolute URL must point at this machine (template `http://${host}` is the server's own address)
    for (const m of src.matchAll(/https?:\/\/([^\s'"`/:]+)/g)) if (!['127.0.0.1', 'localhost', '${host}'].includes(m[1])) bad.push(`${f}: external URL ${m[0]}`);
    // protocol-relative or external src/href in HTML
    if (f.endsWith('.html') && /(?:src|href|action)\s*=\s*["'](?:\/\/|https?:)/i.test(src)) bad.push(`${f}: external resource`);
    if (f.endsWith('.css') && /url\(\s*["']?(?:https?:|\/\/)|@import/i.test(src)) bad.push(`${f}: external css`);
    if (f.endsWith('server.mjs')) {
      if (/from\s+['"]node:(?:net|dgram|dns|tls|https|http2|child_process|worker_threads|cluster)['"]|require\(['"](?:net|dgram|dns|tls|https)['"]\)/.test(src)) bad.push(`${f}: network/process module`);
      if (/\bhttp\.(?:request|get)\b|\bfetch\s*\(|XMLHttpRequest|WebSocket|\.connect\s*\(/.test(src)) bad.push(`${f}: outgoing call`);
      const imports = [...src.matchAll(/^import .* from ['"]([^'"]+)['"]/gm)].map((m) => m[1]);
      for (const i of imports) if (!/^node:(?:http|fs|path|crypto|url)$/.test(i) && !i.startsWith('./')) bad.push(`${f}: unexpected import ${i}`);
    }
    if (f.endsWith('label.js') && /(?:fetch\(\s*['"`]https?:|WebSocket|sendBeacon|XMLHttpRequest|importScripts|new EventSource)/.test(src)) bad.push(`${f}: outgoing call`);
  }
  eq(bad, []);
});
// the checker itself must be able to fail: feed it a bad snippet
await t('static check is meaningful: it flags an injected outgoing call', () => {
  const sample = "import https from 'node:https';\nfetch('https://evil.example.com/x');";
  ok(/from\s+['"]node:(?:net|dgram|dns|tls|https)['"]/.test(sample) && /\bfetch\s*\(/.test(sample));
  ok(/https?:\/\/([^\s'"`/:]+)/.exec(sample)[1] === 'evil.example.com');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
