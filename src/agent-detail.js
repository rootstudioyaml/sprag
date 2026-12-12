/**
 * What a Claude Code session is working on, for `sprag bar --json --detail`: the
 * request the user typed, the last text the agent wrote back and its recent tool
 * calls, read from the end of the session transcript.
 *
 * Nothing parses a whole transcript: the tail is read, and a request that is not
 * in the tail is looked for further back in 4 MiB chunks, newest first, parsing
 * only the lines that can hold one. The transcript is an internal Claude Code
 * file, so every read is defensive and none throws. The user's own prompts pass
 * through here, so nothing is logged; the caller decides what it keeps.
 */

import { basename } from 'node:path';
import { openSync, readSync, closeSync, fstatSync } from 'node:fs';

const TRANSCRIPT_TAIL = 256 * 1024;
/** Bytes scanned backwards for a request the tail does not hold, when no earlier snapshot says where to stop. */
export const DEEP_LIMIT = 64 * 1024 * 1024;
const DEEP_CHUNK = 4 * 1024 * 1024;
/** A scan that resumes from an earlier snapshot starts this far before the size it saw: that snapshot may have caught a line half written. */
const RESUME_OVERLAP = 64 * 1024;
const TEXT_MAX = 400;
const TARGET_MAX = 80;
const RECENT_MAX = 12;

/** Blocks the harness injects into a user message; they are not what the user typed. */
const WRAPPER_TAGS = [
  'system-reminder', 'command-name', 'command-message', 'command-args',
  'local-command-stdout', 'local-command-stderr', 'local-command-caveat',
  'task-notification', 'user-prompt-submit-hook', 'pasted_content', 'agent-message', 'teammate-message',
];
const WRAPPER_RE = new RegExp(`<(${WRAPPER_TAGS.join('|')})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>`, 'g');

/** Collapse whitespace runs and cut to `max` code points, ending a cut text with `…`. */
export function tidy(text, max) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : flat;
}

const str = (v) => (typeof v === 'string' ? v : '');
const hostOf = (url) => {
  try { return new URL(url).host || url; } catch { return url; }
};

/**
 * A short label for what a tool call is acting on. '' when there is nothing
 * useful to show, for an unknown tool or an input of an unexpected shape.
 */
export function toolTarget(name, input) {
  if (!input || typeof input !== 'object') return '';
  let target = '';
  switch (name) {
    case 'Bash':
      target = str(input.description) || str(input.command);
      break;
    case 'Read':
    case 'Edit':
    case 'Write':
    case 'NotebookEdit': {
      const path = str(input.file_path) || str(input.notebook_path);
      target = path ? basename(path) : '';
      break;
    }
    case 'Grep':
    case 'Glob':
      target = str(input.pattern);
      break;
    case 'Agent':
    case 'Task': {
      const description = str(input.description);
      const type = str(input.subagent_type);
      target = type ? `${description} (${type})` : description;
      break;
    }
    case 'WebSearch':
      target = str(input.query);
      break;
    case 'WebFetch':
      target = hostOf(str(input.url));
      break;
    case 'Skill':
      target = str(input.skill);
      break;
    case 'SubagentHandback':
      // A subagent's report is this call's message, not a text block.
      target = str(input.message);
      break;
    default:
      return '';
  }
  return tidy(target, TARGET_MAX);
}

const atOf = (entry) => {
  const ms = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

const contentOf = (entry) => entry?.message?.content;

/**
 * What the user typed, from a line that can carry it: a `user` line, or the
 * `queue-operation` line Claude Code writes for a message sent while the agent
 * was working (the matching `remove` line repeats it and does not count).
 * null for tool results, meta lines, context-compaction summaries and messages
 * that hold nothing but harness wrappers.
 */
function promptOf(entry) {
  let text;
  if (entry.type === 'queue-operation') {
    if (entry.operation !== 'enqueue' || typeof entry.content !== 'string') return null;
    text = entry.content;
  } else if (entry.type === 'user') {
    if (entry.isMeta === true || entry.isCompactSummary === true || entry.isVisibleInTranscriptOnly === true) return null;
    const content = contentOf(entry);
    if (typeof content === 'string') {
      text = content;
    } else if (Array.isArray(content)) {
      if (content.some((item) => item?.type === 'tool_result')) return null;
      text = content.filter((item) => item?.type === 'text' && typeof item.text === 'string').map((item) => item.text).join('\n');
    } else {
      return null;
    }
  } else {
    return null;
  }
  const clean = tidy(text.replace(WRAPPER_RE, ' '), TEXT_MAX);
  return clean === '' ? null : clean;
}

function newestPrompt(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const text = promptOf(entries[i]);
    if (text !== null) return { text, at: atOf(entries[i]) };
  }
  return null;
}

