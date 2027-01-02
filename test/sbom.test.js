import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from './helpers/child-env.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const json = (name) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));

test('the SBOM is CycloneDX and lists the runtime dependencies only', (t) => {
  // npm gets an empty home of its own, like every other child a test starts.
  const home = mkdtempSync(join(tmpdir(), 'sprag-sbom-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = spawnSync(process.execPath, [`${ROOT}scripts/sbom.mjs`, '--stdout'], {
    encoding: 'utf8',
    // The lockfile is the only input, so npm is held offline.
    env: childEnv({ HOME: home, npm_config_offline: 'true', npm_config_update_notifier: 'false' }),
    windowsHide: true,
  });
  if (r.status !== 0 && r.stderr.includes('does not support "npm sbom"')) {
    t.skip('this npm has no sbom command');
    return;
  }
  assert.equal(r.status, 0, r.stderr);

  const bom = JSON.parse(r.stdout);
  assert.equal(bom.bomFormat, 'CycloneDX');
  const names = bom.components.map((c) => (c.group ? `${c.group}/${c.name}` : c.name));
  assert.ok(names.includes('smol-toml'), `smol-toml is missing from ${names.join(', ')}`);

  const runtime = Object.entries(json('package-lock.json').packages)
    .filter(([path, entry]) => path && !entry.dev)
    .map(([path]) => path.split('node_modules/').pop());
  assert.deepEqual([...new Set(names)].sort(), [...new Set(runtime)].sort());
  for (const dev of Object.keys(json('package.json').devDependencies || {})) {
    assert.ok(!names.includes(dev), `development dependency ${dev} is in the SBOM`);
  }
});
