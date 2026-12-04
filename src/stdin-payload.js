/**
 * Claude Code's statusline contract feeds this tool a JSON blob on stdin every
 * refresh. These helpers own reading and interpreting that payload; everything
 * else in the CLI takes the extracted values.
 */

import { readSync } from 'node:fs';
import { isatty } from 'node:tty';

/**
 * Read the JSON blob Claude Code feeds the statusline command on stdin.
 * Returns null when stdin is a TTY or empty (e.g. user invokes `--statusline`
 * by hand) so callers can fall back to flag/env config.
 *
 * The blob shape (subset we consume):
 *   {
 *     "transcript_path": "...",
 *     "effort": { "level": "high" },
 *     "rate_limits": {
 *       "five_hour":  { "used_percentage": 94, "resets_at": 1777099200 },
 *       "seven_day":  { "used_percentage": 7,  "resets_at": 1777521600 }
 *     }
 *   }
 *
 * extractCaps treats `rate_limits` as a generic object so any future window
 * Anthropic adds (e.g. a Sonnet-only weekly bucket) flows through without code
 * changes — known keys get curated labels, unknowns get derived ones.
 */
// fd 0 can only be drained once. The statusline needs the payload twice: once
// to parse it, and once to forward it verbatim to a wrapped base statusline
// command, so the raw text is read on first use and cached for the process.
let rawCache = null;

