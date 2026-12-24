// A rescan that changes figures for days the team sync already uploaded (the
// v3 repricing, a run found late) must make the next sync re-send those days.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// The ledger path resolves from the environment when the module loads.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'cts-ledger-change-')));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.XDG_CONFIG_HOME = join(home, 'config');
process.env.APPDATA = join(home, 'config');

const ledger = await import('../src/savings-ledger.js');
const { ledgerWindow, REPRICED_FROM, syncTeam, loadTeamState, saveTeamState } = await import('../src/team-sync.js');

after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

const at = (d, h = 12) => new Date(2026, 9, d, h, 0).getTime();
const ev = (key, day, usd) => ({ key, ts: at(day), usd, cost: 0.1, to: 'claude-sonnet-5-5', basis: 'v3' });

test('ledgerWindow reaches back to the day the ledger changed, capped at 30 days', () => {
  const now = at(31);
  const synced = { ledgerSyncedThrough: '2026-10-31' };
  assert.equal(ledgerWindow(synced, now).startKey, '2026-10-30');
  assert.equal(ledgerWindow(synced, now, { changedSince: at(20, 23) }).startKey, '2026-10-20');
  // a change inside the usual window does not shrink it
  assert.equal(ledgerWindow({ ledgerSyncedThrough: '2026-10-10' }, now, { changedSince: at(25) }).startKey, '2026-10-09');
  // never further back than the 30-day window
  assert.equal(ledgerWindow(synced, now, { changedSince: new Date(2026, 6, 1).getTime() }).startKey, '2026-10-02');
  assert.equal(ledgerWindow(synced, now, { changedSince: null }).startKey, '2026-10-30');
});

test('a ledger from before the mark existed is re-sent once, from its earliest event', () => {
  ledger.recordDelegationEvents([ev('/a/subagents/r0.jsonl', 5, 1)]);
  const first = ledger.changedSinceForSync();
  assert.equal(first.initial, true);
  assert.equal(first.since, at(5));
  assert.ok(ledger.clearChangedSince(first.seq));
  assert.equal(ledger.changedSinceForSync(), null);
});

test('recording events marks the earliest changed day; an unchanged rescan does not', () => {
  ledger.recordDelegationEvents([ev('/a/subagents/r1.jsonl', 18, 1), ev('/a/subagents/r2.jsonl', 22, 2)]);
  const first = ledger.changedSinceForSync();
  assert.equal(first.since, at(18));
  assert.ok(ledger.clearChangedSince(first.seq));
  assert.equal(ledger.changedSinceForSync(), null);

  // the same figures again: nothing to re-send
  ledger.recordDelegationEvents([ev('/a/subagents/r1.jsonl', 18, 1), ev('/a/subagents/r2.jsonl', 22, 2)]);
  assert.equal(ledger.changedSinceForSync(), null);

  // a repriced run from the 22nd marks the 22nd
  ledger.recordDelegationEvents([ev('/a/subagents/r2.jsonl', 22, 5)]);
  assert.equal(ledger.changedSinceForSync().since, at(22));
});

test('a change made while the sync was uploading survives the clear', () => {
  const seen = ledger.changedSinceForSync();
  // the scan reprices an older run before the sync finishes
  ledger.recordDelegationEvents([ev('/a/subagents/r1.jsonl', 18, 3)]);
  assert.equal(ledger.clearChangedSince(seen.seq), false);
  assert.equal(ledger.changedSinceForSync().since, at(18));
});

// A corrected price table changes days that are already on the server. Each
// machine re-sends them once, or they keep the wrong dollars for good.
test('ledgerWindow reaches back to REPRICED_FROM until this machine has re-sent from it', () => {
  const [y, m, d] = REPRICED_FROM.split('-').map(Number);
  const plus = (n) => new Date(y, m - 1, d + n, 12).getTime();
  const key = (ms) => { const x = new Date(ms); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  const synced = { ledgerSyncedThrough: key(plus(10)) };
  assert.equal(ledgerWindow(synced, plus(10)).startKey, REPRICED_FROM);
  assert.equal(ledgerWindow({ ...synced, repricedFrom: '2026-01-01' }, plus(10)).startKey, REPRICED_FROM, 'an earlier correction does not count');
  assert.equal(ledgerWindow({ ...synced, repricedFrom: REPRICED_FROM }, plus(10)).startKey, key(plus(9)));
  // still no further back than 30 days
  assert.equal(ledgerWindow({ ledgerSyncedThrough: key(plus(60)) }, plus(60)).startKey, key(plus(31)));
});

test('syncTeam re-sends an Opus 5.6 day at the right rate once, and only a success marks it', async () => {
  const dir = mkdtempSync(join(home, 'reprice-'));
  const now = new Date(2026, 11, 24, 12).getTime();
  const totals = { input: 1_000_000, cacheCreation: 0, cacheRead: 0, ephemeral5m: 0, ephemeral1h: 0, output: 1_000_000 };
  const sessions = [21, 24].map((d) => ({ sessionId: `s${d}`, startTime: new Date(2026, 11, d, 9), endTime: new Date(2026, 11, d, 10), requestCount: 1, totals, model: 'claude-opus-5-6' }));
  saveTeamState({ version: 1, memberKey: 'spk_x', teamName: 'Acme', displayName: 'me', ledgerSyncedThrough: '2026-12-24', promptCapture: false }, dir);
  const uploads = [];
  const fetch = async (url, init) => {
    if (String(url).endsWith('/ledger_upsert')) uploads.push(JSON.parse(init.body).rows);
    return { ok: true, status: 200, json: async () => ({ rules: [], prompt_capture: false }) };
  };
  const run = (f, at) => syncTeam({ fetch: f, now: at, dir, env: {}, sessions, coworkSessions: [], codexSessions: [], codexDocEvents: [], codexPrices: null, force: true });
  await run(async () => { throw new Error('offline'); }, now);
  assert.equal(loadTeamState(dir).repricedFrom, undefined);
  const first = await run(fetch, now + 1000);
  assert.equal(first.error, undefined);
  assert.deepEqual(uploads[0].map((r) => [r.day, r.spent_usd]), [['2026-12-21', 24], ['2026-12-24', 24]]);
  assert.equal(loadTeamState(dir).repricedFrom, REPRICED_FROM);
  await run(fetch, now + 2000);
  assert.deepEqual(uploads[1].map((r) => r.day), ['2026-12-24']);
});
