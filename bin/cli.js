#!/usr/bin/env node

/**
 * sprag CLI (formerly claude-token-saver / claude-cache-monitor)
 *
 * Usage:
 *   npx sprag                    # default report (last 30 days)
 *   npx sprag --days 7           # last 7 days
 *   npx sprag --format json      # JSON output
 *   npx sprag --format csv       # CSV output
 *   npx sprag --project myproj   # filter by project
 *   npx sprag route-scan         # detect recurring easy work → haiku-delegation candidates
 *   npx sprag install            # set up everything, presets and Codex included, without asking
 *   npx sprag install --manual   # confirm each optional step
 *   npx sprag --install-hook     # install PostToolUse hook
 *   npx sprag --uninstall-hook   # remove hook
 *   npx claude-token-saver --hook-run         # internal: called by hook
 *   npx sprag --statusline       # one-line output for Claude Code statusline API
 *   npx sprag --statusline --verbose  # longer labels
 *   npx sprag --statusline --no-color # strip ANSI colors
 *   npx sprag --statusline --icon     # use 🧠 ⏳ 💰 icons
 *   npx sprag --statusline --no-timer # hide the TTL countdown
 *   npx sprag --statusline --single-line # legacy 1-line layout (no routing-totals headline)
 *   npx sprag --statusline --exclude-session <path>
 *                                               # exclude a JSONL path from lastActivity
 *                                               # (or set CACHE_MONITOR_EXCLUDE_SESSION env var)
 */

import { envVar } from '../src/env.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join } from 'node:path';

import {
  readStdinJson,
  readStdinRaw,
  extractCaps,
  extractContextUsage,
  extractEffort,
  extractModel,
  extractPromptCache,
  extractSessionId,
  extractTranscriptPath,
} from '../src/stdin-payload.js';

import { ultracodeChipState } from '../src/ultracode.js';
import { liveContextFor } from '../src/ctx-fill.js';

import { parseAllSessions, sessionsSince, getLastUserMessageTime, flushPendingSessionCache, parseStats } from '../src/parser.js';
import {
  dailyTrend,
  ttlBreakdown,
  detectAnomalies,
  summary,
  detectSpikes,
  detectContextWindow,
  CONTEXT_WARN_TOKENS,
  sessionMetrics,
  diagnoseSession,
} from '../src/stats.js';
import { sessionCostAcross } from '../src/claude-price.js';
import { chipForIssues, chipForSession, sessionIssues } from '../src/advice.js';
import { debug } from '../src/debug.js';
import { createArgs } from '../src/cli-args.js';
import { readUpdateChip } from '../src/update-notice.js';
import { readStarChip } from '../src/star-note.js';
import { selectAgent } from '../src/agent.js';

// The raw model id from the statusline payload (`claude-opus-5-5[1m]`, `opus`,
// a Bedrock id ...), not extractModel()'s display name: the briefing matches it
// against settings `modelSettings` keys.
const liveModelIdOf = (j) =>
  typeof j?.model?.id === 'string' ? j.model.id : (typeof j?.model === 'string' ? j.model : null);

const selection = (() => {
  try { return selectAgent(process.argv.slice(2)); }
  catch (e) { console.error(`Error: ${e.message}`); process.exit(1); }
})();
const { args, agent } = selection;

const PKG_VERSION = (() => {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
    return JSON.parse(readFileSync(pkgPath, 'utf8')).version || '';
  } catch {
    return '';
  }
})();

/**
 * A session that was already open when the organisation raised its minimum
 * version never runs SessionStart again, so the statusline starts the upgrade.
 * maybeStartOrgUpgrade does the in-flight, cooldown and dev-checkout checks, and
 * returns after one team.json read when there is no target. Called after the
 * render is out, so it cannot eat into the statusline time budget.
 */
async function startOrgUpgradeFromStatusline() {
  try {
    const { maybeStartOrgUpgrade } = await import('../src/org-upgrade.js');
    maybeStartOrgUpgrade(PKG_VERSION, { agent: 'claude' });
  } catch (e) {
    debug('statusline:org-upgrade', e);
  }
}

const { getArg, hasFlag, numArg } = createArgs(args);

/**
 * Whether the table report may use ANSI codes. The formatter looked at NO_COLOR
 * alone, so `--no-color` did nothing there and a piped report (`sprag | less`,
 * a redirect to a file) carried escape codes into its output.
 */
function tableColor() {
  return !hasFlag('--no-color') && !process.env.NO_COLOR && !!process.stdout.isTTY;
}

/**
 * The ultra chip's state for a live statusline render: true/false when the
 * payload names a `transcript_path`, null (no chip) when it does not. Off covers
 * "turned off", "never touched" and an unreadable transcript alike.
 */
function ultraChipFor(stdinJson) {
  const path = extractTranscriptPath(stdinJson);
  return path ? ultracodeChipState(path) === true : null;
}

// Subcommands this build knows how to run. Used only by the guard below.
/**
 * `--segments a,b,c` as a list, or null for the default order. One parser for
 * the demo, the populated line and the no-session line, so `--segments harness`
 * means the same chip set on each of them.
 */
function segmentsFromArgs() {
  const raw = getArg('--segments');
  return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : null;
}

/**
 * Terminal width for the statusline wrap: `--columns N`, else the COLUMNS that
 * Claude Code exports to the statusline process, else 0 (the caller decides; the
 * live statusline then assumes 120). The demo
 * passes `useEnv: false` so recordings do not change with the shell they run in.
 */
function columnsFromArgs({ useEnv = true } = {}) {
  const positive = (v) => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : 0;
  };
  return positive(getArg('--columns')) || (useEnv ? positive(process.env.COLUMNS) : 0);
}

/**
 * Label length and compact level for a statusline render. `--compact-level N`
 * (0-3) wins; 0 means verbose labels and 1+ short ones. Without it the older
 * `--verbose` / `--no-verbose` / `--compact` flags decide the labels, and the
 * stored level (`sprag mode compact=2`) applies unless those flags asked for
 * verbose. A bad `--compact-level` value is ignored rather than thrown: the
 * statusline runs from a fixed command and must not go blank over a typo.
 */
function compactFromArgs(cfg) {
  const raw = getArg('--compact-level');
  const n = raw === undefined ? NaN : Number(raw);
  if (Number.isInteger(n) && n >= 0 && n <= 3) return { level: n, verbose: n === 0 };
  const verbose = hasFlag('--verbose')
    ? true
    : (hasFlag('--no-verbose') || hasFlag('--compact') ? false : cfg.verbose);
  return { level: verbose ? 0 : Math.max(1, cfg.compactLevel || 0), verbose };
}

const KNOWN_SUBCOMMANDS = new Set([
  'last', 'brief', 'history', 'handoff', 'install', 'uninstall', 'mode', 'korean', 'cohesion',
  'doc2md', 'delegate', 'proof', 'harness', 'route-scan', 'compact-window', 'update-check', 'upgrade',
  'seed', 'litellm-budget', 'oauth-budget', 'profile-map', 'feedback', 'saved', 'cowork', 'team', 'presets', 'routing', 'secrets',
  'panel', 'bar', 'doctor',
]);

// Flags each entry path reads, collected from the hasFlag/getArg/numArg calls in
// this file, src/statusline-mode.js, src/hook.cjs and the install/uninstall
// commands. `value` flags take an argument (`--days 3` or `--days=3`); `bool`
// flags do not. --agent is not listed: selectAgent() removes it before `args`
// exists. Only the default path (report, statusline, hook management) and the
// subcommands listed here are checked; the others parse their own arguments.
// Keep these in step with the code that reads the flag: a flag read but not
// listed is rejected, and a flag listed but never read is silently ignored again.
const FLAG_SPECS = {
  report: {
    value: ['--format', '-f', '--project', '-p', '--days', '-d', '--hours', '--demo',
      '--demo-cycle-sec', '--segments', '--exclude-session', '--threshold', '--columns', '--compact-level'],
    bool: ['--statusline', '--verbose', '--no-verbose', '--compact', '--no-color', '--icon',
      '--no-icon', '--text', '--narrow', '--no-timer', '--single-line', '--demo-label',
      '--version', '-v', '--help', '-h', '--hook', '--hook-run', '--install-hook', '--uninstall-hook'],
  },
  install: { value: [], bool: ['--force', '--manual', '--yes', '--no-input', '--help', '-h'] },
  // --yes and --no-input are the explicit spelling of "do not ask", and
  // uninstall never asks, so they are accepted as no-ops.
  uninstall: { value: [], bool: ['--purge', '--yes', '--no-input', '--help', '-h'] },
  // The Claude-side panel. The Codex panel is routed away before any spec applies.
  panel: {
    value: ['--project', '--session', '--interval'],
    bool: ['--once', '--no-color', '--icon', '--verbose', '--single-line', '--help', '-h'],
  },
  bar: { value: [], bool: ['--json', '--swiftbar', '--plugin', '--settings', '--rules', '--detail', '--then-launch', '--help', '-h'] },
  // The Codex doctor is routed away before any spec applies.
  doctor: { value: [], bool: ['--json', '--help', '-h'] },
};

