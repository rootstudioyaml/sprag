/**
 * delegation-verdict: a delegated run is judged when it ends (SubagentStop) and
 * the main session hears about a flagged one once, through the `brief` hooks.
 *
 * Covers the stop marker and the section that asks for it, the signals, the queue, the event log, the notice wording, the
 * three CLI entry points end to end, and the settings.json entries.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, appendFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv } from './helpers/child-env.js';

import {
  judgeRun, scanTranscript, recordVerdict, enqueueVerdict, takeVerdicts, drainVerdictNotices,
  verdictNotice, verdictStats, verdictEnabled, VERDICT_TTL_MS, VERDICT_MAX,
} from '../src/delegation-verdict.js';
import {
  STOP_MARKER_SECTION, STOP_MARKER_RE, stopMarkerOf, buildAppendix, decideForDelegation,
} from '../src/delegation-guard.js';
import { collectSubagentRun } from '../src/subagent-records.js';
import { isSubagentStartHookCommand, isSubagentStopHookCommand, isDelegationGuardHookCommand } from '../src/installer.js';

const CLI = fileURLToPath(new URL('../bin/cli.js', import.meta.url));
const ON = { delegate: { enabled: true } };
const NOW = 1_800_000_000_000;
const SID = 'session-a';

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sprag-dv-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

let seq = 0;
function assistant({ model = 'claude-haiku-5-5', stop = 'tool_use', text = 'working', handback } = {}) {
  seq += 1;
  return JSON.stringify({
    type: 'assistant',
    timestamp: new Date(NOW + seq).toISOString(),
    requestId: `req-${seq}`,
    message: {
      id: `msg-${seq}`,
      model,
      stop_reason: stop,
      content: handback === undefined
        ? [{ type: 'text', text }]
        : [{ type: 'tool_use', id: `toolu_hb_${seq}`, name: 'SubagentHandback', input: { message: handback } }],
      usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 },
    },
  });
}
const toolResult = (isError, text = 'Exit code 1 Traceback (most recent call last): boom') => JSON.stringify({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', is_error: isError, content: text }] },
});

/**
 * A subagent transcript with `calls` API calls, the first `errors` of them
 * answered by a tool error and every other one but the last by a good result.
 * The last call carries `report` as text, or as a handback when `via` says so.
 */
