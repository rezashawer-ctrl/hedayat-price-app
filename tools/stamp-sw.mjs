// Usage: node tools/stamp-sw.mjs <pwa_dir>
// Writes the precache list + content-hash VERSION into <pwa_dir>/service-worker.js.
// Idempotent: it re-stamps an already stamped file. Only the public PWA tree is
// eligible; development/private trees are excluded even if someone passes repo root.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const root = path.resolve(process.argv[2]);
if (!root || !fs.existsSync(path.join(root, 'service-worker.js'))) {
  throw new Error('Usage: node tools/stamp-sw.mjs <pwa_dir containing service-worker.js>');
}
const SKIP = new Set(['service-worker.js', '.gitignore', 'js/digit-model.js']);
const EXCLUDED_DIRS = new Set([
  '.git', 'node_modules', 'tests', 'tools', 'docs', 'samples',
  'training-data', 'training_data', 'backup_original', 'hedayat-pwa', 'release',
]);
const excluded = [];
const skipFile = (rel) => SKIP.has(rel) || rel.startsWith('_') || rel.endsWith('.map') ||
  (rel.endsWith('.md') && !rel.startsWith('vendor/')) ||
  /(^|\/)(?:IMG_[^\/]*|[^\/]+\.(?:npz|pgm))$/i.test(rel);
const files = [];
(function walk(dir, prefix = '') {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) {
      // Do not even descend into private/development/duplicate trees.
      if (EXCLUDED_DIRS.has(rel)) { excluded.push(`${rel}/`); continue; }
      walk(full, rel);
    } else {
      if (skipFile(rel)) { excluded.push(rel); continue; }
      files.push(rel);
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
console.log(`stamped ${files.length} files, version ${version}; excluded ${excluded.length} development/private entries`);
