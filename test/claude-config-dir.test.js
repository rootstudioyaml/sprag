/**
 * CLAUDE_CONFIG_DIR support: Claude Code reads settings.json, CLAUDE.md, agents
 * and projects/ from that folder instead of ~/.claude, so sprag has to look
 * there too. Covers the resolver (paths.js) and its CJS twin (hook.cjs), the
 * remembered-folder list, transcript discovery across profiles and the global
 * harness block.
 *
 * Nothing here touches the real home folder: HOME, USERPROFILE and
 * XDG_CONFIG_HOME point into a temp directory before any path is resolved.
 * node --test runs each file in its own process, so the override cannot leak.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { createRequire } from 'node:module';

const SANDBOX = realpathSync(mkdtempSync(join(tmpdir(), 'sprag-cfgdir-')));
const HOME = join(SANDBOX, 'home');
mkdirSync(join(HOME, '.claude', 'projects'), { recursive: true });
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.XDG_CONFIG_HOME = join(SANDBOX, 'cfg');
delete process.env.CLAUDE_CONFIG_DIR;
after(() => rmSync(SANDBOX, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const require = createRequire(import.meta.url);
const { claudeConfigDir, claudeJsonPath, claudeUserDir, isCoworkConfigDir, userDataDir } = await import('../src/paths.js');
const dirs = await import('../src/claude-config-dirs.js');
const { discoverSessionFiles } = await import('../src/parser.js');
const { harnessInit, harnessStatus } = await import('../src/harness.js');
const hookTwin = require('../src/hook.cjs');

const FAKE_HOME = '/home/me';
const DEFAULT = join(FAKE_HOME, '.claude');
const COWORK = '/x/Claude-3p/local-agent-mode-sessions/o/u/s/.claude';
const COWORK_WIN = '\\x\\Claude-3p\\local-agent-mode-sessions\\o\\u\\s\\.claude';
const COWORK_MIXED = '/x/Claude-3p\\local-agent-mode-sessions\\o\\u\\s\\.claude';

const CASES = [
  ['unset', undefined, DEFAULT],
  ['empty string', '', DEFAULT],
  ['blank string', '  ', DEFAULT],
  ['relative path', 'rel/dir', DEFAULT],
  ['absolute path', '/home/me/.claude-work', '/home/me/.claude-work'],
  ['absolute path with padding', '  /home/me/.claude-work  ', '/home/me/.claude-work'],
  ['tilde path', '~/.claude-work', join(FAKE_HOME, '.claude-work')],
  ['tilde alone', '~', FAKE_HOME],
  ['Cowork session folder', COWORK, DEFAULT],
  ['Cowork folder, Windows separators', COWORK_WIN, DEFAULT],
  ['Cowork folder, mixed separators', COWORK_MIXED, DEFAULT],
  ['segment that only contains the Cowork name', '/x/not-local-agent-mode-sessions-2/.claude', '/x/not-local-agent-mode-sessions-2/.claude'],
];

const envOf = (v) => (v === undefined ? {} : { CLAUDE_CONFIG_DIR: v });

for (const [name, value, expected] of CASES) {
  test(`claudeConfigDir: ${name}`, () => {
    assert.equal(claudeConfigDir({ env: envOf(value), home: FAKE_HOME }), expected);
  });
}

test('claudeConfigDir ignores a non-string value', () => {
  assert.equal(claudeConfigDir({ env: { CLAUDE_CONFIG_DIR: 5 }, home: FAKE_HOME }), DEFAULT);
  assert.equal(claudeConfigDir({ env: null, home: FAKE_HOME }), DEFAULT);
});

test('isCoworkConfigDir matches the session folder with either separator and nothing else', () => {
  assert.equal(isCoworkConfigDir(COWORK), true);
  assert.equal(isCoworkConfigDir(COWORK_WIN), true);
  assert.equal(isCoworkConfigDir(COWORK_MIXED), true);
  assert.equal(isCoworkConfigDir('/home/me/.claude'), false);
  assert.equal(isCoworkConfigDir('/x/local-agent-mode-sessions-old/.claude'), false);
});

test('claudeJsonPath: <dir>/.claude.json with a config folder, <home>/.claude.json without', () => {
  assert.equal(claudeJsonPath({ env: { CLAUDE_CONFIG_DIR: '/home/me/.claude-work' }, home: FAKE_HOME }), join('/home/me/.claude-work', '.claude.json'));
  assert.equal(claudeJsonPath({ env: {}, home: FAKE_HOME }), join(FAKE_HOME, '.claude.json'));
  assert.equal(claudeJsonPath({ env: { CLAUDE_CONFIG_DIR: 'rel' }, home: FAKE_HOME }), join(FAKE_HOME, '.claude.json'));
  assert.equal(claudeJsonPath({ env: { CLAUDE_CONFIG_DIR: COWORK }, home: FAKE_HOME }), join(FAKE_HOME, '.claude.json'));
  assert.equal(claudeJsonPath({ env: { CLAUDE_CONFIG_DIR: DEFAULT }, home: FAKE_HOME }), join(FAKE_HOME, '.claude.json'));
});

test('claudeUserDir follows CLAUDE_CONFIG_DIR at call time', () => {
  const saved = process.env.CLAUDE_CONFIG_DIR;
  try {
    assert.equal(claudeUserDir(), join(HOME, '.claude'));
    process.env.CLAUDE_CONFIG_DIR = join(SANDBOX, 'profile-a');
    assert.equal(claudeUserDir(), join(SANDBOX, 'profile-a'));
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

test('hook.cjs and paths.js agree on the projects folder for every input', () => {
  assert.equal(typeof hookTwin.claudeProjectsDir, 'function');
  for (const [name, value] of CASES) {
    const env = envOf(value);
    assert.equal(
      hookTwin.claudeProjectsDir(env, FAKE_HOME),
      join(claudeConfigDir({ env, home: FAKE_HOME }), 'projects'),
      `twin diverged for: ${name}`,
    );
  }
  for (const v of [5, null, '~\\.claude-work']) {
    const env = { CLAUDE_CONFIG_DIR: v };
    assert.equal(hookTwin.claudeProjectsDir(env, FAKE_HOME), join(claudeConfigDir({ env, home: FAKE_HOME }), 'projects'));
  }
});

test('hook.cjs reads CLAUDE_CONFIG_DIR when called, not when loaded', () => {
  const saved = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.CLAUDE_CONFIG_DIR = join(SANDBOX, 'late');
    assert.equal(hookTwin.claudeProjectsDir(), join(SANDBOX, 'late', 'projects'));
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

// --- remembered config folders -------------------------------------------------

const listFile = () => join(userDataDir(), 'claude-config-dirs.json');
const resetList = () => rmSync(listFile(), { force: true });

function mkProfile(name) {
  const d = join(SANDBOX, name);
  mkdirSync(join(d, 'projects'), { recursive: true });
  return d;
}

test('rememberClaudeConfigDir records a profile once and reports whether the list changed', () => {
  resetList();
  const work = mkProfile('p-work');
  assert.equal(dirs.rememberClaudeConfigDir(work), true);
  assert.equal(dirs.rememberClaudeConfigDir(work), false);
  assert.deepEqual(JSON.parse(readFileSync(listFile(), 'utf8')), { dirs: [work] });
});

test('rememberClaudeConfigDir skips the default folder, relative paths and Cowork folders', () => {
  resetList();
  assert.equal(dirs.rememberClaudeConfigDir(join(HOME, '.claude')), false);
  assert.equal(dirs.rememberClaudeConfigDir('rel/dir'), false);
  assert.equal(dirs.rememberClaudeConfigDir(''), false);
  assert.equal(dirs.rememberClaudeConfigDir(undefined), false);
  assert.equal(dirs.rememberClaudeConfigDir(join(SANDBOX, 'Claude-3p', 'local-agent-mode-sessions', 'o', 'u', 's', '.claude')), false);
  assert.equal(existsSync(listFile()), false, 'nothing was written');
});

test('rememberClaudeConfigDir keeps at most ten folders and drops the oldest first', () => {
  resetList();
  const all = [];
  for (let i = 0; i < 12; i += 1) {
    const d = join(SANDBOX, `many-${i}`);
    all.push(d);
    assert.equal(dirs.rememberClaudeConfigDir(d), true);
  }
  const saved = JSON.parse(readFileSync(listFile(), 'utf8')).dirs;
  assert.equal(saved.length, dirs.MAX_REMEMBERED_DIRS);
  assert.equal(dirs.MAX_REMEMBERED_DIRS, 10);
  assert.deepEqual(saved, all.slice(2));
});

test('rememberClaudeConfigDir returns false instead of throwing when the list cannot be written', () => {
  resetList();
  // A directory where the file should be: the atomic write cannot replace it.
  mkdirSync(listFile(), { recursive: true });
  try {
    assert.equal(dirs.rememberClaudeConfigDir(join(SANDBOX, 'unwritable')), false);
  } finally {
    rmSync(listFile(), { recursive: true, force: true });
  }
});

test('knownClaudeConfigDirs: default first, then the current one, then remembered, dropping folders that are gone', () => {
  resetList();
  const work = mkProfile('k-work');
  const cur = mkProfile('k-current');
  const gone = join(SANDBOX, 'k-gone');
  writeFileSync(listFile(), JSON.stringify({ dirs: [work, gone] }));
  const got = dirs.knownClaudeConfigDirs({ env: { CLAUDE_CONFIG_DIR: cur }, home: HOME });
  assert.deepEqual(got, [join(HOME, '.claude'), cur, work]);
  assert.deepEqual(
    dirs.knownProjectsRoots({ env: { CLAUDE_CONFIG_DIR: cur }, home: HOME }),
    [join(HOME, '.claude', 'projects'), join(cur, 'projects'), join(work, 'projects')],
  );
});

test('knownClaudeConfigDirs lists a folder reached through a symlink once, under its first spelling', (t) => {
  resetList();
  const real = mkProfile('s-real');
  const link = join(SANDBOX, 's-link');
  try { symlinkSync(real, link, 'dir'); } catch (e) { t.skip(`symlinks unavailable: ${e.code}`); return; }
  writeFileSync(listFile(), JSON.stringify({ dirs: [link, real] }));
  const got = dirs.knownClaudeConfigDirs({ env: {}, home: HOME });
  assert.deepEqual(got, [join(HOME, '.claude'), link]);
});

test('knownClaudeConfigDirs lists the default folder once when CLAUDE_CONFIG_DIR names it', () => {
  resetList();
  const got = dirs.knownClaudeConfigDirs({ env: { CLAUDE_CONFIG_DIR: join(HOME, '.claude') }, home: HOME });
  assert.deepEqual(got, [join(HOME, '.claude')]);
});

test('knownClaudeConfigDirs treats a missing or damaged list as empty and never throws', () => {
  resetList();
  assert.deepEqual(dirs.knownClaudeConfigDirs({ env: {}, home: HOME }), [join(HOME, '.claude')]);
  for (const body of ['{ not json', '', '[]', 'null', '{"dirs":"nope"}', '{"dirs":[5,null,"relative"]}']) {
    writeFileSync(listFile(), body);
    assert.deepEqual(dirs.knownClaudeConfigDirs({ env: {}, home: HOME }), [join(HOME, '.claude')], `body: ${body}`);
  }
  resetList();
});

// --- transcript discovery -------------------------------------------------------

function transcript(configDir, project, name) {
  const dir = join(configDir, 'projects', project);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString() })}\n`);
  return file;
}

test('discoverSessionFiles reads ~/.claude and every remembered config folder, each file once', async () => {
  resetList();
  const work = mkProfile('d-work');
  const other = mkProfile('d-other');
  const a = transcript(join(HOME, '.claude'), '-proj-a', 'aaaa');
  const b = transcript(work, '-proj-b', 'bbbb');
  const c = transcript(other, '-proj-c', 'cccc');
  assert.equal(dirs.rememberClaudeConfigDir(work), true);
  assert.equal(dirs.rememberClaudeConfigDir(other), true);
  // The same folder reached through CLAUDE_CONFIG_DIR as well as the list.
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = work;
  try {
    const files = await discoverSessionFiles({ days: 1 });
    const paths = files.map((f) => f.path).sort();
    assert.deepEqual(paths, [a, b, c].sort());
    assert.equal(new Set(paths).size, paths.length);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

test('discoverSessionFiles with a root reads that projects folder only', async () => {
  resetList();
  const work = mkProfile('r-work');
  transcript(join(HOME, '.claude'), '-proj-home', 'home-only');
  const w = transcript(work, '-proj-w', 'work-only');
  assert.equal(dirs.rememberClaudeConfigDir(work), true);
  const files = await discoverSessionFiles({ root: join(work, 'projects'), days: 1 });
  assert.deepEqual(files.map((f) => f.path), [w]);
  assert.deepEqual(await discoverSessionFiles({ root: join(SANDBOX, 'no-such-root'), days: 1 }), []);
});

// --- global harness block --------------------------------------------------------

test('harness init (global) writes CLAUDE.md into CLAUDE_CONFIG_DIR and keeps the ratchet imports on ~/.claude', () => {
  const cfg = join(SANDBOX, 'h-cfg');
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  try {
    const r = harnessInit({ scope: 'global' });
    const md = join(cfg, 'CLAUDE.md');
    assert.ok(existsSync(md), 'CLAUDE.md written into the config folder');
    assert.ok(r.wrote.includes(md));
    const text = readFileSync(md, 'utf8');
    assert.match(text, /^@~\/\.claude\/ratchet\.md$/m);
    assert.equal(existsSync(join(HOME, '.claude', 'CLAUDE.md')), false, 'no CLAUDE.md in the default folder');
    // The ratchet files stay where the import line points.
    assert.ok(existsSync(join(HOME, '.claude', 'ratchet.md')));
    assert.equal(existsSync(join(cfg, 'ratchet.md')), false);
    assert.equal(harnessStatus(undefined, { scope: 'global' }).file, md);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

// --- install -----------------------------------------------------------------------

test('installAll writes into CLAUDE_CONFIG_DIR and remembers it; the default folder is not recorded', async () => {
  resetList();
  const { installAll } = await import('../src/installer.js');
  const cfg = join(SANDBOX, 'i-cfg');
  const saved = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = cfg;
  try {
    installAll();
    assert.ok(existsSync(join(cfg, 'settings.json')), 'settings.json written into the config folder');
    assert.equal(existsSync(join(HOME, '.claude', 'settings.json')), false);
    assert.deepEqual(JSON.parse(readFileSync(listFile(), 'utf8')), { dirs: [cfg] });
    delete process.env.CLAUDE_CONFIG_DIR;
    resetList();
    installAll();
    assert.equal(existsSync(listFile()), false, 'the default folder is never recorded');
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = saved;
  }
});

// --- the two other copies of the resolver ---------------------------------------------

test('routing-state and the panel use the paths.js resolver', async () => {
  const routing = await import('../src/routing-state.js');
  const panel = await import('../src/commands/panel.js');
  assert.equal(routing.claudeConfigDir, claudeConfigDir);
  for (const [name, value] of CASES) {
    const env = envOf(value);
    if (typeof value === 'string' && isAbsolute(value.trim()) && isCoworkConfigDir(value)) continue;
    // panel takes the env object itself and reads the real home folder
    assert.equal(panel.claudeConfigDir(env), claudeConfigDir({ env, home: HOME }), name);
  }
});

test('the panel reads a Cowork session folder that installs skip', async () => {
  const panel = await import('../src/commands/panel.js');
  const cowork = '/home/me/Library/Application Support/Claude-3p/local-agent-mode-sessions/o/u/s/.claude';
  assert.equal(panel.claudeConfigDir({ CLAUDE_CONFIG_DIR: cowork }), cowork);
  assert.equal(claudeConfigDir({ env: { CLAUDE_CONFIG_DIR: cowork }, home: '/home/me' }), join('/home/me', '.claude'));
});

test('withClaudeSettingsEnv reads settings.json from the env it was given', async () => {
  const { withClaudeSettingsEnv } = await import('../src/gateway-auth.js');
  const cfg = mkdtempSync(join(tmpdir(), 'sprag-cfg-gw-'));
  writeFileSync(join(cfg, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://gw.example' } }));
  const out = withClaudeSettingsEnv({ CLAUDE_CONFIG_DIR: cfg }, { home: HOME });
  assert.equal(out.ANTHROPIC_BASE_URL, 'https://gw.example');
});
