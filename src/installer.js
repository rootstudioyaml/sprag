/**
 * Installs the Claude Code integration asset:
 *   - Skill:  ~/.claude/skills/claude-token-saver/SKILL.md
 *
 * v2.6.0 consolidates `/token-monitor` into the skill (was redundant with the
 * auto-trigger). On install we actively remove a legacy
 * ~/.claude/commands/token-monitor.md if present so users don't see two
 * overlapping entry points.
 *
 * All paths are resolved with node:path so Windows backslashes and POSIX
 * forward-slashes are both handled. Directories are created with
 * `mkdirSync(..., { recursive: true })` which is a no-op if they already
 * exist on every platform.
 */

import { writeFileSync, mkdirSync, existsSync, unlinkSync, readFileSync, rmSync, copyFileSync, renameSync, realpathSync, statSync } from 'node:fs';
import { loadConfig, saveConfig } from './config.js';
import { restrictFile } from './private-file.js';
import { CLI_NAME, LEGACY_CLI_NAME } from './cli-name.js';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { claudeUserDir, userDataDir } from './paths.js';
import { rememberClaudeConfigDir } from './claude-config-dirs.js';
import { parseJsonText } from './json-text.js';

/**
 * The command every entry we write invokes.
 *
 * Both binaries ship in `package.json`'s `bin`, so either name works — but the
 * package is `sprag-cli`, and a fresh install writing `claude-token-saver` into
 * the user's settings puts a name they never typed in a file they read.
 *
 * The reverse direction is not symmetrical: entries ALREADY on disk carry the
 * old name, so anything that recognises our own work has to accept both. That is
 * what `isOurCommand` is for — narrowing it to the new name would make install
 * miss an existing hook and add a second one beside it.
 */
const CLI = CLI_NAME;
const LEGACY_CLI = LEGACY_CLI_NAME;

/**
 * Whether a settings command belongs to this tool, under either name.
 *
 * The name has to sit where the executable goes, not just appear somewhere in the
 * string. `sprag` is five characters, and `uninstall` deletes what this returns
 * true for: a substring test claims `node ~/.claude/probe/sprag-probe.mjs` and
 * anyone's `my-sprag-wrapper`, then removes them as ours. That is not
 * hypothetical — the probe entry is on this machine.
 *
 * A wrapper is allowed in front, because the entry may legitimately be run
 * through one: `npx sprag-cli brief --hook` and `/usr/local/bin/sprag doc2md`
 * are both ours. So the executable is taken as the last path segment of the
 * first token — or of the token after a runner like `npx` or `yarn dlx` — and
 * matched whole, with `sprag-cli` accepted there since that is what npx resolves.
 *
 * The runner list follows `upgradeCommand`, which already prints npm, pnpm, bun
 * and yarn instructions. Missing one is the duplicate-hook failure rather than
 * the deletion one: an entry we do not recognise gets a second hook added beside
 * it, and both then run on every prompt.
 */
const RUNNERS = /^(npx|bunx|pnpx)$/;
const RUNNER_SUBCOMMANDS = { pnpm: ['dlx', 'exec'], yarn: ['dlx', 'run'], bun: ['x', 'run'], npm: ['exec'] };

/**
 * The tokens that follow our executable, or null when the command does not
 * start with it. The one place the "is this our binary" judgement lives, so
 * `isOurCommand` and the subcommand matcher below cannot disagree.
 */
function argsAfterOurExecutable(command) {
  if (typeof command !== 'string') return null;
  const tokens = command.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  // `npx <pkg>` puts the package one token in, `yarn dlx <pkg>` two.
  let i = 0;
  if (RUNNERS.test(tokens[0])) i = 1;
  else if (RUNNER_SUBCOMMANDS[tokens[0]]?.includes(tokens[1])) i = 2;
  const token = tokens[i];
  if (!token) return null;
  // A path invokes the binary by its last segment; strip a Windows .cmd/.exe too.
  const exe = token.split(/[/\\]/).pop().replace(/\.(cmd|exe|ps1)$/i, '');
  if (exe !== CLI && exe !== LEGACY_CLI && exe !== `${CLI}-cli`) return null;
  return tokens.slice(i + 1);
}

export function isOurCommand(command) {
  return argsAfterOurExecutable(command) !== null;
}

/**
 * Whether a command is our executable followed by exactly these leading
 * arguments, e.g. `isOurSubcommand(cmd, 'korean', '--hook')`. Tokens are
 * compared whole: `--hook` does not match `--hook-prompt`, and a command that
 * merely carries the text as an argument (`echo "sprag korean --hook"`) never
 * starts with our executable, so it is not ours. Trailing arguments are fine.
 */
export function isOurSubcommand(command, ...leading) {
  const rest = argsAfterOurExecutable(command);
  if (!rest || rest.length < leading.length) return false;
  return leading.every((t, k) => rest[k] === t);
}

/**
 * The copied-file form that versions before 3.x registered for the cache
 * monitor: `node "<dir>/cache-monitor-hook.cjs" --threshold N`. Only that shape
 * counts; any other command that happens to mention the file name is not ours.
 */
export function isLegacyCacheMonitorCommand(command) {
  if (typeof command !== 'string') return false;
  return /^\s*node(?:\.exe)?\s+(?:"[^"]*|'[^']*|\S*)cache-monitor-hook\.cjs["']?(?:\s|$)/.test(command);
}

/**
 * Whether a value is a plain JSON object (not null, an array or a scalar).
 */
export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Read settings.json as one of three outcomes, so no caller has to re-derive
 * them from a try/catch:
 *   { state: 'absent', settings: {} }        the file does not exist
 *   { state: 'ok', settings }                a plain object
 *   { state: 'unusable', reason }            exists but cannot be used safely
 * Only a missing file is treated as empty. A file that is present but broken
 * (bad JSON, `null`, an array, a read error) belongs to the user and must not
 * be replaced by a fresh object, so callers back off on 'unusable'.
 */
export function readSettings(file) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    if (e?.code === 'ENOENT') return { state: 'absent', settings: {} };
    return { state: 'unusable', reason: `unreadable (${e.message})` };
  }
  let parsed;
  try {
    parsed = parseJsonText(raw);
  } catch (e) {
    return { state: 'unusable', reason: `unreadable JSON (${e.message})` };
  }
  if (!isPlainObject(parsed)) {
    const kind = parsed === null ? 'null' : Array.isArray(parsed) ? 'an array' : `a ${typeof parsed}`;
    return { state: 'unusable', reason: `top-level value is ${kind}, not an object — fix settings.json manually` };
  }
  return { state: 'ok', settings: parsed };
}

/**
 * Write settings.json safely: keep one backup of the existing file next to it
 * (`settings.json.sprag-bak`, overwritten each time), write a temp file in the
 * same directory, then rename it over the target so a crash mid-write cannot
 * leave a half-written settings file. Returns null on success or a failure
 * reason; callers must not report success when this returns a string.
 */
export function writeSettings(file, settings) {
  const tmp = `${file}.sprag-tmp-${process.pid}`;
  try {
    // Follow a symlinked settings.json so the rename replaces its target and
    // not the link itself.
    let target = file;
    let mode;
    if (existsSync(file)) {
      target = realpathSync(file);
      mode = statSync(target).mode & 0o777;
      copyFileSync(target, `${target}.sprag-bak`);
      restrictFile(`${target}.sprag-bak`);
    }
    const tmpPath = target === file ? tmp : `${target}.sprag-tmp-${process.pid}`;
    try {
      writeFileSync(tmpPath, JSON.stringify(settings, null, 2) + '\n', mode === undefined ? undefined : { mode });
      renameSync(tmpPath, target);
    } catch (e) {
      try { rmSync(tmpPath, { force: true }); } catch { /* best effort */ }
      throw e;
    }
    return null;
  } catch (e) {
    return `write failed (${e.message})`;
  }
}

/**
 * `settings.hooks` must be an object before we add events to it. Missing is
 * fine; anything else is the user's data in a shape we do not understand.
 * Returns a reason string when it cannot be used.
 */
function ensureHooksObject(settings) {
  if (settings.hooks === undefined || settings.hooks === null) {
    settings.hooks = {};
    return null;
  }
  if (!isPlainObject(settings.hooks)) return 'hooks is not an object — fix settings.json manually';
  return null;
}

/**
 * Drop the hooks `isOurs` matches, per hook and not per matcher group. Claude
 * Code merges hooks that share a matcher into one group, so deleting a whole
 * group because one entry in it is ours takes the user's other hooks with it.
 * A group goes only once its `hooks` array is empty.
 */
