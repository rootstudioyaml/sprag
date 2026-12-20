/**
 * The Claude Code plugin (plugins/sprag) and the marketplace file that lists it
 * (.claude-plugin/marketplace.json) are read by Claude Code on other people's
 * machines, straight from this repository. Nothing here is built or published
 * by a release step, so a renamed CLI command or a changed install line would
 * break the plugin with no failing check. These tests are that check.
 *
 * `claude plugin validate .` remains the authority on the manifest shape; it
 * needs the Claude Code CLI, which CI does not have.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');

const market = JSON.parse(read('.claude-plugin', 'marketplace.json'));
const entry = market.plugins[0];
const pluginDir = join(ROOT, entry.source);
const manifest = JSON.parse(readFileSync(join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf8'));
const skillsDir = join(pluginDir, 'skills');
const skillNames = readdirSync(skillsDir).filter((n) => statSync(join(skillsDir, n)).isDirectory()).sort();

/** Frontmatter as a flat map of its single-line fields, plus the body below it. */
function skill(name) {
  const text = readFileSync(join(skillsDir, name, 'SKILL.md'), 'utf8');
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  assert.ok(m, `${name}/SKILL.md opens with frontmatter on its first line`);
  const fields = {};
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    assert.ok(kv, `${name}/SKILL.md frontmatter line is "key: value": ${line}`);
    fields[kv[1]] = kv[2];
  }
  return { fields, body: m[2], text };
}

test('the marketplace lists one plugin whose entry and manifest agree', () => {
  assert.equal(market.name, 'sprag');
  assert.ok(market.owner?.name);
  assert.ok(market.description);
  assert.equal(market.plugins.length, 1);

  // A relative source resolves from the repository root and may not leave it.
  assert.match(entry.source, /^\.\/[a-z0-9/_-]+$/);
  assert.ok(existsSync(join(pluginDir, '.claude-plugin', 'plugin.json')));

  // People install by the entry name and call skills by the manifest name, so
  // two different names make `claude plugin install <manifest name>` fail.
  assert.equal(entry.name, manifest.name);
  // An entry's description wins over the manifest's in listings; keep one text.
  assert.equal(entry.description, manifest.description);
});

test('the manifest carries the listing fields and no pinned version', () => {
  for (const key of ['name', 'displayName', 'description', 'homepage', 'repository', 'license']) {
    assert.ok(manifest[key], `plugin.json has ${key}`);
  }
  assert.ok(manifest.author?.name);
  assert.doesNotThrow(() => new URL(manifest.homepage));
  assert.equal(manifest.license, JSON.parse(read('package.json')).license);

  // With `version` set, Claude Code keeps every install on that version until
  // the string changes, and nothing in the release flow bumps it. Left out,
  // the commit SHA is the version and `claude plugin update` always moves.
  assert.equal(manifest.version, undefined);
  assert.equal(entry.version, undefined);
});

test('the icon is a square PNG in the size the plugin directory accepts', () => {
  const png = readFileSync(join(pluginDir, '.claude-plugin', 'icon.png'));
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  assert.equal(width, height);
  assert.ok(width >= 512 && width <= 2048, `icon is ${width}px`);
  assert.ok(png.length < 2 * 1024 * 1024);
});

test('every skill has a name that matches its folder and a description that fits the listing', () => {
  assert.deepEqual(skillNames, ['route-scan', 'savings', 'setup']);
  for (const name of skillNames) {
    const { fields } = skill(name);
    assert.equal(fields.name, name);
    assert.ok(fields.description.length > 40, `${name} has a description`);
    // Claude Code cuts the listing text at 1,536 characters.
    assert.ok(fields.description.length <= 1536);
  }
});

test('setup runs only when the user types it, and no skill pre-approves a command that changes anything', () => {
  assert.equal(skill('setup').fields['disable-model-invocation'], 'true');

  for (const name of skillNames) {
    const allowed = skill(name).fields['allowed-tools'] || '';
    const patterns = [...allowed.matchAll(/Bash\(([^)]*)\)/g)].map((m) => m[1]);
    assert.ok(patterns.length > 0, `${name} lists its read-only commands`);
    for (const p of patterns) {
      // Exact commands only: a wildcard after `sprag saved` would also approve
      // `sprag saved reset`.
      assert.ok(!p.includes('*'), `${name}: "${p}" has no wildcard`);
      assert.doesNotMatch(p, /\b(npm|npx|install|uninstall|promote|dismiss|reset|undo|keep|rm|sudo|on|off)\b/, `${name}: "${p}" only reads`);
    }
  }
});

test('every sprag command a skill names exists in the CLI', () => {
  const seen = new Set();
  for (const name of skillNames) {
    const { text } = skill(name);
    for (const m of text.matchAll(/\bsprag ([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/g)) {
      const [, command, sub] = m;
      const file = join(ROOT, 'src', 'commands', `${command}.js`);
      assert.ok(existsSync(file), `${name}: \`sprag ${command}\` has a command module`);
      seen.add(command);
      if (!sub) continue;
      // A second word is a subcommand only when the command's own source tests
      // for it; otherwise it is prose that followed the command name.
      const source = readFileSync(file, 'utf8');
      if (source.includes(`'${sub}'`)) seen.add(`${command} ${sub}`);
    }
  }
  // The subcommands the skills depend on, named so that a rename fails here
  // and not on a user's machine.
  for (const needed of [
    'install', 'uninstall',
    'route-scan', 'route-scan savings', 'route-scan rules', 'route-scan dismiss',
    'harness promote', 'harness uninit',
    'routing status',
    'saved', 'saved reset', 'saved undo',
  ]) {
    assert.ok(seen.has(needed), `a skill names \`sprag ${needed}\` and the CLI has it`);
  }
});

test('the install lines in the READMEs name this marketplace, this plugin and its directories', () => {
  const topDir = entry.source.split('/')[1];
  const add = `claude plugin marketplace add rootstudioyaml/sprag --sparse .claude-plugin ${topDir}`;
  const install = `claude plugin install ${entry.name}@${market.name}`;
  assert.ok(JSON.parse(read('package.json')).repository.url.includes('rootstudioyaml/sprag'));

  for (const file of ['README.md', 'README.ko.md', join(entry.source, 'README.md')]) {
    const text = read(file);
    assert.ok(text.includes(add), `${file} has the marketplace add line`);
    assert.ok(text.includes(install), `${file} has the plugin install line`);
    for (const name of skillNames) {
      assert.ok(text.includes(`/${manifest.name}:${name}`), `${file} names /${manifest.name}:${name}`);
    }
  }
});

test('the plugin stays out of the npm package', () => {
  const { files } = JSON.parse(read('package.json'));
  assert.ok(!files.some((f) => f.startsWith('plugins') || f.startsWith('.claude-plugin')));
});
