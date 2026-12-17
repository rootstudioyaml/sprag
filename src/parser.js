import { openSync, readSync, closeSync, fstatSync, statSync, createReadStream } from 'node:fs';
import { once } from 'node:events';
import { readdir, stat } from 'node:fs/promises';
import { transcriptLines } from './transcript-lines.js';
import { join, isAbsolute, basename } from 'node:path';
import { loadCache, getCached, putCached, saveCache, getCachedSince, putCachedSince } from './session-cache.js';
import { resolveModelAlias, isGatewayModelId, explainUnresolved, UNKNOWN_MODEL } from './model-alias.js';
import { diagActive, recordDiag } from './diag-log.js';
import { LONG_PROMPT_THRESHOLD } from './cost.js';
import { storeEligible, readStore, writeStore, hashBefore } from './request-store.js';
import { debug } from './debug.js';
import { knownProjectsRoots } from './claude-config-dirs.js';

/**
 * Keys LiteLLM adds when it rewrites a Bedrock response into Anthropic shape.
 * A stock Anthropic `usage` object carries none of them, so their presence is
 * evidence of a gateway even when the model id looks ordinary. It is weak
 * evidence — another gateway may not add them — so it is only consulted after
 * the model id has already failed to answer the question.
 */
const GATEWAY_USAGE_KEYS = ['inference_geo', 'iterations', 'speed'];

function usageLooksGatewayShaped(usage) {
  return GATEWAY_USAGE_KEYS.some((k) => Object.prototype.hasOwnProperty.call(usage, k));
}

// How often a long parse run writes its progress to the session cache, so that a
// render killed by the statusline time budget keeps what it already parsed.
const PROGRESS_SAVE_MS = 1000;

// Counters of the parse work done by this process. The statusline records them
// when its time budget runs out, which says whether the render was slow because
// of whole-file parses or because of the number of files.
const stats = { full: 0, resumed: 0, bytes: 0 };

/** @returns {{full:number, resumed:number, bytes:number}} files parsed whole, files resumed from the request store, bytes read */
export function parseStats() {
  return { ...stats };
}

export function resetParseStats() {
  stats.full = 0;
  stats.resumed = 0;
  stats.bytes = 0;
}

// The session cache a parseAllSessions run is filling right now, so a caller
// that is about to exit (the statusline deadline) can persist the progress.
let pendingCache = null;

/** Save the in-flight parse run's cache when it holds entries not written yet. */
export function flushPendingSessionCache() {
  const p = pendingCache;
  if (!p || !(p.misses > p.saved)) return;
  p.saved = p.misses;
  saveCache(p.cache, p.path);
}

function newParseState(track) {
  return {
    requests: new Map(),
    // Raw model id per request, kept only when a request store is being written.
    raw: track ? new Map() : null,
    // Raw model id of each request that resolved to 'unknown' (diagnostics only).
    unresolved: new Map(),
    sessionId: null,
    firstTimestamp: null,
    lastTimestamp: null,
    gatewayObserved: false,
    // Times Claude Code compacted this conversation. A whole-session figure like
    // gatewayObserved: it is not windowed and it travels with the request store.
    compactions: 0,
  };
}

/** Remember the raw id of a request that resolved to 'unknown'; last write wins like the request itself. */
function trackUnresolved(st, id, model, raw) {
  if (model === UNKNOWN_MODEL) st.unresolved.set(id, raw ?? null);
  else st.unresolved.delete(id);
}

const reqBucket = (n) => (n <= 1 ? '1' : n < 10 ? '2-9' : '10+');

/**
 * Log, per raw model id, the billed requests whose model stayed 'unknown' and
 * why (see explainUnresolved). The bucketed count keeps the message, which is
 * the dedupe key, from changing on every request. Never throws.
 */
function recordUnresolved(st, reqs) {
  try {
    if (!st.unresolved.size || !diagActive()) return;
    const byRaw = new Map();
    for (const r of reqs) {
      if (r.model !== UNKNOWN_MODEL || !st.unresolved.has(r.requestId)) continue;
      if (!(r.inputTokens + r.cacheCreationTokens + r.cacheReadTokens + r.outputTokens > 0)) continue;
      const raw = st.unresolved.get(r.requestId);
      byRaw.set(raw, (byRaw.get(raw) || 0) + 1);
    }
    for (const [raw, n] of byRaw) {
      const shown = String(raw ?? '').replace(/\d{12}/g, '<acct>').slice(0, 120);
      const why = explainUnresolved(raw) || '?';
      recordDiag('model:unresolved', new Error(`raw=${shown} why=${why} reqs=${reqBucket(n)}`));
    }
  } catch { /* diagnostics must never break parsing */ }
}