/** Which spec applies to this invocation, or null for a subcommand that parses its own arguments. */
function flagSpecFor(first) {
  if (!first || first.startsWith('-')) return FLAG_SPECS.report;
  return FLAG_SPECS[first] || null;
}

/**
 * The flags in `argv` that `spec` does not list. A value flag swallows the next
 * token the way getArg() does, so `--exclude-session --x` reads `--x` as a path,
 * not as a flag, and both `--days 3` and `--days=3` are understood. A bool flag
 * written `--no-color=1` is reported too: hasFlag() compares whole tokens, so
 * that form was never honoured. Everything after a bare `--` is not a flag.
 *
 * @returns {string[]} the offending tokens as typed
 */
function findUnknownFlags(argv, spec) {
  const value = new Set(spec.value);
  const bool = new Set(spec.bool);
  const unknown = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '--') break;
    if (tok.length < 2 || !tok.startsWith('-')) continue;
    const eq = tok.indexOf('=');
    const name = eq === -1 ? tok : tok.slice(0, eq);
    if (value.has(name)) {
      if (eq === -1) i++;
    } else if (!bool.has(name) || eq !== -1) {
      unknown.push(tok);
    }
  }
  return unknown;
}

const USAGE = `sprag — Claude Code and Codex agent harness

Usage:
  sprag                    default report (last 30 days)
  sprag --days 7           last 7 days
  sprag --format json      JSON output
  sprag --format csv       CSV output
  sprag --project myproj   filter by project
  sprag --agent codex      Codex token report (table/json/csv)
  sprag --statusline --agent codex   one-shot compact terminal status
  sprag doctor --agent codex   diagnose hooks, config, harness, and session logs
  sprag capabilities --agent codex   full support matrix and limitations
  sprag panel --agent codex   live companion panel in a separate terminal
  sprag panel auto on --agent codex   open panel on Codex startup/resume (macOS)
  sprag panel --open --agent codex   open/reuse a macOS Terminal panel now
  sprag panel run --agent codex --  run Codex above a compact panel (tmux)
  sprag panel doctor --agent codex   check registration, hook execution, and rendering
      --project <path> / --session <id> / --interval 2 / --once / --no-color
  sprag install --agent codex   install Codex hooks + AGENTS.md harness
  sprag harness init --agent codex   initialize this project's Codex harness
  sprag uninstall --agent codex   remove the global Codex integration
      --agent claude|codex (default: claude; accepted before or after subcommands)
  sprag route-scan         detect recurring easy work → delegation candidates
  sprag delegate agents [on|off]   tool-restricted delegation agents (no MCP tools)
  sprag profile-map        show/refresh the gateway model map (LiteLLM /model/info)
  sprag install            set up everything (presets, and Codex when present) without asking
  sprag install --manual   confirm each optional step
  sprag uninstall          remove everything install added
  sprag doctor             check the install: hooks, statusline, rules, session logs
  sprag harness check      score the harness setup in CLAUDE.md
  sprag harness analyze    run the harness transcript analysis manually
  sprag last               most recent warning + how to handle it
  sprag history            recent warning transitions
  sprag handoff            write a session handoff file
  sprag mode [keywords]    statusline preferences (icon/text, en/ko, window, ttl)
  sprag seed               register the bundled starter rules, one answer at a time
  sprag presets [status|sync|show]   centrally published presets: source, fetch now, effective list
  sprag secrets [fix]      find (and remove) secrets saved in Claude Code approval lists
  sprag cowork [sync|on|off|exclude <dir>|include <dir>]   copy the ratchet rules into Cowork tab folders
  sprag korean on|off|status     Korean writing guidance + write-time check
  sprag cohesion on|off|status   English sentence-connection guidance
  sprag routing on|off|status|relax [off]|effort-hint on|off|impl on|off   model delegation master switch (rules, hints, candidates); relax widens it until the usage window resets
  sprag doc2md on|off|<file>     convert documents to Markdown before the model reads them
  sprag delegate on|off|status   add bounds and context to Task/Agent delegation prompts
  sprag proof [--json]     replayed delegation cases behind the tier rules (https://sprag.io/proof/)
  sprag compact-window     audit or pin autoCompactWindow for 1M sessions
  sprag saved [reset|undo|keep] show, reset or restore the saved-money counters (--agent codex for Codex)
  sprag litellm-budget     LiteLLM gateway key budget and spend
  sprag oauth-budget       claude.ai usage-credit budget (Enterprise)
  sprag update-check       is a newer version out?
  sprag brief --hook       internal: the UserPromptSubmit hook entry point
  sprag brief --hook-tool  internal: the PostToolUse hook entry point (delegation follow-up)
  sprag feedback "<msg>"   file a bug report / feature request (no browser needed)
  sprag team create|join|status|sync|leave   opt-in team layer: daily aggregates and a rule summary only (SPRAG_NO_TEAM_SYNC=1 turns it off)
  sprag upgrade            install the latest release
  sprag --install-hook     install cache-monitor PostToolUse hook
  sprag --uninstall-hook   remove that hook
  sprag panel              live statusline in a terminal pane, for hosts that do not draw it (T3 Code, Agent SDK)
      --once / --interval <sec> / --project <dir> / --session <id> / --no-color
  sprag bar                what each running agent session is doing, with its model, context, cost, CPU, memory and account limits
      --json / --swiftbar (SwiftBar or xbar menu bar text) / --plugin (print the plugin script) / --settings (routing, statusline and team name settings as JSON) / --rules (every ratchet, preset, model and team rule as JSON) / --detail (with --json: each session's request, last reply, recent tool calls and child processes)
      on|off|status|build [--then-launch]   the macOS menu bar app: compiled from its source once (again only when a release changes it) and started when a session starts
  sprag --statusline       one-line output for Claude Code statusline
      --verbose / --no-color / --icon / --no-timer / --single-line
      --columns N   fit lines to N cells (default: $COLUMNS, which Claude Code sets, else 120)

Run any subcommand with --help for its own options where available.
Bug reports & feature requests: https://github.com/rootstudioyaml/sprag/issues
`;

