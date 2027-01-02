/**
 * The harness block in two languages, and taking the global harness back out.
 *
 * An English user used to get a Korean block in ~/.claude/CLAUDE.md, and
 * `sprag uninstall` left that block and its rule files behind, so sessions kept
 * loading rules that delegate to agents the uninstall had just deleted.
 *
 * HOME and the config dir point into a temp directory before any path is
 * resolved; nothing here reads or writes the real ~/.claude.
 */
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from './helpers/child-env.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');
const SANDBOX = mkdtempSync(join(tmpdir(), 'sprag-harness-uninstall-'));
const HOME = join(SANDBOX, 'home');
const DIR = join(HOME, '.claude');
const CFG = join(SANDBOX, 'cfg');
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.XDG_CONFIG_HOME = CFG;
delete process.env.CLAUDE_CONFIG_DIR;
after(() => rmSync(SANDBOX, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const {
  HARNESS_BLOCK_BEGIN, HARNESS_BLOCK_END, HARNESS_SECTIONS, RATCHET_IMPORT_RE, MODEL_RATCHET_IMPORT_RE,
  PRESET_RATCHET_IMPORT_RE, appendRatchetRule, harnessClaudeMdBlock, harnessHeading, harnessHeadings, harnessRatchetMdInitial,
} = await import('../src/harness-templates.js');
const { harnessInit, harnessListRules, harnessStatus, harnessUninit, harnessUninstallGlobal } = await import('../src/harness.js');
const { setUserLanguage } = await import('../src/config.js');
const { TEAM_RATCHET_MARKER } = await import('../src/team-ratchet.js');

const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/;
const CLAUDE_MD = join(DIR, 'CLAUDE.md');
const at = (name) => join(DIR, name);
const read = (path) => readFileSync(path, 'utf8');

beforeEach(() => {
  rmSync(HOME, { recursive: true, force: true });
  rmSync(CFG, { recursive: true, force: true });
  mkdirSync(DIR, { recursive: true });
});

test('the English block has no Korean, all five headings, the imports and both markers', () => {
  const block = harnessClaudeMdBlock('global', { lang: 'en' });
  assert.doesNotMatch(block, HANGUL);
  for (const s of HARNESS_SECTIONS) assert.ok(block.includes(`\n${s.headingEn}\n`), s.id);
  for (const re of [RATCHET_IMPORT_RE, MODEL_RATCHET_IMPORT_RE, PRESET_RATCHET_IMPORT_RE]) assert.match(block, re);
  assert.ok(block.startsWith(`${HARNESS_BLOCK_BEGIN}\n`));
  assert.ok(block.endsWith(`${HARNESS_BLOCK_END}\n`));
  assert.doesNotMatch(harnessClaudeMdBlock('project', { lang: 'en' }), PRESET_RATCHET_IMPORT_RE);
});

test('Korean stays the default, and both languages end in the same import lines', () => {
  const tail = (b) => b.slice(b.search(/^@/m));
  for (const scope of ['project', 'global']) {
    assert.equal(harnessClaudeMdBlock(scope), harnessClaudeMdBlock(scope, { lang: 'ko' }));
    assert.match(harnessClaudeMdBlock(scope), HANGUL);
    assert.equal(tail(harnessClaudeMdBlock(scope, { lang: 'en' })), tail(harnessClaudeMdBlock(scope)));
  }
  assert.equal(harnessRatchetMdInitial(), harnessRatchetMdInitial({ lang: 'ko' }));
  const [ratchet, , pev] = HARNESS_SECTIONS;
  assert.equal(harnessHeading(ratchet, 'ko'), ratchet.heading);
  assert.equal(harnessHeading(ratchet, 'en'), ratchet.headingEn);
  assert.equal(harnessHeadings(ratchet).length, 2);
  assert.equal(harnessHeadings(pev).length, 1, 'the PEV heading is the same in both languages');
});

test('a block in either language scores 5/5', () => {
  for (const lang of ['ko', 'en']) {
    writeFileSync(CLAUDE_MD, harnessClaudeMdBlock('global', { lang }));
    const s = harnessStatus(SANDBOX, { scope: 'global' });
    assert.equal(s.configured, 5, lang);
    assert.deepEqual(s.missing, []);
    assert.equal(s.custom, false);
  }
});

test('init writes the block and ratchet.md in the recorded language', () => {
  for (const lang of ['en', 'ko']) {
    rmSync(DIR, { recursive: true, force: true });
    setUserLanguage(lang);
    harnessInit({ scope: 'global' });
    assert.equal(read(CLAUDE_MD), harnessClaudeMdBlock('global', { lang }));
    assert.equal(read(at('ratchet.md')), harnessRatchetMdInitial({ lang }));
  }
});

test('the English ratchet.md lists no rule until one is appended', () => {
  const initial = harnessRatchetMdInitial({ lang: 'en' });
  assert.doesNotMatch(initial, HANGUL);
  assert.ok(initial.endsWith('\n## Rules\n\n'));
  writeFileSync(at('ratchet.md'), initial);
  assert.equal(harnessListRules({ scope: 'global' }).rules.length, 0);
  writeFileSync(at('ratchet.md'), appendRatchetRule(initial, 'when A → do B'));
  assert.deepEqual(harnessListRules({ scope: 'global' }).rules.map((r) => r.text.replace(/^[\d-]+: /, '')), ['when A → do B']);
});

test('uninstall removes everything a global init created', () => {
  for (const lang of ['en', 'ko']) {
    mkdirSync(DIR, { recursive: true });
    setUserLanguage(lang);
    harnessInit({ scope: 'global' });
    const r = harnessUninstallGlobal();
    assert.equal(r.blockRemoved, true);
    assert.deepEqual(r.kept, []);
    for (const name of ['CLAUDE.md', 'ratchet.md', 'ratchet-model.md', 'ratchet-preset.md']) assert.equal(existsSync(at(name)), false, name);
    assert.equal(r.backedUp.length, 1);
    assert.equal(read(r.backedUp[0]), harnessClaudeMdBlock('global', { lang }));
  }
  const again = harnessUninstallGlobal();
  assert.deepEqual(again, { removed: [], kept: [], backedUp: [], blockRemoved: false }, 'a second run is silent');
});

test('text around the block comes back byte for byte', () => {
  setUserLanguage('en');
  for (const own of ['# Mine\n\n- keep\n', '# Mine\n\n\n\n', '# Mine\r\n\r\ntext\r\n']) {
    writeFileSync(CLAUDE_MD, own);
    harnessInit({ scope: 'global' });
    harnessUninstallGlobal();
    assert.equal(read(CLAUDE_MD), own);
  }
  // Text below the block must not be joined to the line above it.
  const block = harnessClaudeMdBlock('global', { lang: 'en' });
  writeFileSync(CLAUDE_MD, `# Above\n\n${block}# Below\n`);
  harnessUninstallGlobal();
  assert.equal(read(CLAUDE_MD), '# Above\n\n# Below\n');
  // Older versions could append a second block; one left behind still loads.
  writeFileSync(CLAUDE_MD, `# Above\n\n${harnessClaudeMdBlock('global')}\n${block}`);
  harnessUninstallGlobal();
  assert.equal(read(CLAUDE_MD), '# Above\n');
});

test('a block without an end marker is reported and left alone, and so is the text after it', () => {
  const own = `# Above\n${HARNESS_BLOCK_BEGIN}\nmy text\n`;
  writeFileSync(CLAUDE_MD, own);
  const r = harnessUninstallGlobal({ lang: 'en' });
  assert.equal(read(CLAUDE_MD), own);
  assert.equal(r.blockRemoved, false);
  assert.match(r.kept.join('\n'), /CLAUDE\.md \(harness block has a begin marker but no end marker/);

  // With a complete block further down, only that one goes.
  writeFileSync(CLAUDE_MD, `${own}\n${harnessClaudeMdBlock('global')}`);
  const both = harnessUninit({ scope: 'global' });
  assert.equal(read(CLAUDE_MD), own);
  assert.equal(both.removed.length, 1);
  assert.equal(both.brokenBlock, true);
});

test('a ratchet.md with rules or other text of the user stays, with purge too', () => {
  const rules = ['one', 'two', 'three'].reduce(appendRatchetRule, harnessRatchetMdInitial({ lang: 'en' }));
  for (const purge of [false, true]) {
    writeFileSync(at('ratchet.md'), rules);
    writeFileSync(at('ratchet-model.md'), 'generated');
    const r = harnessUninstallGlobal({ purge, lang: 'en' });
    assert.equal(read(at('ratchet.md')), rules);
    assert.deepEqual(r.kept, [`${at('ratchet.md')} (3 rules you added)`]);
    assert.deepEqual(r.removed, ['ratchet-model.md']);
  }
  for (const text of [`${harnessRatchetMdInitial()}1. a numbered rule\n`, 'my own notes\n']) {
    writeFileSync(at('ratchet.md'), text);
    assert.equal(harnessUninstallGlobal({ lang: 'en' }).kept.length, 1);
    assert.equal(read(at('ratchet.md')), text);
  }
  // No rules, but a header this version did not write: deleted with a backup.
  const old = '# Ratchet Rules (auto-grown by claude-token-saver)\n\nnote\n\n## Rules\n\n';
  writeFileSync(at('ratchet.md'), old);
  const r = harnessUninstallGlobal({ lang: 'en' });
  assert.equal(existsSync(at('ratchet.md')), false);
  assert.equal(read(r.backedUp[0]), old);
});

test('the team file goes only when it carries the sprag marker, and nothing else in the folder is touched', () => {
  writeFileSync(at('ratchet-archive.md'), 'archived');
  writeFileSync(at('ratchet-team.md'), 'written by hand\n');
  assert.match(harnessUninstallGlobal({ lang: 'en' }).kept.join('\n'), /ratchet-team\.md \(not written by sprag\)/);
  writeFileSync(at('ratchet-team.md'), `${TEAM_RATCHET_MARKER}\n# Team Ratchet Rules\n`);
  assert.deepEqual(harnessUninstallGlobal({ lang: 'en' }).removed, ['ratchet-team.md']);
  assert.deepEqual(readdirSync(DIR), ['ratchet-archive.md']);
});

test('a symlinked CLAUDE.md loses the block and keeps the link', { skip: process.platform === 'win32' }, () => {
  const target = join(SANDBOX, 'dotfiles-claude.md');
  writeFileSync(target, harnessClaudeMdBlock('global'));
  symlinkSync(target, CLAUDE_MD);
  harnessUninstallGlobal();
  assert.ok(lstatSync(CLAUDE_MD).isSymbolicLink());
  assert.equal(read(target).trim(), '');
});

test('the CLI: an English install writes no Korean harness, and uninstall takes it out', () => {
  const env = (lang) => childEnv({
    HOME, XDG_CONFIG_HOME: CFG, APPDATA: CFG, NO_COLOR: '1', SPRAG_LANG: lang, SPRAG_NO_CODEX: '1', SPRAG_NO_DOC2MD: '1', SPRAG_NO_KOREAN: '1',
    SPRAG_NO_BAR: undefined,
  });
  const run = (lang, ...args) => execFileSync(process.execPath, [CLI, ...args], { env: env(lang), cwd: HOME, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

  const installed = run('en', 'install');
  for (const s of HARNESS_SECTIONS) assert.ok(installed.includes(s.headingEn.replace(/^### /, '')), s.id);
  assert.equal(/^ {2}bar: .*Sprag Bar/m.test(installed), process.platform === 'darwin', 'the menu bar app is announced on macOS only');
  for (const name of ['CLAUDE.md', 'ratchet.md', 'ratchet-preset.md']) assert.doesNotMatch(read(at(name)), HANGUL, name);

  const out = run('en', 'uninstall');
  assert.match(out, /^ {2}- harness block \(.*CLAUDE\.md, file deleted/m);
  assert.match(out, /^ {2}- ratchet-model\.md, ratchet-preset\.md$/m);
  assert.match(out, /^ {2}kept: .*settings\.json\.sprag-bak \(/m);
  assert.match(out, /^ {2}backup: .*CLAUDE\.md\.bak-/m);
  assert.match(out, /run `sprag harness uninit` in each project/);
  assert.equal(existsSync(CLAUDE_MD), false);
  assert.equal(existsSync(at('settings.json.sprag-bak')), true);

  // --purge deletes the config the language is read from before the harness step runs.
  run('ko', 'install');
  const ko = run('ko', 'uninstall', '--purge');
  assert.match(ko, /하네스 블록 \(/);
  assert.match(ko, /^ {2}- settings\.json\.sprag-bak$/m);
  assert.equal(existsSync(at('settings.json.sprag-bak')), false);
});
