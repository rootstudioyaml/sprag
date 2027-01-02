/**
 * delegation-verdict — judge a delegated run the moment it ends.
 *
 * Until now a failed delegation only showed up when route-scan read the logs
 * later, and "move the work up a tier when it fails" was a sentence in a rule.
 * The SubagentStop hook (`sprag delegate --subagent-stop`) reads the finished
 * run and looks for five signals, kept in this order:
 *
 *   cap, blocked, error   the run said so itself: the first line of its report is
 *                         the stop marker the delegation guard asks for
 *                         (STOP_MARKER_SECTION in delegation-guard.js)
 *   tools-failed          more than half of its tool results were errors, and at
 *                         least two of them
 *   truncated             the last assistant entry stopped on `max_tokens`, so the
 *                         report may be cut off
 *
 * The tool-error density rule-health uses (isFailedRun in route-scan.js) is not
 * a signal here. Over 532 local runs it flagged 30, and most of those had
 * finished their task: it divides by API calls, so parallel tool calls inflate
 * it. A rate over many runs can carry that noise; a notice about one run cannot.
 *
 * Every verdict goes to <dir>/delegation-verdicts.jsonl (counts and ids only,
 * never the prompt, the report or the description). A flagged run that the main
 * session started itself is also parked in <dir>/delegation-verdicts/, and the
 * next `sprag brief` hook of that session (PostToolUse or UserPromptSubmit)
 * hands the main model one notice about it. A nested run is logged only: the
 * main session never saw its report.
 *
 * The queue works like subagent-context.js: one file per entry, written as a
 * temp file and renamed into place, claimed by creating `<entry>.claim` with the
 * exclusive flag, which one process can win. `<agentId>.seen`, created the same
 * way, keeps one run from being recorded twice when its hook fires again.
 *
 * Nothing here blocks a subagent from stopping, and nothing throws into a hook.
 */

