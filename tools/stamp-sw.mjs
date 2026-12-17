// Usage: node tools/stamp-sw.mjs <pwa_dir>
// Writes the precache list + content-hash VERSION into <pwa_dir>/service-worker.js.
// Idempotent: it re-stamps an already stamped file.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve(process.argv[2]);
const SKIP = new Set(['service-worker.js']);
const skipFile = (rel) => SKIP.has(rel) || rel.startsWith('_') || rel.endsWith('.map') || rel.endsWith('.md') && !rel.startsWith('vendor/');
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else {
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (!skipFile(rel)) files.push(rel);
    }
  }
})(root);
files.sort();

const h = crypto.createHash('sha256');
for (const f of files) { h.update(f); h.update(fs.readFileSync(path.join(root, f))); }
const version = h.digest('hex').slice(0, 12);

const swPath = path.join(root, 'service-worker.js');
let sw = fs.readFileSync(swPath, 'utf8');
sw = sw.replace(/const VERSION = '[^']*';/, `const VERSION = '${version}';`);
sw = sw.replace(/const PRECACHE = \[[\s\S]*?\];/, `const PRECACHE = ${JSON.stringify(['./', ...files], null, 2)};`);
fs.writeFileSync(swPath, sw);
console.log(`stamped ${files.length} files, version ${version}`);