/** Fold one transcript line into the parse state. Shared by the whole-file and the resumed read. */
function consumeLine(st, line) {
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return;
  }

  const ts = entry.timestamp;
  if (ts) {
    if (!st.firstTimestamp || ts < st.firstTimestamp) st.firstTimestamp = ts;
    if (!st.lastTimestamp || ts > st.lastTimestamp) st.lastTimestamp = ts;
  }

  if (!st.sessionId && entry.sessionId) {
    st.sessionId = entry.sessionId;
  }

  // Decided on the parsed fields, not on a substring: transcripts quote the
  // marker inside message text, and other subtypes (microcompact_boundary) are
  // not a compaction of the conversation. Counted before the usage return
  // below, because a boundary line carries no message.usage.
  if (entry.type === 'system' && entry.subtype === 'compact_boundary') st.compactions++;

  const msg = entry.message;
  if (!msg?.usage || !msg.id) return;

  const usage = msg.usage;
  // "<synthetic>" marks a stub Claude Code wrote locally, such as an error or
  // an interrupt notice. No API call was made and no token was billed, so it
  // is not a request, and a transcript holding nothing else is not a session.
  // Counted, they put hundreds of calls that never happened into the report.
  if (msg.model === '<synthetic>' && !(usage.input_tokens || usage.output_tokens ||
      usage.cache_creation_input_tokens || usage.cache_read_input_tokens)) return;
  const cc = usage.cache_creation || {};
  const reqId = entry.requestId || msg.id;

  // Recorded from the RAW id, before resolveModelAlias() turns the ARN into
  // a plain model name. Downstream this is the only thing that distinguishes
  // "no cache writes yet" from "a gateway that never reports the TTL split",
  // and those two states want opposite countdown defaults.
  if (!st.gatewayObserved && (isGatewayModelId(msg.model) || usageLooksGatewayShaped(usage))) {
    st.gatewayObserved = true;
  }

  const model = resolveModelAlias(msg.model);
  trackUnresolved(st, reqId, model, msg.model);
  st.requests.set(reqId, {
    requestId: reqId,
    // Per-request timestamp so callers can filter by time window — the
    // mtime-based file filter alone lets a long-lived session drag
    // months-old requests into a narrow --days window.
    ts: ts ? Date.parse(ts) : null,
    model,
    inputTokens: usage.input_tokens || 0,
    cacheCreationTokens: usage.cache_creation_input_tokens || 0,
    cacheReadTokens: usage.cache_read_input_tokens || 0,
    ephemeral5mTokens: cc.ephemeral_5m_input_tokens || 0,
    ephemeral1hTokens: cc.ephemeral_1h_input_tokens || 0,
    outputTokens: usage.output_tokens || 0,
  });
  if (st.raw) st.raw.set(reqId, msg.model ?? null);
}

/** The request store's view of the parse state as of `offset`. */
function snapshotStore(st, offset, filePath) {
  const tailHash = hashBefore(filePath, offset);
  if (!tailHash) return null;
  const reqs = [];
  for (const [id, r] of st.requests) {
    // A timestamp that does not parse is NaN, which JSON would turn into null.
    reqs.push([id, Number.isNaN(r.ts) ? 'NaN' : r.ts, st.raw.get(id) ?? null, r.inputTokens, r.cacheCreationTokens,
      r.cacheReadTokens, r.ephemeral5mTokens, r.ephemeral1hTokens, r.outputTokens]);
  }
  return {
    offset, tailHash, sessionId: st.sessionId, firstTs: st.firstTimestamp, lastTs: st.lastTimestamp,
    gatewayObserved: !!st.gatewayObserved, compactions: st.compactions, reqs,
  };
}

function restoreState(st, stored) {
  st.sessionId = stored.sessionId ?? null;
  st.firstTimestamp = stored.firstTs ?? null;
  st.lastTimestamp = stored.lastTs ?? null;
  st.gatewayObserved = !!stored.gatewayObserved;
  st.compactions = Number.isInteger(stored.compactions) && stored.compactions >= 0 ? stored.compactions : 0;
  for (const row of stored.reqs) {
    if (!Array.isArray(row) || row.length < 9) throw new Error('malformed request row');
    const [id, ts, rawModel, input, cacheCreation, cacheRead, e5m, e1h, output] = row;
    const model = resolveModelAlias(rawModel);
    trackUnresolved(st, id, model, rawModel);
    st.requests.set(id, {
      requestId: id,
      ts: ts === 'NaN' ? NaN : ts,
      model,
      inputTokens: input,
      cacheCreationTokens: cacheCreation,
      cacheReadTokens: cacheRead,
      ephemeral5mTokens: e5m,
      ephemeral1hTokens: e1h,
      outputTokens: output,
    });
    st.raw.set(id, rawModel);
  }
}

