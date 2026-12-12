/**
 * Subagents that are running right now, for the statusline's leading chip and
 * for `sprag bar`. Both count by the same rule.
 *
 * Claude Code keeps one transcript per subagent run beside the session's own:
 *   <projects>/<slug>/<sessionId>.jsonl                      the session
 *   <projects>/<slug>/<sessionId>/subagents/agent-<id>.jsonl  one per run
 *   <projects>/<slug>/<sessionId>/subagents/agent-<id>.meta.json
 *
 * Which signal says "finished" was measured on 418 real subagent transcripts
 * (2026-11-09), not guessed:
 *   - The last record of a finished run is usually NOT an assistant answer. Of
 *     the last 400 transcripts older than 10 minutes, 303 ended on a `user`
 *     tool_result (a SubagentHandback call returns one and the file stops
 *     there) and only 83 on an assistant `end_turn`. A "last record is the
 *     final answer" test would call most finished runs still running.
 *   - The sibling `agent-<id>.meta.json` carries `"finished": true` once the run
 *     ended. Of 418 transcripts, 391 had the key; the 2 being written at
 *     measurement time and 25 stale ones (24 older than 10 minutes, killed
 *     with their session) did not. The meta file is a few hundred bytes, so it
 *     is the cheapest and most reliable signal.
 *   - A run killed with its session never gets the key. The recent-modification
 *     window below is what keeps those from counting forever.
 *
 * How long a working run stays silent was measured on 487 transcripts
 * (2026-12-06). The window was 30 s until then, and a working run is silent for
 * longer than that during 32% of its running time (20% at 60 s, 10% at 120 s,
 * 2.4% at 300 s, counting silences up to 10 minutes as running). The silences
 * are long tool calls and waits for the model's first output, so the chip and
 * the bar's rows went out and came back while the run worked. Of the 15 runs
 * whose meta file never got `finished`, 7 end on a user record whose text
 * starts with `[Request interrupted by user`, 5 on a tool result
 * `Exit code 137` (killed with their session), 2 stop mid-flight and 1 was
 * running at measurement time.
 * So a run is "running" when its meta file does not say `finished`, its
 * transcript was modified within 10 minutes and its newest user or assistant
 * record is not that interrupt marker. What the wider window costs: a run that
 * dies with no marker in a session that lives on is shown for up to 10 minutes.
 *
 * This is the statusline path, re-run every few seconds, so the cost is one
 * readdir and one stat per transcript, a meta read for the ones written within
 * the window and one tail read (16 KiB) for each of those that is unfinished.
 * Nothing parses a whole file.
 *
 * `sprag bar --json --detail` also lists the runs that ended within the last
 * minute (ENDED_WINDOW_MS, endedSubagents). A run writes its final report as its
 * last record and then drops out of the running list at once, so without this
 * list a screen that polls every few seconds could never show that report. The
 * same two signals decide "ended" (meta `finished`, or the interrupt marker),
 * and a run whose meta says `finished` still costs no tail read.
 */

import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { modelFamily } from './savings-ledger.js';

/**
 * A run silent for longer than this is treated as gone. A live run writes a
 * record per model turn and per tool result, but a long tool call (a test suite,
 * a render) or a slow first answer writes nothing until it returns; see the
 * measurement above for why this is minutes and not seconds.
 */
export const RUNNING_WINDOW_MS = 10 * 60_000;
/** Most runs whose model is named in the chip. */
export const MAX_FILES = 5;
/**
 * A run that ended this long ago or less is still listed by endedSubagents(). One
 * minute covers several polls of the bar, which redraws every few seconds, and
 * keeps the list to the runs whose report the user has not had time to read.
 */
export const ENDED_WINDOW_MS = 60_000;
const TAIL_BYTES = 16 * 1024;
/** Longest family name shown, as in the session chip. */
const FAMILY_MAX = 14;
const INTERRUPT_MARK = '[Request interrupted by user';

/**
 * The final bytes of a transcript as text, and whether the read began inside a
 * line. Read once per run: the interrupt check and the model both come from it.
 * An unreadable file gives empty text.
 */
function readTail(file, size) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    const got = readSync(fd, buf, 0, len, size - len);
    return { text: buf.toString('utf8', 0, got), cut: size - len > 0 };
  } catch {
    return { text: '', cut: false };
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* nothing to release */ }
    }
  }
}

/** The model id named last in a tail, or null. */
function modelIn(text) {
  const hits = [...text.matchAll(/"model":"([^"]+)"/g)];
  return hits.length ? hits[hits.length - 1][1] : null;
}

/** The string a meta field holds, trimmed, or null when it is missing, not a string or blank. */
function metaText(v) {
  if (typeof v !== 'string') return null;
  const text = v.trim();
  return text === '' ? null : text;
}

/** The parsed meta file, or null when it is unreadable or not an object. Unreadable or absent counts as running. */
function readMeta(metaFile) {
  try {
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
    return meta && typeof meta === 'object' ? meta : null;
  } catch {
    return null;
  }
}

