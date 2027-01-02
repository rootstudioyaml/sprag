import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findOnPath, hookReport, meetsEngine } from '../src/commands/doctor.js';
import { isOurCommand } from '../src/installer.js';
import { childEnv } from './helpers/child-env.js';
import { makeHome, writeSession } from './helpers/statusline-home.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');

const IDS = ['cli', 'path', 'settings', 'statusline', 'hooks', 'harness', 'delegation', 'logs', 'update', 'team',
  ...(process.platform === 'darwin' ? ['bar'] : [])];

// Windows spells the variable `Path`, and adding a second spelling beside it
// would leave the child to pick one.
const PATH_KEY = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';

/** A file that a PATH search accepts as the `sprag` command; it is never run. */
function fakeCommand(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, process.platform === 'win32' ? 'sprag.cmd' : 'sprag');
  writeFileSync(file, '');
  chmodSync(file, 0o755);
  return file;
}

function sprag(home, args) {
  const bin = join(home.dir, 'bin');
  fakeCommand(bin);
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd: home.project,
    env: childEnv({
      HOME: home.dir,
      XDG_CONFIG_HOME: join(home.dir, 'cfg'),
      APPDATA: join(home.dir, 'cfg'),
      NO_COLOR: '1',
      SPRAG_LANG: 'en',
      // Keeps the install the same on a machine with a Korean locale.
      SPRAG_NO_KOREAN: '1',
      [PATH_KEY]: `${bin}${delimiter}${process.env[PATH_KEY]}`,
    }),
    input: '',
    encoding: 'utf8',
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function withHome(fn) {
  const home = makeHome('sprag-doc-');
  try { return fn(home); } finally { home.cleanup(); }
}

const settingsFile = (home) => join(home.dir, '.claude', 'settings.json');
const settingsOf = (home) => JSON.parse(readFileSync(settingsFile(home), 'utf8'));

function doctorJson(home) {
  const r = sprag(home, ['doctor', '--json']);
  const out = JSON.parse(r.stdout);
  return { code: r.code, ok: out.ok, ids: out.checks.map((c) => c.id), by: Object.fromEntries(out.checks.map((c) => [c.id, c])) };
}

function install(home) {
  const r = sprag(home, ['install']);
  assert.equal(r.code, 0, r.stderr);
}

test('an empty home is reported as not set up, and nothing is written to it', () => {
  withHome((home) => {
    const r = sprag(home, ['doctor']);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /^sprag is not set up in Claude Code yet\. Run `sprag install`\.\n/);
    assert.match(r.stdout, /^✗ Hooks: none registered\n {4}Run `sprag install`$/m);
    assert.match(r.stdout, /^· Session logs: .*Use Claude Code once/m);
    assert.match(r.stdout, /\nCodex: sprag doctor --agent codex\n$/);

    const j = doctorJson(home);
    assert.equal(j.code, 1);
    assert.equal(j.ok, false);
    assert.deepEqual(j.ids, IDS);
    assert.equal(j.by.settings.status, 'fail');
    assert.equal(j.by.delegation.status, 'info', 'a switch with no hook behind it is not on');

    assert.deepEqual(readdirSync(join(home.dir, '.claude')), ['projects']);
    assert.deepEqual(readdirSync(home.dataDir), []);
  });
});

test('after install the same home is reported as set up and exits 0', () => {
  withHome((home) => {
    install(home);
    const before = readFileSync(settingsFile(home), 'utf8');
    const r = sprag(home, ['doctor']);
    assert.equal(r.code, 0, r.stdout);
    assert.match(r.stdout, /^sprag is set up for Claude Code\.\n/);
    const j = doctorJson(home);
    assert.equal(j.ok, true);
    assert.deepEqual(j.ids, IDS);
    for (const id of ['cli', 'path', 'settings', 'statusline', 'hooks', 'delegation']) {
      assert.equal(j.by[id].status, 'ok', `${id}: ${j.by[id].detail}`);
    }
    assert.equal(readFileSync(settingsFile(home), 'utf8'), before, 'doctor only reads');
  });
});

// The doctor names the hooks it looks for. A hook added to install and not to
// that list would pass unnoticed when it is missing, so the two are compared.
test('the doctor knows every hook that install and korean on register', () => {
  withHome((home) => {
    install(home);
    assert.equal(sprag(home, ['korean', 'on']).code, 0);
    const settings = settingsOf(home);
    const registered = new Set();
    for (const [event, list] of Object.entries(settings.hooks)) {
      for (const group of list) {
        for (const h of group.hooks) if (isOurCommand(h.command)) registered.add(`${event} ${h.command}`);
      }
    }
    const report = hookReport(settings, { koreanStyle: { enabled: true } });
    assert.equal(report.present, registered.size, [...registered].join('\n'));
    assert.deepEqual(report.missing, []);
    assert.equal(report.expected, registered.size);
  });
});