/**
 * The line Claude Code puts before a message the parent sent to a subagent that
 * was already running or had finished (SendMessage). Checked against Claude Code
 * 2.1.319 on 2026-12-12: in 256 subagent transcripts all 63 follow-up messages
 * were `isMeta: true` user records with a string content of the form
 * `The coordinator sent a message while you were working:\n<body>`. The only
 * other user records that are not the first line were 10 interrupt markers. This
 * is an internal format and may change; when it stops matching, a follow-up is
 * simply not seen and the run shows the first task it was given.
 */
const COORDINATOR_RE = /^The coordinator sent a message[^\n]*(?:\n|$)/;
const INTERRUPT_MARK = '[Request interrupted by user';

/** The text of a user message: its string content, or its text items joined by a newline. null when it has neither. */
function userText(entry) {
  const content = contentOf(entry);
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((item) => item?.type === 'text' && typeof item.text === 'string').map((item) => item.text).join('\n');
  return null;
}

/**
 * What a user record of a subagent transcript tells the run to do: its first
 * record (the task), or the message the parent sent later (a meta record that
 * starts with the coordinator line, `followUp: true`). null for tool results, the
 * interrupt marker and every other meta record (system reminders, notifications,
 * image notes).
 */
function instructionOf(entry) {
  if (!entry || entry.type !== 'user') return null;
  const content = contentOf(entry);
  if (Array.isArray(content) && content.some((item) => item?.type === 'tool_result')) return null;
  if (entry.isMeta === true) {
    const text = userText(entry);
    if (text === null || !COORDINATOR_RE.test(text)) return null;
    const body = tidy(text.replace(COORDINATOR_RE, '').replace(WRAPPER_RE, ' '), TEXT_MAX);
    return body === '' ? null : { text: body, followUp: true };
  }
  const text = promptOf(entry);
  if (text === null || text.startsWith(INTERRUPT_MARK)) return null;
  return { text, followUp: false };
}

/** The text of an assistant record's text items, joined by a newline, or null when it has none. */
function textOf(e) {
  if (e.type !== 'assistant' || !Array.isArray(contentOf(e))) return null;
  const texts = contentOf(e).filter((item) => item?.type === 'text' && typeof item.text === 'string' && item.text.trim() !== '').map((item) => item.text);
  return texts.length ? texts.join('\n') : null;
}

function newestReply(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const text = textOf(entries[i]);
    if (text !== null) return { text: tidy(text, TEXT_MAX), at: atOf(entries[i]) };
  }
  return null;
}

/**
 * A subagent's newest answer. It hands its report back through a
 * `SubagentHandback` tool call, so the message of that call counts as a reply:
 * the session-style text reply would stay null. The newest record that holds
 * either wins, and within one record the report wins over its text.
 */
function newestReport(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type !== 'assistant' || !Array.isArray(contentOf(e))) continue;
    const reports = contentOf(e).filter((item) => item?.type === 'tool_use' && item.name === 'SubagentHandback' && typeof item.input?.message === 'string' && item.input.message.trim() !== '');
    if (reports.length) return { text: tidy(reports[reports.length - 1].input.message, TEXT_MAX), at: atOf(e) };
    const text = textOf(e);
    if (text !== null) return { text: tidy(text, TEXT_MAX), at: atOf(e) };
  }
  return null;
}

function recentCalls(entries) {
  const done = new Set();
  const calls = [];
  for (const e of entries) {
    const content = contentOf(e);
    if (!Array.isArray(content)) continue;
    for (const item of content) {
      if (e.type === 'user' && item?.type === 'tool_result' && typeof item.tool_use_id === 'string') done.add(item.tool_use_id);
      if (e.type === 'assistant' && item?.type === 'tool_use' && typeof item.name === 'string') {
        calls.push({ id: item.id, at: atOf(e), tool: item.name, target: toolTarget(item.name, item.input) });
      }
    }
  }
  return calls.slice(-RECENT_MAX).map(({ id, ...call }) => ({ ...call, pending: !done.has(id) }));
}

