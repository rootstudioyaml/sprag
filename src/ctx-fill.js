/**
 * How full the context is, counted against one window on every screen.
 *
 * Claude Code 2.1.336+ divides `context_window.used_percentage` by the
 * auto-compact window when one is set, while `context_window_size` stays the
 * model's full window. Older builds, the desktop mod and `sprag bar` count
 * against the full window. The same session therefore read 68% in one place and
 * 34% in another. This module settles on the compact window: it works out which
 * base a payload used, then recomputes the percentage when it was the full one.
 *
 * `total_input_tokens` is the context's token count in every build, and
 * `context_window_size` the full window in every build, so their ratio is the
 * full-window percentage no matter what `used_percentage` was divided by.
 */

import { extractContextUsage } from './stdin-payload.js';
import { effectiveWindow } from './compact-window.js';
import { liveCompactWindowFor } from './ctx-window-cache.js';

const isPos = (v) => Number.isFinite(v) && v > 0;
// Claude Code rounds the percentage; this much slack absorbs that rounding.
const ROUND_SLACK = 1;
// A percentage rounded to whole numbers pins the window to [lo, hi]. Past this
// width the range holds several plausible windows and guessing one would be a
// coin flip, so no window is reported.
const MAX_GUESS_SPAN = 20_000;
const GUESS_STEP = 10_000;

/**
 * @param {{ usedPct: number|null, size: number|null, tokens: number|null }|null} live
 *   `extractContextUsage()` result.
 * @param {{ compactWindow?: number|null, knownCompact?: number|null }} [known]
 *   `compactWindow`: the auto-compact window the settings say. `knownCompact`:
 *   the one an earlier render of this session recorded (ctx-window.json).
 * @returns {{ usedPct: number|null, size: number|null, window: number|null,
 *             basis: 'compact'|'full', fullPct: number|null,
 *             tokens: number|null }|null}
 *   `usedPct` is measured against `window`; `size` is always the full window.
 */
export function contextFill(live, { compactWindow = null, knownCompact = null } = {}) {
  if (!live) return null;
  const { usedPct: inPct, size, tokens } = live;
  const compact = isPos(compactWindow) ? compactWindow : null;
  const known = isPos(knownCompact) ? knownCompact : null;
  const fullPct = tokens !== null && isPos(size) ? Math.round(tokens / size * 100) : null;
  const out = (usedPct, window, basis) => ({ usedPct, size, window, basis, fullPct, tokens });

  // The payload counted against a smaller window when its percentage runs
  // ahead of the one the token count gives on the full window.
  const payloadIsCompact = inPct !== null && tokens !== null && tokens > 0 && isPos(size)
    && inPct > Math.round(tokens / size * 100) + ROUND_SLACK;

  if (payloadIsCompact) {
    let window = null;
    if (inPct >= 1 && inPct <= 99) {
      const lo = tokens * 100 / (inPct + 0.5);
      const hi = tokens * 100 / (inPct - 0.5);
      window = [compact, known].find((w) => w !== null && w >= lo && w <= hi) ?? null;
      if (window === null && hi - lo <= MAX_GUESS_SPAN) {
        window = Math.round(tokens * 100 / inPct / GUESS_STEP) * GUESS_STEP;
      }
    } else {
      window = compact ?? known ?? null;
    }
    return out(inPct, window, 'compact');
  }

  if (compact !== null && isPos(size) && compact < size && inPct !== null) {
    // Without a token count (a very old Claude Code) the full-window percentage
    // gives it back.
    const numerator = tokens !== null ? tokens : inPct * size / 100;
    const pct = Math.max(0, Math.min(100, Math.round(numerator / compact * 100)));
    return out(pct, compact, 'compact');
  }

  return out(inPct, size, 'full');
}

const disabled = (v) => v === '1' || (typeof v === 'string' && v.toLowerCase() === 'true');

/**
 * `contextFill()` for a statusline payload, with the compact window read from
 * the settings and from what this session's earlier renders recorded. Null when
 * the payload carries no context data.
 *
 * Auto-compaction turned off by environment means the full window is the only
 * one there is, so no compact window is applied.
 */
export function liveContextFor(stdinJson, { root = process.cwd(), model = null, sessionId = null } = {}) {
  const live = extractContextUsage(stdinJson);
  if (!live) return null;
  let compactWindow = null;
  if (!disabled(process.env.DISABLE_AUTO_COMPACT) && !disabled(process.env.DISABLE_COMPACT)) {
    try {
      const w = model ? effectiveWindow(root, { model }) : effectiveWindow(root);
      compactWindow = w.value;
    } catch { /* settings unreadable: the recorded window still applies */ }
  }
  let knownCompact = null;
  try { knownCompact = liveCompactWindowFor(sessionId); } catch { /* no record */ }
  return contextFill(live, { compactWindow, knownCompact });
}
