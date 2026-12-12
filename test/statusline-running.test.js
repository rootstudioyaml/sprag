/**
 * The leading "subagents running" chip. A run counts when its transcript was
 * written recently and its meta file does not say `finished` (see
 * src/statusline-running.js for the measurement behind that choice).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runningSubagents, workingSubagents, endedSubagents, RUNNING_WINDOW_MS, ENDED_WINDOW_MS } from '../src/statusline-running.js';
import { formatReport } from '../src/formatters/statusline.js';
import { cellWidth } from '../src/cell-width.js';

const plain = (t) => t.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const NOW = Date.parse('2026-11-09T08:00:00Z');

/**
 * A session directory with the given subagent runs: { id, ageMs, finished, model }.
 * `lines` replaces the transcript body and `meta` replaces the meta file (a string is written as is, null writes none).
 */
function fixture(runs) {
  const root = mkdtempSync(join(tmpdir(), 'sprag-running-'));
  const transcript = join(root, 'sess1.jsonl');
  writeFileSync(transcript, '{}\n');
  const dir = join(root, 'sess1', 'subagents');
  mkdirSync(dir, { recursive: true });
  for (const r of runs) {
    const file = join(dir, `agent-${r.id}.jsonl`);
    const rec = (m) => JSON.stringify({ type: 'assistant', isSidechain: true, message: { role: 'assistant', model: m, content: [{ type: 'text', text: 'x' }] } });
    // The model sits behind a bulky record, as a real api-request record is.
    const body = r.lines ? `${r.lines.join('\n')}\n` : `${rec(r.model)}\n${JSON.stringify({ type: 'api-request', pad: 'p'.repeat(4000) })}\n`;
    writeFileSync(file, body);
    const t = new Date(NOW - r.ageMs);
    utimesSync(file, t, t);
    const meta = { agentType: 't1-worker', ...(r.finished === undefined ? {} : { finished: r.finished }) };
    if (r.meta === null) continue;
    writeFileSync(join(dir, `agent-${r.id}.meta.json`), typeof r.meta === 'string' ? r.meta : JSON.stringify(r.meta ?? meta));
  }
  return { root, transcript };
}