async function main() {
  if (agent === 'codex') {
    if (hasFlag('--version') || hasFlag('-v')) { console.log(PKG_VERSION); return; }
    return (await import('../src/commands/codex.js')).run({ args, version: PKG_VERSION });
  }
  // Help must never fall through to the default report — that runs a full
  // 30-day scan, which is the opposite of what someone asking for help wants.
  if (hasFlag('--help') || hasFlag('-h') || args[0] === 'help') {
    process.stdout.write(USAGE);
    return;
  }

  // A hook invocation names a subcommand and expects either silence or that
  // subcommand's own protocol on stdout. If this build does not have the
  // subcommand — an older global install against a newer settings.json, which
  // is exactly what a mid-upgrade machine looks like — falling through to the
  // default report would push a full table into the hook stream on every
  // matching tool call. Say nothing instead.
  if (hasFlag('--hook') && args[0] && !KNOWN_SUBCOMMANDS.has(args[0])) {
    return;
  }

  // Refuse what this build cannot honour, before anything is scanned or written.
  // An unknown first word used to fall into the 30-day report, and an unknown
  // flag was dropped without a word: `sprag install --dry-run` ran the real
  // install and rewrote settings.json. Exit 2 is the usage-error code.
  if (args[0] && !args[0].startsWith('-') && !KNOWN_SUBCOMMANDS.has(args[0])) {
    console.error(`Unknown command: ${args[0]}`);
    console.error('Run `sprag --help` for the list of commands.');
    process.exitCode = 2;
    return;
  }
  const flagSpec = flagSpecFor(args[0]);
  const unknownFlags = flagSpec ? findUnknownFlags(args, flagSpec) : [];
  if (unknownFlags.length > 0) {
    // The statusline and the PostToolUse hook run from a fixed command in
    // settings.json, and a typo or a flag from a newer release there must not
    // blank the line or fail the hook. Warn and carry on; every other caller is
    // a person at a prompt who is better told.
    const lenient = hasFlag('--statusline') || getArg('--format') === 'statusline' || hasFlag('--hook-run');
    if (lenient) {
      for (const f of unknownFlags) console.error(`Warning: Unknown option: ${f} (ignored)`);
    } else {
      for (const f of unknownFlags) console.error(`Unknown option: ${f}`);
      console.error('Run `sprag --help` for usage.');
      process.exitCode = 2;
      return;
    }
  }

  // Subcommand: panel — live statusline for hosts that never run the statusLine
  // command (T3 Code and other Agent SDK hosts). The Codex panel is handled above.
  if (args[0] === 'panel') {
    return (await import('../src/commands/panel.js')).run({ getArg, hasFlag });
  }

  // Subcommand: doctor — read-only check of the Claude Code install. The Codex
  // doctor is routed away above.
  if (args[0] === 'doctor') {
    return (await import('../src/commands/doctor.js')).run({ hasFlag });
  }

  // Subcommand: bar — one-shot snapshot of what each running Claude Code and
  // Codex session is doing, with CPU and memory (text, JSON or SwiftBar/xbar).
  if (args[0] === 'bar') {
    return (await import('../src/commands/bar.js')).run({ args, hasFlag });
  }

  // Subcommand: last — print the most recent warning + how to handle it.
  // Designed for the auto-trigger skill so the user immediately sees
  // "what just fired and how to fix it" without having to read the whole
  // history file.
  //   sprag last           # search last 1 day
  //   sprag last --days 7  # widen the lookback
  if (args[0] === 'last') {
    return (await import('../src/commands/last.js')).run({ numArg });
  }

  // Subcommand: history — print recent warning transitions captured by the
  // statusline. One markdown file per day, persisted under the platform-
  // specific user-data dir.
  //   sprag history              # last 7 days
  //   sprag history --days 30    # custom window
  //   sprag history --list       # just list available dates
  if (args[0] === 'history') {
    return (await import('../src/commands/history.js')).run({ hasFlag, numArg });
  }

  // Subcommand: handoff — write a HANDOFF-YYYY-MM-DD-HHMM.md template in cwd
  // capturing git status + the latest cap snapshot, so a fresh Claude Code
  // session can pick up where this one stopped. Pairs with the cap-warn chip:
  // when statusline shows 🚨 5H 90%+, run this to back up state before the cap
  // hits.
  //   sprag handoff             # write to cwd
  //   sprag handoff --cwd PATH  # custom directory
  // Subcommand: feedback — file a bug report / feature request without a
  // browser. Tries gh CLI, then an anonymous form POST, then a local save
  // with a prefilled GitHub issue URL. See src/commands/feedback.js.
  if (args[0] === 'feedback') {
    const { userDataDir } = await import('../src/paths.js');
    return (await import('../src/commands/feedback.js')).run({ args, getArg, version: PKG_VERSION, dataDir: userDataDir() });
  }

  // Subcommand: team — opt-in team layer (join with an invite token, daily
  // aggregates only, team rules). See src/commands/team.js and src/team-sync.js.
  if (args[0] === 'team') {
    return (await import('../src/commands/team.js')).run({ args, hasFlag, getArg, version: PKG_VERSION });
  }

  if (args[0] === 'handoff') {
    return (await import('../src/commands/handoff.js')).run({ getArg });
  }

  // Subcommand: install — write the Claude Code auto-trigger skill so the
  // user can just mention chip wording and Claude responds. v2.6.0 dropped
  // the redundant /token-monitor slash command in favor of the skill alone;
  // a legacy command file is removed automatically. Cross-platform.
  //   sprag install              # install/update the skill
  //   sprag install --force      # overwrite existing skill file
  if (args[0] === 'install') {
    return (await import('../src/commands/install.js')).run({ hasFlag });
  }

  // The counterpart to `install`. It was in the known-subcommand list from the
  // start but had no dispatch, so it fell through to the usage report and
  // exited non-zero — an unhelpful answer to "remove this".
  if (args[0] === 'uninstall') {
    return (await import('../src/commands/uninstall.js')).run({ hasFlag, args });
  }

  // Subcommand: mode — persist statusline preferences so future runs pick
  // them up without flags or wrapper edits.
  //   sprag mode                    # show current config
  //   sprag mode icon verbose       # set icon + verbose
  //   sprag mode reset              # clear back to defaults
  if (args[0] === 'mode') {
    return (await import('../src/commands/mode.js')).run({ args });
  }

  // Subcommand: route-scan — detect recurring easy work on expensive models
  // and propose model-delegation ratchet rules. Zero token cost, fully local.
  //   sprag route-scan                 # scan (24h cache) + print candidates
  //   sprag route-scan --refresh       # force rescan
  //   sprag route-scan --days 30       # wider lookback
  //   sprag route-scan --hook          # SessionStart hook mode (context injection)
  //   sprag route-scan dismiss <N>     # mute candidate R<N>
  // Promote a candidate to a ratchet rule (scope is always explicit):
  //   sprag harness promote R<N> --global|--project
  // brief --hook — UserPromptSubmit hook mode: per-session, change-triggered
  // briefing of state the statusline can only chip (ctx tier crossings,
  // mid-session route/rule-health changes). Silent when nothing changed.
  // brief --hook-tool — PostToolUse hook mode: one nudge when a hinted turn
  // keeps looking things up instead of delegating.
  if (args[0] === 'brief') {
    return (await import('../src/commands/brief.js')).run({ hasFlag });
  }

  if (args[0] === 'route-scan') {
    return (await import('../src/commands/route-scan.js')).run({ args, hasFlag, numArg });
  }

  // Subcommand: korean — Korean writing guidance injected at session start,
  // so the rules apply in every project without an output-style switch.
  //   sprag korean on | off | status | show
  if (args[0] === 'korean') {
    return (await import('../src/commands/korean.js')).run({ args, hasFlag });
  }

  // Subcommand: cohesion — English sentence-connection guidance injected at
  // session start; the language-neutral half of the Korean rules.
  //   sprag cohesion on | off | status | show
  if (args[0] === 'cohesion') {
    return (await import('../src/commands/cohesion.js')).run({ args, hasFlag });
  }

  // Subcommand: routing — master switch for model delegation (ratchet-model.md
  // rules, prompt hints, route-scan candidates).
  //   sprag routing on | off | status | relax [off]
  if (args[0] === 'routing') return (await import('../src/commands/routing.js')).run({ args, hasFlag });

  // Subcommand: secrets — find (and remove) secrets that "don't ask again" saved
  // in the permission lists of Claude Code settings files.
  //   sprag secrets | secrets fix [--yes] | secrets off | on
  if (args[0] === 'secrets') return (await import('../src/commands/secrets.js')).run({ args, hasFlag });

  // Subcommand: doc2md — convert pptx/xlsx/pdf/docx to Markdown before the
  // model reads them, so an unreadable binary never enters the context window.
  //   sprag doc2md on | off | <file> | --clean
  if (args[0] === 'doc2md') {
    return (await import('../src/commands/doc2md.js')).run({ args, hasFlag });
  }

  // Subcommand: delegate — rewrite Task/Agent delegation prompts so a
  // subagent gets bounds, Korean guidance when the prompt needs it, and paths
  // this session already read, instead of starting from nothing.
  //   sprag delegate on | off | --hook
  if (args[0] === 'delegate') {
    return (await import('../src/commands/delegate.js')).run({ args, hasFlag });
  }

  // Subcommand: proof — list the replayed delegation cases from evals/summary.json.
  //   sprag proof [--json]
  if (args[0] === 'proof') {
    return (await import('../src/commands/proof.js')).run({ args, hasFlag });
  }

  // Subcommand: seed — register the bundled starter rules (model-fitting
  // presets + curated ratchet rules), one answer at a time.
  //   sprag seed | seed accept <id> --global|--project | seed skip <id>
  if (args[0] === 'seed') {
    return (await import('../src/commands/seed.js')).run({ args, hasFlag });
  }

  // Subcommand: presets — the centrally published preset bundle (read-only
  // fetch, signature-checked) or the bundled fallback. See src/presets-source.js.
  //   sprag presets [status] | presets sync [--force] | presets show [--json]
  if (args[0] === 'presets') {
    return (await import('../src/commands/presets.js')).run({ args, hasFlag });
  }

  // Subcommand: cowork — ratchet copies for the Claude app's Cowork tab.
  if (args[0] === 'cowork') {
    return (await import('../src/commands/cowork.js')).run({ args, hasFlag });
  }

  // Subcommand: saved — stopwatch reset for the lifetime "saved" counters.
  //   sprag saved | saved reset [routing|doc2md|all] [--month-start] | saved undo | saved keep
  if (args[0] === 'saved') {
    return (await import('../src/commands/saved.js')).run({ args, hasFlag });
  }

  // Subcommand: harness — manage the project's CLAUDE.md harness rules.
  //   sprag harness init       # write CLAUDE.md (5 sections) + ratchet.md
  //   sprag harness uninit     # remove harness block from CLAUDE.md (backup kept)
  //   sprag harness check      # show 🅷 N/5 + which sections are missing
  //   sprag harness promote "<rule>"  # append a rule to ratchet.md
  //   sprag harness pull [--global|--project]  # register the package's curated preset rules (default global)
  //   sprag harness off | on   # toggle the statusline 🅷 segment
  if (args[0] === 'harness') {
    return (await import('../src/commands/harness.js')).run({ args, hasFlag });
  }

  // Subcommand: compact-window — audit / pin Claude Code's autoCompactWindow.
  // On a 1M-context model, compaction only fires at about 967k unless the
  // window is capped; 200k sessions are exempt.
  //   sprag compact-window                                  # status
  //   sprag compact-window set --global --all-models        # pin 500k for every model (~/.claude/settings.json)
  //   sprag compact-window set --project --model <id>       # pin 500k for one model (<root>/.claude/settings.json)
  //   sprag compact-window off | on                         # toggle the chip and the briefing
  if (args[0] === 'compact-window') {
    return (await import('../src/commands/compact-window.js')).run({ args, hasFlag });
  }

  // `--version` / `-v` — the flag every CLI is expected to answer. Until now
  // the version was only visible in the table view's footer, which meant
  // "which version am I on" required running a full report.
  if (hasFlag('--version') || hasFlag('-v')) {
    console.log(PKG_VERSION);
    return;
  }

  // Subcommand: update-check — the registry lookup behind the ⬆ statusline
  // chip and the session-start upgrade offer.
  //   sprag update-check              # print cached status
  //   sprag update-check --refresh    # hit the registry now (detached child uses this)
  //   sprag update-check --dismiss    # stop offering THIS version at session start
  if (args[0] === 'update-check') {
    return (await import('../src/commands/update-check.js')).run({
      hasFlag,
      version: PKG_VERSION,
    });
  }

  // Subcommand: litellm-budget · LiteLLM 게이트웨이 키의 max_budget/spend 조회.
  //   sprag litellm-budget [--json | --refresh]
  if (args[0] === 'litellm-budget') {
    return (await import('../src/commands/litellm-budget.js')).run({ hasFlag });
  }
  // Subcommand: oauth-budget, claude.ai usage-credit 예산 조회.
  //   sprag oauth-budget [--json | --refresh]
  if (args[0] === 'oauth-budget') {
    return (await import('../src/commands/oauth-budget.js')).run({ hasFlag });
  }

  // Subcommand: profile-map · LiteLLM 게이트웨이의 프로파일 ID → 모델 별칭
  // 매핑을 보여 주거나(GET /model/info) 갱신합니다.
  //   sprag profile-map            # 캐시된 게이트웨이 모델맵 출력
  //   sprag profile-map --json     # 캐시 원본 JSON 출력
  //   sprag profile-map --refresh  # 지금 프록시에 물어봄 (사람이 직접 실행)
  if (args[0] === 'profile-map') {
    return (await import('../src/commands/profile-map.js')).run({ args, hasFlag });
  }

  // Subcommand: upgrade — run the install command that matches how this copy
  // got here, then confirm the new version.
  //   sprag upgrade          # install the latest release
  //   sprag upgrade --print  # just show the command, run nothing
  //   sprag upgrade --org-policy  # non-interactive, started by the session-start hook
  if (args[0] === 'upgrade') {
    return (await import('../src/commands/upgrade.js')).run({
      hasFlag,
      version: PKG_VERSION,
      agent,
    });
  }

  // Hook management
  if (hasFlag('--install-hook')) {
    const { installHook } = await import('../src/hook-manager.js');
    const threshold = numArg('--threshold', { dflt: 0.7, min: 0, max: 1 });
    await installHook({ threshold });
    return;
  }

  if (hasFlag('--uninstall-hook')) {
    const { uninstallHook } = await import('../src/hook-manager.js');
    await uninstallHook();
    return;
  }

  // Hook internal execution
  if (hasFlag('--hook-run')) {
    await import('../src/hook.cjs');
    return;
  }

  // Statusline mode shortcut
  const isStatusline = hasFlag('--statusline') || getArg('--format') === 'statusline';

  // Demo mode — render synthetic warning-case data through the real
  // formatter for screencasts/marketing GIFs. `--demo cycle` rotates through
  // every scenario based on wall clock so a screen recorder picks them up.
  const demoArg = getArg('--demo');

  // `sprag --demo table` (no --statusline) — full table view
  // with all six issue drill-downs at once, for marketing screencasts.
  if (!isStatusline && demoArg === 'table') {
    const { buildTableDemoData } = await import('../src/demo.js');
    const { formatReport } = await import('../src/formatters/table.js');
    const data = buildTableDemoData({ version: PKG_VERSION });
    console.log(formatReport(data, { color: tableColor() }));
    return;
  }

  if (isStatusline && demoArg) {
    const { buildScenarioData, listScenarios } = await import('../src/demo.js');
    const { statuslineDefaults } = await import('../src/config.js');
    const cfg = statuslineDefaults();
    const cycleSeconds = numArg('--demo-cycle-sec', { dflt: 3, min: 0.1 });
    const data = buildScenarioData(demoArg, {
      cycleSeconds,
      windowHours: cfg.windowHours,
      windowLabel: cfg.windowLabel,
      days: cfg.windowHours / 24,
      version: PKG_VERSION,
    });
    if (!data) {
      const known = listScenarios().map((s) => s.name).concat(['cycle']).join(', ');
      console.error(`Unknown demo scenario: ${demoArg}`);
      console.error(`Valid: ${known}`);
      process.exit(1);
    }
    const { formatReport } = await import('../src/formatters/statusline.js');
    // Same resolver as the real statusline path: a demo that renders emoji
    // where the real line would not is worse than no demo at all.
    const { resolveLabelMode } = await import('../src/statusline-mode.js');
    const { mode: labelMode } = resolveLabelMode({ hasFlag, cfg });
    const { level: compactLevel, verbose: isVerbose } = compactFromArgs(cfg);
    const showTimer = hasFlag('--no-timer') ? false : cfg.timer;
    const colorOk = !hasFlag('--no-color') && !process.env.NO_COLOR && cfg.color;
    const segments = segmentsFromArgs();
    const out = formatReport(data, {
      color: colorOk,
      verbose: isVerbose,
      compactLevel,
      timer: showTimer,
      mode: labelMode,
      segments,
      singleLine: hasFlag('--single-line'),
      columns: columnsFromArgs({ useEnv: false }),
    });
    // For `cycle` mode, prefix with the scenario label so the screen recorder
    // shows what the viewer is looking at (only when explicitly requested).
    if (demoArg === 'cycle' && hasFlag('--demo-label')) {
      const gray = colorOk ? '\x1b[90m' : '';
      const reset = colorOk ? '\x1b[0m' : '';
      console.log(`${gray}[${data._demoLabel}]${reset}  ${out}`);
    } else {
      console.log(out);
    }
    return;
  }

  // Overlap guard: Claude Code relaunches the statusline every 5s without
  // waiting for the previous run, so a slow render must not pile up processes.
  let guard = null;
  if (isStatusline && !demoArg) {
    const g = await import('../src/statusline-guard.js');
    const key = g.sessionKeyFrom(readStdinJson());
    const lock = g.acquireStatuslineLock({ key });
    if (!lock.acquired) {
      const last = g.readLastRender({ key });
      if (last !== null) console.log(last);
      return;
    }
    const budgetMs = g.statuslineBudgetMs();
    const timer = g.armStatuslineDeadline({
      budgetMs,
      onExpire: () => {
        // Keep what the parse got through, so the next render starts further along.
        try { flushPendingSessionCache(); } catch (e) { debug('statusline:flush', e); }
        try {
          debug('statusline:budget', new Error('render over ' + budgetMs + 'ms: ' + JSON.stringify(parseStats())));
        } catch { /* a diagnostic never breaks the statusline */ }
        const last = g.readLastRender({ key });
        if (last !== null) console.log(last);
        lock.release();
        process.exit(0);
      },
    });
    guard = {
      finish(text) {
        g.writeLastRender({ key, text });
        if (timer) clearTimeout(timer);
        lock.release();
      },
    };
  }

  // Report generation
  // Statusline window comes from persisted config — hours-precise so users
  // can pick `1h` / `6h` etc, not just whole days. Other formats default to
  // 30 days as before.
  let windowHours = 30 * 24;
  let windowLabel = '30d';
  if (isStatusline) {
    const { statuslineDefaults } = await import('../src/config.js');
    const d = statuslineDefaults();
    windowHours = d.windowHours;
    windowLabel = d.windowLabel;
  }
  // CLI overrides: --hours wins over --days; both win over config.
  const hoursArg = numArg('--hours', { min: 0 });
  const daysArg = numArg('--days', { min: 0 }) ?? numArg('-d', { min: 0 });
  if (hoursArg !== undefined) {
    windowHours = hoursArg;
    windowLabel = `${windowHours}h`;
  } else if (daysArg !== undefined) {
    windowHours = daysArg * 24;
    windowLabel = `${daysArg}d`;
  }
  const days = windowHours / 24;
  const format = isStatusline ? 'statusline' : (getArg('--format') || getArg('-f') || 'table');
  const projectFilter = getArg('--project') || getArg('-p');

  if (format === 'table') {
    process.stderr.write('Scanning session files...\n');
  }

  // The current Claude Code session is only excluded from the lastActivity
  // timer (so the agent's own tool calls don't reset the countdown). It MUST
  // still feed ttlBreakdown — otherwise when the user's only recent traffic
  // lives in the current session, the bucket signal collapses to empty and
  // the statusline falsely flips to the 5m default. (See issue: Max users
  // seeing "Cache expires 5:00" on idle even though their plan is 1h.)
  const excludeSessionPath =
    getArg('--exclude-session') || process.env.CACHE_MONITOR_EXCLUDE_SESSION || undefined;

  // The statusline also reports this month's spend. Naming the month start here
  // lets the one pass over the transcripts trim boundary sessions to it too.
  const monthSince = isStatusline ? (await import('../src/month-spend.js')).monthStartMs() : undefined;
  const sessions = await parseAllSessions({ days, projectFilter, sinceMs: monthSince });

  if (sessions.length === 0) {
    // Statusline must always emit a single line (no multi-line help spam every
    // 300ms) — but the stdin payload (rate limits, model) is still live even
    // with an empty analysis window (e.g. `mode 1h` + idle), and cap-warn /
    // harness are exactly the signals that must not vanish then.
    if (format === 'statusline') {
      const { formatNoSession } = await import('../src/formatters/statusline.js');
      const { statuslineDefaults } = await import('../src/config.js');
      const cfg = statuslineDefaults();
      const colorOk = !hasFlag('--no-color') && !process.env.NO_COLOR && cfg.color;
      // Third caller of the same decision — the no-session line has to agree
      // with the populated one, or IntelliJ users watch icons appear and
      // disappear as the analysis window empties and fills.
      const { resolveLabelMode } = await import('../src/statusline-mode.js');
      const { mode: labelMode } = resolveLabelMode({ hasFlag, cfg });
      const stdinJson = readStdinJson();
      const caps = extractCaps(stdinJson);
      const model = extractModel(stdinJson);
      // Resolved the same way as on the populated line below, so the chips do
      // not change their minds when the analysis window empties.
      const effort = extractEffort(stdinJson);
      const ultra = ultraChipFor(stdinJson);

      try {
        const sid = extractSessionId(stdinJson);
        if (sid && effort) (await import('../src/session-effort.js')).recordSessionEffort(sid, effort);
      } catch (e) { debug('session-effort:record', e); }
      // Recorded here too: a fresh session can render before it has any request
      // in the analysis window, and its first prompt is briefed from this.
      const ctxLive = liveContextFor(stdinJson, {
        root: process.cwd(),
        model: liveModelIdOf(stdinJson),
        sessionId: extractSessionId(stdinJson),
      });
      if (ctxLive?.size) {
        try {
          const { recordLiveWindow } = await import('../src/ctx-window-cache.js');
          recordLiveWindow(
            extractSessionId(stdinJson),
            ctxLive.size,
            Date.now(),
            liveModelIdOf(stdinJson),
            ctxLive.basis === 'compact' ? ctxLive.window : null,
          );
        } catch (e) { debug('ctx-window-cache:record', e); }
      }
      if (caps || model) {
        try {
          const { persistSnapshot } = await import('../src/caps-cache.js');
          persistSnapshot({ caps, model });
        } catch (e) { debug('caps-cache:persist', e); }
      }
      const { withBaseStatusline } = await import('../src/statusline-base.js');
      const noSessionOut = withBaseStatusline(formatNoSession(
        { caps, model, effort, ultra, windowLabel, version: PKG_VERSION, update: readUpdateChip(PKG_VERSION), team: (await import('../src/team-sync.js')).readTeamChip() },
        { color: colorOk, mode: labelMode, segments: segmentsFromArgs(), columns: columnsFromArgs(), compactLevel: compactFromArgs(cfg).level },
      ), { input: readStdinRaw() });
      if (guard) guard.finish(noSessionOut);
      console.log(noSessionOut);
      if (!demoArg) await startOrgUpgradeFromStatusline();
      return;
    }
    // JSON mode stays JSON. A caller that asked for machine-readable output
    // and got a paragraph of advice has to parse prose to find out nothing
    // was found, which is exactly the failure this format exists to avoid.
    if (getArg('--format') === 'json') {
      console.log(JSON.stringify({
        sessions: 0,
        days,
        error: 'no-session-data',
        message: 'No Claude Code session logs found for the given period.',
      }, null, 2));
      process.exit(1);
    }
    console.log('No session data found for the given period.');
    console.log('');
    console.log('This tool analyzes Claude Code session logs (~/.claude/projects/).');
    console.log('');
    console.log('Possible causes:');
    console.log('  - You haven\'t used Claude Code in the last ' + days + ' days');
    console.log('  - You\'re using the Claude API directly (SDK/curl) without Claude Code');
    console.log('    → This tool requires Claude Code. API-only usage does not generate session logs.');
    console.log('  - Try increasing the period: --days 90');
    // Someone who has only just installed lands here, so say what to do next.
    // A check that fails must not take the report's own message with it.
    try {
      const { installRegistration } = await import('../src/commands/doctor.js');
      console.log('');
      console.log(installRegistration().registered
        ? 'The install looks fine (`sprag doctor`). Use Claude Code once and run this again.'
        : 'sprag is not set up in Claude Code yet. Run `sprag install`, then `sprag doctor` to check it.');
      console.log('Codex sessions: sprag --agent codex');
    } catch (e) { debug('report:install-state', e); }
    process.exit(1);
  }

  const trend = dailyTrend(sessions);
  const ttl = ttlBreakdown(sessions);
  const sum = summary(sessions);
  const anomalies = detectAnomalies(trend);
  const cost = sessionCostAcross(sessions);
  const spikeReport = detectSpikes(sessions, { recentHours: 24, multiplier: 3 });
  const contextWindow = detectContextWindow(sessions, { recentHours: 24 });

  // Claude Code feeds the statusline command a JSON blob on stdin every
  // refresh. Pull rate_limits + model out of it so we can surface cap-warn
  // (>=90%) chips, always-on usage segments, the model chip, record cap
  // transitions, and seed the table view's warning box. The table path falls
  // back to the most-recent cached snapshot so the table view (which
  // doesn't pipe stdin) still has the data.
  const stdinJson = readStdinJson();
  let caps = extractCaps(stdinJson);
  let model = extractModel(stdinJson);
  // Not persisted to the caps cache the way caps/model are: the cache exists so
  // the table view (which pipes no stdin) can still show them, and a level the
  // user has since changed would be worse there than no chip at all. The effort
  // chip is a live-statusline reading only.
  //
  // Ultracode is a separate toggle the payload cannot name, so the transcript
  // settles it (see src/ultracode.js). Only a live statusline render that was
  // handed a transcript path asks; every other caller gets no ultra chip.
  const effort = extractEffort(stdinJson);
  const ultra = isStatusline ? ultraChipFor(stdinJson) : null;
  // The prompt hook gets no effort in its payload; it reads back what this render saw.
  if (isStatusline && effort) {
    try {
      const sid = extractSessionId(stdinJson);
      if (sid) (await import('../src/session-effort.js')).recordSessionEffort(sid, effort);
    } catch (e) {
      debug('session-effort:record', e);
    }
  }
  // Counted against the auto-compact window (src/ctx-fill.js), so every screen
  // shows the same percentage. Only the statusline reads the settings for it.
  const ctxLive = isStatusline
    ? liveContextFor(stdinJson, {
      root: process.cwd(),
      model: liveModelIdOf(stdinJson),
      sessionId: extractSessionId(stdinJson),
    })
    : extractContextUsage(stdinJson);
  // The prompt-submit briefing has no payload field for the window, so it reads
  // back what this render was told (see src/ctx-window-cache.js).
  if (isStatusline && ctxLive?.size) {
    try {
      const { recordLiveWindow } = await import('../src/ctx-window-cache.js');
      recordLiveWindow(
        extractSessionId(stdinJson),
        ctxLive.size,
        Date.now(),
        liveModelIdOf(stdinJson),
        ctxLive.basis === 'compact' ? ctxLive.window : null,
      );
    } catch (e) {
      debug('ctx-window-cache:record', e);
    }
  }
  if (isStatusline && (caps || model)) {
    try {
      const { persistSnapshot } = await import('../src/caps-cache.js');
      persistSnapshot({ caps, model });
    } catch (e) {
      debug('caps-cache:persist', e);
    }
  }
  // LiteLLM 게이트웨이(Bedrock 등): stdin에 rate_limits가 아예 오지 않으므로
  // 키의 max_budget/spend 를 cap 게이지로 대신 보여 준다. 조회는 캐시만 읽고,
  // 갱신은 detached 자식에게 맡겨 렌더가 네트워크를 기다리지 않게 한다.
  if (isStatusline) {
    try {
      const { budgetWindow, maybeSpawnBudgetCheck } = await import('../src/litellm-budget.js');
      maybeSpawnBudgetCheck();
      if (!caps || !Array.isArray(caps.windows) || caps.windows.length === 0) {
        const bw = budgetWindow();
        if (bw) {
          caps = { windows: [bw] };
          // The prompt hook reads the budget from last-caps.json, and the
          // snapshot above was written before this window existed.
          const { persistSnapshot } = await import('../src/caps-cache.js');
          persistSnapshot({ caps, model });
        }
      }
    } catch (e) {
      debug('litellm-budget:window', e);
    }
  }
  // claude.ai(Enterprise) 로그인 사용자: rate_limits 도 LiteLLM 창도 없을 때만
  // /api/oauth/usage 캐시로 예산 게이지를 그린다(기본으로 켜져 있음). 창이 이미 있는
  // Pro/Max 는 여기서 네트워크는 물론 캐시도 건드리지 않는다.
  if (isStatusline && (!caps || !Array.isArray(caps.windows) || caps.windows.length === 0)) {
    try {
      const { maybeSpawnOauthBudgetCheck, oauthBudgetWindow } = await import('../src/oauth-budget.js');
      maybeSpawnOauthBudgetCheck();
      const ow = oauthBudgetWindow();
      if (ow) {
        caps = { windows: [ow] };
        const { persistSnapshot } = await import('../src/caps-cache.js');
        persistSnapshot({ caps, model });
      }
    } catch (e) {
      debug('oauth-budget:window', e);
    }
  }
  if (!isStatusline && (!caps || !model)) {
    try {
      const { loadRecentSnapshot } = await import('../src/caps-cache.js');
      const snap = loadRecentSnapshot();
      if (snap) {
        if (!caps && snap.caps) caps = snap.caps;
        if (!model && snap.model) model = snap.model;
      }
    } catch (e) {
      debug('caps-cache:load', e);
    }
  }

  // For statusline: attach a single-word chip only when there's something
  // actionable right now. A context over the 500k warn line is always shown;
  // otherwise only fire if the most recent session appears in the spike list.
  let spikeChip = null;
  let chipDetail = null;
  if (format === 'statusline') {
    // What the most recent session's spike earns, whether or not the context
    // warning outranks it. `issueChip` is the machine-wide pick the history log
    // records; `sessionChip` is what a line with a live context count shows
    // under the 500k line (see chipForSession).
    let issueChip = null;
    let sessionChip = null;
    let issueDetail = null;
    const recentSession = sessions
      .slice()
      .sort((a, b) => (b.endTime?.getTime() || 0) - (a.endTime?.getTime() || 0))[0];
    const recentIsSpiking = recentSession && spikeReport.spikes.some(
      (sp) => sp.metrics.sessionId === recentSession.sessionId,
    );
    if (recentIsSpiking) {
      const m = sessionMetrics(recentSession);
      const issues = diagnoseSession(m, spikeReport.baseline);
      issueChip = chipForIssues(issues, null);
      sessionChip = chipForIssues(sessionIssues(issues), null);
      const titles = issues
        .map((i) => i.code)
        .slice(0, 2)
        .join(', ');
      issueDetail = `session ${recentSession.sessionId?.slice(0, 8) || ''}: ${titles}`;
    }
    if (contextWindow.overWarn) {
      spikeChip = chipForIssues([], contextWindow);
      chipDetail = `Single-request context exceeded 500k (max ${Math.round(contextWindow.maxContext / 1000)}k tokens)`;
    } else {
      spikeChip = issueChip;
      chipDetail = issueDetail;
    }
    // Persist transitions to ~/.config/claude-token-saver/history/YYYY-MM-DD.md
    // so `sprag history` and the auto-skill can replay them.
    try {
      const { recordChip, recordCapTransition } = await import('../src/history.js');
      recordChip(spikeChip, { detail: chipDetail });
      // Cap-warn transitions are tracked independently per window — a session
      // can hit 90% on the 5h window even when no spike chip is firing.
      if (caps && Array.isArray(caps.windows)) {
        for (const win of caps.windows) recordCapTransition(win);
      }
    } catch (e) {
      debug('history:record', e); // never let history break the statusline render
    }
    // History above keeps the machine-wide chip: every session's render writes
    // the same one slot, and a per-session chip would log a warning and its
    // resolution each time two sessions disagreed. The line itself shows what
    // is true of this session.
    spikeChip = chipForSession({
      machineChip: spikeChip,
      sessionChip,
      liveTokens: ctxLive?.tokens ?? null,
      warnTokens: CONTEXT_WARN_TOKENS,
    });
  }

  // Last API activity feeds the statusline TTL countdown.
  // For every session OTHER than the excluded (current) one, take the full
  // endTime (any API call keeps the prefix cache warm — it doesn't matter
  // whether it's user- or agent-driven because the cache is shared across
  // sessions by prefix content). The current session is filtered here rather
  // than at the parser, so its writes still inform ttlBreakdown above.
  const excludeAbs = excludeSessionPath
    ? (isAbsolute(excludeSessionPath) ? excludeSessionPath : join(process.cwd(), excludeSessionPath))
    : null;
  const otherLastActivity = sessions
    .filter((s) => !excludeAbs || s.filePath !== excludeAbs)
    .map((s) => (s.endTime ? s.endTime.getTime() : 0))
    .reduce((a, b) => Math.max(a, b), 0);
  // For the excluded (current) session, only the user's prompts count — the
  // agent's tool calls would otherwise reset the countdown every few seconds
  // as long as Claude Code is streaming a response.
  let currentSessionLastUser = 0;
  if (excludeSessionPath) {
    try {
      const t = await getLastUserMessageTime(excludeSessionPath);
      if (t) currentSessionLastUser = t.getTime();
    } catch (e) {
      debug('parser:last-user-message', e); // keep 0 so it doesn't raise the max
    }
  }
  const lastActivity = Math.max(otherLastActivity, currentSessionLastUser);

  // 이번 달 1일 00시 이후 지출 추정치. 통계선 기본 창(30d)이 월초를 덮으면
  // 이미 파싱한 세션을 재사용하고, 사용자가 창을 줄여 둔 경우(mode 1d 등)에만
  // 월초까지 다시 파싱한다. 파싱 결과는 세션 캐시가 받아 주므로 싸다.
  let monthSpendInfo = null;
  let monthSessions = null;
  if (isStatusline) {
    try {
      const { monthSpend, monthStartMs } = await import('../src/month-spend.js');
      const since = monthStartMs();
      const daysNeeded = (Date.now() - since) / 86400000;
      monthSessions = days >= daysNeeded
        ? sessions
        : await parseAllSessions({ days: Math.max(1, Math.ceil(daysNeeded)), projectFilter, sinceMs: since });
      // 월 경계에 걸친 세션은 월초 이후 요청만 남긴다. 그러지 않으면 1일 자정을
      // 넘긴 세션의 전월분이 이번 달 지출에 그대로 들어온다.
      monthSpendInfo = monthSpend(await sessionsSince(monthSessions, since), new Date(), { ledger: !projectFilter });
    } catch (e) {
      debug('month-spend', e);
    }
    // 사용량 장부: Claude Code 가 transcript 를 지운 뒤에도 월 지출이 줄지 않도록
    // 토큰을 일자별로 남긴다(#15). 실패해도 통계선은 그대로 그린다.
    try {
      if (monthSessions) (await import('../src/usage-ledger.js')).recordUsage(monthSessions);
    } catch (e) {
      debug('usage-ledger', e);
    }
  }

  // 모델별 사용 비중: `sprag saved` 와 같은 기간(라우팅 초기화 기록, 없으면 월초)의
  // 비용 기준 분포. 이미 파싱한 월간 세션을 재사용한다. 실패하면 칩만 빠진다.
  let modelShare = null;
  if (isStatusline) {
    try {
      const { statuslineDefaults } = await import('../src/config.js');
      if (statuslineDefaults().modelShare) {
        const { loadModelShare } = await import('../src/model-share.js');
        const { userDataDir } = await import('../src/paths.js');
        modelShare = await loadModelShare({ dir: userDataDir(), env: process.env, projectFilter, monthSessions: monthSessions || undefined });
      }
    } catch (e) {
      debug('model-share', e);
    }
  }

  // Rolling week/month/lifetime totals from the delegation ledger — the
  // statusline's headline line. Falls back to null (chip hidden) on any error.
  // A lookup, never a scan: the statusline re-renders every few seconds and a
  // scan parses tens of MB of transcripts.
  let delegationTotals = null;
  try {
    const { delegationSavedTotals } = await import('../src/savings-ledger.js');
    delegationTotals = delegationSavedTotals();
  } catch (e) {
    debug('savings-ledger:totals', e);
  }
  // The single-line layout shows the same lifetime figure as the headline
  // line. It used to sum the rule registry instead, a scan-window snapshot
  // priced against another baseline, so one label carried two amounts.
  const delegationSaved = Number(delegationTotals?.total) || 0;
  // Document conversions, same shape as the delegation totals: a lifetime sum
  // plus a document count. A lookup of a small JSON file, never a scan.
  let doc2mdTotals = null;
  try {
    const { doc2mdSavedTotals } = await import('../src/doc2md-ledger.cjs');
    const { userDataDir } = await import('../src/paths.js');
    doc2mdTotals = doc2mdSavedTotals(userDataDir());
  } catch (e) {
    debug('doc2md-ledger:totals', e);
  }
  // Delegated runs route-scan had to throw away because their model id could
  // not be priced. Also a lookup of the cached scan, never a scan. Without it
  // the statusline shows the same blank for "no delegation happened" and for
  // "delegation happened and was silently discarded".
  let unresolvedRuns = 0;
  // The same cached scan says how old the savings figures are: the ledger is
  // filled by route-scan, so a stale scan means a stale total.
  let routeScanAt = null;
  try {
    const { readRouteScan } = await import('../src/route-scan.js');
    const scan = readRouteScan();
    unresolvedRuns = Number(scan?.unresolvedRuns) || 0;
    const scannedAt = Date.parse(scan?.scannedAt);
    routeScanAt = Number.isFinite(scannedAt) ? scannedAt : null;
  } catch (e) {
    debug('route-scan:unresolved', e);
  }
  // Sonnet delegations sprag ran at high effort (see buildDelegatedSeg). A
  // lookup in the effort-raise ledger with the routing reset mark, never a scan.
  let effortRaises = null;
  try {
    const { effortRaiseTotals } = await import('../src/effort-raise-ledger.js');
    effortRaises = effortRaiseTotals();
  } catch (e) {
    debug('effort-raise-ledger:totals', e);
  }
  // What the delegation grade did (judgement delegations raised to Opus) and
  // whether a relax window is open. Both are lookups, and the relax deadline stays out of
  // the data while routing is off, since it does nothing then.
  let gradeActions = null;
  let relaxUntilNow = null;
  try {
    const { gradeActionTotals } = await import('../src/grade-counts.js');
    gradeActions = gradeActionTotals();
    const { routingEnabled, isRelaxed, relaxUntil } = await import('../src/routing-switch.js');
    if (routingEnabled() && isRelaxed()) relaxUntilNow = relaxUntil();
  } catch (e) {
    debug('grade-counts:totals', e);
  }
  // How hard the prompt hook is leaning on delegation right now: the same
  // capPressure the hook reads (brief.js), from this render's caps. Null while
  // routing is off or no window is at 70%, so the chip only shows when the hook
  // is actually adding something.
  let delegationLevel = null;
  if (isStatusline) {
    try {
      const { routingEnabled } = await import('../src/routing-switch.js');
      if (routingEnabled() && caps) {
        const { capPressure } = await import('../src/caps-cache.js');
        const p = capPressure({ snapshot: { caps }, sessionModel: liveModelIdOf(stdinJson) || model });
        if (p && p.level !== 'normal') delegationLevel = { level: p.level, key: p.key, pct: p.pct };
      }
    } catch (e) {
      debug('statusline:delegation-level', e);
    }
  }
  // 'auto' unless the user pinned a bucket. Read here rather than in the
  // statusline branch below because the table and JSON formatters want the
  // same answer.
  let ttlBucket = 'auto';
  try {
    const { statuslineDefaults } = await import('../src/config.js');
    ttlBucket = statuslineDefaults().ttlBucket;
  } catch (e) {
    debug('config:ttlBucket', e);
  }

  // Statusline-only additions. Each reuses data already in hand: the sessions
  // parsed above (subagent runs ride on them) and the small model-rules.json
  // the harness chip reads anyway.
  //
  // This session's subagent runs, matched to the session Claude Code is
  // drawing for by the transcript path / session id in its payload.
  let sessionDelegation;
  // How many times this session's conversation was compacted, from the same
  // parsed sessions; null when the session is not among them.
  let sessionCompactionCount = null;
  let runningNow = null;
  // Delegation-rule counts, read only when `--segments` names `rules`: the
  // chip is opt-in, so nothing else would look at them.
  let ruleStats;
  const rulesRequested = String(getArg('--segments') || '').split(',').some((s) => s.trim() === 'rules');
  if (isStatusline) {
    try {
      const { sessionSubagentSummary } = await import('../src/statusline-data.js');
      sessionDelegation = sessionSubagentSummary(sessions, {
        transcriptPath: extractTranscriptPath(stdinJson),
        sessionId: extractSessionId(stdinJson),
      });
    } catch (e) {
      debug('statusline-data:session-delegation', e);
    }
    try {
      const { sessionCompactions } = await import('../src/statusline-data.js');
      sessionCompactionCount = sessionCompactions(sessions, {
        transcriptPath: extractTranscriptPath(stdinJson),
        sessionId: extractSessionId(stdinJson),
      });
    } catch (e) {
      debug('statusline-data:compactions', e);
    }
    // Subagents working right now, from the session's subagent transcripts: one
    // readdir and a stat per file, never a parse of a whole transcript.
    try {
      const { runningSubagents } = await import('../src/statusline-running.js');
      const running = runningSubagents(extractTranscriptPath(stdinJson));
      if (running) {
        const { userLanguage } = await import('../src/config.js');
        runningNow = { ...running, lang: userLanguage() };
      }
    } catch (e) {
      debug('statusline-running', e);
    }
    if (rulesRequested) {
      try {
        const { delegationRuleStats } = await import('../src/statusline-data.js');
        const { findProjectRoot } = await import('../src/harness.js');
        ruleStats = delegationRuleStats(findProjectRoot());
      } catch (e) {
        debug('statusline-data:rule-stats', e);
      }
    }
  }

  const data = {
    summary: sum,
    trend,
    ttl,
    anomalies,
    cost,
    options: { days, windowHours, windowLabel, version: PKG_VERSION },
    // Cached-only; the background refresh it may trigger lands on a later render.
    update: format === 'statusline' ? readUpdateChip(PKG_VERSION) : null,
    // Member id and office animal from team.json; a file read, never the network.
    team: format === 'statusline' ? (await import('../src/team-sync.js')).readTeamChip() : null,
    // The totals are already in hand above; passing them spares a second read of
    // both ledgers on every render.
    star: format === 'statusline'
      ? readStarChip({ savedUsd: delegationSaved + (Number(doc2mdTotals?.total) || 0) })
      : null,
    lastActivity,
    // Claude Code's own cache figures for this session (2.1.333+, and the
    // desktop mod); when present the TTL chip counts down to them instead of
    // estimating from the last activity across transcripts.
    promptCache: isStatusline ? extractPromptCache(stdinJson) : null,
    monthSpend: monthSpendInfo,
    modelShare,
    spikeReport,
    contextWindow,
    ctxLive,
    spikeChip,
    caps,
    model,
    // Raw payload model id for the compact-window chip's `modelSettings` lookup.
    liveModel: isStatusline ? liveModelIdOf(stdinJson) : undefined,
    effort,
    ultra,
    delegationSaved,
    delegationTotals,
    doc2mdTotals,
    unresolvedRuns,
    // Statusline-only; left undefined elsewhere so --format json keeps its shape.
    routeScanAt: isStatusline ? routeScanAt : undefined,
    effortRaises: isStatusline ? effortRaises : undefined,
    gradeActions: isStatusline ? gradeActions : undefined,
    relaxUntil: isStatusline ? relaxUntilNow : undefined,
    delegationLevel: isStatusline ? delegationLevel : undefined,
    sessionDelegation,
    compactions: isStatusline ? sessionCompactionCount : undefined,
    runningSubagents: runningNow,
    ruleStats,
    ttlBucket,
  };

  let output;
  if (format === 'json') {
    const { formatReport } = await import('../src/formatters/json.js');
    output = formatReport(data);
  } else if (format === 'csv') {
    const { formatReport } = await import('../src/formatters/csv.js');
    output = formatReport(data);
  } else if (format === 'statusline') {
    const { formatReport, DEFAULT_COLUMNS } = await import('../src/formatters/statusline.js');
    const { statuslineDefaults } = await import('../src/config.js');
    const cfg = statuslineDefaults();

    // Icon vs text is decided in one module shared with the `--demo` path, so
    // the two cannot drift apart again. It also owns the IntelliJ downgrade and
    // the escape hatch out of it (SPRAG_ICON=force / `sprag mode icon-force`).
    const { resolveLabelMode } = await import('../src/statusline-mode.js');
    const { mode: labelMode } = resolveLabelMode({ hasFlag, cfg });
    const { level: compactLevel, verbose: isVerbose } = compactFromArgs(cfg);
    const showTimer = hasFlag('--no-timer') ? false : cfg.timer;
    const colorOk =
      !hasFlag('--no-color') && !process.env.NO_COLOR && cfg.color;

    const segments = segmentsFromArgs();
    output = formatReport(data, {
      color: colorOk,
      verbose: isVerbose,
      compactLevel,
      timer: showTimer,
      mode: labelMode,
      segments,
      // macOS builds of Claude Code have rendered only the first line of a
      // multi-line statusline in some versions (anthropics/claude-code#35176)
      // — --single-line restores the legacy one-line layout in that case.
      singleLine: hasFlag('--single-line'),
      // `--columns`, else the COLUMNS Claude Code exports, else a 120 cell
      // terminal: an unknown width must not mean "no limit", since the lines
      // are then cut or folded by the terminal in the middle of a chip.
      columns: columnsFromArgs() || DEFAULT_COLUMNS,
    });
  } else {
    // The first screen is the pitch: what share of recent work a cheaper model
    // could take. The scan is local and writes only sprag's own cache file;
    // --project skips it because the scan covers all projects, not one.
    let routing = null;
    if (!projectFilter && envVar('NO_ROUTE_SCAN') !== '1') {
      try {
        const rs = await import('../src/route-scan.js');
        let cache = rs.readRouteScan();
        if (!cache) {
          process.stderr.write('Scanning for delegation candidates (first run)...\n');
          cache = await rs.runRouteScan({ days: 14 });
        }
        routing = {
          days: cache.days,
          total: cache.totalEpisodes,
          easy: cache.easyEpisodes,
          scannedAt: cache.scannedAt,
          candidates: rs.openCandidates(cache).slice(0, 3),
        };
      } catch (e) { debug('report:routing', e); }
    }
    const { formatReport } = await import('../src/formatters/table.js');
    output = formatReport({ ...data, routing }, { color: tableColor() });
  }

  if (format === 'statusline') {
    const { withBaseStatusline } = await import('../src/statusline-base.js');
    // The payload was read above; the base gets the same text, not a second read.
    output = withBaseStatusline(output, { input: readStdinRaw() });
    if (guard) guard.finish(output);
  }
  console.log(output);
  if (format === 'statusline' && !demoArg) await startOrgUpgradeFromStatusline();
}

main().catch((err) => {
  // Statusline mode must never spam multi-line errors (called every ~300ms)
  const isStatusline = agent === 'claude' && (process.argv.includes('--statusline') || process.argv.includes('statusline'));
  if (isStatusline) {
    const colorOk = !process.argv.includes('--no-color') && !process.env.NO_COLOR;
    const red = colorOk ? '\x1b[31m' : '';
    const reset = colorOk ? '\x1b[0m' : '';
    // Still exactly one line, but name the problem — a bad flag in a
    // statusline wrapper is otherwise invisible ("🧠 error" for a typo the
    // user cannot see the source of). Collapse newlines and cap the length.
    const msg = String(err?.message || 'error').split('\n')[0].slice(0, 80);
    console.log(`${red}🧠 ${msg}${reset}`);
    process.exit(0);
  }
  console.error('Error:', err.message);
  process.exit(1);
});