test('a missing hook is a warning that names it, and a feature turned off is not missing', () => {
  withHome((home) => {
    install(home);
    const settings = settingsOf(home);
    delete settings.hooks.UserPromptSubmit;
    writeFileSync(settingsFile(home), JSON.stringify(settings));
    let j = doctorJson(home);
    assert.equal(j.code, 0);
    assert.equal(j.by.hooks.status, 'warn');
    assert.match(j.by.hooks.detail, /UserPromptSubmit \(brief --hook\)/);

    install(home);
    assert.equal(sprag(home, ['delegate', 'off']).code, 0);
    assert.equal(sprag(home, ['doc2md', 'off']).code, 0);
    j = doctorJson(home);
    assert.equal(j.by.hooks.status, 'ok', j.by.hooks.detail);
    assert.match(j.by.hooks.detail, /doc2md off/);
    assert.equal(j.by.delegation.status, 'info');
    assert.match(j.by.delegation.fix, /sprag delegate on/);
  });
});

test('a settings.json that cannot be read fails with its reason and is left alone', () => {
  withHome((home) => {
    writeFileSync(settingsFile(home), '{ broken');
    const r = sprag(home, ['doctor']);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /^sprag is not fully set up: 1 problem\(s\)\.\n/);
    assert.match(r.stdout, /^✗ Settings: .*unreadable JSON/m);
    assert.match(r.stdout, /^! Hooks: not checked/m);
    assert.equal(readFileSync(settingsFile(home), 'utf8'), '{ broken');
    assert.ok(!existsSync(`${settingsFile(home)}.sprag-bak`));
  });
});

test('another tool\'s statusline is a warning that shows its command', () => {
  withHome((home) => {
    writeFileSync(settingsFile(home), JSON.stringify({ statusLine: { type: 'command', command: 'other-line --x' } }));
    const j = doctorJson(home);
    assert.equal(j.by.statusline.status, 'warn');
    assert.match(j.by.statusline.detail, /other-line --x$/);
  });
});

test('recent session files are counted', () => {
  withHome((home) => {
    writeSession(home, { sessionId: 'aaaa', subagents: ['claude-haiku-4-5'] });
    const j = doctorJson(home);
    assert.equal(j.by.logs.status, 'ok');
    assert.match(j.by.logs.detail, /^1 session file/);
  });
});

test('the report with no session data says what to do next and keeps its exit code', () => {
  withHome((home) => {
    let r = sprag(home, []);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /^No session data found for the given period\.$/m);
    assert.match(r.stdout, /not set up in Claude Code yet\. Run `sprag install`, then `sprag doctor`/);
    assert.match(r.stdout, /^Codex sessions: sprag --agent codex$/m);

    install(home);
    r = sprag(home, []);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /^The install looks fine \(`sprag doctor`\)\. Use Claude Code once and run this again\.$/m);
  });
});

test('--agent codex still reaches the Codex doctor', () => {
  withHome((home) => {
    const r = sprag(home, ['doctor', '--agent', 'codex']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Codex home: /);
  });
});

test('the PATH search skips npm\'s temporary bin folders and honours PATHEXT', () => {
  withHome((home) => {
    const npx = join(home.dir, 'node_modules', '.bin');
    fakeCommand(npx);
    assert.equal(findOnPath('sprag', { env: { [PATH_KEY]: npx } }), null);
    const real = fakeCommand(join(home.dir, 'global'));
    // Windows file names ignore case, and the extension comes back spelled the
    // way PATHEXT spells it: sprag.CMD for the sprag.cmd on disk.
    const fold = (file) => (process.platform === 'win32' ? String(file).toLowerCase() : file);
    assert.equal(fold(findOnPath('sprag', { env: { [PATH_KEY]: [npx, dirname(real)].join(delimiter) } })), fold(real));

    const win = join(home.dir, 'win');
    mkdirSync(win);
    writeFileSync(join(win, 'sprag.cmd'), '');
    const env = { Path: `"${win}"`, PathExt: '.exe;.cmd' };
    assert.equal(findOnPath('sprag', { env, platform: 'win32' }), join(win, 'sprag.cmd'));
    assert.equal(findOnPath('sprag', { env: { ...env, PathExt: '.exe' }, platform: 'win32' }), null);
  });
});

test('the Node version is held to the range in package.json', () => {
  assert.equal(meetsEngine('20.0.0', '>=20'), true);
  assert.equal(meetsEngine('18.19.1', '>=20'), false);
  assert.equal(meetsEngine('20.5.0', '>=20.6'), false);
  assert.equal(meetsEngine('22.1.0', '>=20.6'), true);
});