// The TTY test goes through isatty(0), never process.stdin: touching that
// getter builds a stream that switches a pipe to non-blocking mode, and
// readFileSync(0) then throws EAGAIN whenever the writer has not written yet.
// Under load that dropped the whole payload (session id, rate limits, model)
// on a random refresh. EAGAIN is still retried below for the same reason, in
// case some other module touches process.stdin first.
const STDIN_WAIT_MS = 2000;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function readFd0() {
  const chunks = [];
  const buf = Buffer.alloc(65536);
  const deadline = Date.now() + STDIN_WAIT_MS;
  for (;;) {
    let n;
    try {
      n = readSync(0, buf, 0, buf.length, null);
    } catch (e) {
      if (e && e.code === 'EAGAIN' && Date.now() < deadline) { sleep(5); continue; }
      if (e && e.code === 'EOF') break; // Windows reports a closed pipe this way
      throw e;
    }
    if (n === 0) break;
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The raw stdin text, read once. '' when stdin is a TTY or empty. */
export function readStdinRaw() {
  if (rawCache !== null) return rawCache;
  if (isatty(0)) return (rawCache = '');
  try {
    rawCache = readFd0() || '';
  } catch {
    rawCache = '';
  }
  return rawCache;
}

export function readStdinJson() {
  if (isatty(0)) return null;
  try {
    const raw = readStdinRaw();
    if (!raw || !raw.trim()) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * A percentage from the payload, or null when the field is absent, empty, or
 * non-numeric. `Number(null|''|[])` is 0, so a plain Number() call renders
 * missing data as "0% used" — the most dangerously wrong reading possible for
 * a cap gauge. Out-of-range values are clamped to 0..100 at this entry point
 * so every renderer (and caps-cache.js, which persists the value) agrees.
 */
function normalizePct(raw) {
  if (typeof raw !== 'number') {
    if (typeof raw !== 'string' || raw.trim() === '') return null;
    raw = Number(raw);
  }
  if (!Number.isFinite(raw)) return null;
  return Math.max(0, Math.min(100, raw));
}

export function extractCaps(stdinJson) {
  if (!stdinJson || !stdinJson.rate_limits || typeof stdinJson.rate_limits !== 'object') return null;
  const windows = [];
  for (const [key, value] of Object.entries(stdinJson.rate_limits)) {
    if (!value || typeof value !== 'object') continue;
    const usedPct = normalizePct(value.used_percentage);
    if (usedPct === null) continue;
    // Same trap as the percentage: Number(null) is 0, and a reset "at 0" is
    // 1970, which renders as a window that reset long ago. Only a positive
    // number is a time.
    const rawReset = typeof value.resets_at === 'string' && value.resets_at.trim() !== ''
      ? Number(value.resets_at)
      : value.resets_at;
    const win = {
      key,
      usedPct,
      resetsAt: typeof rawReset === 'number' && Number.isFinite(rawReset) && rawReset > 0 ? rawReset : null,
    };
    // A Claude apps gateway with a spend limit sends `spend_limit` with dollar
    // amounts (Claude Code 2.1.284+). Carry them under the names the LiteLLM
    // budget window uses so the gauge renders `$used/$limit` the same way.
    const used = Number(value.used_usd);
    const limit = Number(value.limit_usd);
    if (value.used_usd != null && value.limit_usd != null && Number.isFinite(used) && Number.isFinite(limit) && limit > 0) {
      win.spend = used;
      win.maxBudget = limit;
    }
    windows.push(win);
  }
  return windows.length ? { windows } : null;
}

/**
 * Pull the human-friendly model name out of Claude Code's stdin payload.
 * `model.display_name` is the contract; fall back to `model.id` when it's
 * absent. Returns null when nothing usable is in the JSON.
 */
// Bedrock/litellm proxies pass model IDs like
//   global.anthropic.claude-opus-4-7-20251001-v1:0
//   anthropic.claude-sonnet-4-6-20250930-v1:0
//   bedrock/anthropic.claude-haiku-4-5
// while Claude Code's `display_name` collapses these to a generic family
// label ("Opus 4", "Sonnet 4") that hides the actual minor version. Pull the
// version out of the id when we can spot it so the statusline shows the real
// model in use (Opus 4.7 vs 4.6 matters a lot for token budgeting).
export function bedrockDisplayFromId(id) {
  if (typeof id !== 'string') return null;
  // The minor version is one or two digits. An id with no minor goes straight
  // to its date stamp (`claude-opus-4-20250514`), and reading that stamp as the
  // minor printed "Opus 4.20250514".
  const m = id.match(/claude[-_](opus|sonnet|haiku|fable|mythos)[-_](\d+)(?:[-_](\d{1,2})(?!\d))?/i);
  if (!m) return null;
  const family = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
  return m[3] === undefined ? `${family} ${m[2]}` : `${family} ${m[2]}.${m[3]}`;
}

/**
 * Live context usage from Claude Code's stdin payload (`context_window`).
 * More accurate than inferring from transcripts: it's the CURRENT session's
 * real fill level, updated every refresh. Shape (subset):
 *   "context_window": {
 *     "context_window_size": 1000000,   // the model's full window
 *     "total_input_tokens": 340000,     // tokens in the context right now
 *     "used_percentage": 68             // see below
 *   }
 *
 * What `used_percentage` is measured against depends on the Claude Code build:
 * 2.1.336+ divides by the auto-compact window when one is set (500k above, so
 * 340k reads 68), older builds and the desktop mod divide by the full window
 * (34 for the same session). `context_window_size` and `total_input_tokens`
 * mean the same thing in both, which is what src/ctx-fill.js uses to tell the
 * two apart.
 *
 * Returns `{ usedPct, size, tokens }`, each null when its field is absent or
 * unusable, or null when there is neither a percentage nor a window size. A new
 * session's first render has no percentage yet (Claude Code sends null at zero
 * tokens), and its window size is still worth recording.
 */
export function extractContextUsage(stdinJson) {
  const cw = stdinJson && stdinJson.context_window;
  if (!cw || typeof cw !== 'object') return null;
  // Same trap as normalizePct: Number(null|''|[]) is 0, so only a real number
  // or a numeric string counts.
  const num = (raw) => {
    if (typeof raw === 'string' && raw.trim() !== '') raw = Number(raw);
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
  };
  const usedPct = normalizePct(cw.used_percentage);
  const rawSize = num(cw.context_window_size);
  const size = rawSize !== null && rawSize > 0 ? rawSize : null;
  if (usedPct === null && size === null) return null;
  const rawTokens = num(cw.total_input_tokens);
  const tokens = rawTokens !== null && rawTokens >= 0 ? rawTokens : null;
  return { usedPct, size, tokens };
}

/**
 * The main conversation's prompt cache as Claude Code 2.1.333+ reports it
 * (`prompt_cache`), the desktop mod passing `$.session.usage().promptCache` in
 * the same shape. Subset used:
 *   "prompt_cache": { "warm": true, "ttl": "1h", "expires_at": 1764550000 }
 * `expires_at` is epoch seconds, or null when the last response cached
 * nothing. Returns `{ ttl, expiresAtMs }` with `expiresAtMs` null in that case,
 * or null when the key is absent or its ttl is not one of the two buckets: an
 * older Claude Code, or a payload this reader does not understand, keeps the
 * transcript-based estimate.
 */
export function extractPromptCache(stdinJson) {
  const pc = stdinJson && stdinJson.prompt_cache;
  if (!pc || typeof pc !== 'object') return null;
  if (pc.ttl !== '5m' && pc.ttl !== '1h') return null;
  const at = typeof pc.expires_at === 'number' ? pc.expires_at : NaN;
  return {
    ttl: pc.ttl,
    expiresAtMs: Number.isFinite(at) && at > 0 ? (at < 1e12 ? at * 1000 : at) : null,
  };
}

/** The session the payload belongs to, or null when the field is absent. */
export function extractSessionId(stdinJson) {
  const id = stdinJson?.session_id;
  return typeof id === 'string' && id !== '' ? id : null;
}

export function extractModel(stdinJson) {
  if (!stdinJson || !stdinJson.model) return null;
  const m = stdinJson.model;
  if (typeof m === 'string') return bedrockDisplayFromId(m) || m;
  // Prefer the id when it carries a precise version (e.g. Bedrock IDs); fall
  // back to display_name for the standard Claude Code path where display_name
  // already says "Claude Opus 4.7".
  const idDerived = bedrockDisplayFromId(m.id);
  if (idDerived) return idDerived;
  if (typeof m.display_name === 'string' && m.display_name) return m.display_name;
  if (typeof m.id === 'string' && m.id) return m.id;
  return null;
}

/**
 * The effort level the session is running at — what `/effort` sets.
 *
 * Claude Code 2.1.276 assembles the statusline payload with
 * `...modelHasEffort(model) && { effort: { level: resolved } }`, so two facts
 * follow. The level arrives already resolved against the session setting (the
 * builder defaults it to `high` when nothing is set), which is why no default
 * is applied here. And the key is dropped entirely for models that carry no
 * effort setting at all (the claude-3 era, opus-4.0, opus-4.1), as it is on
 * Claude Code builds older than the field itself — so a null means "nothing to
 * show", never "something went wrong", and the chip simply does not render.
 *
 * A per-turn override (the transcript's `perTurnEffort`) is not visible here:
 * the builder resolves the level without passing the per-turn argument, so what
 * this returns is the session level even on a turn that ran at another one.
 *
 * Lowercased so the renderer can look a tone up by level; an unrecognised level
 * still renders, just in the default tone.
 */
export function extractEffort(stdinJson) {
  const level = stdinJson?.effort?.level;
  if (typeof level !== 'string') return null;
  const trimmed = level.trim();
  return trimmed === '' ? null : trimmed.toLowerCase();
}

/**
 * The current session's transcript path, as Claude Code reports it.
 *
 * Read for one thing only: the ultra chip's ultracode check, which the payload
 * cannot answer on its own (see src/ultracode.js). Everything else about the
 * current session comes from the analysis window, so a missing or non-string
 * path is not worth a fallback — the caller simply skips the check.
 */
export function extractTranscriptPath(stdinJson) {
  const path = stdinJson?.transcript_path;
  return typeof path === 'string' && path !== '' ? path : null;
}