import {
  appendFileSync, closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, statSync,
  unlinkSync, utimesSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { userDataDir } from './paths.js';
import { loadConfig, saveConfig, userLanguage } from './config.js';
import { writeStateFile, writeViaTmp } from './state-file.js';
import { delegateEnabled, stopMarkerOf } from './delegation-guard.js';
import { delegationAgentStatus, modelFamily } from './delegation-agents.js';
import { modelRank } from './cost.js';
import { transcriptLines } from './transcript-lines.js';
import { collectSubagentRun } from './subagent-records.js';
import { debug } from './debug.js';

/** A notice older than this is about a report the session has long moved past. */
export const VERDICT_TTL_MS = 30 * 60 * 1000;
/** Newest entries kept in the queue. */
export const VERDICT_MAX = 50;

const DIR_NAME = 'delegation-verdicts';
const EVENTS_FILE = 'delegation-verdicts.jsonl';
const EVENTS_MAX_BYTES = 2 * 1024 * 1024;
const EVENTS_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DESCRIPTION_MAX = 60;

/** Same shape route-follow.js accepts. */
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
/** An agent id becomes a file name, so nothing else may pass. */
const AGENT_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const ENTRY_NAME = /^(\d{15})-\d+-[0-9a-f]{8}\.json$/;
const CLAIM_MARK = '.claim';
const SEEN_MARK = '.seen';

const queueDir = (dir) => join(dir, DIR_NAME);
const eventsPath = (dir) => join(dir, EVENTS_FILE);
const rmQuiet = (file) => { try { unlinkSync(file); } catch { /* already gone */ } };
const count = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
const textOrNull = (v) => (typeof v === 'string' && v ? v : null);

/** On unless the user turned it off, and only while the delegation guard is on. Independent of `sprag routing`. */
export function verdictEnabled(cfg = loadConfig()) {
  return delegateEnabled(cfg) && cfg?.delegateVerify !== false;
}

export function setVerdictEnabled(enabled) {
  saveConfig({ ...loadConfig(), delegateVerify: !!enabled });
  return !!enabled;
}

const REPORTED = ['cap', 'blocked', 'error'];

/**
 * @param {object} facts
 * @param {number} facts.toolResults tool_result blocks in the run
 * @param {number} facts.rawErrors   those that came back as errors (see scanTranscript)
 * @param {string|null} facts.reported the reason in the run's own stop marker
 * @param {boolean} facts.truncated
 * @returns {{ signals: string[], failed: boolean }}
 */
export function judgeRun({ toolResults = 0, rawErrors = 0, reported = null, truncated = false } = {}) {
  const signals = [];
  if (REPORTED.includes(reported)) signals.push(reported);
  if (rawErrors >= 2 && rawErrors / toolResults > 0.5) signals.push('tools-failed');
  if (truncated) signals.push('truncated');
  return { signals, failed: signals.length > 0 };
}

const HANDBACK_TOOL = 'SubagentHandback';

/**
 * Error results of calls that never ran: the user refused them, the work was
 * interrupted, or a message cut in. A classifier denial or a network error does
 * count, because that is what kept the run from working.
 */
const NOT_RUN_RE = /doesn't want to proceed|tool use was rejected|doesn't want to take this action|\[Tool call not completed|This call has not run/i;

function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join(' ');
}

/**
 * What the verdict needs from a subagent transcript, in one pass: tool result
 * counts, the report handed back through SubagentHandback, the closing
 * assistant text, and the `stop_reason` of the last assistant entry. Fields that
 * never appear stay null. Throws when the file cannot be read.
 *
 * `handback` and `lastText` are the report of the run's last turn only. A run
 * that is resumed keeps its transcript, so an earlier turn's hand-back, marker
 * included, is still in the file: more tool work after a report, or a new
 * message arriving (a resume comes in as a user entry with text, `isMeta` or
 * not), means that report was not the final one, and both fields start over.
 */
export async function scanTranscript(path) {
  const out = { toolResults: 0, rawErrors: 0, handback: null, lastText: null, stopReason: null };
  for await (const line of transcriptLines(path)) {
    if (!line.includes('"assistant"') && !line.includes('"user"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    // Request logs (`api-request-blob`) repeat the same blocks under another type.
    if (entry?.type !== 'assistant' && entry?.type !== 'user') continue;
    const content = entry.message?.content;
    const blocks = Array.isArray(content) ? content : [];
    if (entry.type === 'user') {
      let results = 0;
      for (const b of blocks) {
        if (b?.type !== 'tool_result') continue;
        results += 1;
        out.toolResults += 1;
        if (b.is_error === true && !NOT_RUN_RE.test(resultText(b.content))) out.rawErrors += 1;
      }
      const said = typeof content === 'string'
        ? content.trim() !== ''
        : blocks.some((b) => b?.type === 'text' && typeof b.text === 'string' && b.text.trim());
      if (results === 0 && said) { out.handback = null; out.lastText = null; }
      continue;
    }
    out.stopReason = entry.message?.stop_reason ?? null;
    for (const b of blocks) {
      if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) out.lastText = b.text;
      else if (b?.type !== 'tool_use') continue;
      else if (b.name === HANDBACK_TOOL && typeof b.input?.message === 'string') out.handback = b.input.message;
      else { out.handback = null; out.lastText = null; }
    }
  }
  return out;
}

// ── event log ────────────────────────────────────────────────────────────

/** Keep the last 30 days once the log passes 2 MB (the rule of route-follow.js). */
function trimEvents(dir, now) {
  const file = eventsPath(dir);
  if (statSync(file).size <= EVENTS_MAX_BYTES) return;
  const kept = readFileSync(file, 'utf8').split('\n').filter((line) => {
    if (!line) return false;
    try { return now - JSON.parse(line).at <= EVENTS_KEEP_MS; } catch { return false; }
  });
  writeStateFile(file, kept.length ? kept.join('\n') + '\n' : '');
}

function logVerdict(dir, entry, now) {
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(eventsPath(dir), JSON.stringify(entry) + '\n');
    trimEvents(dir, now);
  } catch (e) { debug('delegation-verdict:log', e); }
}

/**
 * Runs judged over the last `days`, and how many carried each signal. `blocked`
 * counts a run once whether it said so, its tool results did, or both.
 */
export function verdictStats({ days = 14, now = Date.now(), dir = userDataDir() } = {}) {
  const out = { runs: 0, failed: 0, cap: 0, blocked: 0, error: 0, truncated: 0 };
  let raw;
  try { raw = readFileSync(eventsPath(dir), 'utf8'); } catch { return out; }
  const since = now - days * DAY_MS;
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (!e || !Number.isFinite(e.at) || e.at < since) continue;
    const signals = Array.isArray(e.signals) ? e.signals : [];
    out.runs += 1;
    if (e.failed === true) out.failed += 1;
    if (signals.includes('blocked') || signals.includes('tools-failed')) out.blocked += 1;
    for (const s of ['cap', 'error', 'truncated']) if (signals.includes(s)) out[s] += 1;
  }
  return out;
}

// ── queue ────────────────────────────────────────────────────────────────