/**
 * Read a transcript from byte `start`, feeding each complete line to the state.
 * A final line without its newline may still be growing, so it is not consumed:
 * it is returned as `tail` and `consumed` stops before it.
 */
async function readFromOffset(filePath, start, st) {
  let consumed = start;
  let bytes = 0;
  let pending = [];
  let pendingLen = 0;
  const stream = createReadStream(filePath, { start });
  try {
    for await (const chunk of stream) {
      bytes += chunk.length;
      let from = 0;
      let nl;
      while ((nl = chunk.indexOf(0x0a, from)) !== -1) {
        let lineBuf = chunk.subarray(from, nl);
        if (pendingLen) {
          lineBuf = Buffer.concat([...pending, lineBuf]);
          pending = [];
          pendingLen = 0;
        }
        consumed += lineBuf.length + 1;
        consumeLine(st, lineBuf.toString('utf8'));
        from = nl + 1;
      }
      if (from < chunk.length) {
        const rest = chunk.subarray(from);
        pending.push(rest);
        pendingLen += rest.length;
      }
    }
  } finally {
    stream.destroy();
    if (!stream.closed) await once(stream, 'close').catch(() => {});
  }
  return { consumed, bytes, tail: pendingLen ? Buffer.concat(pending).toString('utf8') : null };
}

/**
 * Parse a single session JSONL file.
 * Deduplicates by requestId (last-write-wins for streaming chunks).
 *
 * A transcript of `STORE_MIN_BYTES` or more is parsed incrementally from its
 * request store (see request-store.js): only the bytes appended since the last
 * parse are read. The result is identical to a whole-file parse.
 *
 * @param {string} filePath
 * @param {{ store?: boolean, minBytes?: number }} [options] `store: false` parses the
 *   whole file and neither reads nor writes the request store; `minBytes` replaces
 *   the size from which a transcript gets a store.
 */
export async function parseSessionFile(filePath, { store = true, minBytes } = {}) {
  let size = 0;
  try { size = statSync(filePath).size; } catch { /* the read below reports the problem */ }
  let st = newParseState(false);

  if (!(store && storeEligible(filePath, size, minBytes))) {
    for await (const line of transcriptLines(filePath)) consumeLine(st, line);
    stats.full++;
    stats.bytes += size;
  } else {
    st = newParseState(true);
    let prior = readStore(filePath, size);
    let start = 0;
    if (prior) {
      try {
        restoreState(st, prior);
        start = prior.offset;
      } catch (e) {
        debug('request-store:restore', e);
        st = newParseState(true);
        prior = null;
      }
    }
    let consumed = start;
    let bytes = 0;
    let tail = null;
    if (start < size) ({ consumed, bytes, tail } = await readFromOffset(filePath, start, st));
    if (prior) stats.resumed++; else stats.full++;
    stats.bytes += bytes;
    if (consumed > 0 && (!prior || consumed !== prior.offset)) {
      const snap = snapshotStore(st, consumed, filePath);
      if (snap) writeStore(filePath, snap);
    }
    // The unterminated last line counts for this result but not for the store.
    if (tail) consumeLine(st, tail);
  }

  const reqs = [...st.requests.values()];
  recordUnresolved(st, reqs);
  // Representative model: the one that handled the most requests, skipping
  // "<synthetic>" (Claude Code's local error-stub placeholder — no real API
  // call). Taking reqs[0] blindly let an error stub at session start
  // misclassify the whole session (route-scan.js already counts for the same
  // reason). Falls back to '<synthetic>' only when nothing else exists.
  const modelCounts = new Map();
  for (const r of reqs) {
    if (r.model === '<synthetic>') continue;
    modelCounts.set(r.model, (modelCounts.get(r.model) || 0) + 1);
  }
  let model = 'unknown';
  let best = 0;
  for (const [m, n] of modelCounts) {
    if (n > best) { best = n; model = m; }
  }
  if (best === 0 && reqs.length > 0) model = reqs[0].model || 'unknown';
  const { totals, maxContextPerRequest, modelTotals, dayTotals } = sumRequests(reqs);

  return {
    sessionId: st.sessionId,
    filePath,
    startTime: st.firstTimestamp ? new Date(st.firstTimestamp) : null,
    endTime: st.lastTimestamp ? new Date(st.lastTimestamp) : null,
    requestCount: reqs.length,
    requests: reqs,
    totals,
    maxContextPerRequest,
    model,
    ...(modelTotals ? { modelTotals } : {}),
    ...(dayTotals ? { dayTotals } : {}),
    gatewayObserved: st.gatewayObserved,
    compactions: st.compactions,
  };
}

