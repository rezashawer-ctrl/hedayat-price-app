import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.join(here, '..', 'tools', 'stamp-sw.mjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hedayat-sw-stamp-'));
const put = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
put('service-worker.js', "const VERSION = 'old';\nconst PRECACHE = [];\n");
put('index.html', '<h1>public</h1>');
put('js/app.js', 'export const publicApp = true;\n');
put('js/price-validation.js', 'export const publicPolicy = true;\n');
put('js/digit-model.js', 'private experimental model\n');
put('tests/fixtures/IMG_20261217_082047_942.jpg', 'private image bytes');
put('tests/cells-out/summary.json', '{}');
put('training-data/sheets/private.json', '{"private":true}');
put('samples/real1.pgm', 'private pixels');
put('backup_original/private.html', 'private backup');
put('docs/private.txt', 'private docs');
put('hedayat-pwa/nested.js', 'duplicate tree');
put('release/hedayat-pwa-publish/nested.js', 'duplicate tree');

const run = () => execFileSync(process.execPath, [tool, root], { encoding: 'utf8' });
const firstLog = run();
const first = fs.readFileSync(path.join(root, 'service-worker.js'), 'utf8');
assert.match(first, /const VERSION = '[0-9a-f]{12}';/);
for (const publicFile of ['index.html', 'js/app.js', 'js/price-validation.js']) assert.ok(first.includes(`"${publicFile}"`), publicFile);
for (const privateFile of ['IMG_20261217', 'training-data', 'samples/', 'backup_original', 'digit-model', 'nested.js', 'tests/', 'docs/private']) {
  assert.ok(!first.includes(privateFile), `private/development path leaked: ${privateFile}`);
}
const files = ['index.html', 'js/app.js', 'js/price-validation.js'].sort();
const hash = crypto.createHash('sha256');
for (const f of files) { hash.update(f); hash.update(fs.readFileSync(path.join(root, f))); }
assert.ok(first.includes(`const VERSION = '${hash.digest('hex').slice(0, 12)}';`), 'independent content hash matches');
run();
assert.equal(fs.readFileSync(path.join(root, 'service-worker.js'), 'utf8'), first, 'stamp is idempotent');
console.log(`sw-stamp: public/private exclusion, independent hash, and idempotence passed; ${firstLog.trim()}`);
