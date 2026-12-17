#!/usr/bin/env node
/**
 * Claude Code PostToolUse hook — standalone, zero dependencies, CommonJS.
 * Appends per-session cache stats to ~/.claude/cache-stats.jsonl.
 * Warns if hit rate drops below threshold.
 *
 * Written in CommonJS so it works standalone in ~/.claude/ without package.json.
 *
 * Receives hook context on stdin:
 *   { session_id, transcript_path, cwd, tool_name, tool_input, tool_response }
 */

'use strict';

// CJS twin of src/debug.js \u2014 hook failures must stay silent for the session
// but be visible under SPRAG_DEBUG=1, otherwise a broken path is
// indistinguishable from "nothing to do".
// Standalone hook (no requires), so the SPRAG_ -> CTS_ fallback is inline.
var DEBUG_ON = !!(process.env.SPRAG_DEBUG ?? process.env.CTS_DEBUG);
function dbg(scope, err) {
  if (!DEBUG_ON) return;
  process.stderr.write('[cts:' + scope + '] ' + ((err && err.stack) || String(err)) + '\n');
}

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const STATS_FILE = path.join(os.homedir(), '.claude', 'cache-stats.jsonl');

// CJS twin of claudeConfigDir() in src/paths.js (this file cannot import ESM):
// $CLAUDE_CONFIG_DIR when it is a non-blank absolute path outside a Cowork
// session folder (a leading ~/ is expanded), else ~/.claude. Claude Code writes
// transcripts under that folder's projects/. test/claude-config-dir.test.js
// compares the two for a set of inputs. Computed per call, not at load.
function claudeProjectsDir(env, home) {
  env = env || process.env;
  home = home || os.homedir();
  var custom = typeof env.CLAUDE_CONFIG_DIR === 'string' ? env.CLAUDE_CONFIG_DIR.trim() : '';
  if (custom === '~') custom = home;
  else if (custom.startsWith('~/') || custom.startsWith('~\\')) custom = path.join(home, custom.slice(2));
  var cowork = custom.split(/[\\/]+/).indexOf('local-agent-mode-sessions') !== -1;
  var dir = custom && path.isAbsolute(custom) && !cowork ? custom : path.join(home, '.claude');
  return path.join(dir, 'projects');
}
module.exports = { claudeProjectsDir };
// Loaded by a test (neither run as a script nor via `sprag --hook-run`): export
// only. Without this the stdin read below would end the test process.
if (require.main !== module && !process.argv.includes('--hook-run')) return;

// Parse threshold from args
let threshold = 0.7;
const thIdx = process.argv.indexOf('--threshold');
if (thIdx !== -1 && process.argv[thIdx + 1]) {
  threshold = parseFloat(process.argv[thIdx + 1]);
}

// Read stdin (hook context)
let stdin = '';
try {
  stdin = fs.readFileSync(0, 'utf8');
} catch (e) {
  dbg('hook:stdin', e);
}

let context;
try {
  context = JSON.parse(stdin);
} catch (e) {
  dbg('hook:parse-stdin', e);
  process.exit(0);
}

const sessionId = context.session_id;
const cwd = context.cwd || '';
if (!sessionId) process.exit(0);

// Resolve session file: prefer transcript_path, fallback to directory scan
function resolveSessionFile() {
  // Method 1: transcript_path (Claude Code v2.1.85+)
  if (context.transcript_path) {
    try {
      fs.statSync(context.transcript_path);
      return context.transcript_path;
    } catch (e) {
      dbg('hook:transcript-path', e);
    }
  }

  // Method 2: scan projects directory (older versions)
  try {
    const projectsDir = claudeProjectsDir();
    const dirs = fs.readdirSync(projectsDir);
    for (const d of dirs) {
      const fp = path.join(projectsDir, d, `${sessionId}.jsonl`);
      try {
        fs.statSync(fp);
        return fp;
      } catch {
        // not here
      }
    }
  } catch (e) {
    dbg('hook:projects-dir', e);
  }

  return null;
}

const sessionFile = resolveSessionFile();
if (!sessionFile) process.exit(0);

// Parse session file
let content;
try {
  content = fs.readFileSync(sessionFile, 'utf8');
} catch (e) {
  dbg('hook:read-session', e);
  process.exit(0);
}

const lines = content.trim().split('\n');
const requests = new Map();
// Every parsed entry, handed to the harness analyzer below so it does not read
// and parse the same transcript a second time per tool call.
const entries = [];