function removeHooksWhere(list, isOurs) {
  let touched = false;
  const kept = [];
  for (const m of list) {
    if (!Array.isArray(m?.hooks)) { kept.push(m); continue; }
    const hooks = m.hooks.filter((h) => !isOurs(h));
    if (hooks.length === m.hooks.length) { kept.push(m); continue; }
    touched = true;
    if (hooks.length) kept.push({ ...m, hooks });
  }
  return { kept, touched };
}

const STATUSLINE_COMMAND = `${CLI} --statusline --icon`;
const STATUSLINE_REFRESH_INTERVAL = 5;

const SKILL_BODY = `---
name: claude-token-saver
description: Use when the user mentions Claude Code token usage, prompt cache hit rate, TTL/expiry, the 1M context window, cache misses, output spikes, rate-limit caps (5h/7d), or anything in the statusline produced by sprag (chips like "🚨 5H 94%", "🚨 7D 92%", "⚠ Ctx 500k+", "⚠ Input spike", "⚠ Cache miss", "⚠ 5m TTL", "⚠ Rebuild churn", "⚠ Output heavy", "⚠ Call surge", "⏳ Cache expires", "💰 Cache saved", "🧠 Cache hit"). Also use when they ask to view token-usage history, want to understand a warning they just saw, or want to back up work before a session cap with \`sprag handoff\`.
---

# sprag — Claude Code Token Monitor

This skill helps users interpret and act on the \`sprag\` statusline
in Claude Code. The statusline updates every ~1s and shows cache health, TTL
countdown, savings, and (when relevant) a leading warning chip.

## Response language

Respond in the user's configured output language. Run
\`sprag mode\` once at the start of the session and read the
\`Output language\` field — if it shows \`language: ko\`, write **all of your
prose to the user in Korean** (summary, "All clear" status lines, headings,
recommendations). If it shows \`language: en\` (the default), write in
English. Tool output (the body of \`last\`/\`history\`/the table report) is
already localized by the CLI — do not retranslate it; just mirror your
own narration to match. If the user asks for a different language inline,
honor that for the rest of the turn without changing the saved setting.

## When this skill should activate

- The user references any chip wording: \`🚨 5H NN%\`, \`🚨 7D NN%\`,
  \`⚠ Ctx 500k+\`, \`⚠ Input spike\`, \`⚠ Cache miss\`, \`⚠ 5m TTL\`,
  \`⚠ Rebuild churn\`, \`⚠ Output heavy\`, \`⚠ Call surge\`.
- The user asks "why is my cache hit rate low", "what does this warning mean",
  "when did this start happening", or similar.
- The user is approaching a rate-limit cap and wants to back up the current
  work so a fresh session can continue (point them at
  \`sprag handoff\`).
- The user wants to see the token-usage history file or asks for a summary
  of recent warnings.
- The user asks for a quick token report or "current state" check (the
  skill replaces the legacy \`/token-monitor\` slash command — same workflow,
  triggered by intent rather than a typed slash).

## What to do

1. **Lead with the most recent warning + how to handle it.** Run
   \`sprag last\` first. It returns the most recent warning event
   (chip + detail + timestamp) plus the full advice block for it. Surface that
   to the user before anything else — this is what they came for.
2. **Identify the chip.** If the user pasted a statusline (instead of relying
   on \`last\`), pull out the leading \`⚠ ...\` chip. That maps to a specific
   issue category.
3. **Show recent history.** Run \`sprag history\` (default last 7
   days) to see the chronology of warning transitions. Each entry is timestamped,
   bilingual (English line + 한국어), and includes a \`💡\` action tip inline.
4. **Drill down on the live state.** Run \`sprag --days 1\` (or
   another window) to render the full table view, which lists per-session
   spikes and recommended actions.
5. **Explain the warning** in plain language. Use the chip → cause table:

   | Chip               | Likely cause                                          |
   | ------------------ | ----------------------------------------------------- |
   | \`🚨 5H NN%\`       | 5-hour rate-limit window at NN% (>=90%). Cap is imminent. |
   | \`🚨 7D NN%\`       | 7-day rate-limit window at NN% (>=90%). Pace yourself.   |
   | \`⚠ Ctx 500k+\`     | This session's context holds more than 500k input tokens. |
   | \`⚠ Input spike\`   | One request consumed >250k or >3× the recent p95.     |
   | \`⚠ Cache miss\`    | Cache hit rate dropped below ~70%.                    |
   | \`⚠ 5m TTL\`        | Most cache writes are 5-min ephemeral (Pro plan default). |
   | \`⚠ Rebuild churn\` | Cache being re-written rapidly — prefix is unstable.  |
   | \`⚠ Output heavy\`  | Output ratio dominates input — inspect long generations. |
   | \`⚠ Call surge\`    | Request count is well above baseline.                 |

   Note: the \`🚨 5H/7D\` cap chips come from Claude Code's own
   \`rate_limits\` payload, which gateway backends (Bedrock, Vertex,
   LiteLLM) do not provide — on those setups the chips never appear, and
   that is expected, not a failure of this tool.

6. **Suggest the next action.** For \`🚨 5H/7D\` chips, recommend running
   \`sprag handoff\` to back up the current work to a
   \`HANDOFF-*.md\` file before the cap hits, then continue in a fresh
   session. For \`⚠ Ctx 500k+\`, recommend \`/compact\` or \`/clear\` and
   checking what is pinned into context. For
   5m TTL, point at the Max plan's 1h bucket. For input spike, suggest
   splitting the conversation or compacting context.

## Useful commands

- \`sprag last\` — most recent warning + full advice (start here).
- \`sprag last --days 7\` — widen the lookback window.
- \`sprag\` — full table report (default last 30 days).
- \`sprag --days 7\` — wider window.
- \`sprag history\` — recent warning transitions per day, with
  inline \`💡\` action tips.
- \`sprag history --days 30\` — longer history.
- \`sprag handoff\` — write a HANDOFF-*.md template in cwd
  capturing git status + cap snapshot, so a fresh session can resume cleanly.
- \`sprag mode\` — show statusline preferences.
- \`sprag mode icon verbose 1d\` — change preferences.
- \`sprag feedback "<message>"\` — file a bug report or feature
  request for this tool right from the session (tries the gh CLI, then an
  anonymous no-login submission, then saves locally with a prefilled GitHub
  issue URL; \`--anonymous\` skips the gh path).
  Use it whenever the user says the tool itself misbehaves or wishes it did
  something it does not — offer to submit the report for them.

## Storage layout (for reference)

History files live under the OS-appropriate user-data dir:
- Windows: \`%APPDATA%\\claude-token-saver\\history\\YYYY-MM-DD.md\`
- macOS:   \`~/Library/Application Support/claude-token-saver/history/YYYY-MM-DD.md\`
- Linux:   \`~/.config/claude-token-saver/history/YYYY-MM-DD.md\`

Each day's file is plain Markdown — safe to open in any editor.
`;

function writeIfNeeded(file, body, force) {
  const existed = existsSync(file);
  if (existed && !force) return { path: file, action: 'exists' };
  writeFileSync(file, body);
  return { path: file, action: existed ? 'updated' : 'created' };
}

export function installSkill({ force = false } = {}) {
  const dir = join(claudeUserDir(), 'skills', 'claude-token-saver');
  const file = join(dir, 'SKILL.md');
  mkdirSync(dir, { recursive: true });
  // SKILL.md is fully package-controlled — overwrite whenever the bundled
  // body differs from what's on disk so postinstall picks up new instructions
  // (e.g. the response-language directive added in v2.9.3) without forcing
  // users to re-run \`install --force\`.
  if (existsSync(file) && readFileSync(file, 'utf8') === SKILL_BODY) {
    return { path: file, action: 'exists' };
  }
  return writeIfNeeded(file, SKILL_BODY, true);
}

// Removes the legacy /token-monitor slash command from prior versions.
// v2.6.0 consolidated it into the skill — the file would otherwise linger.
export function removeLegacyCommand() {
  const file = join(claudeUserDir(), 'commands', 'token-monitor.md');
  if (!existsSync(file)) return { path: file, action: 'absent' };
  unlinkSync(file);
  return { path: file, action: 'removed' };
}