const list = (dir) => {
  try { return readdirSync(queueDir(dir)).sort(); } catch { return []; }
};

/** Entry, temp and claim files carry their time in the name; a `.seen` mark carries it as its mtime. */
function expired(dir, name, now) {
  if (name.endsWith(SEEN_MARK)) {
    try { return now - lstatSync(join(queueDir(dir), name)).mtimeMs > VERDICT_TTL_MS; } catch { return false; }
  }
  const m = /^(\d{15})-/.exec(name);
  return !m || now - Number(m[1]) > VERDICT_TTL_MS;
}

/** Delete expired files, then the oldest entries beyond the cap. */
function prune(dir, now) {
  const live = [];
  for (const name of list(dir)) {
    if (expired(dir, name, now)) rmQuiet(join(queueDir(dir), name));
    else if (ENTRY_NAME.test(name)) live.push(name);
  }
  for (const name of live.slice(0, Math.max(0, live.length - VERDICT_MAX))) rmQuiet(join(queueDir(dir), name));
}

/** True for the first process to record this run within the TTL. */
function claimRun(dir, agentId, now) {
  const file = join(queueDir(dir), `${agentId}${SEEN_MARK}`);
  try {
    mkdirSync(queueDir(dir), { recursive: true });
    closeSync(openSync(file, 'wx'));
  } catch (e) {
    if (e?.code !== 'EEXIST') debug('delegation-verdict:seen', e);
    return false;
  }
  try { utimesSync(file, now / 1000, now / 1000); } catch { /* the creation time serves as well */ }
  return true;
}

function readEntry(file) {
  try {
    const e = JSON.parse(readFileSync(file, 'utf8'));
    if (e && typeof e.session === 'string' && Array.isArray(e.signals) && Number.isFinite(e.at)) return e;
  } catch { /* unreadable reads as no entry */ }
  return null;
}

/** Park a flagged run for its session. True when written. */
export function enqueueVerdict(entry, { dir = userDataDir(), now = Date.now() } = {}) {
  try {
    if (!entry || typeof entry.session !== 'string' || !SESSION_ID_RE.test(entry.session)
      || !Array.isArray(entry.signals) || entry.signals.length === 0) return false;
    const at = Number.isFinite(entry.at) && entry.at >= 0 ? Math.floor(entry.at) : now;
    const body = {
      session: entry.session,
      at,
      agentId: textOrNull(entry.agentId),
      agentType: textOrNull(entry.agentType),
      description: textOrNull(entry.description),
      model: textOrNull(entry.model),
      calls: count(entry.calls),
      toolErrors: count(entry.toolErrors),
      toolResults: count(entry.toolResults),
      rawErrors: count(entry.rawErrors),
      signals: entry.signals,
      failed: true,
    };
    const base = queueDir(dir);
    mkdirSync(base, { recursive: true });
    const name = `${String(at).padStart(15, '0')}-${process.pid}-${randomBytes(4).toString('hex')}.json`;
    // The temp name keeps the time prefix, so prune never takes a write in flight for an expired file.
    writeViaTmp(join(base, `${name}.tmp`), join(base, name), JSON.stringify(body) + '\n');
    prune(dir, now);
    return true;
  } catch (e) {
    debug('delegation-verdict:enqueue', e);
    return false;
  }
}

/** Claim and return every live entry of this session, oldest first. An entry is returned once. */
export function takeVerdicts(sessionId, { dir = userDataDir(), now = Date.now() } = {}) {
  const out = [];
  try {
    if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) return out;
    for (const name of list(dir)) {
      if (!ENTRY_NAME.test(name)) continue;
      const file = join(queueDir(dir), name);
      if (expired(dir, name, now)) { rmQuiet(file); continue; }
      if (readEntry(file)?.session !== sessionId) continue;
      // The exclusive create is the claim. The claim file stays until the prune,
      // so a process that read the entry before it was deleted loses too.
      try { closeSync(openSync(`${file}${CLAIM_MARK}`, 'wx')); } catch { continue; }
      const mine = readEntry(file);
      if (!mine) continue;
      rmQuiet(file);
      out.push(mine);
    }
  } catch (e) { debug('delegation-verdict:take', e); }
  return out;
}

// ── SubagentStop ─────────────────────────────────────────────────────────

/**
 * SubagentStop entry: judge the run, log it, and park a notice when it was
 * flagged and the main session started it.
 *
 * @returns {Promise<{ failed: boolean, queued: boolean }|null>} null when nothing was recorded
 */
