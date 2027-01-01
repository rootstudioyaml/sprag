/**
 * `⚠ Ctx 500k+` on a statusline is about the session that line is drawn for.
 *
 * The chip used to follow the largest request any session on the machine had
 * made in the last 24 hours. One session past 500k then lit the warning in
 * every other session's line, beside a context gauge reading 14%, with advice
 * (`/compact`) that session had no use for. The line now judges the chip by
 * the live token count in its own payload. The history log keeps the
 * machine-wide chip, because every session's render writes the same one slot.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chipForIssues, chipForSession, sessionIssues, CONTEXT_CHIP } from '../src/advice.js';
import { CONTEXT_WARN_TOKENS, diagnoseSession } from '../src/stats.js';
import { makeHome, renderStatusline } from './helpers/statusline-home.js';

const WARN = CONTEXT_WARN_TOKENS;

test('with a live count the context chip follows this session alone', () => {
  const pick = (o) => chipForSession({ warnTokens: WARN, ...o });
  // another session crossed the line, this one has not
  assert.equal(pick({ machineChip: CONTEXT_CHIP, liveTokens: 95_000 }), null);
  assert.equal(pick({ machineChip: CONTEXT_CHIP, sessionChip: '⚠ Cache miss', liveTokens: 95_000 }), '⚠ Cache miss');
  // this session crossed it, whatever the machine-wide pick was
  assert.equal(pick({ machineChip: CONTEXT_CHIP, liveTokens: WARN + 1 }), CONTEXT_CHIP);
  assert.equal(pick({ machineChip: null, liveTokens: WARN + 1 }), CONTEXT_CHIP);
  assert.equal(pick({ machineChip: '⚠ Cache miss', sessionChip: '⚠ Cache miss', liveTokens: WARN + 1 }), CONTEXT_CHIP);
  // exactly on the line is not over it, the same test detectContextWindow applies
  assert.equal(pick({ machineChip: null, liveTokens: WARN }), null);
  // under the line the session's own pick decides, not the machine-wide one
  assert.equal(pick({ machineChip: '⚠ Input spike', sessionChip: null, liveTokens: 300_000 }), null);
  assert.equal(pick({ machineChip: '⚠ Input spike', sessionChip: '⚠ Input spike', liveTokens: 10_000 }), '⚠ Input spike');
});

// The size test behind `⚠ Input spike` (one request over 250k) is ordinary on a 1M window. With the context chip scoped
// to the session, a line that kept it would trade one always-on warning for another.
test('a request large by size alone is left to the context chip; far above the baseline still counts', () => {
  const metrics = (over) => ({ requestCount: 40, maxContextPerRequest: 300_000, avgInputPerReq: 200_000, hitRate: 0.95, pct5m: 0, outputRatio: 0.01, writeToReadRatio: 0, totals: { ephemeral5m: 0, ephemeral1h: 1, cacheCreation: 0 }, ...over });
  const baseline = { enough: true, medianAvgInputPerReq: 100_000, medianHitRate: 0.95, medianRequestCount: 40 };
  const bySize = diagnoseSession(metrics(), baseline);
  assert.deepEqual(bySize.map((i) => [i.code, i.byRatio]), [['LARGE_INPUT_PER_REQUEST', false]]);
  assert.equal(chipForIssues(bySize, null), '⚠ Input spike', 'the machine-wide pick is unchanged');
  assert.equal(chipForIssues(sessionIssues(bySize), null), null);

  const byRatio = diagnoseSession(metrics({ avgInputPerReq: 900_000 }), baseline);
  assert.deepEqual(byRatio.map((i) => [i.code, i.byRatio]), [['LARGE_INPUT_PER_REQUEST', true]]);
  assert.equal(chipForIssues(sessionIssues(byRatio), null), '⚠ Input spike');

  // every other issue passes through
  const other = [{ code: 'LOW_HIT_RATE' }, { code: 'LARGE_INPUT_PER_REQUEST', byRatio: false }];
  assert.deepEqual(sessionIssues(other).map((i) => i.code), ['LOW_HIT_RATE']);
});

test('without a live count the machine-wide pick stands', () => {
  for (const liveTokens of [null, undefined, NaN, '620000']) {
    assert.equal(chipForSession({ machineChip: CONTEXT_CHIP, sessionChip: null, liveTokens, warnTokens: WARN }), CONTEXT_CHIP, String(liveTokens));
    assert.equal(chipForSession({ machineChip: null, liveTokens, warnTokens: WARN }), null, String(liveTokens));
  }
});

// ---------------------------------------------------------------------------
// The entry point: bin/cli.js assembles the chip inline, so only a real render
// shows whether it hands the formatter this session's chip.
// ---------------------------------------------------------------------------

/** A transcript of some other session whose one request carried 600k of context. */
function writeHeavySession(home) {
  const dir = join(home.dir, '.claude', 'projects', '-tmp-heavy');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'heavy-session.jsonl'), JSON.stringify({
    requestId: 'req-heavy',
    timestamp: new Date().toISOString(),
    sessionId: 'heavy-session',
    message: {
      id: 'msg-heavy',
      model: 'claude-opus-5',
      usage: {
        input_tokens: 10,
        cache_creation_input_tokens: 100,
        cache_read_input_tokens: 600_000,
        output_tokens: 5,
        cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 0 },
      },
    },
  }) + '\n');
}