/**
 * Whether a foreign statusLine command is a script that calls this tool, as
 * opposed to someone else's statusline.
 *
 * Both look the same to isOurCommand(): the command is `bash ~/.claude/x.sh`,
 * not `sprag ...`. The difference matters to the person reading the install
 * output. "Existing statusLine command (bash ~/.claude/x.sh)" reads as another
 * tool's slot, when the script is their own wrapper around `sprag --statusline`
 * and replacing it with the direct command loses nothing. The usual reason such a
 * wrapper exists is an `npx` fallback written before the package was renamed, and
 * `npx claude-token-saver@latest` now resolves to the deprecated package, which
 * stopped at 3.55.0: the line it draws is frozen there, quietly, while the
 * statusline appears to work.
 *
 * Recognised commands are `bash <path>`, `sh <path>` and a bare path ending in
 * `.sh`. The script must exist and its text must name this tool next to
 * `--statusline`; a script that only mentions the tool (a comment, an unrelated
 * `sprag` directory) is not a wrapper. Best-effort throughout: an unreadable or
 * oversized file is simply "not a wrapper", and the caller falls back to the
 * generic conflict message.
 *
 * @returns {{ script: string, name: string, deprecatedFallback: boolean } | null}
 *   `script` is the path as written in the command, for display.
 */
function detectStatuslineWrapper(command) {
  if (typeof command !== 'string') return null;
  const m = command.trim().match(/^(?:(?:bash|sh)\s+)?("[^"]+"|'[^']+'|\S+)(?:\s.*)?$/);
  if (!m) return null;
  const hasShell = /^(?:bash|sh)\s/.test(command.trim());
  const script = m[1].replace(/^["']|["']$/g, '');
  if (!hasShell && !script.endsWith('.sh')) return null;
  // Settings commands spell the home directory three ways; the shell Claude Code
  // runs them in would expand all of them.
  const home = homedir();
  const onDisk = resolve(script
    .replace(/^~(?=$|[/\\])/, home)
    .replace(/^\$\{?HOME\}?(?=$|[/\\])/, home));
  let body;
  try {
    const st = statSync(onDisk);
    // A statusline wrapper is a few lines; anything this large is not one.
    if (!st.isFile() || st.size > 256 * 1024) return null;
    body = readFileSync(onDisk, 'utf8');
  } catch {
    return null;
  }
  if (!body.includes('--statusline')) return null;
  const nameAt = (text) => {
    const k = text.match(new RegExp(`${LEGACY_CLI}|${CLI}`));
    return k ? k[0] : null;
  };
  // The name on the `--statusline` line is the one being called; failing that,
  // whichever comes first (the command may sit in a variable set elsewhere).
  const callLine = body.split('\n').find((l) => l.includes('--statusline') && nameAt(l));
  const name = nameAt(callLine ?? body);
  if (!name) return null;
  return { script, name, deprecatedFallback: body.includes(`${LEGACY_CLI}@latest`) };
}

/**
 * Whether a statusLine command is the one Orca installs for itself.
 *
 * Orca (stablyai/orca) runs Claude Code in a real terminal and, when the slot is
 * empty, writes a statusLine that runs `~/.orca/agent-hooks/claude-statusline.sh`
 * (`.cmd` on Windows) inside a shell wrapper. That script prints nothing: it only
 * forwards the payload's rate limits to the Orca app. Left in place it blanks the
 * statusline, and Orca never replaces a statusLine it did not write, so whichever
 * tool installs first keeps the slot. Treating it as someone's own statusline made
 * a machine that had Orca first skip ours on every install, with nothing drawn in
 * any terminal.
 */
export function isOrcaStatusline(command) {
  return typeof command === 'string' && /\.orca[\\/]agent-hooks[\\/]claude-statusline\b/.test(command);
}

// Registers/repairs the Claude Code statusLine entry in ~/.claude/settings.json.
// - No statusLine yet: insert ours with refreshInterval:STATUSLINE_REFRESH_INTERVAL.
// - statusLine already points at sprag: ensure that refreshInterval
//   (this is the bit that makes the TTL countdown tick every second while idle).
// - statusLine is Orca's usage feed: merge without asking. It draws nothing, and
//   running it as the base keeps Orca's rate-limit display fed.
// - statusLine points at a different command: leave it alone unless --force,
//   or `merge`, which keeps their command running underneath ours (the original
//   object is saved as config `statuslineBase` so uninstall can restore it).
export function installStatusline({ force = false, merge = false } = {}) {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });

  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;

  const cur = settings.statusLine;
  const targetsUs = !!cur && isOurCommand(cur.command);

  if (!cur) {
    settings.statusLine = {
      type: 'command',
      command: STATUSLINE_COMMAND,
      refreshInterval: STATUSLINE_REFRESH_INTERVAL,
    };
    {
      const writeProblem = writeSettings(file, settings);
      if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
    }
    return { path: file, action: 'created' };
  }

  if (targetsUs) {
    if (cur.refreshInterval === STATUSLINE_REFRESH_INTERVAL) {
      return { path: file, action: 'exists' };
    }
    cur.refreshInterval = STATUSLINE_REFRESH_INTERVAL;
    {
      const writeProblem = writeSettings(file, settings);
      if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
    }
    return { path: file, action: 'updated', reason: `set refreshInterval=${STATUSLINE_REFRESH_INTERVAL}` };
  }

  if (!force && isOrcaStatusline(cur.command)) merge = true;

  if (!force && !merge) {
    // `conflict` lets the interactive install distinguish "someone else's
    // statusline is here" (worth asking about) from other skip reasons
    // (unreadable JSON), which a prompt cannot fix.
    const wrapper = detectStatuslineWrapper(cur.command);
    if (wrapper) {
      // Still a conflict, for the same reason: the entry is not ours to rewrite
      // unasked. Only the wording changes, to say what the entry is.
      const fallback = wrapper.deprecatedFallback
        ? ` (its npx fallback resolves to the deprecated ${LEGACY_CLI} package, last published as 3.55.0)`
        : '';
      return {
        path: file,
        action: 'skipped',
        conflict: true,
        wrapper: true,
        existingCommand: cur.command,
        reason: `existing statusLine wrapper script (${wrapper.script}) calls ${wrapper.name}; re-run with --force to replace it with \`${STATUSLINE_COMMAND}\`${fallback}`,
      };
    }
    return { path: file, action: 'skipped', conflict: true, existingCommand: cur.command, reason: `existing statusLine command (${cur.command}) — re-run with --force to overwrite` };
  }
  const base = cur;
  settings.statusLine = {
    type: 'command',
    command: STATUSLINE_COMMAND,
    refreshInterval: STATUSLINE_REFRESH_INTERVAL,
  };
  {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }
  // Config is touched only after settings were written, so a failed write
  // never leaves a saved base for a statusline we did not take over.
  const cfg = loadConfig();
  if (merge) {
    cfg.statuslineBase = base;
    saveConfig(cfg);
    const reason = isOrcaStatusline(base.command)
      ? "merged with Orca's statusLine, which keeps running underneath"
      : 'merged with previous statusLine';
    return { path: file, action: 'updated', reason, merged: true };
  }
  // Replace means the old one is gone for good; a stale base would resurrect it
  // (or keep running it) later.
  if (cfg.statuslineBase) { delete cfg.statuslineBase; saveConfig(cfg); }
  return { path: file, action: 'updated', reason: 'replaced previous statusLine' };
}

// Registers the SessionStart hook that surfaces route-scan delegation
// candidates as session context (startup + /clear). Idempotent: skips when a
// sprag route-scan hook is already present; never touches other
// hooks the user configured.
const ROUTE_SCAN_HOOK_COMMAND = `${CLI} route-scan --hook`;

export function installSessionStartHook() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });

  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;

  const hooksProblem = ensureHooksObject(settings);
  if (hooksProblem) return { path: file, action: 'skipped', reason: hooksProblem };
  // A present-but-non-array value is schema-invalid, but it's the user's
  // data — back off instead of silently replacing it.
  if (settings.hooks.SessionStart !== undefined && !Array.isArray(settings.hooks.SessionStart)) {
    return { path: file, action: 'skipped', reason: 'hooks.SessionStart is not an array — fix settings.json manually' };
  }
  const list = Array.isArray(settings.hooks.SessionStart) ? settings.hooks.SessionStart : [];
  // Match the flag exactly. `route-scan --hook-delegated` contains
  // `route-scan --hook` as a prefix, so a substring test would see that hook and
  // conclude this one is already installed.
  const already = list.some((m) =>
    Array.isArray(m?.hooks) && m.hooks.some((h) => isOurSubcommand(h?.command, 'route-scan', '--hook')),
  );
  if (already) return { path: file, action: 'exists' };

  list.push({
    matcher: 'startup|clear',
    hooks: [{ type: 'command', command: ROUTE_SCAN_HOOK_COMMAND, timeout: 10 }],
  });
  settings.hooks.SessionStart = list;
  {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }
  return { path: file, action: 'created' };
}