function writeRun(dir, id, { calls = 3, errors = 0, stop = 'end_turn', model, meta, report = 'done', via = 'text' } = {}) {
  const lines = [];
  for (let i = 0; i < calls; i++) {
    const last = i === calls - 1;
    lines.push(assistant({ model, stop: last ? stop : 'tool_use', ...(last ? { [via]: report } : {}) }));
    if (i < errors) lines.push(toolResult(true));
    else if (!last) lines.push(toolResult(false, 'ok'));
  }
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `agent-${id}.jsonl`);
  writeFileSync(path, lines.join('\n') + '\n');
  if (meta !== null) {
    writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify({
      agentType: 't2-explore', description: 'find the config loader', toolUseId: `toolu_${id}`, spawnDepth: 1, ...meta,
    }));
  }
  return path;
}
const CAP = '[sprag:stopped cap]\nRead 3 of 5 files.';
const stopPayload = (id, path, over = {}) => ({
  session_id: SID, agent_id: id, agent_type: 't2-explore', agent_transcript_path: path,
  hook_event_name: 'SubagentStop', stop_hook_active: false, last_assistant_message: 'SECRET REPORT BODY', ...over,
});
const logOf = (dir) => {
  const file = join(dir, 'delegation-verdicts.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};
const queuedFiles = (dir) => {
  try { return readdirSync(join(dir, 'delegation-verdicts')).filter((n) => /^\d{15}-\d+-[0-9a-f]{8}\.json$/.test(n)); } catch { return []; }
};
const entry = (over = {}) => ({
  session: SID, at: NOW, agentId: 'a1', agentType: 't2-explore', description: 'find the config loader',
  model: 'claude-haiku-5-5', calls: 5, toolErrors: 2, toolResults: 6, rawErrors: 4, signals: ['cap'], ...over,
});

/* The stop marker */

test('stopMarkerOf reads the first non-blank line only, and only a whole marker', () => {
  for (const reason of ['cap', 'blocked', 'error']) assert.equal(stopMarkerOf(`[sprag:stopped ${reason}]\nreport`), reason);
  assert.equal(stopMarkerOf('`[sprag:stopped cap]`\r\nreport'), 'cap');
  assert.equal(stopMarkerOf('\n  \n  [sprag:stopped blocked]  \nreport'), 'blocked');
  for (const text of [
    'report\n[sprag:stopped cap]', 'Note: [sprag:stopped cap]', '[sprag:stopped cap] half done', '[sprag:stopped tired]',
    '[sprag:stopped]', '', '\n', null, undefined, 7,
  ]) assert.equal(stopMarkerOf(text), null, JSON.stringify(text));
});

test('the section asks for exactly the markers the regular expression accepts', () => {
  const markers = STOP_MARKER_SECTION.split('\n').map((l) => /^\[sprag:stopped [^\]]*\]/.exec(l)?.[0]).filter(Boolean);
  assert.equal(markers.length, 3);
  for (const m of markers) assert.match(m, STOP_MARKER_RE);
  const accepted = /\(([a-z|]+)\)/.exec(STOP_MARKER_RE.source)[1].split('|');
  assert.deepEqual(markers.map(stopMarkerOf), accepted);
});

const delegation = (over = {}) => ({
  tool_name: 'Agent', session_id: SID, tool_input: { prompt: 'summarize this file', subagent_type: 'general-purpose' }, ...over,
});
const SECTION = /## Stopping early/;

test('guard: the section rides along only while the check is on and its hook is registered', async (t) => {
  const home = tmp(t);
  const ask = async (cfg, registered, over = {}) => (await decideForDelegation(delegation(), {
    cfg, home, routeCaps: null, subagentStopRegistered: async () => registered, ...over,
  })).updatedInput.prompt;
  const on = await ask(ON, true);
  assert.ok(on.includes(STOP_MARKER_SECTION));
  assert.ok(on.indexOf('## Bounds and output shape') < on.indexOf('## Stopping early'), 'right after the bounds');
  assert.doesNotMatch(await ask(ON, false), SECTION, 'no hook to read the marker');
  assert.doesNotMatch(await ask({ ...ON, delegateVerify: false }, true), SECTION, 'check turned off');

  const payload = delegation();
  assert.doesNotMatch(await buildAppendix(payload, { cfg: ON, home, routeCaps: null }), SECTION, 'off unless the caller asks');
});

test('guard: in auto mode the queued appendix carries the section too', async (t) => {
  const home = tmp(t);
  const queueDir = tmp(t);
  const decision = await decideForDelegation(delegation({ permission_mode: 'auto' }), {
    cfg: ON, home, routeCaps: null, queueDir, subagentStartRegistered: () => true, subagentStopRegistered: () => true,
  });
  assert.deepEqual(decision, { queued: true });
  const [name] = readdirSync(join(queueDir, 'subagent-context'));
  assert.ok(JSON.parse(readFileSync(join(queueDir, 'subagent-context', name), 'utf8')).text.includes(STOP_MARKER_SECTION));
});

/* Signals */

test('judgeRun: the marker, mostly failed tool results, truncation, and their order', () => {
  const signals = (facts) => judgeRun(facts).signals;
  assert.deepEqual(judgeRun({ toolResults: 9, rawErrors: 0, reported: null, truncated: false }), { signals: [], failed: false });
  assert.deepEqual(judgeRun({ toolResults: 3, rawErrors: 2 }), { signals: ['tools-failed'], failed: true });
  assert.deepEqual(signals({ toolResults: 1, rawErrors: 1 }), [], 'one error is not enough');
  assert.deepEqual(signals({ toolResults: 4, rawErrors: 2 }), [], 'half is not more than half');
  assert.deepEqual(signals({ toolResults: 10, rawErrors: 2 }), []);
  for (const reported of ['cap', 'blocked', 'error']) assert.deepEqual(signals({ toolResults: 5, rawErrors: 0, reported }), [reported]);
  assert.deepEqual(signals({ toolResults: 3, rawErrors: 3, reported: 'blocked', truncated: true }), ['blocked', 'tools-failed', 'truncated']);
  assert.deepEqual(judgeRun({ truncated: true }), { signals: ['truncated'], failed: true });
  assert.deepEqual(signals({ reported: 'tired' }), []);
});

test('scanTranscript: calls that never ran are no errors, a classifier denial and a network error are', async (t) => {
  const path = join(tmp(t), 'agent-x.jsonl');
  const blob = JSON.stringify({ type: 'api-request-blob', message: { content: [{ type: 'tool_result', is_error: true, content: 'logged copy' }] } });
  writeFileSync(path, [
    assistant(),
    toolResult(true, "The user doesn't want to proceed with this tool use."),
    toolResult(true, [{ type: 'text', text: '[Tool call not completed: the work was interrupted]' }]),
    toolResult(true, 'This call has not run because a message arrived first.'),
    toolResult(true, 'Permission for this action was denied by the Claude Code auto mode classifier.'),
    toolResult(true, 'getaddrinfo ENOTFOUND example.com'),
    toolResult(false, 'ok'),
    blob,
    'not json "tool_result"',
  ].join('\n') + '\n');
  const scan = await scanTranscript(path);
  assert.equal(scan.toolResults, 6, 'every result stays in the denominator');
  assert.equal(scan.rawErrors, 2);
});

test('scanTranscript: last handback, last text and the last stop_reason', async (t) => {
  const path = join(tmp(t), 'agent-y.jsonl');
  const write = (lines) => writeFileSync(path, lines.join('\n') + '\n');
  write([assistant({ stop: 'max_tokens', text: 'first' }), assistant({ handback: 'old' }), assistant({ text: 'last' }), assistant({ handback: 'new' })]);
  assert.deepEqual(await scanTranscript(path), { toolResults: 0, rawErrors: 0, handback: 'new', lastText: 'last', stopReason: 'tool_use' });
  write([assistant({ stop: 'max_tokens' }), toolResult(false, 'x'.repeat(300_000))]);
  assert.equal((await scanTranscript(path)).stopReason, 'max_tokens', 'a result after the last response does not hide it');
  write([JSON.stringify({ type: 'assistant', message: { model: 'x' } })]);
  assert.deepEqual(await scanTranscript(path), { toolResults: 0, rawErrors: 0, handback: null, lastText: null, stopReason: null });
});

test('scanTranscript: only the last turn\'s report counts, so a resumed run does not repeat an old marker', async (t) => {
  const path = join(tmp(t), 'agent-z.jsonl');
  const write = (lines) => writeFileSync(path, lines.join('\n') + '\n');
  const said = (content, extra = {}) => JSON.stringify({ type: 'user', ...extra, message: { role: 'user', content } });
  const toolCall = () => {
    seq += 1;
    return JSON.stringify({
      type: 'assistant',
      timestamp: new Date(NOW + seq).toISOString(),
      requestId: `req-${seq}`,
      message: {
        id: `msg-${seq}`,
        model: 'claude-haiku-5-5',
        stop_reason: 'tool_use',
        content: [{ type: 'text', text: 'reading the next file' }, { type: 'tool_use', id: `toolu_${seq}`, name: 'Read', input: { file_path: '/home/me/a.js' } }],
        usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 },
      },
    });
  };
  const pick = async () => { const { handback, lastText } = await scanTranscript(path); return { handback, lastText }; };

  // A resume arrives as a user entry with text, marked isMeta or not, as a string or as blocks.
  for (const resume of [said('one more question'), said('The coordinator sent a message.', { isMeta: true }), said([{ type: 'text', text: 'and this' }])]) {
    write([said('the first prompt'), assistant({ handback: CAP }), toolResult(false, 'delivered'), resume, assistant({ stop: 'end_turn', text: 'answered' })]);
    assert.deepEqual(await pick(), { handback: null, lastText: 'answered' });
  }
  // More tool work after a report means the report was not the final one.
  write([assistant({ handback: CAP }), toolResult(false, 'delivered'), toolCall(), toolResult(false, 'ok'), assistant({ stop: 'end_turn', text: 'final' })]);
  assert.deepEqual(await pick(), { handback: null, lastText: 'final' });
  // Text ahead of a tool call is a preface, not a report.
  write([toolCall(), toolResult(false, 'ok')]);
  assert.deepEqual(await pick(), { handback: null, lastText: null });
  // The hand-back's own result, and a closing line after it, leave the report in place.
  write([said('the first prompt'), toolCall(), toolResult(false, 'ok'), assistant({ handback: CAP }), toolResult(false, 'delivered'), assistant({ stop: 'end_turn', text: 'Done.' })]);
  assert.deepEqual(await pick(), { handback: CAP, lastText: 'Done.' });
});

