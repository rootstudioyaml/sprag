/**
 * Claude Code 2.1.336+ counts `context_window.used_percentage` against the
 * auto-compact window, while older builds, the desktop mod and `sprag bar` count
 * against the full window. src/ctx-fill.js recounts every payload against the
 * compact window so all screens show the same number.
 *
 * The state folder and HOME are a temp sandbox: nothing here reads the real
 * ~/.claude or the real user data folder.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SANDBOX = mkdtempSync(join(tmpdir(), 'sprag-ctx-fill-'));
const HOME = join(SANDBOX, 'home');
const CFG = join(SANDBOX, 'cfg');
mkdirSync(join(HOME, '.claude'), { recursive: true });
mkdirSync(CFG, { recursive: true });
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
process.env.XDG_CONFIG_HOME = CFG;
for (const k of ['ANTHROPIC_MODEL', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW', 'DISABLE_AUTO_COMPACT', 'DISABLE_COMPACT']) {
  delete process.env[k];
}
after(() => rmSync(SANDBOX, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const { extractContextUsage } = await import('../src/stdin-payload.js');
const { contextFill, liveContextFor } = await import('../src/ctx-fill.js');
const { recordLiveWindow, liveWindowFor, liveCompactWindowFor, ctxWindowCachePath } = await import('../src/ctx-window-cache.js');
const { ctxWindowFor } = await import('../src/brief.js');

const payload = (cw) => ({ context_window: cw });
const fill = (cw, known) => contextFill(extractContextUsage(payload(cw)), known);

function project(settings) {
  const root = mkdtempSync(join(SANDBOX, 'proj-'));
  mkdirSync(join(root, '.claude'), { recursive: true });
  if (settings) writeFileSync(join(root, '.claude', 'settings.json'), JSON.stringify(settings));
  return root;
}

function withEnv(vars, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try { return fn(); } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// ---------------------------------------------------------------- extract

test('extractContextUsage keeps a window size and a token count when the percentage is null', () => {
  assert.deepEqual(
    extractContextUsage(payload({ context_window_size: 1_000_000, used_percentage: null, total_input_tokens: 0 })),
    { usedPct: null, size: 1_000_000, tokens: 0 },
  );
  assert.equal(fill({ context_window_size: 1_000_000, used_percentage: null, total_input_tokens: 0 }).usedPct, null);
  // Neither a percentage nor a window: nothing to report, even with a token count.
  assert.equal(extractContextUsage(payload({ total_input_tokens: 5_000 })), null);
  assert.equal(extractContextUsage(payload({ used_percentage: null, context_window_size: 0 })), null);
  assert.equal(extractContextUsage({}), null);
  assert.equal(extractContextUsage(null), null);
});

test('extractContextUsage reads each field on its own and rejects junk', () => {
  assert.deepEqual(
    extractContextUsage(payload({ context_window_size: 200_000, used_percentage: 68, total_input_tokens: 136_000 })),
    { usedPct: 68, size: 200_000, tokens: 136_000 },
  );
  assert.deepEqual(extractContextUsage(payload({ used_percentage: 12 })), { usedPct: 12, size: null, tokens: null });
  assert.deepEqual(
    extractContextUsage(payload({ used_percentage: 12, context_window_size: null, total_input_tokens: '' })),
    { usedPct: 12, size: null, tokens: null },
  );
  assert.deepEqual(
    extractContextUsage(payload({ used_percentage: 12, context_window_size: -5, total_input_tokens: -1 })),
    { usedPct: 12, size: null, tokens: null },
  );
});

// ---------------------------------------------------------------- contextFill

test('a 2.1.336 payload is already counted against the compact window', () => {
  const cw = { total_input_tokens: 340_000, context_window_size: 1_000_000, used_percentage: 68 };
  const set = fill(cw, { compactWindow: 500_000 });
  assert.deepEqual(
    { usedPct: set.usedPct, window: set.window, basis: set.basis, fullPct: set.fullPct, size: set.size, tokens: set.tokens },
    { usedPct: 68, window: 500_000, basis: 'compact', fullPct: 34, size: 1_000_000, tokens: 340_000 },
  );
  // No settings and no record: the window is worked out from the percentage.
  const guessed = fill(cw, { compactWindow: null, knownCompact: null });
  assert.equal(guessed.window, 500_000);
  assert.equal(guessed.basis, 'compact');
  assert.equal(guessed.usedPct, 68);
  // A recorded window inside the rounding range wins over the estimate.
  assert.equal(fill(cw, { knownCompact: 497_000 }).window, 497_000);
  // A configured window outside the range is not trusted over the payload's own ratio.
  assert.equal(fill(cw, { compactWindow: 700_000 }).window, 500_000);
});

test('a compact payload whose percentage fits many windows reports no window', () => {
  // 12k tokens at 3% could be a 340k to 480k window: a guess would be arbitrary.
  const cw = { total_input_tokens: 12_000, context_window_size: 1_000_000, used_percentage: 3 };
  const f = fill(cw);
  assert.equal(f.basis, 'compact');
  assert.equal(f.usedPct, 3);
  assert.equal(f.window, null);
  assert.equal(f.fullPct, 1);
  // A recorded window is still taken when it fits the percentage.
  assert.equal(fill(cw, { knownCompact: 400_000 }).window, 400_000);
});

test('a percentage at the ends of the scale uses the configured or recorded window', () => {
  const high = { total_input_tokens: 495_000, context_window_size: 1_000_000, used_percentage: 99.9 };
  assert.equal(fill(high).window, null);
  assert.equal(fill(high, { compactWindow: 500_000 }).window, 500_000);
  assert.equal(fill(high, { knownCompact: 500_000 }).window, 500_000);
  assert.equal(fill(high, { compactWindow: 500_000, knownCompact: 400_000 }).window, 500_000);
});

test('an older payload counted against the full window is recounted against the compact window', () => {
  const cw = { total_input_tokens: 340_000, context_window_size: 1_000_000, used_percentage: 34 };
  const f = fill(cw, { compactWindow: 500_000 });
  assert.equal(f.usedPct, 68);
  assert.equal(f.window, 500_000);
  assert.equal(f.basis, 'compact');
  assert.equal(f.fullPct, 34);
  assert.equal(f.size, 1_000_000);
  // The recount stops at 100.
  assert.equal(fill({ total_input_tokens: 900_000, context_window_size: 1_000_000, used_percentage: 90 }, { compactWindow: 500_000 }).usedPct, 100);
});

test('an old payload with no token count is recounted from the percentage', () => {
  const f = fill({ context_window_size: 1_000_000, used_percentage: 34 }, { compactWindow: 500_000 });
  assert.equal(f.usedPct, 68);
  assert.equal(f.basis, 'compact');
  assert.equal(f.fullPct, null);
});

test('with no compact window the full window stands', () => {
  const f = fill({ total_input_tokens: 340_000, context_window_size: 1_000_000, used_percentage: 34 }, { compactWindow: null });
  assert.equal(f.usedPct, 34);
  assert.equal(f.window, 1_000_000);
  assert.equal(f.basis, 'full');
  assert.equal(f.fullPct, 34);
});

test('a compact window at or above the full window is not applied', () => {
  for (const compactWindow of [1_000_000, 1_500_000]) {
    const f = fill({ total_input_tokens: 340_000, context_window_size: 1_000_000, used_percentage: 34 }, { compactWindow });
    assert.equal(f.usedPct, 34);
    assert.equal(f.window, 1_000_000);
    assert.equal(f.basis, 'full');
  }
});

test('contextFill gives null without a reading and no percentage without one', () => {
  assert.equal(contextFill(null), null);
  const f = contextFill({ usedPct: null, size: 1_000_000, tokens: 0 }, { compactWindow: 500_000 });
  assert.equal(f.usedPct, null);
  assert.equal(f.size, 1_000_000);
});

// ---------------------------------------------------------------- liveContextFor

test('liveContextFor reads the compact window from the settings and from the record', () => {
  const root = project({ autoCompactWindow: 500_000 });
  const stdin = payload({ total_input_tokens: 340_000, context_window_size: 1_000_000, used_percentage: 34 });
  const f = liveContextFor(stdin, { root, sessionId: 'lc-1' });
  assert.equal(f.usedPct, 68);
  assert.equal(f.window, 500_000);

  // A window no settings file mentions: a 2.1.336 payload plus what the statusline recorded.
  const bare = project();
  // 12k tokens at 3%: the full-window figure would be 1%, so the payload counted against a smaller window.
  // (15k tokens would round to 2% on the full window, inside the rounding slack of a 3% reading.)
  const compactPayload = payload({ total_input_tokens: 12_000, context_window_size: 1_000_000, used_percentage: 3 });
  const noRecord = liveContextFor(compactPayload, { root: bare, sessionId: 'lc-2' });
  assert.equal(noRecord.window, null);
  recordLiveWindow('lc-2', 1_000_000, Date.now(), null, 400_000);
  assert.equal(liveContextFor(compactPayload, { root: bare, sessionId: 'lc-2' }).window, 400_000);

  assert.equal(liveContextFor({}, { root }), null);
});

test('liveContextFor does not recount when auto-compaction is turned off', () => {
  const root = project({ autoCompactWindow: 500_000 });
  const stdin = payload({ total_input_tokens: 340_000, context_window_size: 1_000_000, used_percentage: 34 });
  for (const value of ['1', 'true', 'TRUE']) {
    for (const name of ['DISABLE_AUTO_COMPACT', 'DISABLE_COMPACT']) {
      withEnv({ [name]: value }, () => {
        const f = liveContextFor(stdin, { root, sessionId: 'lc-off' });
        assert.equal(f.usedPct, 34, `${name}=${value}`);
        assert.equal(f.basis, 'full');
        assert.equal(f.window, 1_000_000);
      });
    }
  }
  withEnv({ DISABLE_AUTO_COMPACT: '0' }, () => {
    assert.equal(liveContextFor(stdin, { root, sessionId: 'lc-off' }).usedPct, 68);
  });
});

test('liveContextFor looks the compact window up for the payload model', () => {
  const root = project({ model: 'opus', autoCompactWindow: 700_000, modelSettings: { 'claude-opus-5-5': { autoCompactWindow: 500_000 } } });
  const stdin = payload({ total_input_tokens: 340_000, context_window_size: 1_000_000, used_percentage: 34 });
  assert.equal(liveContextFor(stdin, { root, model: 'claude-opus-5-5[1m]' }).window, 500_000);
});

// ---------------------------------------------------------------- cache

test('the compact window is recorded beside the size and read back by session', () => {
  const t0 = 1_800_000_000_000;
  assert.equal(recordLiveWindow('cache-a', 1_000_000, t0, 'm', 500_000), true);
  assert.equal(liveCompactWindowFor('cache-a'), 500_000);
  assert.equal(liveWindowFor('cache-a'), 1_000_000);
  assert.equal(recordLiveWindow('cache-a', 1_000_000, t0 + 5_000, 'm', 500_000), false, 'unchanged: not rewritten');
  // Recording again without a compact window drops it, and the size stays.
  assert.equal(recordLiveWindow('cache-a', 1_000_000, t0 + 6_000, 'm'), true, 'a dropped compact window is a change');
  assert.equal(liveCompactWindowFor('cache-a'), null);
  assert.equal(liveWindowFor('cache-a'), 1_000_000);
  assert.equal(liveCompactWindowFor('nobody'), null);
  assert.equal(liveCompactWindowFor(null), null);
  // Junk compact values are not stored.
  recordLiveWindow('cache-b', 1_000_000, t0, null, -1);
  recordLiveWindow('cache-c', 1_000_000, t0, null, 'x');
  assert.equal(liveCompactWindowFor('cache-b'), null);
  assert.equal(liveCompactWindowFor('cache-c'), null);
  // `file` reads another copy of the state file.
  assert.equal(liveCompactWindowFor('cache-a', ctxWindowCachePath()), null);
});

// ---------------------------------------------------------------- brief

test('the briefing measures against the compact window the statusline counted', () => {
  const root = project(); // no autoCompactWindow in any settings file
  withEnv({ ANTHROPIC_MODEL: undefined, CLAUDE_CODE_AUTO_COMPACT_WINDOW: undefined }, () => {
    const w = ctxWindowFor(0, root, { liveWindow: 1_000_000, liveCompact: 400_000 });
    assert.equal(w.window, 400_000);
    assert.equal(w.modelWindow, 1_000_000);
    assert.equal(w.compactCapped, true);
    const plain = ctxWindowFor(0, root, { liveWindow: 1_000_000 });
    assert.equal(plain.window, 1_000_000);
    assert.equal(plain.compactCapped, false);
  });
});