/**
 * SessionStart hook for source "compact". The context warning sprag injects at
 * 80% and 95% can reach the user after the compaction it warned about has run;
 * this hook tells the model that the earlier warning is out of date.
 *
 * Its own group with matcher `compact`: the `startup|clear` group may hold hooks
 * that are not ours, and widening its matcher would change when those run.
 */
const ROUTE_SCAN_COMPACT_HOOK_COMMAND = `${CLI} route-scan --hook-compact`;

export function installCompactNoticeHook() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });

  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;

  const hooksProblem = ensureHooksObject(settings);
  if (hooksProblem) return { path: file, action: 'skipped', reason: hooksProblem };
  if (settings.hooks.SessionStart !== undefined && !Array.isArray(settings.hooks.SessionStart)) {
    return { path: file, action: 'skipped', reason: 'hooks.SessionStart is not an array — fix settings.json manually' };
  }
  const list = Array.isArray(settings.hooks.SessionStart) ? settings.hooks.SessionStart : [];
  const already = list.some((m) =>
    Array.isArray(m?.hooks) && m.hooks.some((h) => isOurSubcommand(h?.command, 'route-scan', '--hook-compact')),
  );
  if (already) return { path: file, action: 'exists' };

  list.push({
    matcher: 'compact',
    hooks: [{ type: 'command', command: ROUTE_SCAN_COMPACT_HOOK_COMMAND, timeout: 10 }],
  });
  settings.hooks.SessionStart = list;
  {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }
  return { path: file, action: 'created' };
}

// Registers the UserPromptSubmit hook that briefs mid-session state changes
// (ctx tier crossings, new route candidates, rule-health flips) into the
// conversation — the model cannot see statusline chips, so without this a
// change that happens mid-session goes unexplained until the user asks.
// Silent (no output, zero context cost) when nothing changed. Idempotent.
/**
 * PostToolUse hook for Task/Agent. The statusline's `Routing saved` figure comes
 * from a cached scan, and the gate in front of that scan holds a fresh
 * delegation back an hour at best. That gate is there to skip scans that would
 * produce identical output; a delegation is precisely the event that changes it,
 * so this hook rescans on the spot. Detached, so the tool call does not wait.
 */
const ROUTE_SCAN_DELEGATED_HOOK_COMMAND = `${CLI} route-scan --hook-delegated`;

export function installDelegationHook() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });

  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;

  const hooksProblem = ensureHooksObject(settings);
  if (hooksProblem) return { path: file, action: 'skipped', reason: hooksProblem };
  if (settings.hooks.PostToolUse !== undefined && !Array.isArray(settings.hooks.PostToolUse)) {
    return { path: file, action: 'skipped', reason: 'hooks.PostToolUse is not an array — fix settings.json manually' };
  }
  const list = Array.isArray(settings.hooks.PostToolUse) ? settings.hooks.PostToolUse : [];
  // Same exact-flag match as the SessionStart hook above, for the same reason:
  // a substring test is what confused `--hook` with `--hook-delegated`, and a
  // future `--hook-delegated-batch` would confuse this one in turn.
  const already = list.some((m) =>
    Array.isArray(m?.hooks) && m.hooks.some((h) => isOurSubcommand(h?.command, 'route-scan', '--hook-delegated')),
  );
  if (already) return { path: file, action: 'exists' };

  list.push({
    matcher: 'Task|Agent',
    hooks: [{ type: 'command', command: ROUTE_SCAN_DELEGATED_HOOK_COMMAND, timeout: 10 }],
  });
  settings.hooks.PostToolUse = list;
  {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }
  return { path: file, action: 'created' };
}

// PostToolUse hook behind the delegation follow-up (src/route-follow.js). After
// a prompt carried a delegation hint, it counts the model's direct lookups and
// nudges once at the second. The matcher lists what the counter reads: lookups,
// shell, edits, delegations, and MCP/web tools. Anything else never starts it.
//
// The same command also runs on PreToolUse for Task/Agent. PostToolUse for a
// delegation arrives only once the subagent has finished, and the subagent's
// own lookups in between would otherwise count toward the parent's turn and
// nudge a turn that did delegate. Stopping the count when the call starts closes
// that window without relying on a subagent marker in the payload.
const ROUTE_FOLLOW_HOOK_COMMAND = `${CLI} brief --hook-tool`;
const ROUTE_FOLLOW_MATCHER = 'Read|Grep|Glob|LS|Bash|Edit|Write|MultiEdit|NotebookEdit|Task|Agent|WebFetch|WebSearch|mcp__.*';
const ROUTE_FOLLOW_PRE_MATCHER = 'Task|Agent';

export function installRouteFollowHook() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });

  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;

  const hooksProblem = ensureHooksObject(settings);
  if (hooksProblem) return { path: file, action: 'skipped', reason: hooksProblem };
  for (const event of ['PostToolUse', 'PreToolUse']) {
    if (settings.hooks[event] !== undefined && !Array.isArray(settings.hooks[event])) {
      return { path: file, action: 'skipped', reason: `hooks.${event} is not an array — fix settings.json manually` };
    }
  }
  // Whole-token match: `brief --hook` (UserPromptSubmit) must not count as this hook.
  const ours = (list) => list.some((m) =>
    Array.isArray(m?.hooks) && m.hooks.some((h) => isOurSubcommand(h?.command, 'brief', '--hook-tool')),
  );
  let added = false;
  for (const [event, matcher] of [['PostToolUse', ROUTE_FOLLOW_MATCHER], ['PreToolUse', ROUTE_FOLLOW_PRE_MATCHER]]) {
    const list = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
    if (ours(list)) continue;
    list.push({ matcher, hooks: [{ type: 'command', command: ROUTE_FOLLOW_HOOK_COMMAND, timeout: 5 }] });
    settings.hooks[event] = list;
    added = true;
  }
  if (!added) return { path: file, action: 'exists' };
  {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }
  return { path: file, action: 'created' };
}

const BRIEF_HOOK_COMMAND = `${CLI} brief --hook`;

export function installBriefHook() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });

  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;

  const hooksProblem = ensureHooksObject(settings);
  if (hooksProblem) return { path: file, action: 'skipped', reason: hooksProblem };
  // A present-but-non-array value is schema-invalid, but it's the user's
  // data — back off instead of silently replacing it.
  if (settings.hooks.UserPromptSubmit !== undefined && !Array.isArray(settings.hooks.UserPromptSubmit)) {
    return { path: file, action: 'skipped', reason: 'hooks.UserPromptSubmit is not an array — fix settings.json manually' };
  }
  const list = Array.isArray(settings.hooks.UserPromptSubmit) ? settings.hooks.UserPromptSubmit : [];
  const already = list.some((m) =>
    Array.isArray(m?.hooks) && m.hooks.some((h) => isOurSubcommand(h?.command, 'brief', '--hook')),
  );
  if (already) return { path: file, action: 'exists' };

  list.push({
    hooks: [{ type: 'command', command: BRIEF_HOOK_COMMAND, timeout: 10 }],
  });
  settings.hooks.UserPromptSubmit = list;
  {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }
  return { path: file, action: 'created' };
}

// Registers the PostToolUse hook that checks Korean prose the session just
// wrote. Session-start guidance teaches the model but is never re-read, so
// files written later drift back to the patterns the guidance forbids and the
// drift surfaces only when a human reads the artifact. This hook closes that
// gap: it runs on the file the model just wrote, while it can still fix it.
// Installed by `korean on`, removed by `korean off`. Idempotent.
const KOREAN_LINT_HOOK_COMMAND = `${CLI} korean --hook`;
// Bash belongs on this matcher because a heredoc, a `tee`, or a `sed -i` puts
// Korean on disk exactly like Write does. A subagent without the Write tool
// reaches for `cat > file` first, so leaving Bash off the list exempted every
// file those agents produce (found 2026-09-14 by probing a haiku subagent).
const KOREAN_LINT_MATCHER = 'Write|Edit|MultiEdit|Bash';