test('recordVerdict: a resumed run that ends without a marker is not flagged for its earlier one', async (t) => {
  const dir = tmp(t);
  const runs = join(dir, 'runs');
  mkdirSync(runs, { recursive: true });
  const path = join(runs, 'agent-resumed.jsonl');
  writeFileSync(path, [
    assistant({ handback: CAP }),
    toolResult(false, 'delivered'),
    JSON.stringify({ type: 'user', isMeta: true, message: { role: 'user', content: 'The coordinator sent a message.' } }),
    assistant({ stop: 'end_turn', text: 'All five files are read now.' }),
  ].join('\n') + '\n');
  const res = await recordVerdict(stopPayload('resumed', path, { last_assistant_message: 'All five files are read now.' }), { dir, now: NOW, cfg: ON });
  assert.deepEqual(res, { failed: false, queued: false });
  assert.deepEqual(logOf(dir)[0].signals, []);
});

test('collectSubagentRun carries the description from the meta file', async (t) => {
  const dir = tmp(t);
  assert.equal((await collectSubagentRun(writeRun(dir, 'd1'))).description, 'find the config loader');
  assert.equal((await collectSubagentRun(writeRun(dir, 'd2', { meta: null }))).description, null);
});

/* Queue */

test('queue: an entry is taken once, and only by its own session', (t) => {
  const dir = tmp(t);
  assert.equal(enqueueVerdict(entry({ at: NOW - 5, agentId: 'second' }), { dir, now: NOW }), true);
  assert.equal(enqueueVerdict(entry({ at: NOW - 9, agentId: 'first' }), { dir, now: NOW }), true);
  assert.equal(enqueueVerdict(entry({ session: 'session-b', agentId: 'other' }), { dir, now: NOW }), true);
  assert.deepEqual(takeVerdicts(SID, { dir, now: NOW }).map((e) => e.agentId), ['first', 'second']);
  assert.deepEqual(takeVerdicts(SID, { dir, now: NOW }), []);
  assert.deepEqual(takeVerdicts('session-b', { dir, now: NOW }).map((e) => e.agentId), ['other']);
});

test('queue: entries expire after 30 minutes and the oldest beyond 50 are dropped', (t) => {
  const dir = tmp(t);
  enqueueVerdict(entry(), { dir, now: NOW });
  assert.deepEqual(takeVerdicts(SID, { dir, now: NOW + VERDICT_TTL_MS + 1 }), []);
  for (let i = 0; i < VERDICT_MAX + 3; i++) enqueueVerdict(entry({ at: NOW + i, agentId: `n${i}` }), { dir, now: NOW + i });
  const got = takeVerdicts(SID, { dir, now: NOW + 100 });
  assert.equal(got.length, VERDICT_MAX);
  assert.equal(got[0].agentId, 'n3');
});

test('queue: an entry another process already claimed is not delivered', (t) => {
  const dir = tmp(t);
  enqueueVerdict(entry(), { dir, now: NOW });
  const [name] = queuedFiles(dir);
  writeFileSync(join(dir, 'delegation-verdicts', `${name}.claim`), '');
  assert.deepEqual(takeVerdicts(SID, { dir, now: NOW }), []);
});