export async function recordVerdict(payload, { dir = userDataDir(), now = Date.now(), cfg } = {}) {
  try {
    if (!verdictEnabled(cfg ?? loadConfig())) return null;
    const path = payload?.agent_transcript_path;
    const sessionId = payload?.session_id;
    if (typeof path !== 'string' || !path) return null;
    if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) return null;
    const run = await collectSubagentRun(path);
    if (!run) return null;
    const agentId = payload.agent_id ?? run.agentId;
    if (typeof agentId !== 'string' || !AGENT_ID_RE.test(agentId)) return null;
    const scan = await scanTranscript(path);
    prune(dir, now);
    if (!claimRun(dir, agentId, now)) return null;

    const { toolResults, rawErrors, handback, lastText, stopReason } = scan;
    // The report reaches the parent as the hook's last message, through the
    // handback tool, or as the last text; the first one with a marker counts.
    const reported = stopMarkerOf(payload.last_assistant_message) ?? stopMarkerOf(handback) ?? stopMarkerOf(lastText);
    const { signals, failed } = judgeRun({ toolResults, rawErrors, reported, truncated: stopReason === 'max_tokens' });
    const facts = {
      agentId,
      agentType: textOrNull(payload.agent_type) ?? textOrNull(run.agentType),
      model: run.model,
      calls: run.calls,
      toolErrors: run.toolErrors,
      toolResults,
      rawErrors,
      signals,
    };
    logVerdict(dir, { at: now, sessionId, ...facts, failed }, now);
    // The main session's own subagents carry spawnDepth 1, their children 2 and
    // up. No depth recorded reads as a direct child.
    const nested = Number(run.spawnDepth) > 1;
    const queued = failed && !nested
      && enqueueVerdict({ session: sessionId, at: now, description: run.description, ...facts }, { dir, now });
    return { failed, queued };
  } catch (e) {
    debug('delegation-verdict:record', e);
    return null;
  }
}

// ── notice ───────────────────────────────────────────────────────────────

const NEXT_FAMILY = { haiku: 'sonnet', sonnet: 'opus' };
const WORKER_OF = { sonnet: 't1-worker', opus: 't1h-worker' };

/** One line of plain text: control characters and line separators become spaces. */
const oneLine = (v) => String(v ?? '').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim();

/** How to name the tier above the run's own, or null when there is none to move up to. */
function nextTier(model, sessionRank, agentsEnabled) {
  const next = NEXT_FAMILY[modelFamily(model)];
  if (!next) return null;
  // A session at or below the next tier gains nothing by delegating there. An
  // unknown session model (null) does not rule the tier out.
  if (Number.isFinite(sessionRank) && sessionRank <= modelRank(next)) return null;
  return agentsEnabled ? WORKER_OF[next] : `model: ${next}`;
}

/**
 * The notice for one queue entry. One signal picks the advice, because the
 * advice differs: a blocked run fails on any model, a repeated failure wants a
 * stronger one, a run at its cap wants the rest of the work sent again.
 */