export function installKoreanLintHook() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });

  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;

  const hooksProblem = ensureHooksObject(settings);
  if (hooksProblem) return { path: file, action: 'skipped', reason: hooksProblem };
  if (settings.hooks.PostToolUse !== undefined && !Array.isArray(settings.hooks.PostToolUse)) {
    return { path: file, action: 'skipped', reason: 'hooks.PostToolUse is not an array — fix settings.json manually' };
  }
  const list = Array.isArray(settings.hooks.PostToolUse) ? settings.hooks.PostToolUse : [];
  const existing = list.find((m) =>
    Array.isArray(m?.hooks) && m.hooks.some((h) => isOurSubcommand(h?.command, 'korean', '--hook')),
  );
  if (existing) {
    // An install from before Bash joined the matcher leaves the narrow entry in
    // place forever, so upgrading a machine would not close the gap. Widen it
    // here; anything the user hand-edited to something wider is left alone.
    if (existing.matcher === 'Write|Edit|MultiEdit') {
      const ours = existing.hooks.filter((h) => isOurSubcommand(h?.command, 'korean', '--hook'));
      if (ours.length === existing.hooks.length) {
        existing.matcher = KOREAN_LINT_MATCHER;
      } else {
        // The group is shared with someone else's hook, and its matcher is
        // theirs to keep. Move ours into a group of its own instead.
        existing.hooks = existing.hooks.filter((h) => !isOurSubcommand(h?.command, 'korean', '--hook'));
        list.push({ matcher: KOREAN_LINT_MATCHER, hooks: ours });
      }
      settings.hooks.PostToolUse = list;
      {
        const writeProblem = writeSettings(file, settings);
        if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
      }
      return { path: file, action: 'updated' };
    }
    return { path: file, action: 'exists' };
  }

  list.push({
    matcher: KOREAN_LINT_MATCHER,
    hooks: [{ type: 'command', command: KOREAN_LINT_HOOK_COMMAND, timeout: 10 }],
  });
  settings.hooks.PostToolUse = list;
  {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }
  return { path: file, action: 'created' };
}

export function removeKoreanLintHook() {
  const file = join(claudeUserDir(), 'settings.json');
  if (!existsSync(file)) return { path: file, action: 'absent' };
  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;
  const list = settings?.hooks?.PostToolUse;
  if (!Array.isArray(list)) return { path: file, action: 'absent' };
  const { kept, touched } = removeHooksWhere(list, (h) => isOurSubcommand(h?.command, 'korean', '--hook'));
  if (!touched) return { path: file, action: 'absent' };
  if (kept.length === 0) delete settings.hooks.PostToolUse;
  else settings.hooks.PostToolUse = kept;
  {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }
  return { path: file, action: 'removed' };
}

// Registers the Stop hook that catches an English reply to a Korean prompt.
// The lint hook above watches files the model writes; this slip writes no
// file, so it needs its own checkpoint at the end of the turn. Installed and
// removed together with the lint hook by `korean on|off`. Idempotent.
const REPLY_LANGUAGE_HOOK_COMMAND = `${CLI} korean --reply-hook`;

export function installReplyLanguageHook() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });

  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;

  const hooksProblem = ensureHooksObject(settings);
  if (hooksProblem) return { path: file, action: 'skipped', reason: hooksProblem };
  if (settings.hooks.Stop !== undefined && !Array.isArray(settings.hooks.Stop)) {
    return { path: file, action: 'skipped', reason: 'hooks.Stop is not an array — fix settings.json manually' };
  }
  const list = Array.isArray(settings.hooks.Stop) ? settings.hooks.Stop : [];
  const existing = list.find((m) =>
    Array.isArray(m?.hooks) && m.hooks.some((h) => isOurSubcommand(h?.command, 'korean', '--reply-hook')),
  );
  if (existing) return { path: file, action: 'exists' };

  list.push({
    hooks: [{ type: 'command', command: REPLY_LANGUAGE_HOOK_COMMAND, timeout: 10 }],
  });
  settings.hooks.Stop = list;
  const writeProblem = writeSettings(file, settings);
  if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  return { path: file, action: 'created' };
}

export function removeReplyLanguageHook() {
  const file = join(claudeUserDir(), 'settings.json');
  if (!existsSync(file)) return { path: file, action: 'absent' };
  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;
  const list = settings?.hooks?.Stop;
  if (!Array.isArray(list)) return { path: file, action: 'absent' };
  const { kept, touched } = removeHooksWhere(list, (h) => isOurSubcommand(h?.command, 'korean', '--reply-hook'));
  if (!touched) return { path: file, action: 'absent' };
  if (kept.length === 0) delete settings.hooks.Stop;
  else settings.hooks.Stop = kept;
  const writeProblem = writeSettings(file, settings);
  if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  return { path: file, action: 'removed' };
}

// Mods: plugin folders shipped in this package's mod/ directory, which Claude
// Code (2.1.287 and later) runs inside its own process. They are loaded through
// CLAUDE_CODE_PLUGIN_DIRS in the env block of ~/.claude/settings.json, the one
// way to load a plugin folder that needs neither a marketplace nor the `claude`
// CLI at install time, so `npm i -g` stays the whole setup. An older Claude
// Code ignores the variable, and the settings hooks keep doing the work alone.
//
// The variable holds absolute paths, so an entry goes stale when the package
// moves (a Node version switch under nvm puts it in another global root). An
// entry counts as ours by its last two segments, `mod/<a name below>`, and
// adding a mod first drops every older path to it, so a reinstall repairs the
// list instead of growing it. Other folders in the variable are left alone.
const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_DIRS_ENV = 'CLAUDE_CODE_PLUGIN_DIRS';
export const DOC2MD_MOD = 'sprag-doc2md';
export const DELEGATION_METER_MOD = 'sprag-delegation-meter';
export const STATUSLINE_MOD = 'sprag-statusline';
export const MOD_NAMES = [DOC2MD_MOD, DELEGATION_METER_MOD, STATUSLINE_MOD];

export function modDir(name) {
  return join(PACKAGE_ROOT, 'mod', name);
}

const pluginDirsSeparator = () => (process.platform === 'win32' ? ';' : ':');

function isOurModEntry(entry, names) {
  const parts = String(entry).split(/[\\/]/).filter(Boolean);
  return parts.length >= 2 && parts[parts.length - 2] === 'mod' && names.includes(parts[parts.length - 1]);
}

function pluginDirEntries(settings) {
  const value = isPlainObject(settings.env) ? settings.env[PLUGIN_DIRS_ENV] : undefined;
  return typeof value === 'string' ? value.split(pluginDirsSeparator()).filter(Boolean) : [];
}

/**
 * Point CLAUDE_CODE_PLUGIN_DIRS at this package's copy of one mod, in place on
 * a settings object read by the caller. Returns true when the object changed,
 * false when it already held exactly that, or a reason string when the mod is
 * better left out: `env` is not something this can safely extend, or the user
 * already loads mods in a way a write here would break or duplicate.
 *
 * `inherited` is the variable as this process received it. When settings.json
 * has no value of its own, that is the user's shell value. Claude Code's docs
 * say a settings `env` entry replaces the inherited value in most sessions, so
 * a value written here would stop the user's own mods from loading; were this
 * variable one of the exceptions, ours would be ignored instead. Either way
 * the write is wrong, so the case is refused with the path to add by hand.
 */
function addModDir(settings, name, inherited = process.env[PLUGIN_DIRS_ENV]) {
  if (settings.env !== undefined && !isPlainObject(settings.env)) return 'env is not an object — fix settings.json manually';
  const current = settings.env?.[PLUGIN_DIRS_ENV];
  if (current !== undefined && typeof current !== 'string') return `env.${PLUGIN_DIRS_ENV} is not a string — fix settings.json manually`;
  // A copy installed through /plugin would run beside this one, every hook twice.
  const installed = isPlainObject(settings.enabledPlugins)
    ? Object.keys(settings.enabledPlugins).find((id) => id.split('@')[0] === name && settings.enabledPlugins[id])
    : undefined;
  if (installed) return `${name} is already installed as the plugin ${installed} — that copy stays the one that runs`;
  const target = modDir(name);
  const sep = pluginDirsSeparator();
  if (current === undefined && typeof inherited === 'string') {
    const theirs = inherited.split(sep).filter((e) => e && !isOurModEntry(e, MOD_NAMES));
    if (theirs.length) {
      return `${PLUGIN_DIRS_ENV} is set in your shell (${theirs.join(sep)}), and a value in settings.json would replace it — add ${target} to that variable yourself`;
    }
  }
  const before = pluginDirEntries(settings);
  const stale = before.filter((e) => e !== target && isOurModEntry(e, [name]));
  if (before.includes(target) && stale.length === 0) return false;
  const entries = [...before.filter((e) => !isOurModEntry(e, [name])), target];
  settings.env = { ...(settings.env || {}), [PLUGIN_DIRS_ENV]: entries.join(sep) };
  return true;
}

/**
 * Drop every entry of the named mods, wherever it points. The variable goes
 * when nothing is left in it, and `env` when this emptied it. Returns whether
 * the object changed.
 */