test('queue: malformed input is refused without a throw', async (t) => {
  const dir = tmp(t);
  for (const bad of [null, {}, entry({ session: '../x' }), entry({ signals: [] })]) assert.equal(enqueueVerdict(bad, { dir }), false);
  for (const bad of [null, '', '../x', 5]) assert.deepEqual(takeVerdicts(bad, { dir }), []);
  for (const bad of [null, {}, { session_id: '../x' }]) assert.deepEqual(await drainVerdictNotices(bad, { dir, cfg: ON }), []);
});

/* recordVerdict */

test('recordVerdict: a marked run is logged and queued, without prompt, report or description in the log', async (t) => {
  const dir = tmp(t);
  const data = join(dir, 'data');
  const path = writeRun(join(dir, 'sub'), 'bad1', { calls: 4, report: CAP });
  assert.deepEqual(await recordVerdict(stopPayload('bad1', path), { dir: data, now: NOW, cfg: ON }), { failed: true, queued: true });
  const facts = {
    agentId: 'bad1', agentType: 't2-explore', model: 'claude-haiku-5-5',
    calls: 4, toolErrors: 0, toolResults: 3, rawErrors: 0, signals: ['cap'], failed: true,
  };
  assert.deepEqual(logOf(data), [{ at: NOW, sessionId: SID, ...facts }]);
  assert.deepEqual(takeVerdicts(SID, { dir: data, now: NOW }), [{ session: SID, at: NOW, description: 'find the config loader', ...facts }]);
});

test('recordVerdict: the marker is found in the hook message, the handback and the last text, in that order', async (t) => {
  const dir = tmp(t);
  const signalsOf = async (id, run, over) => {
    await recordVerdict(stopPayload(id, writeRun(join(dir, 'sub'), id, run), over), { dir, now: NOW, cfg: ON });
    return logOf(dir).at(-1).signals;
  };
  assert.deepEqual(await signalsOf('m1', {}, { last_assistant_message: '[sprag:stopped error]\nx' }), ['error']);
  assert.deepEqual(await signalsOf('m2', { report: '[sprag:stopped blocked]\nx', via: 'handback' }), ['blocked']);
  assert.deepEqual(await signalsOf('m3', { report: CAP }, { last_assistant_message: undefined }), ['cap']);
  assert.deepEqual(await signalsOf('m4', { report: CAP }, { last_assistant_message: '[sprag:stopped error]' }), ['error']);
  assert.deepEqual(await signalsOf('m5', { report: 'All done.\n[sprag:stopped cap]' }), []);
});

test('recordVerdict: mostly failed tools and truncation are queued; a clean run and a dense but finished one are only logged', async (t) => {
  const dir = tmp(t);
  const record = (id, run) => recordVerdict(stopPayload(id, writeRun(join(dir, 'sub'), id, run)), { dir, now: NOW, cfg: ON });
  assert.deepEqual(await record('failed1', { calls: 4, errors: 2 }), { failed: true, queued: true });
  assert.deepEqual(await record('cut1', { stop: 'max_tokens' }), { failed: true, queued: true });
  assert.deepEqual(takeVerdicts(SID, { dir, now: NOW }).map((e) => e.signals).sort(), [['tools-failed'], ['truncated']]);
  assert.deepEqual(await record('ok1', {}), { failed: false, queued: false });
  // 2 errors in 10 results: above the 0.1 density of rule health, and no signal here.
  assert.deepEqual(await record('dense1', { calls: 11, errors: 2 }), { failed: false, queued: false });
  const dense = logOf(dir).at(-1);
  assert.deepEqual([dense.toolResults, dense.rawErrors, dense.signals], [10, 2, []]);
  assert.deepEqual(queuedFiles(dir), []);
});

test('recordVerdict: a nested run is logged only; no meta file reads as a direct child', async (t) => {
  const dir = tmp(t);
  const nested = writeRun(join(dir, 'sub'), 'nest', { report: CAP, meta: { spawnDepth: 2 } });
  const bare = writeRun(join(dir, 'sub'), 'bare', { report: CAP, meta: null });
  assert.deepEqual(await recordVerdict(stopPayload('nest', nested), { dir, now: NOW, cfg: ON }), { failed: true, queued: false });
  assert.deepEqual(await recordVerdict(stopPayload('bare', bare), { dir, now: NOW, cfg: ON }), { failed: true, queued: true });
  assert.deepEqual(logOf(dir).map((e) => e.agentId), ['nest', 'bare']);
  assert.deepEqual(takeVerdicts(SID, { dir, now: NOW }).map((e) => e.agentId), ['bare']);
});

test('recordVerdict: one run is recorded once within the TTL, also with stop_hook_active', async (t) => {
  const dir = tmp(t);
  const path = writeRun(join(dir, 'sub'), 'twice', { report: CAP });
  assert.ok(await recordVerdict(stopPayload('twice', path, { stop_hook_active: true }), { dir, now: NOW, cfg: ON }));
  assert.equal(await recordVerdict(stopPayload('twice', path), { dir, now: NOW + 1000, cfg: ON }), null);
  assert.equal(logOf(dir).length, 1);
  assert.equal(queuedFiles(dir).length, 1);
  // After the TTL the mark is gone, so a resumed run is judged again.
  assert.ok(await recordVerdict(stopPayload('twice', path), { dir, now: NOW + VERDICT_TTL_MS + 5000, cfg: ON }));
});