function readRange(fd, start, length) {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const n = readSync(fd, buf, got, length - got, start + got);
    if (n <= 0) break;
    got += n;
  }
  return got === length ? buf : buf.subarray(0, got);
}

/**
 * The newest entry `pick` accepts in bytes [lo, hi) of the file, looking at the
 * newest 4 MiB first. `want(line)` says from the raw text whether a line can be
 * the one wanted, so only those are parsed; `pick(entry)` returns the object to
 * report or null. The result is that object with the entry's `at` added. A line
 * split by a chunk edge is completed by carrying its start over to the older
 * chunk. `hi` must be the end of a line; `lo` may fall inside one, and that cut
 * line is skipped.
 */
function scanBack(fd, lo, hi, chunkBytes, { want, pick }) {
  let end = hi;
  let carry = Buffer.alloc(0);
  while (end > lo) {
    const start = Math.max(lo, end - chunkBytes);
    let buf = Buffer.concat([readRange(fd, start, end - start), carry]);
    carry = Buffer.alloc(0);
    if (start > lo) {
      // The first line of this chunk began in an older one: hold it back.
      const nl = buf.indexOf(0x0a);
      if (nl === -1) { carry = buf; end = start; continue; }
      carry = buf.subarray(0, nl);
      buf = buf.subarray(nl + 1);
    }
    const lines = buf.toString('utf8').split('\n');
    // At `lo` the first line is whole only when lo is the start of the file.
    if (start === lo && lo > 0) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line || !want(line)) continue;
      try {
        const entry = JSON.parse(line);
        if (!entry || typeof entry !== 'object') continue;
        const picked = pick(entry);
        if (picked !== null) return { ...picked, at: atOf(entry) };
      } catch { /* partial or foreign line */ }
    }
    end = start;
  }
  return null;
}

/** What the session transcript's look back wants: a typed prompt of the main thread. */
const SESSION_SCAN = {
  want: (line) => line.includes('"type":"user"') || line.includes('"type":"queue-operation"'),
  pick: (entry) => {
    if (entry.isSidechain === true) return null;
    const text = promptOf(entry);
    return text === null ? null : { text };
  },
};

/**
 * What a subagent transcript's look back wants: an instruction, the task or a
 * follow-up. Every line of a subagent transcript is its own (`isSidechain: true`),
 * so nothing is filtered on that. Most user lines are large tool results, and a
 * JSON string value writes its quotes as `\"`, so the plain `"tool_use_id":"` text
 * occurs only in a tool result's own line and those lines are not parsed.
 */
const AGENT_SCAN = {
  want: (line) => line.includes('"type":"user"') && !line.includes('"tool_use_id":"'),
  pick: instructionOf,
};

/**
 * Where to look for what the tail does not hold, and what an earlier snapshot
 * already covered: [lo, hi) of the older region, scanned with `scan`. `resumable`
 * says `known` can stand in for a scan that finds nothing.
 */
function lookBack(fd, tail, tailStart, size, { known, chunkBytes, deepLimit }, scan) {
  // The tail starts inside a line; that line's head is part of the older region.
  const firstNl = tail.indexOf(0x0a);
  const hi = firstNl === -1 ? size : tailStart + firstNl + 1;
  const resumable = !!known && Number.isFinite(known.size) && known.size <= size;
  const lo = resumable ? Math.max(0, known.size - RESUME_OVERLAP) : Math.max(0, tailStart - deepLimit);
  return { found: lo < hi ? scanBack(fd, lo, hi, chunkBytes, scan) : null, resumable };
}

/**
 * The two lines Claude Code writes to name a session in its own picker: the last
 * typed prompt (`last-prompt`, rewritten every turn) and a title it makes from the
 * opening topic (`ai-title`, absent in a brand new session). Only the last
 * `tailBytes` are read, and a line is parsed only when it carries one of the two
 * type markers; the newest of each wins. Never throws.
 *
 * @returns {{ lastPrompt: string|null, aiTitle: string|null }}
 */