function dropModDirs(settings, names) {
  const before = pluginDirEntries(settings);
  const kept = before.filter((e) => !isOurModEntry(e, names));
  if (kept.length === before.length) return false;
  if (kept.length) settings.env[PLUGIN_DIRS_ENV] = kept.join(pluginDirsSeparator());
  else delete settings.env[PLUGIN_DIRS_ENV];
  if (Object.keys(settings.env).length === 0) delete settings.env;
  return true;
}

/** Which mods settings.json currently loads from this package's own copy. */
export function modDirsState() {
  const read = readSettings(join(claudeUserDir(), 'settings.json'));
  const entries = read.state === 'ok' ? pluginDirEntries(read.settings) : [];
  return Object.fromEntries(MOD_NAMES.map((name) => [name, entries.includes(modDir(name))]));
}

// The delegation meter only observes (see mod/sprag-delegation-meter), so it
// ships on with the rest of installAll(), beside the PostToolUse hook that
// feeds the transcript-based ledger it is measured against. uninstallAll()
// takes it out with every other mod.
export function installDelegationMeterMod() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });
  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;
  const changed = addModDir(settings, DELEGATION_METER_MOD);
  if (typeof changed === 'string') return { path: file, action: 'skipped', reason: changed };
  if (!changed) return { path: file, action: 'exists' };
  const writeProblem = writeSettings(file, settings);
  if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  // The action names what happened to the file, as installDelegationGuardHook's
  // does: one entry added to a settings.json already there is an update.
  return { path: file, action: read.state === 'absent' ? 'created' : 'updated' };
}

// The statusline mod draws sprag's statusline in the Claude desktop app, whose
// Code tab never runs settings.json's statusLine.command (see
// mod/sprag-statusline). The terminal keeps its own statusline; the mod draws
// on the desktop surface only. Ships on with installAll() and is taken out
// with every other mod by uninstallAll().
export function installStatuslineMod() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });
  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;
  const changed = addModDir(settings, STATUSLINE_MOD);
  if (typeof changed === 'string') return { path: file, action: 'skipped', reason: changed };
  if (!changed) return { path: file, action: 'exists' };
  const writeProblem = writeSettings(file, settings);
  if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  return { path: file, action: read.state === 'absent' ? 'created' : 'updated' };
}

// Registers the PreToolUse hook that converts attached documents to Markdown
// before the model reads them. PreToolUse rather than PostToolUse because the
// point is to intervene before a pptx lands in the context window; afterwards
// the tokens are already spent.
//
// No `timeout` is set, on purpose. Claude Code defaults command hooks to ten
// minutes, so naming a number here could only lower that ceiling, and a cold
// `import markitdown` measured at twelve seconds by itself, with a very large
// workbook adding a minute on top. The row cap inside the converter is what
// actually bounds the work; the timeout is only a backstop.
// Installed by `doc2md on`, removed by `doc2md off`. Idempotent.
const DOC2MD_HOOK_COMMAND = `${CLI} doc2md --hook`;
const DOC2MD_PROMPT_HOOK_COMMAND = `${CLI} doc2md --hook-prompt`;

export function installDoc2mdHook() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });

  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;

  const hooksProblem = ensureHooksObject(settings);
  if (hooksProblem) return { path: file, action: 'skipped', reason: hooksProblem };
  if (settings.hooks.PreToolUse !== undefined && !Array.isArray(settings.hooks.PreToolUse)) {
    return { path: file, action: 'skipped', reason: 'hooks.PreToolUse is not an array — fix settings.json manually' };
  }
  // Each event is checked on its own. Returning early on "the Read hook is
  // already there" would leave anyone upgrading from 3.26.x with the half that
  // cannot see pptx and without the half that can — which is exactly what
  // happened on the first machine to try it.
  const list = Array.isArray(settings.hooks.PreToolUse) ? settings.hooks.PreToolUse : [];
  const hasReadHook = list.some((m) =>
    Array.isArray(m?.hooks) && m.hooks.some((h) => isOurSubcommand(h?.command, 'doc2md', '--hook')),
  );
  if (!hasReadHook) {
    list.push({
      matcher: 'Read',
      hooks: [{ type: 'command', command: DOC2MD_HOOK_COMMAND }],
    });
    settings.hooks.PreToolUse = list;
  }

  // The write guard rides the same command on its own matcher. A conversion
  // is one-way: an Edit to the cached .md changes nothing the user cares
  // about, and a Write to the original clobbers a binary with text. Both are
  // denied with an explanation of where the work should go instead.
  let addedWriteGuard = false;
  {
    const list2 = Array.isArray(settings.hooks.PreToolUse) ? settings.hooks.PreToolUse : [];
    const hasWriteGuard = list2.some((m) =>
      m?.matcher === 'Edit|Write'
      && Array.isArray(m?.hooks) && m.hooks.some((h) => isOurSubcommand(h?.command, 'doc2md', '--hook')),
    );
    if (!hasWriteGuard) {
      list2.push({
        matcher: 'Edit|Write',
        hooks: [{ type: 'command', command: DOC2MD_HOOK_COMMAND }],
      });
      settings.hooks.PreToolUse = list2;
      addedWriteGuard = true;
    }
  }

  // The Read hook alone covers only PDFs. Claude Code refuses pptx/xlsx/docx
  // as binary before any PreToolUse hook runs, so for exactly the formats this
  // feature exists for, the tool call is dead before doc2md is consulted.
  // UserPromptSubmit runs earlier and sees the raw prompt text, which is where
  // a path the user typed can still be turned into Markdown.
  let addedPrompt = false;
  if (settings.hooks.UserPromptSubmit === undefined || Array.isArray(settings.hooks.UserPromptSubmit)) {
    const prompts = Array.isArray(settings.hooks.UserPromptSubmit) ? settings.hooks.UserPromptSubmit : [];
    const hasPromptHook = prompts.some((m) =>
      Array.isArray(m?.hooks) && m.hooks.some((h) => isOurSubcommand(h?.command, 'doc2md', '--hook-prompt')),
    );
    if (!hasPromptHook) {
      prompts.push({ hooks: [{ type: 'command', command: DOC2MD_PROMPT_HOOK_COMMAND }] });
      settings.hooks.UserPromptSubmit = prompts;
      addedPrompt = true;
    }
  }

  // The mod answers a document Read with the converted Markdown in the same
  // call, where the hook above can only refuse it (mod/sprag-doc2md). It rides
  // this hook's on and off so the two never disagree about doc2md being on. An
  // `env` this cannot extend costs only the mod: the hooks still go in.
  const modChange = addModDir(settings, DOC2MD_MOD);
  const addedMod = modChange === true;
  const modNote = typeof modChange === 'string' ? { modReason: modChange } : {};

  if (!hasReadHook || addedPrompt || addedWriteGuard || addedMod) {
    {
      const writeProblem = writeSettings(file, settings);
      if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
    }
    return { path: file, action: hasReadHook ? 'updated' : 'created', ...modNote };
  }
  return { path: file, action: 'exists', ...modNote };
}

export function removeDoc2mdHook() {
  const file = join(claudeUserDir(), 'settings.json');
  if (!existsSync(file)) return { path: file, action: 'absent' };
  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;
  // Both entries go, and only this tool's own: anything else registered under
  // either event stays exactly where the user put it. Both `--hook` and
  // `--hook-prompt` are matched as whole tokens.
  let touched = false;
  for (const event of ['PreToolUse', 'UserPromptSubmit']) {
    const list = settings?.hooks?.[event];
    if (!Array.isArray(list)) continue;
    const res = removeHooksWhere(list, (h) => isOurSubcommand(h?.command, 'doc2md', '--hook') || isOurSubcommand(h?.command, 'doc2md', '--hook-prompt'));
    const kept = res.kept;
    if (!res.touched) continue;
    touched = true;
    if (kept.length === 0) delete settings.hooks[event];
    else settings.hooks[event] = kept;
  }
  if (dropModDirs(settings, [DOC2MD_MOD])) touched = true;
  if (!touched) return { path: file, action: 'absent' };
  {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }
  return { path: file, action: 'removed' };
}

