// Local-only labelling server (development tool, NOT part of the shipped app).
//   node tools/label/server.mjs [port] [dataDir]
// - Listens on 127.0.0.1 only; rejects any request whose Host/Origin is not that address (DNS-rebinding guard).
// - Makes NO outgoing network connection of any kind (no fetch/http.request/DNS in this file).
// - Stores everything under <dataDir> (default: <repo>/training-data):
//     images/<sha256>.<ext>   copy of the photo (never overwritten, originals elsewhere are never touched)
//     sheets/<id>.json        one labelled sheet (see label-logic.js for the structure)
//     trash/                  "deleted" sheets are moved here, never erased
//     split-lock.json         writers frozen into the test set
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateSheet, sheetSummary, splitSheets, stats, readiness, writerKey, VERSION } from './label-logic.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

export function createLabelServer({ dataDir = path.join(ROOT, 'training-data') } = {}) {
  const dirs = { images: path.join(dataDir, 'images'), sheets: path.join(dataDir, 'sheets'), trash: path.join(dataDir, 'trash') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const lockFile = path.join(dataDir, 'split-lock.json');

  const STATIC = {
    '/': path.join(HERE, 'ui', 'index.html'),
    '/ui/label.js': path.join(HERE, 'ui', 'label.js'),
    '/ui/label.css': path.join(HERE, 'ui', 'label.css'),
    '/label/label-logic.js': path.join(HERE, 'label-logic.js'),
    '/js/table-detect.js': path.join(ROOT, 'js', 'table-detect.js'),
    '/js/cell-cut.js': path.join(ROOT, 'js', 'cell-cut.js'),
    '/js/price-groups.js': path.join(ROOT, 'js', 'price-groups.js'),
  };
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };
  const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
  const MAX_JSON = 40 * 1024 * 1024, MAX_IMG = 25 * 1024 * 1024;
  const ID_RE = /^[A-Za-z0-9_-]{1,64}$/, SHA_RE = /^[0-9a-f]{64}$/;

  const send = (res, code, body, type = 'application/json; charset=utf-8', extra = {}) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(code, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...extra });
    res.end(buf);
  };
  const err = (res, code, message, details) => send(res, code, { error: message, details });
  const readBody = (req, max) => new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > max) { reject(Object.assign(new Error('حجم درخواست زیاد است'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
  const atomicWrite = (file, data) => { const tmp = `${file}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); };
  const readSheet = (id) => JSON.parse(fs.readFileSync(path.join(dirs.sheets, `${id}.json`), 'utf8'));
  const listSheets = () => fs.readdirSync(dirs.sheets).filter((n) => n.endsWith('.json')).map((n) => { try { return JSON.parse(fs.readFileSync(path.join(dirs.sheets, n), 'utf8')); } catch { return null; } }).filter(Boolean);
  const readLock = () => { try { return JSON.parse(fs.readFileSync(lockFile, 'utf8')); } catch { return null; } };

  let allowedHosts = new Set();
  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || '';
      if (!allowedHosts.has(host)) return err(res, 403, 'Host مجاز نیست.');
      const origin = req.headers.origin;
      if (origin && origin !== `http://${host}`) return err(res, 403, 'Origin مجاز نیست.');
      const url = new URL(req.url, `http://${host}`);
      const p = url.pathname;

      if (req.method === 'GET' && STATIC[p]) return send(res, 200, fs.readFileSync(STATIC[p]), TYPES[path.extname(STATIC[p])]);

      if (p === '/api/sheets' && req.method === 'GET') return send(res, 200, listSheets().map(sheetSummary).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))));

      let m = p.match(/^\/api\/sheets\/([^/]+)$/);
      if (m) {
        const id = m[1];
        if (!ID_RE.test(id)) return err(res, 400, 'شناسه نامعتبر است.');
        const file = path.join(dirs.sheets, `${id}.json`);
        if (req.method === 'GET') return fs.existsSync(file) ? send(res, 200, fs.readFileSync(file)) : err(res, 404, 'پیدا نشد.');
        if (req.method === 'PUT') {
          let rec; try { rec = JSON.parse((await readBody(req, MAX_JSON)).toString('utf8')); } catch (e) { return err(res, e.code || 400, e.code === 413 ? e.message : 'JSON نامعتبر است.'); }
          if (rec && rec.id !== id) return err(res, 400, 'شناسه داخل رکورد با آدرس یکی نیست.');
          const problems = validateSheet(rec);
          if (problems.length) return err(res, 422, 'رکورد معتبر نیست.', problems);
          if (!fs.existsSync(path.join(dirs.images, ...[fs.readdirSync(dirs.images).find((n) => n.startsWith(rec.imageSha256 + '.')) || '\0none']))) return err(res, 422, 'ابتدا تصویر باید ذخیره شود.', ['imageSha256 در images پیدا نشد.']);
          const now = new Date().toISOString();
          rec.updatedAt = now; rec.createdAt = rec.createdAt || now;
          atomicWrite(file, JSON.stringify(rec, null, 1));
          return send(res, 200, sheetSummary(rec));
        }
        if (req.method === 'DELETE') {            // soft delete: move to trash
          if (!fs.existsSync(file)) return err(res, 404, 'پیدا نشد.');
          const dest = path.join(dirs.trash, `${id}.${Date.now()}.json`);
          fs.renameSync(file, dest);
          return send(res, 200, { movedTo: path.relative(dataDir, dest).split(path.sep).join('/') });
        }
      }

      m = p.match(/^\/api\/images\/([0-9a-f]{64})$/);
      if (m) {
        const sha = m[1];
        const existing = fs.readdirSync(dirs.images).find((n) => n.startsWith(sha + '.'));
        if (req.method === 'GET') return existing ? send(res, 200, fs.readFileSync(path.join(dirs.images, existing)), TYPES[path.extname(existing)] || 'application/octet-stream') : err(res, 404, 'پیدا نشد.');
        if (req.method === 'PUT') {
          if (existing) return send(res, 200, { stored: false, file: existing });     // never overwrite
          let buf; try { buf = await readBody(req, MAX_IMG); } catch (e) { return err(res, e.code || 400, e.message); }
          const real = crypto.createHash('sha256').update(buf).digest('hex');
          if (real !== sha) return err(res, 422, 'هش تصویر با آدرس نمی‌خواند.');
          const ct = (req.headers['content-type'] || '').split(';')[0];
          const ext = ct === 'image/png' ? '.png' : ct === 'image/webp' ? '.webp' : ct === 'image/jpeg' ? '.jpg' : null;
          if (!ext) return err(res, 415, 'فقط JPEG، PNG یا WebP.');
          atomicWrite(path.join(dirs.images, sha + ext), buf);
          return send(res, 201, { stored: true, file: sha + ext });
        }
      }

      if (p === '/api/stats' && req.method === 'GET') {
        const sheets = listSheets();
        const sp = splitSheets(sheets, { lock: readLock() });
        const st = stats(sheets, sp.assignment);
        return send(res, 200, { version: VERSION, stats: st, split: sp, readiness: readiness(st), lock: readLock() });
      }
      if (p === '/api/split/lock' && req.method === 'POST') {
        const sheets = listSheets();
        const sp = splitSheets(sheets, { lock: readLock() });
        if (!sp.independent) return err(res, 409, 'تا حداقل ۳ نویسنده نداشته باشید آزمون مستقل قابل قفل‌کردن نیست.');
        const test = Object.entries(sp.writers).filter(([, w]) => w.split === 'test').map(([k]) => k);
        atomicWrite(lockFile, JSON.stringify({ test, lockedAt: new Date().toISOString() }, null, 1));
        return send(res, 200, { test });
      }
      return err(res, 404, 'پیدا نشد.');
    } catch (e) {
      return err(res, 500, 'خطای داخلی', String(e && e.message || e));
    }
  });

  return {
    server, dirs, dataDir,
    listen: (port = 8765) => new Promise((resolve) => server.listen(port, '127.0.0.1', () => {
      const actual = server.address().port;
      allowedHosts = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`]);
      resolve(actual);
    })),
    close: () => new Promise((r) => server.close(r)),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = +process.argv[2] || 8765;
  const dataDir = process.argv[3] ? path.resolve(process.argv[3]) : undefined;
  const s = createLabelServer({ dataDir });
  const actual = await s.listen(port);
  console.log(`Hedayat labelling tool: http://127.0.0.1:${actual}/`);
  console.log(`Data folder: ${s.dataDir}`);
  console.log('Local only; nothing is sent anywhere. Ctrl+C to stop.');
}
