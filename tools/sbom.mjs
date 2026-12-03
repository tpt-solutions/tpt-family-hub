#!/usr/bin/env node
// Writes a CycloneDX 1.5 software bill of materials for the web app (npm) and the Rust crates (cargo).
// Usage: node tools/sbom.mjs <output.json>
// No dependencies. Commands run with execFileSync and fixed arguments, never through a shell.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outPath = process.argv[2];
if (!outPath) {
  console.error('usage: node tools/sbom.mjs <output.json>');
  process.exit(2);
}

/** An SPDX expression ("MIT OR Apache-2.0") or a plain licence string, as CycloneDX wants it. */
function licenseEntry(text) {
  if (!text) return undefined;
  const expression = String(text).trim();
  if (/\b(OR|AND|WITH)\b|[()]/.test(expression)) return [{ expression }];
  return [{ license: { name: expression } }];
}

function npmComponents() {
  const lockPath = join(root, 'web', 'package-lock.json');
  if (!existsSync(lockPath)) return [];
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  const out = [];
  for (const [path, info] of Object.entries(lock.packages ?? {})) {
    if (!path.startsWith('node_modules/') || !info.version) continue;
    const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
    const manifest = join(root, 'web', path, 'package.json');
    let license = info.license;
    if (!license && existsSync(manifest)) {
      try {
        license = JSON.parse(readFileSync(manifest, 'utf8')).license;
      } catch {
        // A damaged manifest leaves the licence unknown, which is recorded as such.
      }
    }
    const licenses = licenseEntry(typeof license === 'string' ? license : null);
    out.push({
      type: 'library',
      'bom-ref': `npm:${name}@${info.version}`,
      name,
      version: info.version,
      purl: `pkg:npm/${name.replace(/^@/, '%40')}@${info.version}`,
      ...(licenses ? { licenses } : {}),
    });
  }
  return out;
}

function cargoComponents() {
  const raw = execFileSync('cargo', ['metadata', '--format-version', '1'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const meta = JSON.parse(raw);
  return meta.packages
    .filter((p) => p.source !== null) // workspace members have no source; they are the application itself
    .map((p) => ({
      type: 'library',
      'bom-ref': `cargo:${p.name}@${p.version}`,
      name: p.name,
      version: p.version,
      purl: `pkg:cargo/${p.name}@${p.version}`,
      ...(p.license ? { licenses: licenseEntry(p.license) } : {}),
    }));
}

const components = [...npmComponents(), ...cargoComponents()].sort((a, b) => a['bom-ref'].localeCompare(b['bom-ref']));

const sbom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  serialNumber: `urn:uuid:${randomUUID()}`,
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
    component: { type: 'application', name: 'tpt-family-hub', version: '0.2.0' },
  },
  components,
};

mkdirSync(dirname(resolve(outPath)), { recursive: true });
writeFileSync(outPath, JSON.stringify(sbom, null, 2) + '\n');
console.log(`sbom: ${components.length} components (${components.filter((c) => c['bom-ref'].startsWith('npm:')).length} npm, ${components.filter((c) => c['bom-ref'].startsWith('cargo:')).length} cargo) -> ${outPath}`);