test('recordVerdict: off, no transcript, no billable call or an unsafe id records nothing', async (t) => {
  const dir = tmp(t);
  const data = join(dir, 'data');
  const path = writeRun(join(dir, 'sub'), 'x1', { report: CAP });
  const empty = join(dir, 'sub', 'agent-empty.jsonl');
  writeFileSync(empty, '{"type":"user","message":{"content":"hi"}}\n');
  const run = (payload, cfg = ON) => recordVerdict(payload, { dir: data, now: NOW, cfg });
  assert.equal(await run(stopPayload('x1', path), { delegateVerify: false }), null);
  assert.equal(await run(stopPayload('x1', path), { delegate: { enabled: false } }), null);
  assert.equal(await run(stopPayload('x1', undefined)), null);
  assert.equal(await run(stopPayload('empty', empty)), null);
  assert.equal(await run(stopPayload('../../x1', path)), null);
  assert.equal(await run(stopPayload('x1', path, { session_id: 'a/b' })), null);
  assert.equal(await run(null), null);
  assert.equal(existsSync(data), false);
});

test('verdictEnabled: on by default, off with either switch', () => {
  assert.equal(verdictEnabled({}), true);
  assert.equal(verdictEnabled({ routing: { enabled: false } }), true);
  assert.equal(verdictEnabled({ delegateVerify: false }), false);
  assert.equal(verdictEnabled({ delegate: { enabled: false }, delegateVerify: true }), false);
});

/* Notice */

const KO_RUN = '✇ [sprag] 위임 검증: "find the config loader" 실행(t2-explore, claude-haiku-5-5)';
const KO_LAST = '이 안내는 실행마다 한 번 나갑니다.';
const EN_RUN = 'the run "find the config loader" (t2-explore, claude-haiku-5-5)';
const EN_LAST = 'This notice is sent once per run.';

test('verdictNotice (ko): the exact wording of each case', () => {
  const ko = (signals, over) => verdictNotice(entry({ signals, ...over }), { lang: 'ko', agentsEnabled: true });
  const MEASURED = `${KO_RUN}에서 도구 결과 6건 중 4건이 오류였습니다. 맡은 일을 다 하지 못했을 수 있으니 보고에서 빠진 부분을 확인하십시오. 모델을 올려도 같은 오류가 납니다. 권한이나 네트워크, 경로 같은 원인을 먼저 확인한 뒤 메인 모델이 직접 하거나 원인을 없애고 다시 맡기십시오. ${KO_LAST}`;
  const ERROR = `${KO_RUN}에서 같은 실패가 되풀이되어 멈췄다는 보고가 왔습니다. 같은 모델에 다시 맡기지 말고 t1-worker 로 한 티어 올리십시오. ${KO_LAST}`;
  const CAPPED = `${KO_RUN}에서 상한에 걸려 멈췄다는 보고가 왔습니다. 끝낸 부분은 그대로 쓰십시오. 남은 부분이 필요하면 그 범위만 같은 에이전트에 effort를 한 단계 올려 한 번 다시 맡기고 그래도 멈추면 메인 모델이 이어받으십시오. ${KO_LAST}`;
  assert.equal(ko(['tools-failed']), MEASURED);
  for (const first of ['cap', 'blocked', 'error']) assert.equal(ko([first, 'tools-failed']), MEASURED, 'the measured counts win');
  assert.equal(ko(['blocked']), `${KO_RUN}에서 도구나 권한의 거부, 네트워크 오류, 없는 입력 같은 바깥 원인에 막혀 멈췄다는 보고가 왔습니다. 모델을 올려도 같은 지점에서 막힙니다. 보고에 적힌 원인을 먼저 없앤 뒤 다시 맡기거나 메인 모델이 직접 하십시오. ${KO_LAST}`);
  assert.equal(ko(['error']), ERROR);
  assert.equal(ko(['error'], { model: 'claude-opus-5-5', description: null }), `✇ [sprag] 위임 검증: t2-explore(claude-opus-5-5) 실행에서 같은 실패가 되풀이되어 멈췄다는 보고가 왔습니다. 같은 모델에 다시 맡기지 말고 메인 모델이 이어받으십시오. ${KO_LAST}`);
  assert.equal(ko(['cap']), CAPPED);
  assert.equal(ko(['truncated']), `${KO_RUN}의 마지막 응답이 출력 상한에 걸려 끊겼습니다. 보고가 완성되지 않았을 수 있으니 빠진 부분을 확인하십시오. 다시 맡길 때는 범위를 나눠 보내거나 effort를 한 단계 올려 한 번만 재시도하십시오. ${KO_LAST}`);
  assert.equal(ko(['cap', 'truncated']), CAPPED.replace('끝낸 부분은', '마지막 응답도 출력 상한에 걸려 끊겼습니다. 끝낸 부분은'));
});

test('verdictNotice (en): the exact wording of each case', () => {
  const en = (signals, over) => verdictNotice(entry({ signals, ...over }), { lang: 'en' });
  const head = `✇ [sprag] Delegation check: in ${EN_RUN}, `;
  const CAPPED = `${head}the subagent reported that it stopped at the cap. Keep what it finished. If you need the rest, delegate only that part once more to the same agent with the effort one level up, and take it over in the main model if it stops again. ${EN_LAST}`;
  assert.equal(en(['tools-failed']), `${head}4 of 6 tool results were errors. Part of the work may not have been done, so check what its report leaves out. A stronger model would hit the same errors. Find the cause first (a permission, the network, a wrong path), then do the work in the main model or delegate it again once the cause is gone. ${EN_LAST}`);
  assert.equal(en(['blocked']), `${head}the subagent reported that something outside its control stopped it: a tool, permission or network refusal, or a missing input. A stronger model would stop at the same place. Remove the cause named in its report, then delegate again or do the work in the main model. ${EN_LAST}`);
  assert.equal(en(['error']), `${head}the subagent reported that the same failure kept coming back. Do not send it to the same model again; move it up one tier to model: sonnet. ${EN_LAST}`);
  assert.equal(en(['error'], { model: 'claude-opus-5-5', description: null }), `✇ [sprag] Delegation check: in the t2-explore run (claude-opus-5-5), the subagent reported that the same failure kept coming back. Do not send it to the same model again; the main model should take it over. ${EN_LAST}`);
  assert.equal(en(['cap']), CAPPED);
  assert.equal(en(['truncated']), `✇ [sprag] Delegation check: the last response of ${EN_RUN} was cut off at the output limit. The report may be incomplete, so check what is missing. If you delegate it again, split the scope or raise the effort one level, and retry only once. ${EN_LAST}`);
  assert.equal(en(['cap', 'truncated']), CAPPED.replace('at the cap. ', 'at the cap. Its last response was also cut off at the output limit. '));
});

