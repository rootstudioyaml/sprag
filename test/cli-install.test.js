import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { childEnv } from './helpers/child-env.js';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.js');

/**
 * `install` runs from postinstall on a machine that has never run the tool, so
 * its first-run branch (seed the route-scan cache, report what was found) only
 * executes when no cache exists yet — exactly the path a smoke test against a
 * warm developer machine skips.
 */
test('install completes on a machine with no prior state', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cts-install-'));
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  try {
    const out = execFileSync(process.execPath, [CLI, 'install'], {
      // SPRAG_LANG pins the output language: the install now picks one from the
      // machine's locale when nothing is recorded, and the assertions below read
      // English strings.
      env: childEnv({ HOME: home, XDG_CONFIG_HOME: join(dir, 'cfg'), NO_COLOR: '1', SPRAG_LANG: 'en' }),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.match(out, /route-scan: analyzing usage patterns/, 'the first-run seeding branch must execute');
    assert.match(out, /delegation candidate/);
    assert.ok(existsSync(join(home, '.claude', 'settings.json')), 'hooks + statusline are configured');
    // Everything that costs nothing until it is needed is on after a plain
    // install — doc2md used to wait for the user to discover `doc2md on`.
    const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
    const commands = JSON.stringify(settings.hooks);
    assert.match(commands, /doc2md --hook(?!-)/, 'the doc2md Read hook is registered by install');
    assert.match(commands, /doc2md --hook-prompt/, 'the doc2md prompt hook is registered by install');
    // Both route-scan hooks, distinguished: `--hook-delegated` contains `--hook`
    // as a prefix, so a bare substring test would pass with either one missing.
    assert.match(commands, /route-scan --hook(?![\w-])/, 'the SessionStart hook is registered');
    assert.match(commands, /route-scan --hook-delegated/, 'the delegation rescan hook is registered');
    assert.match(commands, /route-scan --hook-compact(?![\w-])/, 'the compaction notice hook is registered');
    assert.match(commands, /brief --hook/);
    // The delegation hook must fire on the delegation tools and nothing else: a
    // wider matcher would rescan after every Read.
    const post = (settings.hooks.PostToolUse || []).find((m) =>
      (m.hooks || []).some((h) => (h.command || '').includes('route-scan --hook-delegated')));
    assert.ok(post, 'the delegation hook lives under PostToolUse');
    assert.equal(post.matcher, 'Task|Agent');
    // Both already-installed checks match the flag exactly rather than as a
    // substring, so a future `--hook-delegated-batch` cannot be mistaken for
    // either of these two.
    assert.match(commands, /route-scan --hook(?![\w-])/);
    assert.match(commands, /route-scan --hook-delegated(?![\w-])/);
    assert.match(commands, /route-scan --hook-compact(?![\w-])/);
    // None of the three is mistaken for another: each flag is registered once,
    // and `--hook` does not match inside `--hook-compact` or `--hook-delegated`.
    const flagCount = (event, re) => (settings.hooks[event] || [])
      .flatMap((e) => e.hooks || [])
      .filter((h) => re.test(h.command || '')).length;
    assert.equal(flagCount('SessionStart', /route-scan --hook(?![\w-])/), 1);
    assert.equal(flagCount('SessionStart', /route-scan --hook-compact(?![\w-])/), 1);
    assert.equal(flagCount('PostToolUse', /route-scan --hook-delegated(?![\w-])/), 1);
    assert.equal(flagCount('SessionStart', /route-scan --hook-delegated(?![\w-])/), 0);
    // The compaction notice has its own group, and the startup|clear group
    // keeps only the hook that was registered there before.
    const compact = (settings.hooks.SessionStart || []).filter((m) =>
      (m.hooks || []).some((h) => /route-scan --hook-compact(?![\w-])/.test(h.command || '')));
    assert.equal(compact.length, 1);
    assert.equal(compact[0].matcher, 'compact');
    assert.equal(compact[0].hooks.length, 1);
    const startup = (settings.hooks.SessionStart || []).find((m) => m.matcher === 'startup|clear');
    assert.ok(startup, 'the startup|clear group is still registered');
    assert.ok(!startup.hooks.some((h) => /--hook-compact/.test(h.command || '')));
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('install turns the delegation guard on by default and keeps an explicit off', () => {
  /* The guard rewrites every Task/Agent prompt, so the install has to say what
     it appends the first time it registers the hook, and an upgrade must never
     re-enable it for a user who ran `delegate off`. */
  const dir = mkdtempSync(join(tmpdir(), 'cts-install-dg-'));
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const env = childEnv({ HOME: home, XDG_CONFIG_HOME: join(dir, 'cfg'), NO_COLOR: '1', SPRAG_LANG: 'en',
    SPRAG_NO_DOC2MD: '1', SPRAG_NO_KOREAN: '1', SPRAG_NO_CODEX: '1' });
  const guardEntries = () => {
    const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
    return (settings.hooks?.PreToolUse || []).filter((m) =>
      (m.hooks || []).some((h) => /delegate --hook(?![\w-])/.test(h.command || '')));
  };
  const install = () => execFileSync(process.execPath, [CLI, 'install'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const first = install();
    assert.match(first, /delegate: PreToolUse hook (created|updated)/);
    assert.match(first, /runs at high/, 'the first registration explains the effort raise');
    assert.match(first, /turn off: sprag delegate off/);
    const entries = guardEntries();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].matcher, 'Task|Agent');

    const again = install();
    assert.match(again, /delegate: PreToolUse hook exists/);
    assert.doesNotMatch(again, /runs at high/, 'the notice is for the first registration only');
    assert.equal(guardEntries().length, 1, 'a reinstall adds no second entry');

    execFileSync(process.execPath, [CLI, 'delegate', 'off'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const upgraded = install();
    assert.match(upgraded, /keeping your setting, delegation guard off/);
    assert.equal(guardEntries().length, 0, 'an explicit off survives a reinstall');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/**
 * The default install asks nothing and leaves the first session ready to save
 * tokens: presets registered for every project, and Codex wired up when it is
 * present. A user used to need `seed accept all --global` and
 * `install --agent codex` on top of the package install to get here.
 */
test('the automatic install registers presets globally and sets up Codex when it exists', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cts-install-auto-'));
  const home = join(dir, 'home');
  const codex = join(home, '.codex');
  mkdirSync(codex, { recursive: true });
  try {
    const env = childEnv({ HOME: home, CODEX_HOME: codex, XDG_CONFIG_HOME: join(dir, 'cfg'), NO_COLOR: '1', SPRAG_LANG: 'en', SPRAG_NO_TMUX: '1' });
    const out = execFileSync(process.execPath, [CLI, 'install'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.match(out, /seed: registered [1-9]\d* recommended rule/, out);
    assert.match(readFileSync(join(home, '.claude', 'ratchet-preset.md'), 'utf8'), /^- \[fix-[0-9a-f]{6}\]/m,
      'presets land in the tool-owned preset file, not in ratchet.md');
    const hooks = JSON.parse(readFileSync(join(codex, 'hooks.json'), 'utf8'));
    assert.match(JSON.stringify(hooks), /codex-hook --agent codex/, 'Codex hooks are registered');
    assert.match(readFileSync(join(codex, 'AGENTS.md'), 'utf8'), /Sprag Harness/);
    assert.match(out, /trust the Sprag hooks/);
    // What the install added on its own, a plain uninstall takes away again;
    // otherwise Codex keeps calling a command the user removed.
    execFileSync(process.execPath, [CLI, 'uninstall'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.doesNotMatch(readFileSync(join(codex, 'hooks.json'), 'utf8'), /codex-hook/);
    assert.doesNotMatch(readFileSync(join(codex, 'AGENTS.md'), 'utf8'), /Sprag Harness/);

    // --manual without a terminal asks nothing, so it registers nothing either:
    // the presets stay pending for the session to offer one at a time.
    const manualHome = join(dir, 'manual');
    mkdirSync(manualHome, { recursive: true });
    const manualOut = execFileSync(process.execPath, [CLI, 'install', '--manual'], {
      env: childEnv({ HOME: manualHome, XDG_CONFIG_HOME: join(dir, 'cfg2'), NO_COLOR: '1', SPRAG_LANG: 'en' }),
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.match(manualOut, /recommended rule\(s\) are waiting/);
    assert.equal(existsSync(join(manualHome, '.codex')), false, 'no Codex setup where Codex is absent');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/**
 * `uninstall` shipped as a name in the subcommand list with nothing behind it:
 * it fell through to the usage report and exited non-zero. Removal has to work
 * as reliably as installation, and it has to leave other people's settings
 * exactly where it found them.
 */
test('uninstall removes our entries and only ours', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cts-uninstall-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  const settings = join(home, '.claude', 'settings.json');
  const foreign = { matcher: 'Bash', hooks: [{ type: 'command', command: 'their-hook' }] };
  writeFileSync(settings, JSON.stringify({
    statusLine: { type: 'command', command: 'their-statusline' },
    hooks: {
      PreToolUse: [foreign, { matcher: 'Read', hooks: [{ type: 'command', command: 'claude-token-saver doc2md --hook' }] }],
      SessionStart: [{ hooks: [{ type: 'command', command: 'claude-token-saver route-scan --hook' }] }],
    },
  }, null, 2));

  const env = childEnv({ HOME: home, XDG_CONFIG_HOME: join(dir, 'state'), APPDATA: join(dir, 'state') });
  const out = execFileSync(process.execPath, [CLI, 'uninstall'], { encoding: 'utf8', env, timeout: 120_000 });
  assert.match(out, /removed|제거/i);

  const after = JSON.parse(readFileSync(settings, 'utf8'));
  // Ours is gone, theirs is untouched — including a statusline we did not write.
  assert.deepEqual(after.hooks.PreToolUse, [foreign]);
  assert.equal(after.hooks.SessionStart, undefined);
  assert.deepEqual(after.statusLine, { type: 'command', command: 'their-statusline' });

  // Recorded savings survive a plain uninstall; only --purge takes them.
  assert.match(out, /--purge/);

  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/**
 * Language used to fall back to English with no question asked, so a Korean user
 * read English reports until they happened to find `mode lang=ko`. The install
 * records a choice: the locale decides it unattended, a prompt decides it at a
 * terminal, and either way it is never asked twice.
 */
test('install records an output language from the locale and keeps it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cts-lang-'));
  const home = join(dir, 'home');
  const cfgHome = join(dir, 'cfg');
  mkdirSync(home, { recursive: true });
  /* childEnv scrubs SPRAG_LANG along with every other variable this tool reads,
     so the locale each case names below is what decides the language. */
  const base = childEnv({
    HOME: home, XDG_CONFIG_HOME: cfgHome, APPDATA: cfgHome, NO_COLOR: '1',
  });
  const cfgPath = join(cfgHome, 'claude-token-saver', 'config.json');
  try {
    const ko = execFileSync(process.execPath, [CLI, 'install'], {
      env: { ...base, LANG: 'ko_KR.UTF-8' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.match(ko, /language: set to 한국어/);
    assert.equal(JSON.parse(readFileSync(cfgPath, 'utf8')).language, 'ko');

    // A second install must not re-decide: the recorded answer wins over a
    // locale that now says something else.
    const again = execFileSync(process.execPath, [CLI, 'install'], {
      env: { ...base, LANG: 'en_US.UTF-8' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.doesNotMatch(again, /language: set to/);
    assert.equal(JSON.parse(readFileSync(cfgPath, 'utf8')).language, 'ko');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('an explicitly non-Korean locale variable wins over the macOS system locale', async () => {
  const { koreanLocaleDetected } = await import('../src/korean-style.js');
  // The `defaults` fallback exists for GUI shells where LANG is unset; a LANG
  // that IS set and is not Korean is an answer, not a missing signal.
  assert.equal(koreanLocaleDetected({ env: { LANG: 'en_US.UTF-8' }, platform: 'darwin' }), false);
  assert.equal(koreanLocaleDetected({ env: { LANG: 'ko_KR.UTF-8' }, platform: 'darwin' }), true);
  assert.equal(koreanLocaleDetected({ env: { LANGUAGE: 'ko:en' }, platform: 'linux' }), true);
  assert.equal(koreanLocaleDetected({ env: { LANG: 'C' }, platform: 'linux' }), false);
});

test('a fresh install writes the canonical command name, not the legacy one', () => {
  // Both binaries ship, so either works — but the package is `sprag-cli`, and a
  // user reading their own settings.json should not find a name they never typed.
  const dir = mkdtempSync(join(tmpdir(), 'cts-name-'));
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  try {
    execFileSync(process.execPath, [CLI, 'install'], {
      env: childEnv({ HOME: home, XDG_CONFIG_HOME: join(dir, 'cfg'), NO_COLOR: '1', SPRAG_LANG: 'en' }),
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
    const written = [settings.statusLine?.command || ''];
    for (const entries of Object.values(settings.hooks || {})) {
      for (const e of entries) for (const h of (e.hooks || [])) written.push(h.command || '');
    }
    assert.ok(written.length > 5, 'install writes a statusline and several hooks');
    for (const cmd of written) {
      assert.doesNotMatch(cmd, /claude-token-saver/, `a fresh install must not write the legacy name: ${cmd}`);
      assert.match(cmd, /^sprag /, `every entry invokes the canonical binary: ${cmd}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('an existing legacy entry is recognised, not duplicated beside a new one', () => {
  // The asymmetry that matters: entries already on disk carry the old name, so
  // anything recognising our own work has to accept both. Narrowing that check to
  // the new name would make install add a second hook next to the first.
  const dir = mkdtempSync(join(tmpdir(), 'cts-legacy-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  const legacy = (cmd) => ({ type: 'command', command: cmd, timeout: 10 });
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({
    statusLine: { type: 'command', command: 'claude-token-saver --statusline --icon' },
    hooks: {
      SessionStart: [{ matcher: 'startup|clear', hooks: [legacy('claude-token-saver route-scan --hook')] }],
      UserPromptSubmit: [{ matcher: '*', hooks: [legacy('claude-token-saver brief --hook')] }],
    },
  }, null, 2));
  try {
    execFileSync(process.execPath, [CLI, 'install'], {
      env: childEnv({ HOME: home, XDG_CONFIG_HOME: join(dir, 'cfg'), NO_COLOR: '1', SPRAG_LANG: 'en' }),
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
    const exactCount = (event, re) => (settings.hooks[event] || [])
      .flatMap((e) => e.hooks || [])
      .filter((h) => re.test(h.command || '')).length;
    const count = (event, needle) => (settings.hooks[event] || [])
      .flatMap((e) => e.hooks || [])
      .filter((h) => (h.command || '').includes(needle)).length;
    assert.equal(exactCount('SessionStart', /route-scan --hook$/), 1, 'the session-start hook stays single');
    assert.equal(exactCount('SessionStart', /route-scan --hook-compact$/), 1, 'the compaction notice hook is added once');
    assert.equal(count('UserPromptSubmit', 'brief --hook'), 1, 'the brief hook stays single');
    // The user's own statusline entry is left as they have it, legacy name and all.
    assert.match(settings.statusLine.command, /claude-token-saver/);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('uninstall leaves entries that merely mention our name in a path', () => {
  // `uninstall` deletes whatever the recognition check claims, so the check has
  // to read the executable rather than search the whole string. `sprag` is five
  // characters: a substring test claims a probe script under a path containing
  // it, and anyone's wrapper named after it, then removes them as ours. The probe
  // entry below is a real one — it was in the author's settings when this was
  // written, which is how the oversight surfaced.
  const dir = mkdtempSync(join(tmpdir(), 'cts-foreign-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  const entry = (cmd) => ({ type: 'command', command: cmd, timeout: 10 });
  const foreign = [
    'node /Users/someone/.claude/probe/sprag-probe.mjs',
    'my-sprag-wrapper --run',
    'bash ~/.claude/statusline-command.sh',
  ];
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({
    hooks: {
      SessionStart: [
        { matcher: 'startup|clear', hooks: [entry('sprag route-scan --hook'), entry(foreign[0])] },
        { matcher: '*', hooks: [entry(foreign[1])] },
      ],
      UserPromptSubmit: [{ matcher: '*', hooks: [entry(foreign[2])] }],
    },
  }, null, 2));
  const env = childEnv({
    HOME: home, XDG_CONFIG_HOME: join(dir, 'cfg'), NO_COLOR: '1', SPRAG_LANG: 'en',
  });
  try {
    execFileSync(process.execPath, [CLI, 'uninstall'], {
      env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
    const left = Object.values(settings.hooks || {})
      .flatMap((entries) => entries.flatMap((e) => e.hooks || []))
      .map((h) => h.command || '');
    for (const cmd of foreign) {
      assert.ok(left.includes(cmd), `uninstall must not remove someone else's entry: ${cmd}`);
    }
    // And it still removes ours, or the check above would pass by doing nothing.
    assert.ok(!left.some((c) => /^sprag /.test(c)), `our own entries should be gone: ${left.join(' | ')}`);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('install recognises an entry invoked through a wrapper, and adds no second one', () => {
  // The same check that must not over-claim must not under-claim either: an entry
  // run through `npx` or an absolute path is legitimately ours, and failing to
  // see it puts a duplicate hook beside it.
  const dir = mkdtempSync(join(tmpdir(), 'cts-wrapped-'));
  const home = join(dir, 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  const entry = (cmd) => ({ type: 'command', command: cmd, timeout: 10 });
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({
    hooks: {
      SessionStart: [{ matcher: 'startup|clear', hooks: [entry('npx sprag-cli route-scan --hook')] }],
      UserPromptSubmit: [{ matcher: '*', hooks: [entry('/usr/local/bin/sprag brief --hook')] }],
    },
  }, null, 2));
  try {
    execFileSync(process.execPath, [CLI, 'install'], {
      env: childEnv({ HOME: home, XDG_CONFIG_HOME: join(dir, 'cfg'), NO_COLOR: '1', SPRAG_LANG: 'en' }),
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
    const exactCount = (event, re) => (settings.hooks[event] || [])
      .flatMap((e) => e.hooks || [])
      .filter((h) => re.test(h.command || '')).length;
    const count = (event, needle) => (settings.hooks[event] || [])
      .flatMap((e) => e.hooks || [])
      .filter((h) => (h.command || '').includes(needle)).length;
    assert.equal(exactCount('SessionStart', /route-scan --hook$/), 1, 'the wrapped session-start hook stays single');
    assert.equal(count('UserPromptSubmit', 'brief --hook'), 1, 'the wrapped brief hook stays single');
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('every package manager upgradeCommand names can also invoke a hook', () => {
  // The two lists drifted once: `upgradeCommand` printed yarn instructions while
  // the recognition check knew npx, bunx and pnpm dlx only, so a yarn user's
  // entry read as someone else's and install added a second hook beside it. Both
  // hooks then run on every prompt. This pins the pair rather than the wording.
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'update-check.js'), 'utf8');
  const fn = (src.match(/export function upgradeCommand\(\)[\s\S]*?\n\}/) || [])[0] || '';
  const managers = new Set();
  for (const m of fn.matchAll(/`(pnpm|bun|yarn|npm) /g)) managers.add(m[1]);
  assert.ok(managers.size >= 4, `upgradeCommand should cover several managers, saw ${[...managers]}`);
  const installer = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'installer.js'), 'utf8');
  const known = (installer.match(/const RUNNER_SUBCOMMANDS = \{[^}]*\}/) || [''])[0];
  for (const mgr of managers) {
    assert.ok(known.includes(`${mgr}:`),
      `isOurCommand must know how ${mgr} invokes a binary — upgradeCommand tells users to install with it`);
  }
});

/**
 * A first install that turns the Korean guidance on has to register its two
 * hooks too. It used to set the flag only, so the write-time check and the
 * reply-language check were missing until the next install ran.
 */
test('a first install that enables Korean guidance registers its hooks', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cts-install-ko-'));
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  try {
    const out = execFileSync(process.execPath, [CLI, 'install'], {
      env: childEnv({ HOME: home, XDG_CONFIG_HOME: join(dir, 'cfg'), NO_COLOR: '1', SPRAG_LANG: 'en',
        LANG: 'ko_KR.UTF-8', LC_ALL: 'ko_KR.UTF-8', LC_MESSAGES: 'ko_KR.UTF-8' }),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    // Where the locale comes from the operating system and not from these
    // variables (Windows), the guidance stays off and there is nothing to check.
    if (!/korean: enabled/.test(out)) { t.skip('this machine did not detect a Korean locale'); return; }
    const settings = JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8'));
    const commands = JSON.stringify(settings.hooks);
    assert.match(commands, /korean --hook(?![\w-])/, 'the write-time check is registered');
    assert.match(commands, /korean --reply-hook/, 'the reply-language check is registered');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