// Registers the PreToolUse hook that rewrites Task/Agent delegation prompts
// (see delegation-guard.js for what it appends and why). Matches on both tool
// names because Claude Code's own docs and its runtime disagree on which one
// fires — cheaper to catch both than to find out which build is running.
//
// timeout: 10 — this hook reads a transcript TAIL (4 MiB; see TAIL_BYTES in
// session-paths.js, measured at 11.5ms on a real 4.65MB session) and two small
// preset files, nowhere near doc2md's markitdown cold-import cost, so a short
// timeout is safe and catches a hung read fast. The size lives in that one
// constant; quoting a number here is only ever a stale copy of it.
//
// Installed by `sprag install` (on by default since v3.104.0) and by
// `delegate on`, removed by `delegate off`. Idempotent. Kept out of
// `installAll()` because install.js has to read the user's choice first: an
// explicit `delegate off` must survive an upgrade, and the install prints what
// the hook appends before the first delegation it rewrites.
const DELEGATION_GUARD_HOOK_COMMAND = `${CLI} delegate --hook`;
// Install, remove and the status readout all judge a command through
// isDelegationGuardHookCommand() below, which compares whole tokens.

// The SubagentStart hook that delivers the appendix in auto mode, where a
// PreToolUse hook may not change the call's input (see subagent-context.js).
// No matcher, so it fires for every agent type, and installed together with the
// PreToolUse entry because the guard only queues text when this one is there.
const SUBAGENT_START_HOOK_COMMAND = `${CLI} delegate --subagent-start`;

// The SubagentStop hook that judges a delegated run when it ends (see
// delegation-verdict.js). Part of the guard's install and remove; it prints
// nothing and never blocks the stop.
const SUBAGENT_STOP_HOOK_COMMAND = `${CLI} delegate --subagent-stop`;

/**
 * Whether a settings.json hook command is the SubagentStart half of the guard.
 * Whole-token comparison like isDelegationGuardHookCommand, so `--hook` and
 * `--subagent-start` never read as each other.
 */
export function isSubagentStartHookCommand(command) {
  return typeof command === 'string'
    && isOurSubcommand(command, 'delegate', '--subagent-start');
}

/** Whether a settings.json hook command is the SubagentStop check. Whole-token comparison, as above. */
export function isSubagentStopHookCommand(command) {
  return typeof command === 'string'
    && isOurSubcommand(command, 'delegate', '--subagent-stop');
}

/**
 * Whether a settings.json hook command is THIS hook: both our executable in
 * the command position and our flag.
 *
 * The flag alone is not enough. It says nothing about which program runs, so
 * a hook the user registered themselves — `other-tool delegate --hook`, or a
 * script of their own named `delegate` — matched, and `delegate off` deleted
 * it. This repository has already shipped that bug once: CHANGELOG v3.46.1
 * records `uninstall` removing `node ~/.claude/probe/sprag-probe.mjs` and
 * `my-sprag-wrapper` because the check looked at the wrong part of the
 * command. isOurCommand() is the fix that landed then, and it belongs here
 * too. Install, remove and the status readout all go through this.
 */
export function isDelegationGuardHookCommand(command) {
  return typeof command === 'string'
    && isOurSubcommand(command, 'delegate', '--hook');
}

// Named for the feature, not the flag: `installDelegationHook()` above is
// already taken by the route-scan PostToolUse hook, and it rewrites its own
// matcher as the same 'Task|Agent' string. A one-word difference between the
// two names (Delegate vs Delegation) once caused a call to the wrong hook to
// go unnoticed, so this pair spells out which concern it belongs to
// (delegation-guard.js's prompt rewrite) rather than staying terse.
/**
 * Whether this hook is registered, and when it is not, why — for the status
 * readout, which otherwise reported "not registered" identically for a
 * settings.json that has no hook and one this tool refused to touch. Only the
 * second of those is something the user has to fix, and only this carries the
 * reason out to them. Install and remove read and write the same file, so they
 * keep their own traversal; what is shared is the predicate.
 */
export function delegationGuardHookState() {
  const file = join(claudeUserDir(), 'settings.json');
  if (!existsSync(file)) return { registered: false, path: file };
  const read = readSettings(file);
  if (read.state === 'unusable') return { registered: false, path: file, reason: read.reason };
  const settings = read.settings;
  const list = settings?.hooks?.PreToolUse;
  const subagentStop = subagentStopHookRegistered();
  if (list === undefined) return { registered: false, subagentStop, path: file };
  if (!Array.isArray(list)) {
    return { registered: false, subagentStop, path: file, reason: 'hooks.PreToolUse is not an array — fix settings.json manually' };
  }
  return {
    registered: list.some((m) => Array.isArray(m?.hooks) && m.hooks.some((h) => isDelegationGuardHookCommand(h?.command))),
    // The SubagentStart half is reported beside it: without that entry, auto
    // mode falls back to the rewrite it denies, so a status that only looked at
    // PreToolUse would call a half-installed guard healthy.
    subagentStart: subagentStartHookRegistered(),
    // Without the SubagentStop half, delegated runs are not checked.
    subagentStop,
    path: file,
  };
}

/**
 * Whether our SubagentStart hook is in ~/.claude/settings.json. The guard asks
 * this before it parks an appendix for that hook: queuing text nobody will
 * deliver would drop the appendix from the delegation altogether. Any unusable
 * file reads as not registered.
 */
export function subagentStartHookRegistered() {
  return hookRegistered('SubagentStart', isSubagentStartHookCommand);
}

/** Whether our SubagentStop hook is in ~/.claude/settings.json; an unusable file reads as not registered. */
export function subagentStopHookRegistered() {
  return hookRegistered('SubagentStop', isSubagentStopHookCommand);
}

function hookRegistered(event, isOurs) {
  try {
    const file = join(claudeUserDir(), 'settings.json');
    if (!existsSync(file)) return false;
    const read = readSettings(file);
    if (read.state !== 'ok') return false;
    const list = read.settings?.hooks?.[event];
    if (!Array.isArray(list)) return false;
    return list.some((m) => Array.isArray(m?.hooks) && m.hooks.some((h) => isOurs(h?.command)));
  } catch {
    return false;
  }
}

export function installDelegationGuardHook() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });
  // Remembered before the write: appending an entry to a settings file that
  // was already there is an update, and reporting 'created' would tell the
  // user their file is new when it is not.
  const existed = existsSync(file);

  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;

  const hooksProblem = ensureHooksObject(settings);
  if (hooksProblem) return { path: file, action: 'skipped', reason: hooksProblem };
  if (settings.hooks.PreToolUse !== undefined && !Array.isArray(settings.hooks.PreToolUse)) {
    return { path: file, action: 'skipped', reason: 'hooks.PreToolUse is not an array — fix settings.json manually' };
  }
  if (settings.hooks.SubagentStart !== undefined && !Array.isArray(settings.hooks.SubagentStart)) {
    return { path: file, action: 'skipped', reason: 'hooks.SubagentStart is not an array — fix settings.json manually' };
  }
  if (settings.hooks.SubagentStop !== undefined && !Array.isArray(settings.hooks.SubagentStop)) {
    return { path: file, action: 'skipped', reason: 'hooks.SubagentStop is not an array — fix settings.json manually' };
  }
  const list = Array.isArray(settings.hooks.PreToolUse) ? settings.hooks.PreToolUse : [];
  const already = list.some((m) =>
    Array.isArray(m?.hooks) && m.hooks.some((h) => isDelegationGuardHookCommand(h?.command)),
  );
  const startList = Array.isArray(settings.hooks.SubagentStart) ? settings.hooks.SubagentStart : [];
  const startAlready = startList.some((m) =>
    Array.isArray(m?.hooks) && m.hooks.some((h) => isSubagentStartHookCommand(h?.command)),
  );
  const stopList = Array.isArray(settings.hooks.SubagentStop) ? settings.hooks.SubagentStop : [];
  const stopAlready = stopList.some((m) =>
    Array.isArray(m?.hooks) && m.hooks.some((h) => isSubagentStopHookCommand(h?.command)),
  );
  if (already && startAlready && stopAlready) return { path: file, action: 'exists' };

  if (!already) {
    list.push({
      matcher: 'Task|Agent',
      hooks: [{ type: 'command', command: DELEGATION_GUARD_HOOK_COMMAND, timeout: 10 }],
    });
    settings.hooks.PreToolUse = list;
  }
  if (!startAlready) {
    startList.push({
      hooks: [{ type: 'command', command: SUBAGENT_START_HOOK_COMMAND, timeout: 10 }],
    });
    settings.hooks.SubagentStart = startList;
  }
  if (!stopAlready) {
    stopList.push({
      hooks: [{ type: 'command', command: SUBAGENT_STOP_HOOK_COMMAND, timeout: 10 }],
    });
    settings.hooks.SubagentStop = stopList;
  }
  {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }
  return { path: file, action: existed ? 'updated' : 'created' };
}