const emptyTotals = () => ({ input: 0, cacheCreation: 0, cacheRead: 0, ephemeral5m: 0, ephemeral1h: 0, output: 0 });

function addRequest(acc, r) {
  acc.input += r.inputTokens;
  acc.cacheCreation += r.cacheCreationTokens;
  acc.cacheRead += r.cacheReadTokens;
  acc.ephemeral5m += r.ephemeral5mTokens;
  acc.ephemeral1h += r.ephemeral1hTokens;
  acc.output += r.outputTokens;
  // Haiku 5.5 bills a request whose prompt exceeds LONG_PROMPT_THRESHOLD at
  // higher rates, per request. The sums above lose that, so such requests are
  // also accumulated into `long` (same shape). The key only appears once a long
  // request exists, which keeps the usual totals shape unchanged.
  if (r.inputTokens + r.cacheCreationTokens + r.cacheReadTokens > LONG_PROMPT_THRESHOLD) {
    if (!acc.long) acc.long = emptyTotals();
    const l = acc.long;
    l.input += r.inputTokens;
    l.cacheCreation += r.cacheCreationTokens;
    l.cacheRead += r.cacheReadTokens;
    l.ephemeral5m += r.ephemeral5mTokens;
    l.ephemeral1h += r.ephemeral1hTokens;
    l.output += r.outputTokens;
  }
}

const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * Totals of a set of requests, plus the same totals split by model when more
 * than one model spent tokens.
 *
 * `/model` switches model mid-session, and the session's one `model` field is
 * only the model that answered most often. Pricing the whole session at that
 * model's rate billed a Haiku stretch at the Fable rate, or the reverse. The
 * split lets the cost side price each model's tokens at its own rate. It is
 * left out for the usual single-model session, so those keep their old shape.
 *
 * `dayTotals` is the same split by UTC day and then model:
 * `{ 'YYYY-MM-DD': { [model]: totals } }`. Price rows change at UTC midnight,
 * so a session that runs across one must be priced day by day or a price
 * change rewrites the part spent before it (#15). Like `modelTotals` it is
 * left out for the usual case, here a set of requests inside one UTC day. A
 * request without a timestamp is put on the earliest day known; with no
 * timestamp anywhere there is no day to name and `dayTotals` is left out.
 */
function sumRequests(reqs) {
  const totals = emptyTotals();
  const byModel = new Map();
  const timed = [];
  const untimed = [];
  let maxContextPerRequest = 0;
  for (const r of reqs) {
    addRequest(totals, r);
    const ctx = r.inputTokens + r.cacheCreationTokens + r.cacheReadTokens;
    if (ctx > maxContextPerRequest) maxContextPerRequest = ctx;
    if (ctx + r.outputTokens === 0) continue;
    const key = r.model || 'unknown';
    if (!byModel.has(key)) byModel.set(key, emptyTotals());
    addRequest(byModel.get(key), r);
    (r.ts == null ? untimed : timed).push(r);
  }
  let dayTotals = null;
  if (timed.length) {
    const days = new Map();
    const firstDay = utcDay(timed.reduce((m, r) => Math.min(m, r.ts), Infinity));
    for (const r of [...timed, ...untimed]) {
      const day = r.ts == null ? firstDay : utcDay(r.ts);
      if (!days.has(day)) days.set(day, new Map());
      const models = days.get(day);
      const key = r.model || 'unknown';
      if (!models.has(key)) models.set(key, emptyTotals());
      addRequest(models.get(key), r);
    }
    if (days.size > 1) {
      dayTotals = {};
      for (const day of [...days.keys()].sort()) dayTotals[day] = Object.fromEntries(days.get(day));
    }
  }
  return { totals, maxContextPerRequest, modelTotals: byModel.size > 1 ? Object.fromEntries(byModel) : null, dayTotals };
}

/**
 * Find the most recent user-message timestamp in a session JSONL.
 * Used for statusline mode so the agent's own tool calls don't reset the TTL
 * countdown — only the user's actual prompts (type === "user") do.
 *
 * @param {string} filePath absolute path to the session JSONL
 * @returns {Promise<Date|null>}
 */
// The statusline calls this every refresh for the live session, whose file
// only grows. Streaming the whole transcript to find its last user entry made
// a 65MB session cost a full re-read per tick, so the tail is read first in
// bounded chunks; the full scan below is the fallback when the last user entry
// sits further back than the cap (a long run of tool turns, or a corrupt tail).
const TAIL_CHUNK = 64 * 1024;
const TAIL_CAP = 4 * 1024 * 1024;

/**
 * Walk a session JSONL backwards in bounded chunks, newest line first, and
 * return the first non-null value `visit` produces. `hint` is a cheap substring
 * test that skips parsing lines that cannot match.
 *
 * `found: false` means the cap was reached before the answer or the start of
 * the file: the caller decides whether to fall back to a full scan or give up.
 */
function scanTail(filePath, hint, visit) {
  let fd = null;
  try {
    fd = openSync(filePath, 'r');
    const size = fstatSync(fd).size;
    if (size === 0) return { found: true, value: null };
    let end = size;
    let carry = '';
    while (end > 0 && size - end < TAIL_CAP) {
      const start = Math.max(0, end - TAIL_CHUNK);
      const buf = Buffer.alloc(end - start);
      readSync(fd, buf, 0, buf.length, start);
      const text = buf.toString('utf8') + carry;
      const lines = text.split('\n');
      // The first piece may be a partial line; keep it for the next chunk
      // unless this chunk reached the start of the file.
      carry = start > 0 ? lines.shift() : '';
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (!line || !line.includes(hint)) continue;
        try {
          const value = visit(JSON.parse(line));
          if (value != null) return { found: true, value };
        } catch { /* partial or malformed line — keep walking back */ }
      }
      end = start;
    }
    // Reached the start of the file without a match: there is none.
    if (end === 0) return { found: true, value: null };
    return { found: false, value: null };
  } catch {
    return { found: false, value: null };
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* already closed */ }
  }
}

