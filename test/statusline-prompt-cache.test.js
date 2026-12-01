/**
 * Claude Code 2.1.333 started sending `prompt_cache` in the statusline payload,
 * and the desktop mod passes `$.session.usage().promptCache` in the same shape.
 * When it is there the TTL chip uses it: the bucket the last request wrote and
 * the expiry time, instead of the transcript split and the last activity
 * across sessions. Without it the old estimate stays.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPromptCache } from '../src/stdin-payload.js';
import { formatReport } from '../src/formatters/statusline.js';

function statusline(extra = {}) {
  return formatReport({
    summary: { hitRate: 0.94 },
    // A 5m-heavy split and a gateway guess, so a report that wins is visible.
    ttl: { total: 1000, pct1h: 0.1, pct5m: 0.9, gatewayObserved: true },
    cost: { savings: 1 },
    options: { windowLabel: 'last 1d', windowHours: 24, version: '0.0.0' },
    lastActivity: Date.now() - 60_000,
    contextWindow: null,
    ctxLive: null,
    spikeChip: null,
    caps: null,
    model: null,
    ...extra,
  }, { color: false, mode: 'text', verbose: true, singleLine: true });
}

function remainingSeconds(line) {
  const m = /expires in (\d+):(\d+)/.exec(line);
  assert.ok(m, `no countdown in: ${line}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

test('extractPromptCache reads the bucket and the expiry, in milliseconds', () => {
  assert.deepEqual(
    extractPromptCache({ prompt_cache: { warm: true, ttl: '1h', expires_at: 1_764_550_000 } }),
    { ttl: '1h', expiresAtMs: 1_764_550_000_000 },
  );
  assert.deepEqual(
    extractPromptCache({ prompt_cache: { warm: false, ttl: '5m', expires_at: null } }),
    { ttl: '5m', expiresAtMs: null },
  );
});

test('a missing or unreadable prompt_cache leaves the estimate in place', () => {
  assert.equal(extractPromptCache({}), null);
  assert.equal(extractPromptCache(null), null);
  assert.equal(extractPromptCache({ prompt_cache: 'warm' }), null);
  assert.equal(extractPromptCache({ prompt_cache: { ttl: '24h', expires_at: 1 } }), null);
});

test('the reported bucket and expiry drive the chip', () => {
  const expiresAtMs = Date.now() + 40 * 60_000;
  const out = statusline({ promptCache: { ttl: '1h', expiresAtMs } });
  assert.match(out, /Cache 1h bucket/, 'measured by Claude Code, so no question mark and no 5m guess');
  const left = remainingSeconds(out);
  assert.ok(left <= 40 * 60 && left > 39 * 60, `about 40 minutes left, got ${left}s`);
});

test('a reported cold cache shows the bucket without a countdown', () => {
  const out = statusline({ promptCache: { ttl: '5m', expiresAtMs: null } });
  assert.match(out, /Cache 5m bucket/);
  assert.doesNotMatch(out, /expires in/);
});

test('a pinned bucket still outranks the report, and the clock still follows the expiry', () => {
  const expiresAtMs = Date.now() + 2 * 60_000;
  const out = statusline({ ttlBucket: '5m', promptCache: { ttl: '1h', expiresAtMs } });
  assert.match(out, /Cache 5m bucket/);
  const left = remainingSeconds(out);
  assert.ok(left <= 120 && left > 100, `about two minutes left, got ${left}s`);
});

test('without a report the transcript estimate is unchanged', () => {
  const out = statusline();
  assert.match(out, /Cache 5m bucket/);
  assert.ok(remainingSeconds(out) <= 300);
});