export function verdictNotice(entry, { lang = 'en', sessionRank = null, agentsEnabled = false } = {}) {
  const ko = lang === 'ko';
  const type = oneLine(entry.agentType) || 'subagent';
  const model = oneLine(entry.model) || 'unknown';
  const description = Array.from(oneLine(entry.description)).slice(0, DESCRIPTION_MAX).join('').trim();
  const has = (signal) => entry.signals.includes(signal);
  const main = ['tools-failed', 'blocked', 'error', 'cap'].find(has) || 'truncated';
  const next = nextTier(entry.model, sessionRank, agentsEnabled);

  if (ko) {
    const run = description ? `"${description}" 실행(${type}, ${model})` : `${type}(${model}) 실행`;
    const last = '이 안내는 실행마다 한 번 나갑니다.';
    if (main === 'truncated') {
      return `✇ [sprag] 위임 검증: ${run}의 마지막 응답이 출력 상한에 걸려 끊겼습니다. `
        + '보고가 완성되지 않았을 수 있으니 빠진 부분을 확인하십시오. '
        + `다시 맡길 때는 범위를 나눠 보내거나 effort를 한 단계 올려 한 번만 재시도하십시오. ${last}`;
    }
    const [what, advice] = {
      'tools-failed': [
        `도구 결과 ${entry.toolResults}건 중 ${entry.rawErrors}건이 오류였습니다. 맡은 일을 다 하지 못했을 수 있으니 보고에서 빠진 부분을 확인하십시오.`,
        '모델을 올려도 같은 오류가 납니다. 권한이나 네트워크, 경로 같은 원인을 먼저 확인한 뒤 메인 모델이 직접 하거나 원인을 없애고 다시 맡기십시오.',
      ],
      blocked: [
        '도구나 권한의 거부, 네트워크 오류, 없는 입력 같은 바깥 원인에 막혀 멈췄다는 보고가 왔습니다.',
        '모델을 올려도 같은 지점에서 막힙니다. 보고에 적힌 원인을 먼저 없앤 뒤 다시 맡기거나 메인 모델이 직접 하십시오.',
      ],
      error: [
        '같은 실패가 되풀이되어 멈췄다는 보고가 왔습니다.',
        next
          ? `같은 모델에 다시 맡기지 말고 ${next} 로 한 티어 올리십시오.`
          : '같은 모델에 다시 맡기지 말고 메인 모델이 이어받으십시오.',
      ],
      cap: [
        '상한에 걸려 멈췄다는 보고가 왔습니다.',
        '끝낸 부분은 그대로 쓰십시오. 남은 부분이 필요하면 그 범위만 같은 에이전트에 effort를 한 단계 올려 한 번 다시 맡기고 그래도 멈추면 메인 모델이 이어받으십시오.',
      ],
    }[main];
    const cut = has('truncated') ? '마지막 응답도 출력 상한에 걸려 끊겼습니다. ' : '';
    return `✇ [sprag] 위임 검증: ${run}에서 ${what} ${cut}${advice} ${last}`;
  }

  const run = description ? `the run "${description}" (${type}, ${model})` : `the ${type} run (${model})`;
  const last = 'This notice is sent once per run.';
  if (main === 'truncated') {
    return `✇ [sprag] Delegation check: the last response of ${run} was cut off at the output limit. `
      + 'The report may be incomplete, so check what is missing. '
      + `If you delegate it again, split the scope or raise the effort one level, and retry only once. ${last}`;
  }
  const [what, advice] = {
    'tools-failed': [
      `${entry.rawErrors} of ${entry.toolResults} tool results were errors. Part of the work may not have been done, so check what its report leaves out.`,
      'A stronger model would hit the same errors. Find the cause first (a permission, the network, a wrong path), then do the work in the main model or delegate it again once the cause is gone.',
    ],
    blocked: [
      'the subagent reported that something outside its control stopped it: a tool, permission or network refusal, or a missing input.',
      'A stronger model would stop at the same place. Remove the cause named in its report, then delegate again or do the work in the main model.',
    ],
    error: [
      'the subagent reported that the same failure kept coming back.',
      next
        ? `Do not send it to the same model again; move it up one tier to ${next}.`
        : 'Do not send it to the same model again; the main model should take it over.',
    ],
    cap: [
      'the subagent reported that it stopped at the cap.',
      'Keep what it finished. If you need the rest, delegate only that part once more to the same agent with the effort one level up, and take it over in the main model if it stops again.',
    ],
  }[main];
  const cut = has('truncated') ? 'Its last response was also cut off at the output limit. ' : '';
  return `✇ [sprag] Delegation check: in ${run}, ${what} ${cut}${advice} ${last}`;
}

/**
 * The notices waiting for this session, for the two `sprag brief` hooks.
 *
 * Only the main session may drain them. A subagent's tool calls arrive under the
 * parent's session id with an `agent_id`, and `brief --hook-tool` also runs on
 * PreToolUse for Task/Agent, where its output is not delivered; taking an entry
 * in either place would lose the notice.
 *
 * @returns {Promise<string[]>}
 */
export async function drainVerdictNotices(payload, { dir = userDataDir(), now = Date.now(), cfg } = {}) {
  try {
    const sessionId = payload?.session_id;
    if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) return [];
    if (payload.agent_id || payload.hook_event_name === 'PreToolUse') return [];
    if (!verdictEnabled(cfg ?? loadConfig())) return [];
    const entries = takeVerdicts(sessionId, { dir, now });
    if (entries.length === 0) return [];
    let sessionRank = null;
    let agentsEnabled = false;
    try {
      const { sessionModelRank } = await import('./route-inject.js');
      sessionRank = sessionModelRank({ transcriptPath: payload.transcript_path });
    } catch (e) { debug('delegation-verdict:session-rank', e); }
    try { agentsEnabled = delegationAgentStatus().enabled; } catch (e) { debug('delegation-verdict:agents', e); }
    const lang = userLanguage();
    return entries.map((entry) => verdictNotice(entry, { lang, sessionRank, agentsEnabled }));
  } catch (e) {
    debug('delegation-verdict:drain', e);
    return [];
  }
}