function lastUserTsFromTail(filePath) {
  const { found, value } = scanTail(filePath, '"type":"user"', (entry) =>
    (entry.type === 'user' && entry.timestamp) || null);
  return { found, ts: value };
}

/**
 * Model id of the most recent assistant turn in a session JSONL.
 *
 * The UserPromptSubmit payload names the session but not its model, and the
 * statusline snapshot is a single file shared by every session on the machine —
 * with two sessions open, the last one to tick decides what it says. The
 * transcript is the only per-session answer, so a caller that must not confuse
 * two concurrent sessions reads it here first.
 *
 * Tail-only by design: this runs inside a prompt hook, so a session whose last
 * 4MB carries no assistant turn returns null rather than re-reading the file.
 * `<synthetic>` is skipped for the same reason session-records.js skips it —
 * it marks a locally generated stub, not a model that answered.
 *
 * @param {string} filePath absolute path to the session JSONL
 * @returns {string|null}
 */
export function getSessionModel(filePath) {
  if (!filePath) return null;
  const { value } = scanTail(filePath, '"model"', (entry) => {
    if (entry.type !== 'assistant') return null;
    const model = entry.message && entry.message.model;
    return typeof model === 'string' && model && model !== '<synthetic>' ? model : null;
  });
  return value;
}

export async function getLastUserMessageTime(filePath) {
  let lastUserTs = null;
  const tail = lastUserTsFromTail(filePath);
  if (tail.found) return tail.ts ? new Date(tail.ts) : null;
  try {
    for await (const line of transcriptLines(filePath)) {
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.type === 'user' && entry.timestamp) {
          lastUserTs = entry.timestamp;
        }
      } catch {
        // ignore malformed lines
      }
    }
  } catch {
    return null;
  }
  return lastUserTs ? new Date(lastUserTs) : null;
}

/**
 * Discover all session JSONL files under the projects/ folder of every Claude
 * config dir this machine uses (~/.claude, $CLAUDE_CONFIG_DIR, and the folders
 * `sprag install` remembered; see claude-config-dirs.js).
 *
 * `options.root` scans that one projects directory only (Cowork keeps one per
 * session); `options.now` is the clock the `days` cutoff counts back from.
 */