/**
 * True when the newest user or assistant record in a tail is the marker Claude
 * Code writes when the user interrupts: the run ended there and its meta file
 * will never say so. A line that does not parse is passed over.
 */
function endedByInterrupt({ text, cut }) {
  const lines = text.split('\n');
  // A read that did not start at byte 0 begins inside a line.
  if (cut) lines.shift();
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || !(line.includes('"type":"user"') || line.includes('"type":"assistant"'))) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!entry || (entry.type !== 'user' && entry.type !== 'assistant')) continue;
    if (entry.type !== 'user') return false;
    const content = entry.message?.content;
    if (typeof content === 'string') return content.startsWith(INTERRUPT_MARK);
    if (Array.isArray(content)) {
      const first = content.find((item) => item?.type === 'text');
      return typeof first?.text === 'string' && first.text.startsWith(INTERRUPT_MARK);
    }
    return false;
  }
  return false;
}

/**
 * Every run of the session written within `windowMs`, newest written first (ties
 * by id), each marked `ended` and carrying the tail that was read to decide. A run
 * whose meta file says `finished` is ended without a tail read (`tail: ''`); for
 * any other the tail is read and the interrupt marker decides. [] when the path is
 * not a transcript or the folder is missing.
 */
function scanRuns(transcriptPath, now, windowMs) {
  if (typeof transcriptPath !== 'string' || !transcriptPath.endsWith('.jsonl')) return [];
  const dir = join(transcriptPath.slice(0, -'.jsonl'.length), 'subagents');
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const runs = [];
  for (const name of names) {
    if (!name.startsWith('agent-') || !name.endsWith('.jsonl')) continue;
    const file = join(dir, name);
    let st;
    try { st = statSync(file); } catch { continue; }
    if (now - st.mtimeMs > windowMs) continue;
    const meta = readMeta(file.slice(0, -'.jsonl'.length) + '.meta.json');
    const finished = meta?.finished === true;
    const tail = finished ? { text: '', cut: false } : readTail(file, st.size);
    runs.push({
      id: name.slice('agent-'.length, -'.jsonl'.length),
      file,
      mtimeMs: st.mtimeMs,
      type: metaText(meta?.agentType),
      description: metaText(meta?.description),
      tail: tail.text,
      ended: finished || endedByInterrupt(tail),
    });
  }
  return runs.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The runs of scanRuns() that still work, in the same order. */
function liveRuns(transcriptPath, now, windowMs) {
  return scanRuns(transcriptPath, now, windowMs).filter((run) => !run.ended);
}

/**
 * The subagents of the session behind `transcriptPath` that are still working,
 * as the statusline chip shows them: how many, and the model families of the
 * newest few.
 *
 * @param {string|null} transcriptPath the statusline payload's `transcript_path`
 * @param {{ now?: number, windowMs?: number, maxFiles?: number }} [o]
 * @returns {{ count: number, families: Array<{ family: string, runs: number }> }|null}
 *   null when nothing is running (the common case) or the directory is missing
 */
export function runningSubagents(transcriptPath, { now = Date.now(), windowMs = RUNNING_WINDOW_MS, maxFiles = MAX_FILES } = {}) {
  const live = liveRuns(transcriptPath, now, windowMs);
  if (live.length === 0) return null;
  const byFamily = new Map();
  for (const run of live.slice(0, maxFiles)) {
    const model = modelIn(run.tail);
    if (!model) continue;
    const fam = modelFamily(model);
    const name = fam.length > FAMILY_MAX ? `${fam.slice(0, FAMILY_MAX - 1)}…` : fam;
    byFamily.set(name, (byFamily.get(name) || 0) + 1);
  }
  const families = [...byFamily.entries()]
    .map(([family, runs]) => ({ family, runs }))
    .sort((a, b) => b.runs - a.runs || a.family.localeCompare(b.family));
  return { count: live.length, families };
}

/**
 * The same runs one by one, for `sprag bar`: which run, what it was asked to do
 * and when it last wrote.
 * @returns {Array<{ id: string, file: string, mtimeMs: number, type: string|null, description: string|null }>}
 *   newest written first (mtimeMs descending, ties by id ascending); [] when nothing runs or the folder is missing
 */
export function workingSubagents(transcriptPath, { now = Date.now(), windowMs = RUNNING_WINDOW_MS } = {}) {
  return liveRuns(transcriptPath, now, windowMs).map(({ tail, ended, ...run }) => run);
}

/**
 * The runs that ended within the last minute, for `sprag bar --json --detail`: the
 * run's last write is when it ended, and its final report is that last record.
 * They are not counted as running anywhere.
 * @returns {Array<{ id: string, file: string, mtimeMs: number, type: string|null, description: string|null }>}
 *   same shape and order as workingSubagents(); [] when none ended or the folder is missing
 */
export function endedSubagents(transcriptPath, { now = Date.now(), windowMs = ENDED_WINDOW_MS } = {}) {
  return scanRuns(transcriptPath, now, windowMs).filter((run) => run.ended).map(({ tail, ended, ...run }) => run);
}