test('recent unfinished runs are counted, with their model families', () => {
  const { root, transcript } = fixture([
    { id: 'a', ageMs: 2_000, model: 'claude-sonnet-5-5' },
    { id: 'b', ageMs: 5_000, model: 'claude-opus-4-5' },
    { id: 'c', ageMs: 1_000, model: 'claude-sonnet-5-5' },
  ]);
  try {
    const r = runningSubagents(transcript, { now: NOW });
    assert.equal(r.count, 3);
    assert.deepEqual(r.families, [{ family: 'sonnet', runs: 2 }, { family: 'opus', runs: 1 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('old and finished runs are not counted', () => {
  const { root, transcript } = fixture([
    { id: 'old', ageMs: RUNNING_WINDOW_MS + 5_000, model: 'claude-sonnet-5-5' },
    { id: 'done', ageMs: 1_000, finished: true, model: 'claude-sonnet-5-5' },
    { id: 'live', ageMs: 1_000, finished: false, model: 'claude-haiku-4-5' },
  ]);
  try {
    const r = runningSubagents(transcript, { now: NOW });
    assert.equal(r.count, 1);
    assert.deepEqual(r.families, [{ family: 'haiku', runs: 1 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('nothing running, no directory, or no transcript path is null', () => {
  const { root, transcript } = fixture([{ id: 'done', ageMs: 100, finished: true, model: 'claude-sonnet-5-5' }]);
  try {
    assert.equal(runningSubagents(transcript, { now: NOW }), null);
    assert.equal(runningSubagents(join(root, 'other.jsonl'), { now: NOW }), null);
    assert.equal(runningSubagents(null), null);
    assert.equal(runningSubagents('/x/not-a-transcript.txt'), null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a missing meta file counts as running, and only the newest files are read for a model', () => {
  const runs = Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, ageMs: 1_000 + i * 100, model: 'claude-sonnet-5-5' }));
  const { root, transcript } = fixture(runs);
  rmSync(join(root, 'sess1', 'subagents', 'agent-r0.meta.json'));
  try {
    const r = runningSubagents(transcript, { now: NOW });
    assert.equal(r.count, 8);
    assert.deepEqual(r.families, [{ family: 'sonnet', runs: 5 }], 'models read for at most five files');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const user = (content) => JSON.stringify({ type: 'user', message: { role: 'user', content } });
const asst = (text) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const MIN = 60_000;
const ids = (runs) => runs.map((r) => r.id);

test('workingSubagents keeps a run silent for 5 minutes, drops one older than 10 and drops a finished one', () => {
  const { root, transcript } = fixture([
    { id: 'quiet', ageMs: 5 * MIN },
    { id: 'gone', ageMs: 11 * MIN },
    { id: 'done', ageMs: 1_000, finished: true },
    { id: 'edge', ageMs: RUNNING_WINDOW_MS },
  ]);
  try {
    assert.deepEqual(ids(workingSubagents(transcript, { now: NOW })), ['quiet', 'edge']);
    // The statusline chip counts the same runs.
    assert.equal(runningSubagents(transcript, { now: NOW }).count, 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The chip and the bar count by one rule. With a 30 s window the chip went out during every long tool call: measured
// 2026-12-06, a working run is silent for longer than 30 s during 32% of its running time.
test('the chip keeps a run that has been silent for minutes and drops one the user interrupted', () => {
  const model = (m) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', model: m, content: [{ type: 'text', text: 'x' }] } });
  const { root, transcript } = fixture([
    { id: 'testing', ageMs: 4 * MIN, model: 'claude-sonnet-5-5' },
    { id: 'thinking', ageMs: 90_000, model: 'claude-opus-5-5' },
    { id: 'stopped', ageMs: 1_000, lines: [model('claude-haiku-5-5'), user('[Request interrupted by user]')] },
    { id: 'resumed', ageMs: 1_000, lines: [user('[Request interrupted by user]'), model('claude-haiku-5-5')] },
  ]);
  try {
    const r = runningSubagents(transcript, { now: NOW });
    assert.equal(r.count, 3);
    assert.deepEqual(r.families, [{ family: 'haiku', runs: 1 }, { family: 'opus', runs: 1 }, { family: 'sonnet', runs: 1 }]);
    assert.deepEqual(ids(workingSubagents(transcript, { now: NOW })), ['resumed', 'thinking', 'testing']);
    // The window is still an argument: a caller that wants the old 30 s gets it.
    assert.equal(runningSubagents(transcript, { now: NOW, windowMs: 30_000 }).count, 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('workingSubagents drops a run whose last user or assistant record is the interrupt marker', () => {
  const marker = '[Request interrupted by user';
  const { root, transcript } = fixture([
    { id: 'str', ageMs: 1_000, lines: [asst('x'), user(`${marker}]`)] },
    { id: 'list', ageMs: 1_000, lines: [asst('x'), user([{ type: 'text', text: `${marker}]` }])] },
    { id: 'tooluse', ageMs: 1_000, lines: [asst('x'), user(`${marker} for tool use]`)] },
    { id: 'trailing', ageMs: 1_000, lines: [asst('x'), user(`${marker}]`), JSON.stringify({ type: 'attachment', note: '"type":"user"' })] },
    { id: 'later', ageMs: 1_000, lines: [asst('x'), user(`${marker}]`), user('carry on')] },
    { id: 'reply', ageMs: 1_000, lines: [user(`${marker}]`), asst('back at it')] },
    { id: 'plain', ageMs: 1_000, lines: [asst('x'), user('ordinary')] },
    { id: 'garbage', ageMs: 1_000, lines: ['not json "type":"user"'] },
    { id: 'empty', ageMs: 1_000, lines: [] },
  ]);
  try {
    assert.deepEqual(ids(workingSubagents(transcript, { now: NOW })), ['empty', 'garbage', 'later', 'plain', 'reply']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('workingSubagents finds the marker in the last 16 KiB of a long transcript and ignores a cut first line', () => {
  const filler = JSON.stringify({ type: 'attachment', pad: 'p'.repeat(5000) });
  const { root, transcript } = fixture([
    // The marker is the last user record, behind more than 16 KiB of other records.
    { id: 'long', ageMs: 1_000, lines: [asst('x'), user('[Request interrupted by user]'), filler, filler, filler, filler] },
    // One user record bigger than the tail: the tail holds only the cut inside of it.
    { id: 'huge', ageMs: 1_000, lines: [user(`[Request interrupted by user]${'z'.repeat(40_000)}`)] },
  ]);
  try {
    assert.deepEqual(ids(workingSubagents(transcript, { now: NOW })), ['huge', 'long']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('workingSubagents returns type and description from meta, null for a missing, blank or garbage meta', () => {
  const { root, transcript } = fixture([
    { id: 'a', ageMs: 1_000, meta: { agentType: '  t1-worker ', description: ' Find callers\n' } },
    { id: 'b', ageMs: 2_000, meta: { agentType: 5, description: '   ' } },
    { id: 'c', ageMs: 3_000, meta: '{not json' },
    { id: 'd', ageMs: 4_000, meta: null },
    { id: 'e', ageMs: 5_000, meta: 'null' },
  ]);
  try {
    const runs = workingSubagents(transcript, { now: NOW });
    assert.deepEqual(runs.map((r) => [r.id, r.type, r.description]), [
      ['a', 't1-worker', 'Find callers'], ['b', null, null], ['c', null, null], ['d', null, null], ['e', null, null],
    ]);
    assert.equal(runs[0].file, join(root, 'sess1', 'subagents', 'agent-a.jsonl'));
    assert.equal(runs[0].mtimeMs, NOW - 1_000);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('workingSubagents orders newest written first, ties by id, and gives [] without a usable path', () => {
  const { root, transcript } = fixture([
    { id: 'b', ageMs: 3_000 }, { id: 'a', ageMs: 3_000 }, { id: 'c', ageMs: 1_000 }, { id: 'd', ageMs: 9_000 },
  ]);
  try {
    assert.deepEqual(ids(workingSubagents(transcript, { now: NOW })), ['c', 'a', 'b', 'd']);
    assert.deepEqual(workingSubagents(join(root, 'other.jsonl'), { now: NOW }), []);
    assert.deepEqual(workingSubagents(null), []);
    assert.deepEqual(workingSubagents(undefined), []);
    assert.deepEqual(workingSubagents('/x/not-a-transcript.txt'), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('endedSubagents lists the runs that ended within the last minute, finished by meta or by the interrupt marker, newest written first', () => {
  const { root, transcript } = fixture([
    { id: 'fin-new', ageMs: 5_000, finished: true },
    { id: 'fin-old', ageMs: 59_000, finished: true },
    { id: 'fin-edge', ageMs: ENDED_WINDOW_MS, finished: true },
    { id: 'fin-stale', ageMs: ENDED_WINDOW_MS + 1_000, finished: true },
    { id: 'stopped', ageMs: 20_000, lines: [asst('x'), user('[Request interrupted by user]')] },
    { id: 'stopped-stale', ageMs: 61_000, lines: [asst('x'), user('[Request interrupted by user]')] },
    { id: 'running', ageMs: 2_000, model: 'claude-sonnet-5-5' },
    { id: 'quiet', ageMs: 30_000, model: 'claude-sonnet-5-5' },
    { id: 'unfinished-meta', ageMs: 3_000, finished: false, model: 'claude-sonnet-5-5' },
  ]);
  try {
    const ended = endedSubagents(transcript, { now: NOW });
    assert.deepEqual(ids(ended), ['fin-new', 'stopped', 'fin-old', 'fin-edge']);
    // The same fields workingSubagents gives, and nothing else.
    assert.deepEqual(Object.keys(ended[0]), ['id', 'file', 'mtimeMs', 'type', 'description']);
    assert.equal(ended[0].file, join(root, 'sess1', 'subagents', 'agent-fin-new.jsonl'));
    assert.equal(ended[0].mtimeMs, NOW - 5_000);
    assert.equal(ended[0].type, 't1-worker');
    // A run is in one list or the other, never both, and the running list is unchanged.
    assert.deepEqual(ids(workingSubagents(transcript, { now: NOW })), ['running', 'unfinished-meta', 'quiet']);
    assert.ok(workingSubagents(transcript, { now: NOW }).every((r) => Object.keys(r).join() === 'id,file,mtimeMs,type,description'));
    assert.equal(runningSubagents(transcript, { now: NOW }).count, 3);
    // The window is an argument.
    assert.deepEqual(ids(endedSubagents(transcript, { now: NOW, windowMs: 10_000 })), ['fin-new']);
    // A run that ended long ago but inside the running window is in neither list.
    assert.deepEqual(ids(endedSubagents(transcript, { now: NOW + 5 * MIN })), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('endedSubagents breaks ties by id and gives [] without a usable path', () => {
  const { root, transcript } = fixture([
    { id: 'b', ageMs: 3_000, finished: true }, { id: 'a', ageMs: 3_000, finished: true }, { id: 'c', ageMs: 1_000, finished: true },
  ]);
  try {
    assert.deepEqual(ids(endedSubagents(transcript, { now: NOW })), ['c', 'a', 'b']);
    assert.deepEqual(endedSubagents(join(root, 'other.jsonl'), { now: NOW }), []);
    assert.deepEqual(endedSubagents(null), []);
    assert.deepEqual(endedSubagents(undefined), []);
    assert.deepEqual(endedSubagents('/x/not-a-transcript.txt'), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function data(extra = {}) {
  return {
    summary: { hitRate: 0.9 },
    ttl: { total: 100, pct1h: 1 },
    cost: { savings: 1500 },
    options: { days: 1, windowLabel: '1d' },
    lastActivity: Date.now(),
    contextWindow: { size: '200k', maxContext: 100000 },
    ctxLive: { usedPct: 47, size: 1_000_000 },
    spikeChip: null,
    caps: { windows: [{ key: 'five_hour', usedPct: 31 }] },
    model: 'Opus 5',
    effort: 'high',
    delegationSaved: 0,
    ...extra,
  };
}
const running = (lang) => ({ count: 2, families: [{ family: 'sonnet', runs: 1 }, { family: 'opus', runs: 1 }], lang });
const opts = { color: false, timer: false, mode: 'icon' };

test('the chip is the first thing on the first line, in Korean and in English', () => {
  const ko = plain(formatReport(data({ runningSubagents: running('ko') }), { ...opts, columns: 120 }));
  assert.ok(ko.startsWith('⏳ 서브에이전트 2개 실행 중 (sonnet 1, opus 1)'), ko.split('\n')[0]);
  const en = plain(formatReport(data({ runningSubagents: running('en') }), { ...opts, columns: 120 }));
  assert.ok(en.startsWith('⏳ 2 subagents running (sonnet 1, opus 1)'), en.split('\n')[0]);
  const one = plain(formatReport(data({ runningSubagents: { count: 1, families: [], lang: 'en' } }), { ...opts, columns: 120 }));
  assert.ok(one.startsWith('⏳ 1 subagent running · '), one.split('\n')[0]);
});

test('text mode drops the glyph and the narrow set has none', () => {
  const text = plain(formatReport(data({ runningSubagents: running('en') }), { ...opts, mode: 'text' }));
  assert.ok(text.startsWith('2 subagents running'));
  const narrow = plain(formatReport(data({ runningSubagents: running('en') }), { ...opts, mode: 'narrow' }));
  assert.ok(narrow.startsWith('2 subagents running'));
});

test('no chip when nothing is running, and the line is unchanged', () => {
  const plainOut = formatReport(data(), { ...opts, columns: 120 });
  assert.ok(!plainOut.includes('running'));
  assert.equal(formatReport(data({ runningSubagents: null }), { ...opts, columns: 120 }), plainOut);
});

test('with a headline row the chip joins that row and the row still fits', () => {
  const totals = { total: 288, since: Date.parse('2026-11-01T12:00:00'), pairs: [
    { from: 'opus', to: 'sonnet', runs: 130, usd: 241 }, { from: 'opus', to: 'haiku', runs: 51, usd: 21.1 },
    { from: 'fable', to: 'sonnet', runs: 8, usd: 14.7 }, { from: 'fable', to: 'opus', runs: 3, usd: 7.75 } ] };
  const out = plain(formatReport(data({ delegationSaved: 288, delegationTotals: totals, runningSubagents: running('ko') }), { ...opts, columns: 120 }));
  const first = out.split('\n')[0];
  assert.ok(first.startsWith('⏳ 서브에이전트 2개 실행 중'), first);
  assert.ok(first.includes('Routing saved'));
  assert.ok(cellWidth(first) <= 116, `first row is ${cellWidth(first)} cells`);
  assert.equal(out.split('\n').filter((l) => l.includes('서브에이전트')).length, 1);
});

test('a user segment list hides the chip unless it names running, subagents or delegated', () => {
  const d = data({ runningSubagents: running('en') });
  assert.ok(!plain(formatReport(d, { ...opts, segments: ['model'] })).includes('running'));
  for (const name of ['running', 'subagents', 'delegated']) {
    assert.ok(plain(formatReport(d, { ...opts, segments: ['model', name] })).startsWith('⏳ 2 subagents running'), name);
  }
});