export async function discoverSessionFiles(options = {}) {
  if (options.root) return discoverInRoot(options.root, options);
  const files = [];
  const seen = new Set();
  for (const root of knownProjectsRoots()) {
    for (const f of await discoverInRoot(root, options)) {
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      files.push(f);
    }
  }
  return dedupeSessionFiles(files).sort((a, b) => a.mtime - b.mtime);
}

async function discoverInRoot(root, options) {
  const { projectFilter, days = 30, excludeSessionPath, now = Date.now() } = options;
  const cutoff = now - days * 24 * 60 * 60 * 1000;
  const files = [];
  // Resolve the excluded session to an absolute path so equality checks are exact.
  // Use path.isAbsolute() so Windows paths like C:\... are recognized too.
  const excludeAbs = excludeSessionPath
    ? (isAbsolute(excludeSessionPath) ? excludeSessionPath : join(process.cwd(), excludeSessionPath))
    : null;

  let projectDirs;
  try {
    projectDirs = await readdir(root);
  } catch {
    return files;
  }

  for (const projDir of projectDirs) {
    if (projectFilter && !projDir.includes(projectFilter)) continue;

    const projPath = join(root, projDir);
    let entries;
    try {
      entries = await readdir(projPath);
    } catch {
      continue;
    }

    const names = new Set(entries);
    for (const entry of entries) {
      if (!entry.endsWith('.jsonl')) continue;
      const fp = join(projPath, entry);
      if (excludeAbs && fp === excludeAbs) continue;
      try {
        const s = await stat(fp);
        if (s.mtimeMs >= cutoff) {
          // `size` pairs with `mtime` as the session-cache key — transcripts
          // are append-only, so the pair identifies a parse result exactly.
          const file = { path: fp, projectDir: projDir, mtime: s.mtimeMs, size: s.size };
          // The listing already says whether the session has a folder of its
          // own, so sessions without subagents cost no extra syscall.
          const sessionDir = entry.slice(0, -'.jsonl'.length);
          if (names.has(sessionDir)) {
            const subagentFiles = await listSubagentFiles(join(projPath, sessionDir), projDir, cutoff);
            if (subagentFiles.length) file.subagentFiles = subagentFiles;
          }
          files.push(file);
        }
      } catch {
        continue;
      }
    }
  }

  return dedupeSessionFiles(files).sort((a, b) => a.mtime - b.mtime);
}

/**
 * Transcripts of the subagents a session spawned:
 * `<session id>/subagents/agent-*.jsonl`. Their requests are billed like any
 * other and appear nowhere in the session's own transcript.
 */
export async function listSubagentFiles(sessionDir, projectDir, cutoff) {
  const dir = join(sessionDir, 'subagents');
  let entries;
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    if (!entry.startsWith('agent-') || !entry.endsWith('.jsonl')) continue;
    try {
      const fp = join(dir, entry);
      const s = await stat(fp);
      if (s.mtimeMs >= cutoff) files.push({ path: fp, projectDir, mtime: s.mtimeMs, size: s.size });
    } catch {
      continue;
    }
  }
  return files;
}

/**
 * One file per transcript name. A project folder that was renamed or copied
 * leaves the same `<session id>.jsonl` under two project directories, and
 * every aggregate then counted that session twice. Transcripts are
 * append-only, so the larger copy is the superset; the newer one breaks a tie
 * and the first one found wins an exact tie.
 */
export function dedupeSessionFiles(files) {
  const byName = new Map();
  for (const f of files) {
    const name = basename(f.path);
    const kept = byName.get(name);
    if (!kept || f.size > kept.size || (f.size === kept.size && f.mtime > kept.mtime)) byName.set(name, f);
  }
  return [...byName.values()];
}

/**
 * Parse all sessions with concurrency control, backed by the (path, mtime,
 * size) session cache so repeated runs — above all the statusline, which
 * re-runs this every few seconds — only touch transcripts that changed.
 *
 * The returned sessions carry the aggregate summary WITHOUT the per-request
 * array: it is an aggregation detail no consumer reads, and omitting it on
 * both the cache-hit and fresh-parse paths keeps the two shapes identical.
 * Call `parseSessionFile` directly if you need the raw requests.
 *
 * @param {object} [options] forwarded to discoverSessionFiles
 * @param {boolean} [options.noCache=false] bypass the cache entirely
 * @param {object[]} [options.files] pre-discovered files; skips discovery
 * @param {string} [options.cachePath] cache file to use instead of the default
 */
function spansCutoff(session, cutoffMs) {
  return !!(session.startTime && session.startTime.getTime() < cutoffMs);
}

