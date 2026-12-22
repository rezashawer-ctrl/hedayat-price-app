// Guard: private photos and training data must never be tracked or staged in Git.
//   node tools/check-private.mjs
// Exit code 1 if a private path is tracked or staged. Also usable from tests.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Two artificial test fixtures (generated, no real photo) are intentionally tracked.
const ALLOWED = new Set(['tests/fixtures/price-sheet-table.png', 'tests/fixtures/price-sheet-list.png']);

const PRIVATE_PATTERNS = [
  /^samples\//,
  /^training-data\//,
  /^training_data\//,
  /^tests\/fixtures\//,
  /^tests\/cells-out\//,
  /^tests\/synthetic\//,
  /^backup_original\/hedayat-pwa-(?:publish-)?v/,
  /^js\/digit-model\.js$/,
  /^tests\/dbg-/,
  /^dbg\.mjs$/,
  /^tests\/_dbg\.mjs$/,
  /^tests\/_diag.*\.mjs$/,
];

export function isPrivatePath(p) {
  const s = String(p).replace(/\\/g, '/').replace(/^\.\//, '');
  if (ALLOWED.has(s)) return false;
  return PRIVATE_PATTERNS.some((re) => re.test(s));
}

export function checkRepo(root) {
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
  const tracked = git(['ls-files']);
  const staged = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR']);
  const violations = [];
  for (const f of tracked) if (isPrivatePath(f)) violations.push({ source: 'tracked', path: f });
  for (const f of staged) if (isPrivatePath(f)) violations.push({ source: 'staged', path: f });
  return { tracked: tracked.length, staged: staged.length, violations };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const r = checkRepo(root);
  if (r.violations.length) {
    console.error('PRIVATE FILES IN GIT:');
    for (const v of r.violations) console.error(`  [${v.source}] ${v.path}`);
    process.exit(1);
  }
  console.log(`OK: no private files tracked or staged (${r.tracked} tracked files checked).`);
}