export function sessionTitleHints({ transcript, tailBytes = TRANSCRIPT_TAIL } = {}) {
  const out = { lastPrompt: null, aiTitle: null };
  if (typeof transcript !== 'string' || transcript === '') return out;
  let fd;
  try {
    fd = openSync(transcript, 'r');
    const size = fstatSync(fd).size;
    if (size <= 0) return out;
    const tailStart = Math.max(0, size - tailBytes);
    const lines = readRange(fd, tailStart, size - tailStart).toString('utf8').split('\n');
    if (tailStart > 0) lines.shift();
    for (const line of lines) {
      const isPrompt = line.includes('"type":"last-prompt"');
      const isTitle = !isPrompt && line.includes('"type":"ai-title"');
      if (!isPrompt && !isTitle) continue;
      try {
        const entry = JSON.parse(line);
        if (!entry || typeof entry !== 'object') continue;
        if (isPrompt && entry.type === 'last-prompt' && typeof entry.lastPrompt === 'string') out.lastPrompt = entry.lastPrompt;
        if (isTitle && entry.type === 'ai-title' && typeof entry.aiTitle === 'string') out.aiTitle = entry.aiTitle;
      } catch { /* partial or foreign line */ }
    }
    return out;
  } catch {
    return { lastPrompt: null, aiTitle: null };
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* nothing to release */ }
    }
  }
}

/**
 * The newest typed request, the newest text reply and the last 12 tool calls of
 * a transcript. Never throws.
 *
 * Reply and tool calls come from the last `tailBytes`. A request can be older
 * than that (a long run of tool results follows it), so it is looked for further
 * back. `known` is what an earlier snapshot of the same file found, as
 * `{ size, prompt }`: only the bytes written since then are scanned, and the
 * earlier prompt stands when they hold none. Without it the scan goes back up
 * to 64 MiB. `size` in the result is the file size this call saw, for the
 * caller to keep as the next `known`.
 *
 * @returns {{ prompt: { text: string, at: number|null }|null, reply: { text: string, at: number|null }|null,
 *             recent: Array<{ at: number|null, tool: string, target: string, pending: boolean }>, size: number|null }}
 */
export function sessionDetail({
  transcript, tailBytes = TRANSCRIPT_TAIL, known = null, chunkBytes = DEEP_CHUNK, deepLimit = DEEP_LIMIT,
}) {
  const empty = { prompt: null, reply: null, recent: [], size: null };
  if (typeof transcript !== 'string' || transcript === '') return empty;
  let fd;
  try {
    fd = openSync(transcript, 'r');
    const size = fstatSync(fd).size;
    if (size <= 0) return empty;
    const tailStart = Math.max(0, size - tailBytes);
    const tail = readRange(fd, tailStart, size - tailStart);
    const entries = [];
    let lines = tail.toString('utf8').split('\n');
    if (tailStart > 0) lines.shift();
    for (const line of lines) {
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        if (entry && typeof entry === 'object' && entry.isSidechain !== true) entries.push(entry);
      } catch { /* partial or foreign line */ }
    }
    let prompt = newestPrompt(entries);
    if (!prompt && tailStart > 0) {
      const { found, resumable } = lookBack(fd, tail, tailStart, size, { known, chunkBytes, deepLimit }, SESSION_SCAN);
      prompt = found;
      if (!prompt && resumable) prompt = known.prompt ?? null;
    }
    return { prompt, reply: newestReply(entries), recent: recentCalls(entries), size };
  } catch {
    return empty;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* nothing to release */ }
    }
  }
}

/** Bytes read from the start of a subagent transcript for its first record, the task it was given. */
const AGENT_HEAD = 64 * 1024;
/**
 * Tail read for a subagent's reply and tool calls. Measured 2026-12-06 on the 150
 * newest subagent transcripts: a 256 KiB tail held a median of 5 tool calls and a
 * 64 KiB tail 1, because hook attachment records sit between the calls.
 */
const AGENT_TAIL = 512 * 1024;