/**
 * Re-aggregate a fully parsed session keeping only requests at or after the
 * cutoff. Requests without a timestamp are kept — dropping data on a missing
 * field would be worse than slight over-counting.
 */
function trimToCutoff(session, cutoffMs) {
  const reqs = (session.requests || []).filter((r) => r.ts == null || r.ts >= cutoffMs);
  let firstTs = null;
  let lastTs = null;
  for (const r of reqs) {
    if (r.ts == null) continue;
    if (firstTs === null || r.ts < firstTs) firstTs = r.ts;
    if (lastTs === null || r.ts > lastTs) lastTs = r.ts;
  }
  const { totals, maxContextPerRequest, modelTotals, dayTotals } = sumRequests(reqs);
  return {
    sessionId: session.sessionId,
    filePath: session.filePath,
    projectDir: session.projectDir,
    startTime: firstTs !== null ? new Date(firstTs) : session.startTime,
    endTime: lastTs !== null ? new Date(lastTs) : session.endTime,
    requestCount: reqs.length,
    totals,
    maxContextPerRequest,
    model: session.model,
    ...(modelTotals ? { modelTotals } : {}),
    ...(dayTotals ? { dayTotals } : {}),
    gatewayObserved: session.gatewayObserved,
    compactions: session.compactions,
  };
}

/** Attach the summary trimmed to `sinceMs` when the fully parsed session spans it. */
function withSinceTrim(summary, full, sinceMs) {
  if (sinceMs !== null && spansCutoff(full, sinceMs)) {
    summary.sinceTrim = { since: sinceMs, session: trimToCutoff(full, sinceMs) };
  }
  return summary;
}

export async function parseAllSessions(options = {}) {
  // `options.files` is a list already discovered in discoverSessionFiles's
  // shape (Cowork lives outside ~/.claude/projects); `options.cachePath` keeps
  // such a source's entries out of the main session cache.
  const files = options.files ?? await discoverSessionFiles(options);
  const concurrency = 10;
  const results = [];
  const useCache = !options.noCache;
  const cache = useCache ? loadCache(options.cachePath) : { entries: {} };
  // `misses` counts entries added to the cache; `saved` is how many of them are on disk.
  const prog = { cache, path: options.cachePath, misses: 0, saved: 0 };
  let lastSaveAt = Date.now();
  if (useCache) pendingCache = prog;
  // The file-level mtime filter (discoverSessionFiles) is only a cheap
  // pre-selection: a session started months ago but touched today passes it,
  // and its old requests would pollute every aggregate in the window. Any
  // session whose startTime precedes the cutoff is re-aggregated from its
  // per-request timestamps. The trimmed summary is NOT cached — the cache
  // stores the window-independent full parse.
  const days = options.days ?? 30;
  const cutoffMs = Date.now() - days * 24 * 60 * 60 * 1000;
  // A second, fixed cutoff the caller will ask about next (sessionsSince). A
  // file that has to be read here anyway is trimmed to it in the same pass.
  const sinceMs = Number.isFinite(options.sinceMs) ? options.sinceMs : null;

  for (let i = 0; i < files.length; i += concurrency) {
    const batch = files.slice(i, i + concurrency);
    const parsed = await Promise.all(
      batch.map(async (f) => {
        try {
          const summary = await parseOne(f);
          const runs = await subagentRuns(f);
          if (runs.length) summary.subagentRuns = runs;
          if (summary.sinceTrim) {
            const since = runs.filter((r) => r.endTime.getTime() >= sinceMs);
            if (since.length) summary.sinceTrim.session.subagentRuns = since;
          }
          return summary;
        } catch {
          return null;
        }
      }),
    );
    results.push(...parsed.filter(Boolean));
    // A cold machine can spend longer than the statusline budget here; saving
    // as it goes keeps the progress when the process is cut off.
    if (useCache && prog.misses > prog.saved && Date.now() - lastSaveAt >= PROGRESS_SAVE_MS) {
      prog.saved = prog.misses;
      lastSaveAt = Date.now();
      saveCache(cache, options.cachePath);
    }
  }

  if (useCache && prog.misses > prog.saved) {
    prog.saved = prog.misses;
    saveCache(cache, options.cachePath);
  }
  if (pendingCache === prog) pendingCache = null;

  return results.filter((s) => s.requestCount > 0);

  /**
   * What a session's subagents spent, one entry per run with its own model so
   * each is priced at its own rate. They ride on the session instead of being
   * sessions themselves: the money counts, while the session count, context
   * peaks and spike baselines keep describing conversations. A run is counted
   * whole in the period it ended in; it lasts minutes, so it is not trimmed.
   */
  async function subagentRuns(f) {
    const runs = [];
    for (const a of f.subagentFiles || []) {
      try {
        let run = useCache ? getCached(cache, a) : null;
        if (!run) {
          run = await parseSessionFile(a.path);
          if (useCache) {
            putCached(cache, a, run);
            prog.misses++;
          }
        }
        if (!run.requestCount || !run.endTime || run.endTime.getTime() < cutoffMs) continue;
        // `agent` names the run for the usage ledger; `startTime` and `dayTotals`
        // let the cost side price it at the rates of the days it ran (#15).
        runs.push({ model: run.model, totals: run.totals, requestCount: run.requestCount, endTime: run.endTime,
          agent: basename(a.path, '.jsonl'), startTime: run.startTime,
          ...(run.modelTotals ? { modelTotals: run.modelTotals } : {}),
          ...(run.dayTotals ? { dayTotals: run.dayTotals } : {}) });
      } catch {
        continue;
      }
    }
    return runs;
  }

  async function parseOne(f) {
    if (useCache) {
      const hit = getCached(cache, f);
      if (hit) {
        if (!spansCutoff(hit, cutoffMs)) {
          const since = sinceMs !== null && spansCutoff(hit, sinceMs) ? getCachedSince(cache, f, sinceMs) : null;
          if (since) hit.sinceTrim = { since: sinceMs, session: since };
          return hit;
        }
        // Boundary session from cache: the cached summary has no
        // per-request data, so re-read the file to trim it.
        const full = await parseSessionFile(f.path);
        full.projectDir = f.projectDir;
        return withSinceTrim(trimToCutoff(full, cutoffMs), full, sinceMs);
      }
    }
    const session = await parseSessionFile(f.path);
    session.projectDir = f.projectDir;
    if (useCache) {
      putCached(cache, f, session);
      prog.misses++;
    }
    const { requests, ...whole } = session;
    const summary = spansCutoff(session, cutoffMs) ? trimToCutoff(session, cutoffMs) : whole;
    withSinceTrim(summary, session, sinceMs);
    if (useCache && summary.sinceTrim) putCachedSince(cache, f, sinceMs, summary.sinceTrim.session);
    return summary;
  }
}

