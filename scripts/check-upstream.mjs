/**
 * Compares upstream/rubik_solver with the recorded upstream commit (UPSTREAM.json) in a local
 * rubik_solver git checkout, using git's own blob hashes (line endings normalised):
 *
 *   RUBIK_SOLVER_DIR=D:\Github\example\rubik_solver npm run upstream:check
 *
 * Prints every vendored file that differs from upstream (the CubeVision adaptations) and every
 * upstream file under src/, demo/ or tests/ that is not vendored. Read-only: it never writes to the
 * checkout.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VENDOR = path.join(ROOT, 'upstream', 'rubik_solver');
const repo = process.env.RUBIK_SOLVER_DIR;
if (!repo) {
  console.error('Set RUBIK_SOLVER_DIR to a local rubik_solver git checkout.');
  process.exit(2);
}
const { commit } = JSON.parse(fs.readFileSync(path.join(VENDOR, 'UPSTREAM.json'), 'utf8'));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const upstream = new Map();
for (const line of git(repo, 'ls-tree', '-r', commit).split('\n').filter(Boolean)) {
  const [meta, file] = line.split('\t');
  upstream.set(file, meta.split(' ')[2]);
}

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
let verbatim = 0;
const adapted = [];
const local = [];
const vendored = new Set();
for (const file of walk(VENDOR)) {
  const rel = path.relative(VENDOR, file).split(path.sep).join('/');
  vendored.add(rel);
  if (!upstream.has(rel)) {
    local.push(rel);
    continue;
  }
  const hash = git(ROOT, 'hash-object', `--path=upstream/rubik_solver/${rel}`, file).trim();
  if (hash === upstream.get(rel)) verbatim++;
  else adapted.push(rel);
}
const missing = [...upstream.keys()].filter((f) => /^(src|demo|tests)\//.test(f) && !f.startsWith('tests/fixtures/') && !vendored.has(f));

console.log(`upstream commit ${commit}`);
console.log(`verbatim: ${verbatim}`);
console.log(`adapted (${adapted.length}):\n${adapted.map((f) => `  ${f}`).join('\n')}`);
console.log(`CubeVision-only (${local.length}):\n${local.map((f) => `  ${f}`).join('\n')}`);
console.log(`upstream source not vendored (${missing.length})${missing.length ? `:\n${missing.map((f) => `  ${f}`).join('\n')}` : ''}`);