test('no notice uses an em dash', () => {
  for (const lang of ['ko', 'en']) {
    for (const signals of [['cap'], ['blocked'], ['error'], ['tools-failed'], ['truncated'], ['error', 'truncated']]) {
      assert.doesNotMatch(verdictNotice(entry({ signals }), { lang }), /—/);
    }
  }
});

test('verdictNotice: the next tier follows the run model, the session rank and the agent setting', () => {
  const at = (model, opts) => verdictNotice(entry({ model, signals: ['error'] }), { lang: 'en', ...opts });
  const TAKEOVER = /the main model should take it over/;
  const [SONNET, OPUS, FABLE] = [1, 2, 3];
  assert.match(at('claude-haiku-5-5', { agentsEnabled: true }), /to t1-worker\./);
  assert.match(at('claude-haiku-5-5', { sessionRank: OPUS }), /to model: sonnet\./);
  assert.match(at('claude-haiku-5-5', { sessionRank: SONNET }), TAKEOVER);
  assert.match(at('claude-sonnet-5-5', { agentsEnabled: true }), /to t1h-worker\./, 'an unknown session model rules nothing out');
  assert.match(at('claude-sonnet-5-5', { sessionRank: null }), /to model: opus\./);
  assert.match(at('claude-sonnet-5-5', { sessionRank: FABLE }), /to model: opus\./);
  assert.match(at('claude-sonnet-5-5', { sessionRank: OPUS }), TAKEOVER);
  assert.match(at('claude-opus-5-5', { sessionRank: FABLE }), TAKEOVER);
});

test('verdictNotice: the description is one line of at most 60 characters', () => {
  const notice = verdictNotice(entry({ description: `first\nsecond\r\n\tthird\u0007 ${'x'.repeat(100)}` }), { lang: 'en' });
  const shown = /the run "([^"]*)"/.exec(notice)[1];
  assert.ok(shown.startsWith('first second third'), shown);
  assert.equal([...shown].length, 60);
  assert.doesNotMatch(notice, /\p{Cc}/u);
  assert.match(verdictNotice(entry({ description: '\n\t' }), { lang: 'en' }), /in the t2-explore run/);
});

/* Stats */

test('verdictStats counts runs and signals inside the window', (t) => {
  const dir = tmp(t);
  assert.deepEqual(verdictStats({ dir, now: NOW }), { runs: 0, failed: 0, cap: 0, blocked: 0, error: 0, truncated: 0 });
  const day = 24 * 60 * 60 * 1000;
  const row = (age, signals) => JSON.stringify({ at: NOW - age * day, signals, failed: signals.length > 0 });
  const rows = [
    row(15, ['cap']), row(13, ['cap']), row(1, ['blocked', 'tools-failed', 'truncated']), row(1, ['tools-failed']),
    row(1, ['error']), row(1, []), 'not json',
  ];
  writeFileSync(join(dir, 'delegation-verdicts.jsonl'), `${rows.join('\n')}\n`);
  assert.deepEqual(verdictStats({ dir, now: NOW }), { runs: 5, failed: 4, cap: 1, blocked: 2, error: 1, truncated: 1 });
  assert.equal(verdictStats({ dir, now: NOW, days: 30 }).runs, 6);
});

test('the event log keeps 30 days once it passes 2 MB', async (t) => {
  const dir = tmp(t);
  const file = join(dir, 'delegation-verdicts.jsonl');
  const day = 24 * 60 * 60 * 1000;
  const old = JSON.stringify({ at: NOW - 31 * day, pad: 'x'.repeat(1000), signals: [], failed: false });
  writeFileSync(file, `${old}\n`.repeat(2200));
  appendFileSync(file, `${JSON.stringify({ at: NOW - 29 * day, agentId: 'kept', signals: [], failed: false })}\n`);
  await recordVerdict(stopPayload('new', writeRun(join(dir, 'sub'), 'new')), { dir, now: NOW, cfg: ON });
  assert.deepEqual(logOf(dir).map((e) => e.agentId), ['kept', 'new']);
});

/* CLI end to end */

function cliFixture(t) {
  const dir = tmp(t);
  const home = join(dir, 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  const env = childEnv({ HOME: home, APPDATA: join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: join(home, '.config') });
  const cli = (args, input = '') => spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8', env, cwd: home, input: typeof input === 'string' ? input : JSON.stringify(input),
  });
  return { dir, cli };
}
const contextOf = (r) => (r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '');