export function removeDelegationGuardHook() {
  const file = join(claudeUserDir(), 'settings.json');
  if (!existsSync(file)) return { path: file, action: 'absent' };
  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;
  // Per hook, not per matcher group — the same correction uninstallAll() below
  // carries, for the same reason. Claude Code merges entries that share a
  // matcher into one group, so filtering whole groups took the other tool's
  // hook with ours whenever we were installed second. v3.46.1 and v3.51.0 both
  // record that failure; a group survives here as long as something of
  // somebody else's is left in it. The SubagentStart and SubagentStop entries go
  // the same way.
  let touched = false;
  for (const [event, isOurs] of [
    ['PreToolUse', isDelegationGuardHookCommand],
    ['SubagentStart', isSubagentStartHookCommand],
    ['SubagentStop', isSubagentStopHookCommand],
  ]) {
    const list = settings?.hooks?.[event];
    if (!Array.isArray(list)) continue;
    const res = removeHooksWhere(list, (h) => isOurs(h?.command));
    if (!res.touched) continue;
    touched = true;
    if (res.kept.length === 0) delete settings.hooks[event];
    else settings.hooks[event] = res.kept;
  }
  if (!touched) return { path: file, action: 'absent' };
  {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }
  return { path: file, action: 'removed' };
}

/**
 * Undo what `install` did: every hook this tool registered, the statusline
 * entry when it is still ours, and the skill file.
 *
 * Written because `uninstall` was a name in the subcommand list with no
 * implementation behind it — running it fell through to the usage report and
 * exited non-zero, which is a poor answer to "get this off my machine". A
 * company rollout needs the way out to work as well as the way in.
 *
 * User data (ledgers, config, conversion cache) is deliberately left alone:
 * removing an integration should not throw away months of recorded savings.
 * `--purge` is the separate, explicit request for that.
 */
export function uninstallAll({ purge = false } = {}) {
  const file = join(claudeUserDir(), 'settings.json');
  const result = { removed: [], kept: [], path: file };

  if (existsSync(file)) {
    const read = readSettings(file);
    if (read.state === 'unusable') return { ...result, action: 'skipped', reason: read.reason };
    const settings = read.settings;

    // Only our own statusline command goes. Someone else's stays exactly
    // where they put it.
    const cur = settings.statusLine;
    if (cur && isOurCommand(cur.command)) {
      // A merged install saved the user's original statusline; give it back
      // instead of leaving them with none.
      const cfg = loadConfig();
      if (cfg.statuslineBase) {
        settings.statusLine = cfg.statuslineBase;
        delete cfg.statuslineBase;
        saveConfig(cfg);
        result.removed.push('statusLine (restored previous)');
      } else {
        delete settings.statusLine;
        result.removed.push('statusLine');
      }
    } else if (cur) {
      result.kept.push(`statusLine (${cur.command || 'unrecognised'})`);
    }

    // Every event, every entry whose command is this CLI. Matching on the
    // binary name rather than a list of exact commands means a hook added by
    // an older version is still removed by a newer one.
    //
    // Removal is per hook, not per matcher group. Dropping whole groups was
    // taking other tools' hooks with them whenever Claude Code had merged them
    // into one group — which it does for entries sharing a matcher, so a user who
    // installed us second lost the first tool's hook on uninstall. A group is
    // deleted only once nothing of anyone else's is left in it.
    const isOurs = (h) => isOurCommand(h?.command) || isLegacyCacheMonitorCommand(h?.command);
    for (const event of Object.keys(isPlainObject(settings.hooks) ? settings.hooks : {})) {
      const list = settings.hooks[event];
      if (!Array.isArray(list)) continue;
      let touched = false;
      const kept = [];
      for (const m of list) {
        if (!Array.isArray(m?.hooks)) { kept.push(m); continue; }
        const hooks = m.hooks.filter((h) => !isOurs(h));
        if (hooks.length === m.hooks.length) { kept.push(m); continue; }
        touched = true;
        // The group survives if it still carries someone else's hook.
        if (hooks.length) kept.push({ ...m, hooks });
      }
      if (!touched) continue;
      result.removed.push(`hooks.${event}`);
      if (kept.length === 0) delete settings.hooks[event];
      else settings.hooks[event] = kept;
    }
    if (isPlainObject(settings.hooks) && Object.keys(settings.hooks).length === 0) delete settings.hooks;

    // Mods are found by their folder name, so a path left by an older install
    // location goes with the current one.
    if (dropModDirs(settings, MOD_NAMES)) result.removed.push(`env.${PLUGIN_DIRS_ENV} (mods)`);

    // Nothing of ours in the file means nothing to rewrite (and no backup to churn).
    if (result.removed.length > 0) {
      const writeProblem = writeSettings(file, settings);
      if (writeProblem) return { ...result, action: 'skipped', reason: writeProblem };
    }
  }

  const skillDir = join(claudeUserDir(), 'skills', 'claude-token-saver');
  if (existsSync(skillDir)) {
    rmSync(skillDir, { recursive: true, force: true });
    result.removed.push('skill');
  }
  const legacyCommand = join(claudeUserDir(), 'commands', 'token-monitor.md');
  if (existsSync(legacyCommand)) {
    rmSync(legacyCommand, { force: true });
    result.removed.push('legacy command');
  }

  if (purge) {
    const data = userDataDir();
    if (existsSync(data)) {
      rmSync(data, { recursive: true, force: true });
      result.removed.push('state directory');
    }
  } else {
    // The state directory stays so a reinstall keeps ledgers and preferences,
    // with one exception carved out just below.
    result.kept.push('state directory (savings ledgers, config, cache) — remove with --purge');
    // An explicit `delegate.enabled: true` is not a preference, it is an
    // assertion that a hook is registered, and the hooks were just removed
    // above. Dropping the key returns the guard to its default, so a later
    // reinstall registers it again the way a fresh install would. An explicit
    // `false` is the user's choice and is kept. Config it does not own is left
    // untouched.
    try {
      const cfg = loadConfig();
      if (cfg?.delegate?.enabled === true) {
        const { enabled: _dropped, ...rest } = cfg.delegate;
        cfg.delegate = rest;
        saveConfig(cfg);
        result.removed.push('delegate flag');
      }
    } catch {
      // A config this cannot read is not worth failing an uninstall over.
    }
  }

  return { ...result, action: 'removed' };
}

// Older versions registered the cache-monitor hook as a file copied to
// ~/.claude/cache-monitor-hook.cjs. That copy never included
// harness-analyzer.cjs, went stale across upgrades, and escaped uninstall.
// Rewrite any such entry to the CLI subcommand form and delete the copy.
// Runs on every install (postinstall included) so upgrades self-heal.
export function migrateLegacyCacheMonitorHook() {
  const dir = claudeUserDir();
  const file = join(dir, 'settings.json');
  if (!existsSync(file)) return { path: file, action: 'none' };
  const read = readSettings(file);
  if (read.state === 'unusable') return { path: file, action: 'skipped', reason: read.reason };
  const settings = read.settings;
  const list = settings.hooks?.PostToolUse;
  if (!Array.isArray(list)) return { path: file, action: 'none' };

  let migrated = false;
  for (const m of list) {
    if (!Array.isArray(m?.hooks)) continue;
    for (const h of m.hooks) {
      if (!isLegacyCacheMonitorCommand(h?.command)) continue;
      const th = h.command.match(/--threshold\s+([\d.]+)/);
      h.command = `${CLI} --hook-run --threshold ${th ? th[1] : '0.7'}`;
      migrated = true;
    }
  }
  if (migrated) {
    const writeProblem = writeSettings(file, settings);
    if (writeProblem) return { path: file, action: 'skipped', reason: writeProblem };
  }

  const legacyCopy = join(dir, 'cache-monitor-hook.cjs');
  if (existsSync(legacyCopy)) {
    rmSync(legacyCopy, { force: true });
    migrated = true;
  }
  return { path: file, action: migrated ? 'migrated' : 'none' };
}

export function installAll({ force = false } = {}) {
  const result = {
    skill: installSkill({ force }),
    statusline: installStatusline({ force }),
    sessionStartHook: installSessionStartHook(),
    compactNoticeHook: installCompactNoticeHook(),
    delegationHook: installDelegationHook(),
    delegationMeterMod: installDelegationMeterMod(),
    statuslineMod: installStatuslineMod(),
    briefHook: installBriefHook(),
    routeFollowHook: installRouteFollowHook(),
    cacheMonitorMigration: migrateLegacyCacheMonitorHook(),
    legacy: removeLegacyCommand(),
  };
  // Remember the config folder so the parser also reads this profile's transcripts
  // when sprag later runs from another one. No-op for the default ~/.claude.
  rememberClaudeConfigDir(claudeUserDir());
  return result;
}