const payload = (sessionId, contextWindow) => ({
  session_id: sessionId,
  model: { id: 'claude-opus-5', display_name: 'Opus 5' },
  context_window: { context_window_size: 1_000_000, ...contextWindow },
});

const historyText = (home) => {
  const dir = join(home.dataDir, 'history');
  if (!existsSync(dir)) return '';
  return readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
};

test('a session under the line shows no context chip while another session is over it', () => {
  const home = makeHome('sprag-ctx-scope-');
  try {
    writeHeavySession(home);
    const light = renderStatusline(home, payload('light', { total_input_tokens: 95_000, used_percentage: 10 }));
    assert.doesNotMatch(light, /Ctx 500k\+/, 'a 95k session must not carry another session\'s warning');
    assert.doesNotMatch(light, /Input spike/, 'nor the size-only spike chip the context warning used to outrank');
    assert.match(light, /10%/, 'its own gauge is still drawn');

    const heavy = renderStatusline(home, payload('heavy', { total_input_tokens: 620_000, used_percentage: 62 }));
    assert.match(heavy, /⚠ Ctx 500k\+/, 'the session that is over the line keeps its warning');

    // No token count in the payload (an older Claude Code): nothing says which
    // session this is, so the machine-wide answer is the only one there is.
    const unknown = renderStatusline(home, payload('old', { used_percentage: 10 }));
    assert.match(unknown, /⚠ Ctx 500k\+/);
  } finally {
    home.cleanup();
  }
});

test('the history log keeps one machine-wide chip however the sessions disagree', () => {
  const home = makeHome('sprag-ctx-scope-');
  try {
    writeHeavySession(home);
    for (const [id, tokens] of [['light', 95_000], ['heavy', 620_000], ['light', 95_000], ['heavy', 620_000]]) {
      renderStatusline(home, payload(id, { total_input_tokens: tokens, used_percentage: Math.round(tokens / 10_000) }));
    }
    assert.equal(JSON.parse(readFileSync(join(home.dataDir, 'last-chip.json'), 'utf8')).chip, CONTEXT_CHIP);
    const log = historyText(home);
    assert.equal(log.split('⚠ Ctx 500k+').length - 1 >= 1, true, 'the warning is logged');
    assert.doesNotMatch(log, /resolved/, 'a light session\'s render must not log the warning as resolved');
    assert.equal((log.match(/^- \d\d:\d\d:\d\d /gm) || []).length, 1, 'four renders, one transition');
  } finally {
    home.cleanup();
  }
});