test('CLI: subagent-stop prints nothing, then brief --hook-tool tells the main session once', (t) => {
  const { dir, cli } = cliFixture(t);
  const stop = (id) => {
    const r = cli(['delegate', '--subagent-stop'], stopPayload(id, writeRun(join(dir, 'sub'), id, { report: CAP })));
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  };
  stop('cli1');
  const main = { session_id: SID, tool_name: 'Agent', tool_input: {}, hook_event_name: 'PostToolUse' };
  const child = cli(['brief', '--hook-tool'], { ...main, tool_name: 'TodoWrite', agent_id: 'cli1' });
  assert.deepEqual([child.status, child.stdout], [0, ''], 'a subagent\'s own tool call does not take the notice');
  const pre = cli(['brief', '--hook-tool'], { ...main, hook_event_name: 'PreToolUse' });
  assert.deepEqual([pre.status, pre.stdout], [0, ''], 'PreToolUse output is not delivered, so the notice stays');

  const first = cli(['brief', '--hook-tool'], main);
  assert.equal(first.status, 0, first.stderr);
  assert.match(contextOf(first), /\[sprag\] Delegation check: in the run "find the config loader" .*, the subagent reported that it stopped at the cap\./);
  assert.doesNotMatch(contextOf(cli(['brief', '--hook-tool'], main)), /Delegation check/);

  // The session model comes from the transcript the payload names: an Opus
  // session has no tier above a Sonnet run to delegate to.
  const session = join(dir, 'session.jsonl');
  writeFileSync(session, `${assistant({ model: 'claude-opus-5-5' })}\n`);
  cli(['delegate', '--subagent-stop'], stopPayload('cli3', writeRun(join(dir, 'sub'), 'cli3', {
    model: 'claude-sonnet-5-5', report: '[sprag:stopped error]\nx',
  })));
  assert.match(contextOf(cli(['brief', '--hook-tool'], { ...main, transcript_path: session })), /the main model should take it over/);

  // A run that ends between turns reaches the next prompt instead.
  stop('cli2');
  const prompt = { session_id: SID, prompt: 'thanks', hook_event_name: 'UserPromptSubmit' };
  assert.match(cli(['brief', '--hook'], prompt).stdout, /Delegation check/);
  assert.doesNotMatch(cli(['brief', '--hook'], prompt).stdout, /Delegation check/);
});

test('CLI: broken or empty input to subagent-stop exits 0 with no output', (t) => {
  const { cli } = cliFixture(t);
  for (const input of ['', 'not json', '{"session_id"', '{}', 'null', '[]', '{"agent_transcript_path":5,"session_id":{}}']) {
    const r = cli(['delegate', '--subagent-stop'], input);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], JSON.stringify(input));
  }
});

test('CLI: delegate verify on|off, the status line, and the hook guidance', (t) => {
  const { dir, cli } = cliFixture(t);
  assert.match(cli(['delegate']).stdout, /^delegation check: on, SubagentStop hook not registered$/m);
  assert.match(cli(['delegate', 'verify', 'on']).stdout, /sprag delegate on/, 'no hook yet');
  assert.match(cli(['delegate', 'on']).stdout, /SubagentStop hook registered too/);
  assert.match(cli(['delegate']).stdout, /^delegation check: on, SubagentStop hook registered$/m);

  assert.match(cli(['delegate', 'verify', 'off']).stdout, /Delegation check is off/);
  assert.match(cli(['delegate']).stdout, /^delegation check: off, SubagentStop hook registered$/m);
  const payload = stopPayload('off1', writeRun(join(dir, 'sub'), 'off1', { report: CAP }));
  cli(['delegate', '--subagent-stop'], payload);
  const main = { session_id: SID, tool_name: 'Agent', tool_input: {}, hook_event_name: 'PostToolUse' };
  assert.doesNotMatch(cli(['brief', '--hook-tool'], main).stdout, /Delegation check/);

  assert.doesNotMatch(cli(['delegate', 'verify', 'on']).stdout, /sprag delegate on/);
  cli(['delegate', '--subagent-stop'], payload);
  assert.match(cli(['brief', '--hook-tool'], main).stdout, /Delegation check/);
  assert.match(cli(['delegate', 'verify']).stdout, /Usage: sprag delegate verify on\|off/);
});

