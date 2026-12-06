/**
 * Statusline snapshot cache — the rate-limit numbers and model name only flow
 * through stdin from Claude Code's statusline contract, but we want the table
 * view (`claude-token-saver --days N`) to surface the same data. So
 * whenever the statusline path sees them it writes them here, and the table
 * path reads them back if its own stdin was empty.
 *
 * Stale data is worse than missing data — if the saved snapshot is older
 * than `maxAgeMs` the loader returns null and the table view stays quiet.
 *
 * Every open Claude Code session writes this file, and sessions disagree: one
 * has seen seven_day at 16%, another at 21%, a third has no window at all.
 * Overwriting made the file flip between those. persistSnapshot therefore
 * merges per window (mergeCaps): a window seen by any statusline in the last
 * 10 minutes is carried over, a later `resetsAt` beats an earlier one, inside
 * one reset window the larger usage wins (usage never shrinks within a window),
 * and a window that already reset is dropped.
 */

import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { userDataDir } from './paths.js';
import { writeViaTmp, runHousekeeping, sweepStaleTmp } from './state-file.js';

const CACHE_PATH = join(userDataDir(), 'last-caps.json');

function ensureDir() {
  const dir = userDataDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

/** A window no statusline has reported for this long is dropped from the merged file. */
const CARRY_MS = 10 * 60 * 1000;
/** Without a known `resetsAt`, a smaller incoming value replaces the stored one only after this long. */
const UNKNOWN_RESET_FRESH_MS = 30 * 1000;
/** Two `resetsAt` values this close (seconds) are the same window. */
const SAME_WINDOW_SECS = 60;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const knownReset = (w) => isNum(w.resetsAt) && w.resetsAt > 0;
const cmpValue = (a, b) => (isNum(a.spend) && isNum(b.spend) ? [a.spend, b.spend] : [a.usedPct, b.usedPct]);

function windowRank(key) {
  if (key === 'five_hour') return 0;
  if (key === 'seven_day') return 1;
  if (key.startsWith('seven_day_')) return 2;
  return 3;
}

/**
 * Merge the windows already in the file with the ones this render saw.
 * `resetsAt` is epoch seconds, `seenAt` is ms.
 *
 * @param {{ capturedAt?: number, caps?: object|null }|null} prev  what the file held (null when none)
 * @param {object|null} nextCaps  caps this render saw ({ windows: [...] } or null)
 * @param {number} now  ms
 * @returns {object|null}  the caps to write; null when no window is left
 */
export function mergeCaps(prev, nextCaps, now = Date.now()) {
  const usable = (w) => w && typeof w === 'object' && typeof w.key === 'string' && isNum(w.usedPct);
  const live = (w) => !(knownReset(w) && w.resetsAt * 1000 <= now);

  const prevMap = new Map();
  const prevWindows = normalizeCaps(prev?.caps)?.windows;
  if (Array.isArray(prevWindows)) {
    for (const w of prevWindows) {
      if (!usable(w)) continue;
      const seenAt = isNum(w.seenAt) ? w.seenAt : prev?.capturedAt;
      if (!isNum(seenAt)) continue;
      if (!live(w) || now - seenAt > CARRY_MS) continue;
      prevMap.set(w.key, { ...w, seenAt });
    }
  }
  const nextMap = new Map();
  const nextWindows = normalizeCaps(nextCaps)?.windows;
  if (Array.isArray(nextWindows)) {
    for (const w of nextWindows) {
      if (!usable(w) || !live(w)) continue;
      nextMap.set(w.key, { ...w, seenAt: now });
    }
  }

  const merged = [];
  for (const [key, n] of nextMap) {
    const p = prevMap.get(key);
    if (!p) { merged.push(n); continue; }
    if (knownReset(p) && knownReset(n)) {
      if (Math.abs(p.resetsAt - n.resetsAt) > SAME_WINDOW_SECS) {
        merged.push(n.resetsAt > p.resetsAt ? n : p);
      } else {
        const [pv, nv] = cmpValue(p, n);
        merged.push(nv >= pv ? n : { ...p, seenAt: now });
      }
    } else {
      const [pv, nv] = cmpValue(p, n);
      merged.push(nv >= pv || now - p.seenAt > UNKNOWN_RESET_FRESH_MS ? n : p);
    }
  }
  for (const [key, p] of prevMap) if (!nextMap.has(key)) merged.push(p);

  if (!merged.length) return null;
  merged.sort((a, b) => windowRank(a.key) - windowRank(b.key) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { ...(nextCaps && typeof nextCaps === 'object' ? nextCaps : {}), windows: merged };
}

/**
 * Persist whatever subset of statusline state we have right now. A null/empty
 * snapshot is a no-op so callers don't have to guard. Caps are merged with the
 * file's current windows (see the header) instead of replacing them.
 *
 * @param {{ caps?: object|null, model?: string|null }|null} snapshot
 * @param {{ now?: number }} [opts]
 */
export function persistSnapshot(snapshot, { now = Date.now() } = {}) {
  if (!snapshot) return;
  const hasCaps = !!snapshot.caps;
  const hasModel = typeof snapshot.model === 'string' && snapshot.model.length > 0;
  if (!hasCaps && !hasModel) return;
  try {
    ensureDir();
    let prev = null;
    try { prev = JSON.parse(readFileSync(CACHE_PATH, 'utf8')); } catch { prev = null; }
    const payload = {
      capturedAt: now,
      caps: mergeCaps(prev, snapshot.caps || null, now),
      model: snapshot.model || null,
    };
    // tmp + rename: the statusline reads this every tick and must never see a
    // half-written file.
    const tmp = `${CACHE_PATH}.${process.pid}.tmp`;
    writeViaTmp(tmp, CACHE_PATH, JSON.stringify(payload) + '\n'); // removes tmp itself when the write or rename fails
  } catch {
    // best-effort cache, never blocks the statusline
  }
  // A killed statusline leaves `last-caps.json.<pid>.tmp` behind (hundreds had
  // piled up). This runs on every render, so the sweep is limited to once a day.
  try {
    const dir = userDataDir();
    runHousekeeping(dir, { 'stale-tmp': () => sweepStaleTmp(dir) });
  } catch {
    // clean-up never blocks the statusline
  }
}

/**
 * v2.3 wrote `caps` as `{ fiveHour, sevenDay }`; v2.4+ writes `{ windows: [...] }`.
 * Convert on read so a returning user's stale snapshot still feeds the table view
 * until the next statusline refresh overwrites it.
 */
function normalizeCaps(caps) {
  if (!caps || typeof caps !== 'object') return null;
  if (Array.isArray(caps.windows)) return caps;
  const windows = [];
  if (caps.fiveHour && typeof caps.fiveHour === 'object') {
    windows.push({ key: 'five_hour', usedPct: caps.fiveHour.usedPct, resetsAt: caps.fiveHour.resetsAt ?? null });
  }
  if (caps.sevenDay && typeof caps.sevenDay === 'object') {
    windows.push({ key: 'seven_day', usedPct: caps.sevenDay.usedPct, resetsAt: caps.sevenDay.resetsAt ?? null });
  }
  return windows.length ? { windows } : null;
}

/**
 * @param {object} [opts]
 * @param {number} [opts.maxAgeMs=5*60*1000] - drop snapshots older than this.
 * @param {string} [opts.path] - snapshot file; `sprag bar` passes its own data folder's copy.
 * @returns {{ caps: object|null, model: string|null }|null}
 */
export function loadRecentSnapshot({ maxAgeMs = 5 * 60 * 1000, path = CACHE_PATH } = {}) {
  try {
    if (!existsSync(path)) return null;
    const raw = readFileSync(path, 'utf8');
    const data = JSON.parse(raw);
    if (!data || typeof data.capturedAt !== 'number') return null;
    if (Date.now() - data.capturedAt > maxAgeMs) return null;
    return {
      caps: normalizeCaps(data.caps),
      model: data.model || null,
    };
  } catch {
    return null;
  }
}

/** Used percentage at which a window counts as under pressure. */
export const CAP_PRESSURE_HIGH = 70;
/** Used percentage at which a window counts as about to run out. */
export const CAP_PRESSURE_CRITICAL = 90;

const MODEL_FAMILY_RE = /opus|sonnet|haiku|fable/i;

function modelFamily(text) {
  const m = MODEL_FAMILY_RE.exec(String(text || ''));
  return m ? m[0].toLowerCase() : null;
}

/**
 * How close the busiest usage window is to its limit, read from the statusline
 * snapshot. The prompt hook uses it to say how hard to lean on delegation.
 *
 * A per-model window (`seven_day_opus` and the like) counts only for a session
 * on that model family, because another family's quota does not constrain it.
 * With the session's family unknown such a window is kept: overstating the
 * pressure is cheaper than hiding it. `litellm_budget` is an ordinary window
 * here and is reported with source 'litellm'.
 *
 * @param {object} [opts]
 * @param {{caps?: object|null}|null} [opts.snapshot] defaults to the recent snapshot
 * @param {string|null} [opts.sessionModel] model id or display name of the session
 * @returns {{ level: 'normal'|'high'|'critical', pct: number, key: string,
 *             resetsAt: number|null (epoch seconds, when the busiest window resets),
 *             source: 'subscription'|'litellm' }|null}
 *   null when there is no fresh snapshot or no window with a usable percentage
 */
export function capPressure({ snapshot = loadRecentSnapshot(), sessionModel } = {}) {
  const windows = snapshot && snapshot.caps && Array.isArray(snapshot.caps.windows) ? snapshot.caps.windows : [];
  const sessionFamily = modelFamily(sessionModel);
  let top = null;
  for (const w of windows) {
    if (!w || typeof w.key !== 'string') continue;
    if (typeof w.usedPct !== 'number' || !Number.isFinite(w.usedPct)) continue;
    const family = modelFamily(w.key);
    if (family && sessionFamily && family !== sessionFamily) continue;
    if (!top || w.usedPct > top.usedPct) top = w;
  }
  if (!top) return null;
  const level = top.usedPct >= CAP_PRESSURE_CRITICAL ? 'critical'
    : top.usedPct >= CAP_PRESSURE_HIGH ? 'high' : 'normal';
  return {
    level,
    pct: top.usedPct,
    key: top.key,
    resetsAt: typeof top.resetsAt === 'number' && Number.isFinite(top.resetsAt) && top.resetsAt > 0 ? top.resetsAt : null,
    source: top.key === 'litellm_budget' ? 'litellm' : 'subscription',
  };
}
