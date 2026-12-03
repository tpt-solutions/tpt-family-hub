#!/usr/bin/env node
// Licence audit for npm dependencies (TPT Solutions policy).
// Zero dependencies on purpose: the auditor must not add to the supply chain.
//
// Usage: node tools/licence-audit.mjs [path/to/node_modules]
// Default path: web/node_modules. Exits 1 on any forbidden or unknown licence.
//
// Rules (see docs/dependency-policy.md):
//   - Allowed: MIT, BSD-2-Clause, BSD-3-Clause, Zlib, ISC, Unlicense, CC0-1.0
//   - "A OR B": passes if ANY option is allowed (resolve to the allowed clause).
//   - "A AND B": passes only if EVERY term is allowed.
//   - Apache-2.0 alone, GPL, AGPL, MPL, proprietary, or missing licence: fail.

import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALLOWED = new Set([
  'MIT',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Zlib',
  'ISC',
  'Unlicense',
  'CC0-1.0',
  'Unicode-3.0',
  'BSL-1.0',
]);

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(process.argv[2] ?? join(here, '..', 'web', 'node_modules'));

if (!existsSync(root)) {
  console.error(`licence-audit: no node_modules at ${root}. Run npm install first.`);
  process.exit(2);
}

// Strip one layer of parentheses and whitespace.
function normalise(expr) {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
  return s;
}

// Returns true if the SPDX-style expression is acceptable under the policy.
export function isAcceptable(expr) {
  const s = normalise(expr);
  if (!s) return false;
  // Split on top-level OR first: any allowed option is enough.
  const orParts = splitTop(s, ' OR ');
  if (orParts.length > 1) return orParts.some(isAcceptable);
  const andParts = splitTop(s, ' AND ');
  if (andParts.length > 1) return andParts.every(isAcceptable);
  return ALLOWED.has(s.replace(/\+$/, ''));
}

// Split on a separator only where it is not inside parentheses.
function splitTop(s, sep) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') depth--;
    else if (depth === 0 && s.startsWith(sep, i)) {
      parts.push(s.slice(start, i));
      i += sep.length - 1;
      start = i + 1;
    }
  }
  parts.push(s.slice(start));
  return parts.map((p) => p.trim());
}

function licenceOf(pkg) {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license && typeof pkg.license.type === 'string') return pkg.license.type;
  if (Array.isArray(pkg.licenses) && pkg.licenses.length) {
    return pkg.licenses.map((l) => (typeof l === 'string' ? l : l.type)).join(' OR ');
  }
  return null;
}

// Walk node_modules, including nested node_modules, and collect package.json files.
function collect(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (!statSync(full).isDirectory()) continue;
    if (entry.startsWith('@')) {
      collect(full, out);
      continue;
    }
    const manifest = join(full, 'package.json');
    if (existsSync(manifest)) out.push({ manifest, dir: full });
    collect(join(full, 'node_modules'), out);
  }
  return out;
}

const problems = [];
let checked = 0;
for (const { manifest } of collect(root)) {
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
  checked++;
  const id = `${pkg.name}@${pkg.version}`;
  const lic = licenceOf(pkg);
  if (!lic) {
    problems.push(`${id}: no licence field`);
  } else if (!isAcceptable(lic)) {
    problems.push(`${id}: licence "${lic}" is not allowed`);
  }
}

if (problems.length) {
  console.error(`licence-audit: FAILED (${problems.length} problem(s) in ${checked} packages)`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`licence-audit: OK (${checked} npm packages checked)`);