test('CLI: route-scan rules sums up the checks, in both languages, and only when there are any', (t) => {
  const { dir, cli } = cliFixture(t);
  const seed = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { userDataDir } from ${JSON.stringify(new URL('../src/paths.js', import.meta.url).href)};
    console.log(userDataDir());
  `], { encoding: 'utf8', env: childEnv({ HOME: join(dir, 'home'), APPDATA: join(dir, 'home', 'AppData', 'Roaming'), XDG_CONFIG_HOME: join(dir, 'home', '.config') }) });
  const data = seed.stdout.trim();
  assert.ok(data.startsWith(dir), 'the data directory is the temporary one');
  mkdirSync(data, { recursive: true });
  writeFileSync(join(data, 'model-rules.json'), JSON.stringify({
    version: 1,
    rules: [{ category: 'explore', label: '탐색', labelEn: 'lookup', tier: 'T2', scope: 'global', rule: 'r', count: 3, errRate: 0, promotedAt: '2026-08-01' }],
  }));
  assert.doesNotMatch(cli(['route-scan', 'rules']).stdout, /delegation checks/);
  const row = (signals) => JSON.stringify({ at: Date.now(), signals, failed: signals.length > 0 });
  writeFileSync(join(data, 'delegation-verdicts.jsonl'), `${[row(['cap']), row(['blocked', 'tools-failed']), row([])].join('\n')}\n`);
  assert.match(cli(['route-scan', 'rules']).stdout, /^delegation checks \(last 14 days\): 2 of 3 runs flagged \(67%\) · cap 1 · blocked 1 · repeated failure 0 · truncated 0$/m);
  cli(['mode', 'ko']);
  assert.match(cli(['route-scan', 'rules']).stdout, /^위임 검증 \(최근 14일\): 실행 3건 중 멈춤 신호 2건 \(67%\) · 상한 1건 · 막힘 1건 · 실패 반복 0건 · 출력 끊김 0건$/m);
  assert.match(cli(['delegate']).stdout, /^위임 검증: on, SubagentStop 훅 미등록$/m);
});

/* Installer */

function installer(t, settings, body) {
  const dir = tmp(t);
  const home = join(dir, 'home');
  mkdirSync(join(home, '.claude'), { recursive: true });
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify(settings, null, 2) + '\n');
  const script = `
    import { installDelegationGuardHook, removeDelegationGuardHook, delegationGuardHookState, subagentStopHookRegistered, uninstallAll } from ${JSON.stringify(new URL('../src/installer.js', import.meta.url).href)};
    import { readFileSync } from 'node:fs';
    import { homedir } from 'node:os';
    import { join } from 'node:path';
    const settings = () => JSON.parse(readFileSync(join(homedir(), '.claude', 'settings.json'), 'utf8'));
    const out = [];
    ${body}
    console.log(JSON.stringify(out));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', env: childEnv({ HOME: home, APPDATA: join(home, 'AppData', 'Roaming'), XDG_CONFIG_HOME: join(home, '.config') }),
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim());
}
const commandsOf = (hooks, event) => (hooks[event] || []).flatMap((m) => m.hooks.map((h) => h.command));
const FOREIGN = { type: 'command', command: 'other-tool delegate --subagent-stop' };

test('the three guard commands never read as each other', () => {
  assert.equal(isSubagentStopHookCommand('sprag delegate --subagent-stop'), true);
  for (const c of ['sprag delegate --subagent-start', 'sprag delegate --hook', FOREIGN.command, undefined]) {
    assert.equal(isSubagentStopHookCommand(c), false, String(c));
  }
  assert.equal(isSubagentStartHookCommand('sprag delegate --subagent-stop'), false);
  assert.equal(isDelegationGuardHookCommand('sprag delegate --subagent-stop'), false);
});

test('install registers three events once, and adds only the missing SubagentStop entry on an upgrade', (t) => {
  const [first, second, once, upgrade, after, state] = installer(t, {}, `
    const { writeFileSync } = await import('node:fs');
    out.push(installDelegationGuardHook().action, installDelegationGuardHook().action, settings().hooks);
    const s = settings();
    delete s.hooks.SubagentStop;
    writeFileSync(join(homedir(), '.claude', 'settings.json'), JSON.stringify(s));
    out.push(installDelegationGuardHook().action, settings().hooks, delegationGuardHookState());
  `);
  assert.deepEqual([first, second, upgrade], ['updated', 'exists', 'updated']);
  for (const hooks of [once, after]) {
    assert.deepEqual(Object.keys(hooks).sort(), ['PreToolUse', 'SubagentStart', 'SubagentStop']);
    for (const event of Object.keys(hooks)) assert.equal(commandsOf(hooks, event).length, 1, event);
    assert.equal(hooks.SubagentStop[0].matcher, undefined, 'no matcher: all agent types');
    assert.equal(hooks.SubagentStop[0].hooks[0].timeout, 10);
    assert.equal(isSubagentStopHookCommand(hooks.SubagentStop[0].hooks[0].command), true);
  }
  assert.deepEqual([state.registered, state.subagentStart, state.subagentStop], [true, true, true]);
});

test('install refuses a SubagentStop that is not an array and writes nothing', (t) => {
  const original = { hooks: { SubagentStop: 'nope' } };
  const [res, after, registered] = installer(t, original, 'out.push(installDelegationGuardHook(), settings(), subagentStopHookRegistered());');
  assert.equal(res.action, 'skipped');
  assert.match(res.reason, /hooks\.SubagentStop is not an array/);
  assert.deepEqual(after, original);
  assert.equal(registered, false);
});

test('remove and uninstall take our SubagentStop hook and keep another tool\'s, also inside our group', (t) => {
  const [before, state, removed, afterRemove, afterUninstall] = installer(t, { hooks: { SubagentStop: [{ hooks: [FOREIGN] }] } }, `
    const { writeFileSync } = await import('node:fs');
    out.push(delegationGuardHookState().subagentStop);
    installDelegationGuardHook();
    const s = settings();
    s.hooks.SubagentStop[1].hooks.push({ type: 'command', command: 'neighbour' });
    const text = JSON.stringify(s);
    const file = join(homedir(), '.claude', 'settings.json');
    writeFileSync(file, text);
    out.push(delegationGuardHookState().subagentStop, removeDelegationGuardHook().action, settings().hooks);
    writeFileSync(file, text);
    uninstallAll();
    out.push(settings().hooks);
  `);
  assert.deepEqual([before, state, removed], [false, true, 'removed']);
  const left = { SubagentStop: [{ hooks: [FOREIGN] }, { hooks: [{ type: 'command', command: 'neighbour' }] }] };
  assert.deepEqual(afterRemove, left);
  assert.deepEqual(afterUninstall, left);
});
