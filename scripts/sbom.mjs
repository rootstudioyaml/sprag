#!/usr/bin/env node
// Writes a CycloneDX SBOM of the runtime dependencies, read from package-lock.json without
// installing anything. `node scripts/sbom.mjs` writes sbom.cdx.json in the repository root
// (gitignored, attached to the GitHub release by hand, see docs/RELEASING.md);
// `--stdout` only prints it.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const isWindows = process.platform === 'win32';

// npm on Windows is npm.cmd, which Node cannot spawn without a shell. Every argument here is a
// constant, so nothing is exposed to shell quoting. Elsewhere no shell is used.
const r = spawnSync(isWindows ? 'npm.cmd' : 'npm',
  ['sbom', '--sbom-format', 'cyclonedx', '--omit', 'dev', '--package-lock-only'],
  { cwd: root, encoding: 'utf8', shell: isWindows, windowsHide: true });

if (r.error || r.status !== 0) {
  const detail = r.error ? r.error.message : r.stderr;
  console.error(/unknown command/i.test(detail)
    ? 'sbom: this npm does not support "npm sbom". Update npm and try again.'
    : `sbom: npm sbom failed.\n${detail.trim()}`);
  process.exit(1);
}

// With --package-lock-only npm names the root component after the folder the repository sits in.
// The name people look up is the package name, so it is taken from package.json.
const bom = JSON.parse(r.stdout);
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
if (bom.metadata?.component) bom.metadata.component.name = pkg.name;
const out = JSON.stringify(bom, null, 2) + '\n';

if (process.argv.includes('--stdout')) {
  process.stdout.write(out);
} else {
  writeFileSync(new URL('../sbom.cdx.json', import.meta.url), out);
  console.log('sbom: wrote sbom.cdx.json');
}
