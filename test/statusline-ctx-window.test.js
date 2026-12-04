/**
 * The context chip counts against the auto-compact window when the live reading
 * carries one (`Ctx 68% of 500k`), and verbose adds the full-window figure.
 * A reading without `window` (the older `{ usedPct, size }` shape) stays a plain
 * full-window figure.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// config.js resolves its file when first loaded, so the temp dir is set before
// anything from src/ is imported.
const tmp = mkdtempSync(join(tmpdir(), 'cts-ctx-window-'));
process.env.XDG_CONFIG_HOME = tmp;
after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const { formatReport, YELLOW, GREEN, RED } = await import('../src/formatters/statusline.js');

const strip = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

function data(ctxLive) {
  return {
    summary: { hitRate: 0.9 },
    ttl: { total: 100, pct1h: 1 },
    cost: { savings: 0 },
    options: { days: 1, windowLabel: '1d', version: '3.0.0' },
    lastActivity: Date.now(),
    contextWindow: { size: '200k', maxContext: 100000 },
    ctxLive,
    spikeChip: null,
    caps: null,
  };
}

const COMPACT = { usedPct: 68, size: 1_000_000, window: 500_000, basis: 'compact', fullPct: 34, tokens: 340_000 };
const render = (ctxLive, opts) => formatReport(data(ctxLive), { color: false, segments: ['ctx'], ...opts });

test('text mode counts against the compact window and shows the full-window figure only in verbose', () => {
  const short = strip(render(COMPACT, { mode: 'text', verbose: false }));
  assert.match(short, /Ctx 68% of 500k/);
  assert.doesNotMatch(short, /34% of 1M/);
  assert.doesNotMatch(short, /\(/);
  const long = strip(render(COMPACT, { mode: 'text', verbose: true }));
  assert.match(long, /Ctx 68% of 500k \(34% of 1M\)/);
});

test('icon mode keeps the short chip and adds the full-window figure in verbose', () => {
  const short = strip(render(COMPACT, { mode: 'icon', verbose: false }));
  assert.match(short, /68%/);
  assert.doesNotMatch(short, /of 500k|34% of 1M/);
  const long = strip(render(COMPACT, { mode: 'icon', verbose: true }));
  assert.match(long, /Ctx 68% of 500k \(34% of 1M\)/);
});

test('the tone follows the percentage on the compact window', () => {
  const tone = (usedPct) => {
    const out = render({ ...COMPACT, usedPct, fullPct: Math.round(usedPct / 2) }, { mode: 'text', verbose: false, color: true });
    return out.slice(0, out.indexOf('Ctx'));
  };
  assert.equal(tone(68), GREEN);
  assert.equal(tone(70), YELLOW);
  assert.equal(tone(89), YELLOW);
  assert.equal(tone(90), RED);
  // 68% is well under the yellow line on the full window (34%) and still
  // reads green: the tone does not use fullPct.
  assert.notEqual(tone(68), YELLOW);
});

test('a reading on the full window renders as before', () => {
  const legacy = { usedPct: 47, size: 1_000_000 };
  assert.match(strip(render(legacy, { mode: 'text', verbose: false })), /Ctx 47% of 1M/);
  assert.match(strip(render(legacy, { mode: 'text', verbose: true })), /Ctx 47% of 1M(?! \()/);
  const full = { usedPct: 47, size: 1_000_000, window: 1_000_000, basis: 'full', fullPct: 47, tokens: 470_000 };
  assert.match(strip(render(full, { mode: 'text', verbose: true })), /Ctx 47% of 1M(?! \()/);
});

test('a compact reading with no known window shows the bare percentage', () => {
  const unknown = { usedPct: 3, size: 1_000_000, window: null, basis: 'compact', fullPct: 1, tokens: 12_000 };
  const out = strip(render(unknown, { mode: 'text', verbose: true }));
  assert.match(out, /Ctx 3%/);
  assert.doesNotMatch(out, /of 1M|\(/);
});