for (const line of lines) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    continue;
  }
  entries.push(entry);

  const msg = entry.message;
  if (!msg || !msg.usage || !msg.id) continue;

  const u = msg.usage;
  const cc = u.cache_creation || {};
  const reqId = entry.requestId || msg.id;

  requests.set(reqId, {
    input: u.input_tokens || 0,
    cacheCreation: u.cache_creation_input_tokens || 0,
    cacheRead: u.cache_read_input_tokens || 0,
    ephemeral5m: cc.ephemeral_5m_input_tokens || 0,
    ephemeral1h: cc.ephemeral_1h_input_tokens || 0,
    output: u.output_tokens || 0,
    model: msg.model || 'unknown',
  });
}

if (requests.size === 0) process.exit(0);

// The model most requests ran on, skipping the `<synthetic>` placeholder Claude
// Code writes for local turns. Same rule as parser.js modelCounts; taking
// reqs[0] here was the CJS twin drifting from it.
function dominantModel(list) {
  var counts = new Map();
  for (var i = 0; i < list.length; i++) {
    var m = list[i].model;
    if (!m || m === 'unknown' || m.indexOf('<synthetic>') !== -1) continue;
    counts.set(m, (counts.get(m) || 0) + 1);
  }
  var best = 'unknown';
  var bestN = 0;
  counts.forEach(function (n, m) { if (n > bestN) { best = m; bestN = n; } });
  return best;
}

const reqs = Array.from(requests.values());
const totals = reqs.reduce(
  function (a, r) {
    a.input += r.input;
    a.cacheCreation += r.cacheCreation;
    a.cacheRead += r.cacheRead;
    a.ephemeral5m += r.ephemeral5m;
    a.ephemeral1h += r.ephemeral1h;
    a.output += r.output;
    return a;
  },
  { input: 0, cacheCreation: 0, cacheRead: 0, ephemeral5m: 0, ephemeral1h: 0, output: 0 },
);

const totalInput = totals.cacheRead + totals.cacheCreation + totals.input;
const hitRate = totalInput > 0 ? totals.cacheRead / totalInput : 0;

const record = {
  timestamp: new Date().toISOString(),
  sessionId: sessionId,
  cwd: cwd,
  apiCalls: requests.size,
  hitRate: Math.round(hitRate * 10000) / 10000,
  tokens: {
    input: totals.input,
    cacheCreation: totals.cacheCreation,
    cacheRead: totals.cacheRead,
    ephemeral5m: totals.ephemeral5m,
    ephemeral1h: totals.ephemeral1h,
    output: totals.output,
  },
  model: dominantModel(reqs),
};

// Append to stats file. One record per tool call and nothing reads it back
// yet, so keep it from growing without bound: past the cap, keep the tail.
var STATS_MAX_BYTES = 5 * 1024 * 1024;
var STATS_KEEP_LINES = 2000;
try {
  try {
    if (fs.statSync(STATS_FILE).size > STATS_MAX_BYTES) {
      var tail = fs.readFileSync(STATS_FILE, 'utf8').trim().split('\n').slice(-STATS_KEEP_LINES);
      fs.writeFileSync(STATS_FILE, tail.join('\n') + '\n', 'utf8');
    }
  } catch (e) {
    // no file yet, or unreadable — the append below creates or reports it
  }
  fs.appendFileSync(STATS_FILE, JSON.stringify(record) + '\n', 'utf8');
} catch (e) {
  dbg('hook:append-stats', e);
}

// Alert if hit rate below threshold
if (hitRate < threshold && requests.size >= 5) {
  var pct = (hitRate * 100).toFixed(1);
  var ccTotal = totals.ephemeral5m + totals.ephemeral1h;
  var pct5m = ccTotal > 0 ? ((totals.ephemeral5m / ccTotal) * 100).toFixed(0) : '0';
  process.stdout.write(
    '\u26a0 Cache hit rate: ' + pct + '% (threshold: ' + (threshold * 100).toFixed(0) + '%) | 5m TTL: ' + pct5m + '% | ' + requests.size + ' API calls\n',
  );
}

// Harness analysis \u2014 best-effort, never throws into the hook stream. The
// statusline picks up the resulting state file (`harness-state.json`) on
// the next render, so warnings appear within ~1s of the triggering turn.
try {
  var harnessAnalyzer = require('./harness-analyzer.cjs');
  var state = harnessAnalyzer.analyzeTranscript(sessionFile, {
    sessionId: sessionId,
    cwd: cwd,
    entries: entries,
  });
  if (state) harnessAnalyzer.writeState(state);
} catch (e) {
  dbg('hook:harness-analyzer', e);
  // analyzer is purely advisory \u2014 never break the hook on failure
}
