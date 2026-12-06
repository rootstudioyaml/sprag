/**
 * last-caps.json is written by every open statusline, and sessions see
 * different limit values. mergeCaps keeps the file stable: per window, the
 * freshest reset window wins and, inside one, the larger usage.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// caps-cache resolves its file when it loads, so the sandbox comes first.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'cts-caps-merge-')));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.XDG_CONFIG_HOME = join(home, 'config');
process.env.APPDATA = join(home, 'config');
mkdirSync(join(home, 'config'), { recursive: true });

const { mergeCaps, persistSnapshot, loadRecentSnapshot } = await import('../src/caps-cache.js');

after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const SEC = 1000;
const RESET = NOW / 1000 + 3 * 3600;
const win = (key, usedPct, resetsAt = RESET, extra = {}) => ({ key, usedPct, resetsAt, ...extra });
const file = (windows, capturedAt = NOW) => ({ capturedAt, caps: { windows }, model: null });
const pctOf = (caps, key) => caps?.windows.find((w) => w.key === key)?.usedPct;

test('the same window saved as 16, 21, 16 keeps 21', () => {
  let prev = null;
  const seen = [];
  for (const [i, pct] of [16, 21, 16].entries()) {
    const now = NOW + i * 2 * SEC;
    const caps = mergeCaps(prev, { windows: [win('seven_day', pct)] }, now);
    seen.push(pctOf(caps, 'seven_day'));
    prev = { capturedAt: now, caps };
  }
  assert.deepEqual(seen, [16, 21, 21]);
});

test('a snapshot with no windows leaves the previous windows in place', () => {
  const prev = file([win('seven_day', 21, RESET, { seenAt: NOW - 5 * SEC })]);
  const caps = mergeCaps(prev, null, NOW);
  assert.equal(pctOf(caps, 'seven_day'), 21);
  assert.equal(mergeCaps(null, null, NOW), null);
});

test('a previous window not reported for over 10 minutes is dropped when this snapshot lacks it', () => {
  const prev = file([
    win('seven_day', 21, RESET, { seenAt: NOW - 10 * MIN - 1 }),
    win('five_hour', 8, RESET, { seenAt: NOW - 9 * MIN }),
  ]);
  const caps = mergeCaps(prev, { windows: [win('spend_limit', 5, null)] }, NOW);
  assert.deepEqual(caps.windows.map((w) => w.key), ['five_hour', 'spend_limit']);
  // With no seenAt the file's own capturedAt stands in for it.
  const legacy = { capturedAt: NOW - 11 * MIN, caps: { windows: [win('seven_day', 21)] } };
  assert.equal(mergeCaps(legacy, null, NOW), null);
});

test('a window whose resetsAt has passed is dropped on either side', () => {
  const past = NOW / 1000 - 1;
  const prev = file([win('seven_day', 90, past), win('five_hour', 10)]);
  const caps = mergeCaps(prev, { windows: [win('seven_day_opus', 50, past), win('seven_day_sonnet', 5)] }, NOW);
  assert.deepEqual(caps.windows.map((w) => w.key), ['five_hour', 'seven_day_sonnet']);
  assert.equal(mergeCaps(file([win('seven_day', 90, NOW / 1000)]), null, NOW), null);
});

test('resetsAt more than 60 seconds apart: the later window wins even with a smaller value', () => {
  const later = RESET + 61;
  const a = mergeCaps(file([win('seven_day', 90)]), { windows: [win('seven_day', 3, later)] }, NOW);
  assert.deepEqual([pctOf(a, 'seven_day'), a.windows[0].resetsAt, a.windows[0].seenAt], [3, later, NOW]);
  // The stored window is the later one: it stays untouched, with its own seenAt.
  const b = mergeCaps(file([win('seven_day', 3, later, { seenAt: NOW - SEC })]), { windows: [win('seven_day', 90)] }, NOW);
  assert.deepEqual([pctOf(b, 'seven_day'), b.windows[0].resetsAt, b.windows[0].seenAt], [3, later, NOW - SEC]);
  // Exactly 60 seconds apart is still one window: the larger value wins.
  const c = mergeCaps(file([win('seven_day', 90)]), { windows: [win('seven_day', 3, RESET + 60)] }, NOW);
  assert.equal(pctOf(c, 'seven_day'), 90);
});

test('inside one window the stored maximum is kept and its seenAt refreshed; a larger or equal value replaces it', () => {
  const kept = mergeCaps(file([win('seven_day', 21, RESET, { seenAt: NOW - 8 * MIN })]), { windows: [win('seven_day', 16, RESET + 30)] }, NOW);
  assert.deepEqual([kept.windows[0].usedPct, kept.windows[0].resetsAt, kept.windows[0].seenAt], [21, RESET, NOW]);
  const up = mergeCaps(file([win('seven_day', 21)]), { windows: [win('seven_day', 22, RESET + 30)] }, NOW);
  assert.deepEqual([up.windows[0].usedPct, up.windows[0].resetsAt], [22, RESET + 30]);
  const tie = mergeCaps(file([win('seven_day', 21)]), { windows: [win('seven_day', 21, RESET + 30)] }, NOW);
  assert.equal(tie.windows[0].resetsAt, RESET + 30);
});

test('when both windows carry spend, spend decides rather than usedPct', () => {
  const prev = file([win('spend_limit', 90, RESET, { spend: 5, maxBudget: 10 })]);
  const lowerSpend = mergeCaps(prev, { windows: [win('spend_limit', 95, RESET, { spend: 4, maxBudget: 10 })] }, NOW);
  assert.deepEqual([lowerSpend.windows[0].usedPct, lowerSpend.windows[0].spend, lowerSpend.windows[0].maxBudget], [90, 5, 10]);
  const higherSpend = mergeCaps(prev, { windows: [win('spend_limit', 10, RESET, { spend: 6, maxBudget: 10 })] }, NOW);
  assert.deepEqual([higherSpend.windows[0].usedPct, higherSpend.windows[0].spend], [10, 6]);
  // Without spend on both sides it falls back to usedPct.
  const mixed = mergeCaps(prev, { windows: [win('spend_limit', 95, RESET)] }, NOW);
  assert.equal(mixed.windows[0].usedPct, 95);
});

test('a window with an unknown resetsAt: the larger value holds for 30 seconds, then the incoming one wins', () => {
  const seen = (ago) => file([win('litellm_budget', 40, null, { seenAt: NOW - ago })]);
  const next = { windows: [win('litellm_budget', 25, null)] };
  const within = mergeCaps(seen(30 * SEC), next, NOW);
  assert.deepEqual([within.windows[0].usedPct, within.windows[0].seenAt], [40, NOW - 30 * SEC]); // no seenAt refresh
  const after30 = mergeCaps(seen(30 * SEC + 1), next, NOW);
  assert.deepEqual([after30.windows[0].usedPct, after30.windows[0].seenAt], [25, NOW]);
  const larger = mergeCaps(seen(SEC), { windows: [win('litellm_budget', 50, null)] }, NOW);
  assert.equal(larger.windows[0].usedPct, 50);
  // One side knowing its reset time and the other not counts as unknown.
  const oneSided = mergeCaps(file([win('seven_day', 40, RESET, { seenAt: NOW - SEC })]), { windows: [win('seven_day', 25, null)] }, NOW);
  assert.equal(oneSided.windows[0].usedPct, 40);
});

test('windows come out ordered five_hour, seven_day, seven_day_*, then the rest by key, whatever the input order', () => {
  const keys = ['litellm_budget', 'seven_day_sonnet', 'spend_limit', 'seven_day_opus', 'five_hour', 'seven_day'];
  const caps = mergeCaps(null, { windows: keys.map((k) => win(k, 10)) }, NOW);
  assert.deepEqual(caps.windows.map((w) => w.key), ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'litellm_budget', 'spend_limit']);
  const split = mergeCaps(file([win('seven_day_opus', 1), win('litellm_budget', 2)]), { windows: [win('five_hour', 3), win('seven_day', 4)] }, NOW);
  assert.deepEqual(split.windows.map((w) => w.key), ['five_hour', 'seven_day', 'seven_day_opus', 'litellm_budget']);
});

test('persistSnapshot merges into the real file: 21, 16, then no window still reads back 21', () => {
  const now = Date.now();
  const reset = Math.floor(now / 1000) + 3600;
  persistSnapshot({ caps: { windows: [win('seven_day', 21, reset)] }, model: 'm1' }, { now });
  persistSnapshot({ caps: { windows: [win('seven_day', 16, reset)] }, model: 'm2' }, { now: now + 2 * SEC });
  persistSnapshot({ caps: null, model: 'm3' }, { now: now + 4 * SEC });
  const snap = loadRecentSnapshot();
  assert.equal(pctOf(snap.caps, 'seven_day'), 21);
  assert.equal(snap.model, 'm3'); // the model is this render's own, never merged
});