/**
 * The same sessions counted from `sinceMs` on: a session that started before
 * it is re-aggregated from its per-request timestamps, and one that ended
 * before it is dropped. A calendar-month total needs this, because a session
 * left open across midnight on the 1st otherwise brings last month's requests
 * with it.
 *
 * `sinceMs` is fixed for as long as the caller's period lasts, so the trimmed
 * summary is cached next to the full one and the statusline re-reads a
 * boundary transcript once, not on every refresh.
 *
 * @param {Array} sessions parseAllSessions result
 * @param {number} sinceMs epoch ms
 */
export async function sessionsSince(sessions, sinceMs, { noCache = false } = {}) {
  const out = [];
  let cache = null;
  let stored = 0;
  for (const s of sessions || []) {
    if (!s || !s.endTime || s.endTime.getTime() < sinceMs) continue;
    if (!spansCutoff(s, sinceMs)) { out.push(s); continue; }
    if (s.sinceTrim && s.sinceTrim.since === sinceMs) {
      if (s.sinceTrim.session.requestCount > 0) out.push(s.sinceTrim.session);
      continue;
    }
    try {
      const st = await stat(s.filePath);
      const file = { path: s.filePath, projectDir: s.projectDir, mtime: st.mtimeMs, size: st.size };
      if (!noCache) cache = cache || loadCache();
      let trimmed = noCache ? null : getCachedSince(cache, file, sinceMs);
      if (!trimmed) {
        const full = await parseSessionFile(s.filePath);
        full.projectDir = s.projectDir;
        trimmed = trimToCutoff(full, sinceMs);
        if (!noCache && putCachedSince(cache, file, sinceMs, trimmed)) stored++;
      }
      const runs = (s.subagentRuns || []).filter((r) => r.endTime.getTime() >= sinceMs);
      if (runs.length) trimmed.subagentRuns = runs;
      if (trimmed.requestCount > 0) out.push(trimmed);
    } catch {
      // Unreadable now (deleted or rotated since the scan): leave it out rather
      // than count its whole history into this period.
    }
  }
  if (stored > 0) saveCache(cache);
  return out;
}