/**
 * What a subagent run was asked to do and is doing: the newest instruction it
 * received, its newest report or text reply, the last 12 tool calls and the model
 * of its newest turn. Every line of a subagent transcript is its own, so
 * `isSidechain` is not filtered here. Never throws.
 *
 * The instruction is the first record of the transcript (the task) until the
 * parent sends a follow-up with SendMessage; then it is that message, and
 * `resumedAt` is when it arrived. `startedAt` stays the time of the first record.
 * The first record is read from the head. The newest instruction is looked for in
 * the last `tailBytes`, and further back when the tail has none, as sessionDetail
 * does. `known` is what an earlier snapshot of the same file found, as
 * `{ size, prompt }` with the `instruction` it returned as `prompt`: only the bytes
 * written since then are scanned and the earlier instruction stands when they hold
 * none. Without it the scan goes back up to 64 MiB. `size` in the result is the
 * file size this call saw, for the caller to keep as the next `known`.
 *
 * The reply is the message of a `SubagentHandback` call (how a subagent reports)
 * or else its newest text. `ended` says the run has finished, so none of its
 * calls is still in flight and every `recent` entry is `pending: false`.
 *
 * @returns {{ prompt: { text: string, at: number|null }|null, reply: { text: string, at: number|null }|null,
 *             recent: Array<{ at: number|null, tool: string, target: string, pending: boolean }>,
 *             model: string|null, startedAt: number|null, resumedAt: number|null,
 *             instruction: { text: string, at: number|null, followUp: boolean }|null, size: number|null }}
 */
export function subagentDetail({
  transcript, tailBytes = AGENT_TAIL, headBytes = AGENT_HEAD, known = null, chunkBytes = DEEP_CHUNK, deepLimit = DEEP_LIMIT, ended = false,
} = {}) {
  const empty = { prompt: null, reply: null, recent: [], model: null, startedAt: null, resumedAt: null, instruction: null, size: null };
  if (typeof transcript !== 'string' || transcript === '') return empty;
  let fd;
  try {
    fd = openSync(transcript, 'r');
    const size = fstatSync(fd).size;
    if (size <= 0) return empty;
    const out = { ...empty, size };

    let startedAt = null;
    let firstPrompt = null;
    const head = readRange(fd, 0, Math.min(size, headBytes));
    const nl = head.indexOf(0x0a);
    // A first line that does not end inside what was read is cut: there is no first record.
    if (nl !== -1 || head.length >= size) {
      try {
        const entry = JSON.parse(head.toString('utf8', 0, nl === -1 ? head.length : nl));
        if (entry && typeof entry === 'object') {
          startedAt = atOf(entry);
          const text = promptOf(entry);
          firstPrompt = text === null ? null : { text, at: startedAt };
        }
      } catch { /* a first line that is not JSON */ }
    }

    const tailStart = Math.max(0, size - tailBytes);
    const tail = readRange(fd, tailStart, size - tailStart);
    const lines = tail.toString('utf8').split('\n');
    if (tailStart > 0) lines.shift();
    const entries = [];
    for (const line of lines) {
      // Request logs are the largest records and say nothing about the run's own turns.
      if (!line || line.startsWith('{"type":"api-request')) continue;
      try {
        const entry = JSON.parse(line);
        if (entry && typeof entry === 'object') entries.push(entry);
      } catch { /* partial or foreign line */ }
    }

    let latest = null;
    for (let i = entries.length - 1; i >= 0 && !latest; i--) {
      const found = instructionOf(entries[i]);
      if (found) latest = { ...found, at: atOf(entries[i]) };
    }
    if (!latest && tailStart > 0) {
      const { found, resumable } = lookBack(fd, tail, tailStart, size, { known, chunkBytes, deepLimit }, AGENT_SCAN);
      latest = found;
      if (!latest && resumable && known.prompt && typeof known.prompt.text === 'string') {
        latest = { text: known.prompt.text, at: Number.isFinite(known.prompt.at) ? known.prompt.at : null, followUp: known.prompt.followUp === true };
      }
    }
    if (!latest && firstPrompt) latest = { ...firstPrompt, followUp: false };

    const followUp = latest !== null && (latest.followUp === true
      || (firstPrompt !== null && !(latest.text === firstPrompt.text && latest.at === firstPrompt.at)));
    out.startedAt = startedAt;
    if (latest) {
      out.prompt = { text: latest.text, at: latest.at };
      out.resumedAt = followUp ? latest.at : null;
      out.instruction = { text: latest.text, at: latest.at, followUp };
    }
    out.reply = newestReport(entries);
    out.recent = recentCalls(entries);
    if (ended) out.recent = out.recent.map((c) => ({ ...c, pending: false }));
    for (let i = entries.length - 1; i >= 0; i--) {
      const model = entries[i].type === 'assistant' ? entries[i].message?.model : null;
      if (typeof model === 'string' && model !== '' && model !== '<synthetic>') { out.model = model; break; }
    }
    return out;
  } catch {
    return empty;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* nothing to release */ }
    }
  }
}
