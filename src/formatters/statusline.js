/**
 * Statusline formatter — compact output for Claude Code statusline API: one chip
 * line, wrapped onto a few lines when COLUMNS is known and the chips would not fit.
 * Called every ~300ms, so kept minimal and fast. ANSI color codes included by default.
 *
 * Example output (color):
 *   🧠 97.5% · 1h · ⏱ 42:15 · 💰 $4.8K · 7d
 *
 * Disable color with NO_COLOR=1 env var or --no-color flag.
 * Disable the TTL countdown with --no-timer.
 *
 * Usage in ~/.claude/settings.json:
 *   {
 *     "statusLine": {
 *       "type": "command",
 *       "command": "npx claude-token-saver --statusline"
 *     }
 *   }
 */

import { formatResetClock, formatResetIn } from '../format-time.js';
import { glyphsFor } from '../glyphs.js';
import { labelForKey } from '../window-labels.js';
import { harnessStatusForStatusline } from '../harness.js';
import { loadConfig } from '../config.js';
import { koreanStyleEnabled } from '../korean-style.js';
import { effortTones } from '../effort-palette.js';
import { MIN_VOTES } from '../model-alias.js';
import { bedrockDisplayFromId } from '../stdin-payload.js';
import { modelFamily } from '../savings-ledger.js';
import { shareLegend } from '../model-share.js';
import { STAR_URL } from '../star-note.js';
import { GRADES, speciesLabel } from '../office-species.js';
import { scorePctOf, nextOf, nextGradeUp, floorPct, rankMonthLabel } from '../team-standing.js';
import { cellWidth } from '../cell-width.js';

// The 8-color ANSI defaults (RED=31, GREEN=32, YELLOW=33…) read as garish
// next to each other — terminal palettes set them with unbalanced perceptual
// brightness, so the line ends up feeling loud. We emit a Tailwind-inspired
// muted palette via 24-bit truecolor when the terminal advertises support
// (`COLORTERM=truecolor`/`24bit`), and gracefully fall back to the legacy
// 8-color codes on terminals that don't.
//
//   GREEN   → emerald-400 #34D399  (calm, balanced with the others)
//   YELLOW  → amber-400   #FBBF24  (warm, not screamy)
//   RED     → rose-400    #FB7185  (alarm without the eye-burn of pure red)
//   CYAN    → cyan-400    #22D3EE
//   MAGENTA → violet-400  #A78BFA  (model identity tone)
//   GRAY    → slate-500   #64748B  (recedes for the gauge track / period footer)
const TRUECOLOR =
  process.env.COLORTERM === 'truecolor' || process.env.COLORTERM === '24bit';
const fg = (r, g, b, fallback) =>
  TRUECOLOR ? `\x1b[38;2;${r};${g};${b}m` : fallback;

const RESET = '\x1b[0m';
const RED = fg(251, 113, 133, '\x1b[31m');
const GREEN = fg(52, 211, 153, '\x1b[32m');
const YELLOW = fg(251, 191, 36, '\x1b[33m');
const ORANGE = fg(251, 146, 60, '\x1b[33m'); // orange-400 #FB923C: the effort guard's flame tone
const CYAN = fg(34, 211, 238, '\x1b[36m');
const MAGENTA = fg(167, 139, 250, '\x1b[35m');
const GRAY = fg(100, 116, 139, '\x1b[90m');
const BOLD = '\x1b[1m';

// Shared with model-share.js so its bar uses the same palette as the chips.
export { RESET, RED, GREEN, YELLOW, CYAN, MAGENTA, GRAY };

export function formatMoney(usd) {
  // The sign leads the currency symbol ("-$0.12"); a loss that rounds to zero
  // prints as plain "$0.00" rather than "-$0.00".
  if (usd < 0) {
    const abs = formatMoney(-usd);
    return abs === '$0.00' ? abs : `-${abs}`;
  }
  // Boundaries sit at 999.5/999500 so a value that would round up into the
  // next band's width ($999.9 → "$1000") jumps to that band's unit instead —
  // otherwise "$1000" renders visually larger than "$1.0K".
  if (usd >= 999500) return `$${(usd / 1e6).toFixed(1)}M`;
  if (usd >= 999.5) return `$${(usd / 1000).toFixed(1)}K`;
  if (usd >= 100) return `$${usd.toFixed(0)}`;
  if (usd >= 10) return `$${usd.toFixed(1)}`;
  return `$${usd.toFixed(2)}`;
}

function formatPct(v) {
  return `${(v * 100).toFixed(1)}%`;
}

/**
 * Elapsed time as one short unit: `<1m`, `45m`, `6h`, `3d`. Floors rather than
 * rounds, so a figure never claims more age than it has. Null for an input that
 * is not a usable duration (a future timestamp reads as clock skew, not as
 * "negative age").
 */
function formatAge(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const min = Math.floor(ms / 60000);
  if (min < 1) return '<1m';
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/**
 * The reset mark a savings counter counts from, as a short local date: `10/9`,
 * with the year prepended only when it is not the current one. Null when the
 * counter was never reset (or the mark is unusable), which is also how the
 * callers decide whether a zero total is worth showing.
 */
function formatSince(ms, now = Date.now()) {
  const t = Number(ms);
  if (ms == null || !Number.isFinite(t) || t <= 0) return null;
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return null;
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === new Date(now).getFullYear() ? md : `${d.getFullYear()}/${md}`;
}

/** A route-scan older than this makes the savings figures worth a caveat. */
const SCAN_STALE_MS = 3 * 24 * 3600 * 1000;

/** Epoch ms from a number or an ISO string; null for anything else. */
function toEpochMs(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/**
 * Render the gauge for `pct` (0..100) as a row of separate ticks.
 *
 * The bar used to be six cells of one continuous block, with the boundary cell
 * subdivided into eighths for sub-cell precision. That precision had no reader:
 * every chip that draws a gauge prints the exact percentage immediately after it
 * (`▰▰▰▱▱▱ 26%`), so the bar's job is the glance, not the number. What the solid
 * run cost instead was legibility — adjacent full cells fuse into one shape, and
 * a shape has no quantity you can read off it. Separate ticks do: twelve of them
 * are countable at a glance and land on a familiar 1/12 grid.
 *
 * Two ends get special treatment, because they are the two readings that change
 * a decision. A full row means the limit is reached, so nothing below 100% may
 * draw one; conversely anything above zero draws at least one tick, so "barely
 * started" never looks like "untouched". Rounding alone gets both wrong: it fills
 * the last cell from 96% and leaves the first empty until 5%.
 *
 * Glyphs come from the mode's set (src/glyphs.js) rather than being fixed here.
 * ▰▱ is the shape we want, but JetBrains Mono ships neither character, and a
 * missing glyph is drawn by a fallback font whose advance width does not match
 * the cell grid — which is the whole reason narrow mode exists. So narrow draws
 * the same segmented bar with ■□, which that font does have.
 *
 * @param {number} pct
 * @param {string} [mode] label mode; selects the tick glyphs
 * @returns {{ filled: string, empty: string }} the two halves, so a caller can
 *   color them separately
 */
export function gaugeParts(pct, mode = 'icon') {
  const CELLS = 12;
  const g = glyphsFor(mode);
  const clamped = Math.max(0, Math.min(100, pct));
  let ticks = Math.round((clamped / 100) * CELLS);
  // A full row is reserved for an actual 100%: at the cap the gauge alone has to
  // say so, and 96% rounding up to twelve would spend that signal on a window
  // that still has room.
  if (ticks >= CELLS && clamped < 100) ticks = CELLS - 1;
  // And any nonzero usage earns a tick, so an empty row means untouched.
  if (ticks === 0 && clamped > 0) ticks = 1;
  return {
    filled: g.gaugeFull.repeat(ticks),
    empty: g.gaugeEmpty.repeat(CELLS - ticks),
  };
}

/**
 * The bar as one string, for callers that render it in a single color.
 * @param {number} pct
 * @param {string} [mode] label mode; selects the tick glyphs
 * @returns {string}
 */
export function gaugeBar(pct, mode = 'icon') {
  const { filled, empty } = gaugeParts(pct, mode);
  return filled + empty;
}

/**
 * The bar with the unused ticks dimmed.
 *
 * The hollow tick already distinguishes the two halves by shape, so color is not
 * carrying that distinction the way it had to when both halves were the same
 * solid block. It still helps: graying the remainder keeps the filled run as the
 * only thing at full brightness, which is what the eye should land on. The
 * segment tone is reinstated at the end so the text after the bar keeps the color
 * it started in.
 *
 * @param {number} pct
 * @param {(code: string) => string} c - color emitter (returns '' when color is off)
 * @param {string} tone - the segment's own color code
 * @param {boolean} color - whether ANSI is allowed. Passed explicitly rather
 *   than inferred from `c` emitting nothing: that inference reads the emitter's
 *   current implementation, and a caller that wraps or replaces `c` would change
 *   behaviour here as a side effect nobody asked for.
 * @param {string} [mode] label mode; selects the tick glyphs
 * @returns {string}
 */
function gaugeColored(pct, c, tone, color, mode = 'icon') {
  const { filled, empty } = gaugeParts(pct, mode);
  if (!empty) return filled;
  if (!color) return filled + empty;
  return `${filled}${c(RESET)}${c(GRAY)}${empty}${c(RESET)}${c(tone)}`;
}

/**
 * Format a remaining-seconds countdown as MM:SS (or H:MM when ≥ 1h).
 */
function formatTimer(remainingSec) {
  // Defensive: non-finite/NaN inputs (e.g. clock skew, stringified Date) used
  // to slip through and render as "NaN:NaN" or stretched seconds. Treat any
  // weird input as expired rather than rendering garbage in the statusline.
  if (!Number.isFinite(remainingSec) || remainingSec <= 0) return 'EXPIRED';
  const totalSec = Math.max(0, Math.floor(remainingSec));
  const h = Math.floor(totalSec / 3600);
  const mRaw = Math.floor((totalSec % 3600) / 60);
  const sRaw = totalSec % 60;
  // Clamp explicitly so a future regression in the math (or padStart no-op
  // truncation) can never produce m:sss like "4:547".
  const m = Math.min(59, Math.max(0, mRaw));
  const s = Math.min(59, Math.max(0, sRaw));
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Pick the cap-warn chip that should surface from any of the rate-limit
 * windows, or null when none are at 90%+. When multiple windows are warning,
 * the one that resets sooner wins (it's the more imminent block).
 */
export function pickCapWarn(caps) {
  if (!caps || !Array.isArray(caps.windows)) return null;
  const candidates = caps.windows
    .filter((w) => Number.isFinite(w.usedPct) && w.usedPct >= 90)
    .map((w) => ({ ...w, label: labelForKey(w.key).short }));
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    const ar = Number.isFinite(a.resetsAt) ? a.resetsAt : Infinity;
    const br = Number.isFinite(b.resetsAt) ? b.resetsAt : Infinity;
    return ar - br;
  });
  return candidates[0];
}

/**
 * Korean-style chip builder. Renders only when the session-start injection is
 * enabled AND `--segments` names `korean`.
 *
 * It used to sit in the default order as a gray "yes, it is on" confirmation, and
 * that is the reason it left: a chip that is on every line of every Korean-style
 * user's statusline carries no information after the first day, and it spent
 * the tail position where a narrow terminal clips. The confirmation is still one
 * flag away for anyone debugging a hook that might have failed silently.
 */
function buildKoreanSeg(c, isIcon, verbose, g, explicit = false) {
  try {
    if (!explicit || !koreanStyleEnabled()) return null;
    // Deliberately quiet (gray, one glyph): this is a "yes, it is on"
    // confirmation, not a warning. Without it a silently-failed hook looks
    // exactly like a working one, because the style only shows up when the
    // model happens to write Korean. The icon says "writing guidance", not
    // "Korean" — the verbose label already carries the language.
    if (isIcon) return `${c(GRAY)}${verbose ? `${g.korean} Korean style` : g.korean}${c(RESET)}`;
    return `${c(GRAY)}Korean style${c(RESET)}`;
  } catch {
    return null;
  }
}

/**
 * Effort tones are not this palette's to choose: they are Claude Code's own, so
 * the chip shows a level in the color its `/effort` picker showed when the level
 * was set. src/effort-palette.js holds the values and the evidence for them,
 * including why `xhigh` and the ultra chip's glow share a hue once the shimmer
 * that separates them in the app is dropped.
 *
 * This replaced a scheme of this tool's own devising (gray below default, the
 * model chip's violet at default, bold above it). That scheme was internally
 * tidy and still wrong in the only way that matters: the user picks a level in
 * one UI and reads it back in another, and the two disagreed about what the
 * level looks like. Matching the app also means the chip now uses yellow at
 * `low`, which this line otherwise reserves for "act on this eventually" — a
 * deliberate exception, since the color is quoting Claude Code rather than
 * making a claim about the level.
 *
 * An unlisted level (a new one Anthropic ships) reads as `high`, which is what
 * Claude Code resolves an unset effort to.
 */
const EFFORT_TONES = effortTones({ truecolor: TRUECOLOR });

/**
 * Effort chip builder — the level from Claude Code's stdin payload
 * (`effort.level`, see extractEffort), shown as it arrives. Ultracode is not a
 * level any more and has its own chip (see buildUltraSeg).
 *
 * The level is a word ("high"), so icon modes need no label beside the glyph:
 * `🔬 high` already reads. Text mode names the field, because a bare "high"
 * next to a model name would be anyone's guess.
 */
function buildEffortSeg(effort, c, isIcon, g) {
  if (typeof effort !== 'string' || effort.length === 0) return null;
  // `hasOwn` rather than a bare index, for the reason model-alias.js gives at
  // its own lookup: the level is a string off a JSON payload, and a level of
  // 'constructor' or '__proto__' would resolve through Object.prototype to a
  // function or an object. A `||` fallback cannot catch that, since both are
  // truthy — the tone would be interpolated as
  // `function Object() { [native code] }` and take the whole line with it.
  const tone = Object.hasOwn(EFFORT_TONES, effort) ? EFFORT_TONES[effort] : EFFORT_TONES.high;
  const head = isIcon ? `${g.effort} ` : 'Effort ';
  // `max` arrives as the rainbow's seven stops (Claude Code cycles them; see
  // effort-palette.js for why a statusline cannot). The stops are spread across
  // the word rather than cycled through it: "max" is three characters, so
  // cycling would show only the first three stops — red, orange, yellow, which
  // reads as a warm gradient and not as a rainbow. Spreading walks the whole
  // arc whatever the word's length.
  if (Array.isArray(tone)) return `${c(tone[0])}${head}${spreadTone(tone, effort, c)}${c(RESET)}`;
  return `${c(tone)}${head}${effort}${c(RESET)}`;
}

/** A word painted with a ramp of escapes spread evenly across its characters. */
function spreadTone(tone, text, c) {
  const chars = [...text];
  const last = Math.max(1, chars.length - 1);
  return chars
    .map((ch, i) => `${c(tone[Math.round((i * (tone.length - 1)) / last)])}${ch}`)
    .join('');
}

/**
 * Ultracode chip builder — a separate chip from effort because ultracode is a
 * session toggle that works at any level (Claude Code 2.1.302), not a level.
 *
 * `ultra` is true/false from the transcript (see ultracodeChipState), or
 * null/undefined when this render has no transcript to ask — the table view, a
 * payload without `transcript_path` — in which case no chip is drawn rather than
 * guessing "off". On is the `max` rainbow in bold, spread across the label:
 * ultracode multiplies what a turn spends, so the chip has to be the loudest
 * thing on the line rather than a tint the eye slides past. The purple glow it
 * first used read as one more colored chip. Bold keeps it apart from a `max`
 * effort chip beside it, which uses the same seven stops without weight. The
 * stops are an array in the 8-color form too, so both terminals get a rainbow.
 * Off is gray.
 */
function buildUltraSeg(ultra, c, isIcon, g) {
  if (typeof ultra !== 'boolean') return null;
  const state = ultra ? 'on' : 'off';
  const label = isIcon ? `ultra ${state}` : `Ultra ${state}`;
  const head = isIcon ? `${g.ultra} ` : '';
  if (!ultra) return `${c(GRAY)}${head}${label}${c(RESET)}`;
  const tone = EFFORT_TONES.max;
  return `${c(BOLD)}${c(tone[0])}${head}${spreadTone(tone, label, c)}${c(RESET)}`;
}

/**
 * Version segment builder — "which copy of this tool am I looking at", plus
 * the upgrade nudge when a newer one has been published.
 *
 * Two states, deliberately different in weight:
 *   - up to date  → `v3.24.0` in gray. Identity context, not news.
 *   - update available → `⬆ v3.24.0 → 3.25.0` in yellow. Same tone as the
 *     other "you should do something eventually" chips, never red: nothing is
 *     broken, and a permanently-red statusline trains the eye to ignore red.
 *
 * A statusline cannot open a dialog, so the *asking* happens at session start
 * (see route-scan --hook, which briefs the model to offer the upgrade). This
 * chip is the persistent reminder between those offers, which is why it keeps
 * rendering after the user declines — declining hides the session-start
 * question, not the fact that a new version exists.
 */
function buildVersionSeg(version, update, c, isIcon, verbose, g) {
  if (!version) return null;
  if (update && update.available && update.latest) {
    const body = verbose
      ? `Update v${version} → ${update.latest}`
      : `v${version} → ${update.latest}`;
    return `${c(YELLOW)}${isIcon ? `${g.upgrade} ` : ''}${body}${c(RESET)}`;
  }
  // Verbose mode only: how long ago the registry was last asked. A bare version
  // cannot tell "up to date as of this morning" from "never checked since the
  // network went away", and the second is the one worth noticing. Needs a
  // `latest` on record, since a check that never answered confirmed nothing.
  // Written `✓5m ago`, not `✓5m`: the bare form reads as "5 minutes left", the
  // way every other duration on this line (the cache countdown) does.
  const age = verbose && update && update.latest && !update.available
    ? formatAge(Date.now() - (toEpochMs(update.checkedAt) ?? NaN))
    : null;
  return `${c(GRAY)}v${version}${age ? ` ✓${age} ago` : ''}${c(RESET)}`;
}

/** A standing older than this is not shown; the 5-minute team sync refreshes it long before. */
const TEAM_STANDING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Team chip: the member id, the organization and, once the server has told us,
 * the overall-score rank and the animal that member is in the team's virtual
 * office (`member-1a2b3c4d acmeco overall score #3 of 12 🦊 Fox`; when the
 * standing covers one calendar month the month leads the rank: `acmeco Nov
 * overall score #3 of 12 🦊 Fox`, `acmeco 11월 종합 점수 12명 중 3위 🦊 여우`). Renders only
 * for a joined machine. A missing, unknown or day-old standing leaves just the
 * member label (and the organization, when known). The office page calls the
 * ranked figure the overall score (spend rank, delegation rank, prompt rank). Gray like the other identity chips; the emoji brings its own colour.
 * The emoji draws only in icon mode: narrow (the IntelliJ default, whose font has
 * no animal emoji) and text keep the animal's name and the rank.
 */
function buildTeamSeg(team, c, mode = 'icon', now = Date.now()) {
  if (!team || typeof team !== 'object' || !team.label) return null;
  const st = team.standing;
  const fresh = st && Number.isFinite(st.fetchedAt) && now - st.fetchedAt <= TEAM_STANDING_MAX_AGE_MS;
  const animal = fresh ? speciesLabel(st.grade, team.lang, { emoji: mode === 'icon' }) : null;
  // The rank among the ranked people, the same standing the office drawer shows; a ghost has none.
  const ranked = animal && Number.isInteger(st.rank) && Number.isInteger(st.ranked) && st.rank >= 1 && st.ranked >= st.rank;
  // The rank within the person's own team rides behind the organization rank,
  // only when the team is a strict part of the ranked people: in a one-team
  // organization the two are the same number.
  const inTeam = ranked && Number.isInteger(st.teamRank) && Number.isInteger(st.teamRanked)
    && st.teamRank >= 1 && st.teamRanked >= st.teamRank && st.teamRanked < st.ranked && typeof team.team === 'string' && team.team;
  const teamPlace = inTeam ? (team.lang === 'ko' ? `, ${team.team} 팀 ${st.teamRanked}명 중 ${st.teamRank}위` : `, team ${team.team} #${st.teamRank} of ${st.teamRanked}`) : '';
  const month = ranked ? rankMonthLabel(st, team.lang) : null;
  const monthPre = month ? ` ${month}` : '';
  const place = ranked ? (team.lang === 'ko' ? `${monthPre} 종합 점수 ${st.ranked}명 중 ${st.rank}위${teamPlace}` : `${monthPre} overall score #${st.rank} of ${st.ranked}${teamPlace}`) : '';
  const org = typeof team.org === 'string' && team.org ? ` ${team.org}` : '';
  // The plan leads (`Pro`, `Enterprise`): the chip describes a licensed team, so
  // the license is the first thing it says, and the standing follows.
  const plan = typeof team.plan === 'string' && team.plan ? `${team.plan[0].toUpperCase()}${team.plan.slice(1)} ` : '';
  return `${c(GRAY)}${plan}${team.label}${org}${animal ? `${place} ${animal}` : ''}${c(RESET)}`;
}

/**
 * The team line (multi-line layout): the licensed team this machine belongs
 * to, on a line of its own so it never blends into the diagnostics chips, and
 * where the standing comes from. Head: plan, organization, team, member id.
 * Tail, two groups apart by a gray pipe: the species with a gauge of the score
 * percentile and the species one row up, then the ranks the score is made of
 * (overall, team, spend, delegation, and prompts where capture is on). The only
 * percentages on the line are score percentiles (the gauge and the next
 * species' starting percentile); the two axes are ranks. Null for a machine
 * that has not joined; the chip above stands in on the single-line layouts.
 *   icon:  "👥 Pro · acmeco · DEV-OPS · member-1a2b3c4d  |  🦊 여우 ▰▰▰▰▰▰▰▰▰▱▱▱ 75% → 🐆 치타 77%  |  종합 3/12위 · 팀 1/4위 · 사용량 2/12위 · 위임률 5/12위"
 *   text:  "Pro · acmeco · DEV-OPS · member-1a2b3c4d  |  Fox 75% → Cheetah 77%  |  overall #3/12 · team #1/4 · spend #2/12 · delegation #5/12"
 * When the standing covers one calendar month, only the overall entry carries
 * the month: "11월 종합 3/12위" / "Nov overall #3/12" (crown 👑 stays in front).
 * Text mode draws no gauge, as the other gauges do not. An older server sends no
 * axis ranks, and the second group then holds the overall rank (and the team's).
 */
function buildTeamLine(team, c, isIcon, g, mode = 'icon', now = Date.now(), color = true) {
  if (!team || typeof team !== 'object' || !team.label) return null;
  const ko = team.lang === 'ko';
  const emoji = mode === 'icon';
  const plan = typeof team.plan === 'string' && team.plan ? `${team.plan[0].toUpperCase()}${team.plan.slice(1)}` : null;
  const org = typeof team.org === 'string' && team.org ? team.org : null;
  const teamName = typeof team.team === 'string' && team.team && team.team !== org ? team.team : null;
  // Narrow has no verified glyph for the team, so its head starts with the words.
  const head = `${isIcon && g.team ? `${g.team} ` : ''}${[plan, org, teamName, team.label].filter(Boolean).join(' · ')}`;
  const st = team.standing;
  const fresh = st && Number.isFinite(st.fetchedAt) && now - st.fetchedAt <= TEAM_STANDING_MAX_AGE_MS;
  // Groups of items: ' · ' inside a group, '  |  ' between groups.
  const groups = [];
  const animal = fresh ? speciesLabel(st.grade, team.lang, { emoji }) : null;
  if (animal) {
    const ranked = Number.isInteger(st.rank) && Number.isInteger(st.ranked) && st.rank >= 1 && st.ranked >= st.rank;
    if (st.grade === 'ghost' || !ranked) {
      groups.push([animal, ko ? '이 기간 업로드 없음' : 'no usage this period']);
    } else if (st.idle === true || st.grade === 'chick') {
      groups.push([animal], [ko ? '지출이 생기면 순위에 오름' : 'spend to enter the standings']);
    } else {
      const sr = scorePctOf(st);
      const pctNow = Math.round(sr * 100);
      // Text mode has no gauge glyph (like every other gauge on the line).
      const bar = isIcon ? `${gaugeColored(sr * 100, c, GRAY, color, mode)} ` : '';
      if (st.ranked === 1) {
        groups.push(
          [`${animal} ${bar}${pctNow}% ${ko ? '혼자라 고정' : 'fixed while alone'}`],
          [ko ? '동료가 참여하면 사용량과 위임률 순위로 등급이 갈림' : 'once a colleague joins, the spend and delegation ranks decide the species'],
        );
      } else {
        const next = nextOf(st, sr);
        const nextRow = next ? GRADES.find((r) => r.key === next.grade) : null;
        const up = nextRow || nextGradeUp(st.grade);
        const first = [];
        let tail = '';
        if (up) {
          const label = speciesLabel(up.key, team.lang, { emoji }) || up.key;
          const floor = up.minSr >= 0 ? ` ${floorPct(up)}%` : '';
          const needDlg = nextRow ? next.needDlg : up.needDlg;
          const rule = needDlg ? (ko ? ' (위임률 중앙값 이상 필요)' : ' (needs median delegation or more)') : '';
          tail = ` → ${label}${floor}${rule}`;
        }
        first.push(`${animal} ${bar}${pctNow}%${tail}`);
        if (!up) first.push(ko ? '도감 최상위' : 'top of the field guide');
        groups.push(first);

        const inTeam = Number.isInteger(st.teamRank) && Number.isInteger(st.teamRanked)
          && st.teamRank >= 1 && st.teamRanked >= st.teamRank && st.teamRanked < st.ranked;
        const has = (v) => Number.isFinite(v);
        const rk = (koName, enName, r, n) => (ko ? `${koName} ${r}/${n}위` : `${enName} #${r}/${n}`);
        const month = rankMonthLabel(st, team.lang);
        const ranks = [`${st.crown && emoji ? '👑 ' : ''}${rk(month ? `${month} 종합` : '종합', month ? `${month} overall` : 'overall', st.rank, st.ranked)}`];
        if (inTeam) ranks.push(rk('팀', 'team', st.teamRank, st.teamRanked));
        if (has(st.spendRank)) ranks.push(rk('사용량', 'spend', st.spendRank, st.ranked));
        if (has(st.dlgRank)) ranks.push(rk('위임률', 'delegation', st.dlgRank, st.ranked));
        if (has(st.promptRank)) ranks.push(rk('프롬프트', 'prompts', st.promptRank, st.ranked));
        groups.push(ranks);
      }
    }
  }
  const dot = ` ${c(GRAY)}·${c(RESET)} `;
  const tail = groups.length
    ? `  ${c(GRAY)}|${c(RESET)}  ${groups.map((items) => items.map((p) => `${c(GRAY)}${p}${c(RESET)}`).join(dot)).join(`  ${c(GRAY)}|${c(RESET)}  `)}`
    : '';
  return { usd: 0, line: `${c(GRAY)}${c(BOLD)}${head}${c(RESET)}${tail}` };
}

/**
 * Harness 🅷 segment builder — shared by the full report and the no-session
 * fallback line. Best-effort: never throws into the statusline (corrupted
 * CLAUDE.md, permission issue, etc. → null).
 *
 * A full score with nothing to warn about draws nothing, unless `explicit` says
 * `--segments` named the chip. `🅷 5/5` on every line says "nothing to do", which
 * is the absence of news; the chip earns its place when it is short of 5/5, red,
 * or asked for.
 */
function buildHarnessSeg(c, isIcon, g, liveWindow = null, explicit = false, liveModel = null) {
  try {
    const harnessInfo = harnessStatusForStatusline(loadConfig(), { liveWindow, liveModel });
    if (!harnessInfo) return null;
    const icon = isIcon ? g.harness : 'H';
    if (harnessInfo.warning) {
      // Warning state outranks the N/5 count — a runtime issue (repeated
      // error / no-evidence / racing edits) is more actionable than a
      // missing ratchet section. Always red so it stands out.
      // Only the first warning in precedence order is named; the count of the
      // rest rides along so a lower-priority problem is not invisible for as
      // long as a higher one is showing.
      const more = Number(harnessInfo.moreWarnings) || 0;
      return `${c(RED)}${icon}${g.spike} ${harnessInfo.warning}${more > 0 ? ` +${more}` : ''}${c(RESET)}`;
    }
    if (harnessInfo.custom) return `${c(CYAN)}${icon} custom${c(RESET)}`;
    const complete = harnessInfo.configured >= harnessInfo.total;
    if (complete && !explicit) return null;
    const tone = complete ? GREEN : YELLOW;
    return `${c(tone)}${icon} ${harnessInfo.configured}/${harnessInfo.total}${c(RESET)}`;
  } catch {
    return null;
  }
}

/**
 * A short model name for the chip: `Fable 5.1`, `Opus 5.5`, `Sonnet 3.5`.
 *
 * Claude Code sends `model.display_name`, and extractModel() already turns a
 * Bedrock-style id into the same shape for the three families it knows. What
 * reaches this point as a raw id is therefore what that function did not
 * recognise: a family it has no entry for (`claude-fable-5-1`) and the legacy
 * order, where the version comes before the family (`claude-3-5-sonnet-20241022`).
 * Left alone, those print as the full id, date stamp and gateway prefix included.
 *
 * The opus/sonnet/haiku case goes through bedrockDisplayFromId so the two cannot
 * disagree about it; only the remainder is handled here. Anything that does not
 * parse (an unknown family, a display name that already reads well, a gateway
 * alias with no `claude-` in it) comes back unchanged, so an unmapped name stays
 * visible rather than being guessed at.
 */
export function shortModelName(model) {
  if (typeof model !== 'string' || model === '') return model;
  const viaId = bedrockDisplayFromId(model);
  if (viaId) return viaId;
  const family = modelFamily(model);
  // modelFamily() hands the input back for a name it does not know.
  if (family === model) return model;
  // Minor version is one or two digits; a longer run is the date stamp, which
  // must not be read as one (see bedrockDisplayFromId).
  const ver = '(\\d+)(?:[-_](\\d{1,2})(?!\\d))?';
  const m = model.match(new RegExp(`claude[-_]${family}[-_]${ver}`, 'i'))
    || model.match(new RegExp(`claude[-_]${ver}[-_]${family}`, 'i'));
  if (!m) return model;
  const name = family.charAt(0).toUpperCase() + family.slice(1);
  return m[2] === undefined ? `${name} ${m[1]}` : `${name} ${m[1]}.${m[2]}`;
}

/**
 * Model chip — pulled from Claude Code's stdin payload (`model.display_name`).
 * Cheap identity context: useful when the user toggles between Sonnet/Opus
 * mid-session and wants to confirm at a glance which one is answering.
 *
 * Shared by the full report and the no-session line, which used to draw it
 * twice and could disagree about the name.
 */
function buildModelSeg(model, c, isIcon, g) {
  if (typeof model !== 'string' || model.length === 0) return null;
  const name = shortModelName(model);
  // 🤖 + name is enough — the emoji disambiguates so the literal word "Model"
  // is dead weight in icon mode. Text modes keep the bare name; the magenta
  // tone marks it as identity context.
  return isIcon ? `${c(MAGENTA)}${g.model} ${name}${c(RESET)}` : `${c(MAGENTA)}${name}${c(RESET)}`;
}

/**
 * Delegation-rule registry chip: `rules 10 · ⚠1`. Rendered only when
 * `--segments` names `rules`, since it describes configuration rather than
 * anything the user can act on in the next minute; the 🅷 chip already raises
 * `rule-health` when one needs attention.
 * `⚠N` is the number of rules flagged for review, and is left off at zero so a
 * healthy registry reads as a plain count.
 */
function buildRulesSeg(stats, c, g) {
  if (!stats) return null;
  const total = Number(stats.total) || 0;
  if (total <= 0) return null;
  const review = Number(stats.review) || 0;
  const flagged = review > 0 ? ` ${c(GRAY)}·${c(RESET)} ${c(YELLOW)}${g.spike}${review}${c(RESET)}` : '';
  return `${c(GRAY)}rules ${total}${c(RESET)}${flagged}`;
}

/**
 * This session's subagent runs: `3 (haiku 2 · sonnet 1) spent $0.42`. Counts
 * every subagent the session started, not only the ones a routing rule sent,
 * so it answers "how much did this session fan out" rather than "how many
 * rules fired", and what that fan-out cost. Null when the session ran none,
 * which is the common case.
 *
 * The cost uses the routing headline's word, `spent`, and its shape: runs a
 * gateway could not price are counted (`+1 unpriced`) rather than read as
 * free, and a session whose every run went unpriced reads `n/a`. A summary
 * without `usd` (an older caller) draws no cost at all.
 */
function buildSessionDelegationSeg(sd, c, isIcon, verbose, g) {
  const total = Number(sd && sd.total) || 0;
  if (total <= 0) return null;
  const families = Array.isArray(sd.families)
    ? sd.families.filter((f) => f && Number(f.runs) > 0).map((f) => `${f.family} ${f.runs}`)
    : [];
  const label = isIcon
    ? `${g.routing} ${verbose ? 'Subagents this session' : 'this session'}`
    : 'Subagents this session';
  const split = families.length ? ` ${c(GRAY)}(${families.join(' · ')})${c(RESET)}` : '';
  const usd = Number(sd.usd);
  const unpriced = Number(sd.unpriced) || 0;
  let spent = '';
  if (sd.usd != null && Number.isFinite(usd)) {
    const amt = usd > 0 || unpriced === 0 ? formatMoney(usd) : 'n/a';
    spent = ` ${c(GRAY)}spent ${amt}${unpriced > 0 ? ` +${unpriced} unpriced` : ''}${c(RESET)}`;
  }
  return `${c(CYAN)}${label} ${total}${c(RESET)}${split}${spent}`;
}

/**
 * Subagents running right now: `⏳ 서브에이전트 2개 실행 중 (sonnet 1, opus 1)`
 * (English: `⏳ 2 subagents running (sonnet 1, opus 1)`). It leads the first
 * line and exists only while something is running, so its appearance is the
 * signal. The session chip further down counts every run the session started;
 * this one answers "is anything working for me at this moment". The model split
 * covers the runs whose model could be read, and is left off when none could.
 * Icon modes draw the hourglass; text mode and the narrow set use words alone.
 */
function buildRunningSeg(rs, c, isIcon, g) {
  const n = Number(rs && rs.count);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ko = rs.lang === 'ko';
  const words = ko ? `서브에이전트 ${n}개 실행 중` : `${n} ${n === 1 ? 'subagent' : 'subagents'} running`;
  const glyph = isIcon && g.running ? `${g.running} ` : '';
  const families = Array.isArray(rs.families)
    ? rs.families.filter((f) => f && Number(f.runs) > 0).map((f) => `${f.family} ${f.runs}`)
    : [];
  const split = families.length ? ` ${c(GRAY)}(${families.join(', ')})${c(RESET)}` : '';
  return `${c(BOLD)}${c(CYAN)}${glyph}${words}${c(RESET)}${split}`;
}

/**
 * Cap-warn chip builder — shared by the full report and the no-session
 * fallback line. At 90%+ the user wants to know "when can I send again", so
 * the wall-clock reset time rides along in the same `🔄 HH:MM` shape as the
 * always-on usage segments.
 */
function buildCapWarnSeg(capWarn, c, isIcon, g, color, mode) {
  // `color` and `mode` are both for the gauge: the first decides whether the
  // unused ticks are dimmed, the second which pair of tick glyphs to draw.
  if (!capWarn) return null;
  const pct = Math.round(capWarn.usedPct);
  // The chip replaces the window's always-on segment, so it carries the same
  // facts: a budget window keeps its `$used/$limit`, its `(user)` source mark
  // and its countdown reset. Without them a 94% budget chip showed neither the
  // money nor a usable reset ("Sun 10:55" for a reset nine days out).
  const { tail, money, src } = windowSegParts(labelForKey(capWarn.key), capWarn, isIcon, g);
  if (isIcon) {
    // Gauge keeps shape parity with the always-on usage segment — the
    // cap-warn is just the same gauge "filled to alarm". Visual continuity
    // helps the eye understand "this is the 5H bar I was watching, just red now."
    const bar = gaugeColored(pct, c, RED, color, mode);
    return `${c(BOLD)}${c(RED)}${g.capWarn} ${capWarn.label}${src} ${bar} ${pct}%${money}${tail}${c(RESET)}`;
  }
  return `${c(BOLD)}${c(RED)}${capWarn.label}${src} cap ${pct}%${money}${tail}${c(RESET)}`;
}

/**
 * What a rate-limit window shows next to its percent, shared by the always-on
 * segment and the cap-warn chip so the two never drift apart.
 * - `tail`: the reset, as a wall-clock time or, for windows whose labels ask
 *   for it (budgets), the time left. Text mode names it instead of using 🔄.
 * - `money`: ` $used/$limit` when the window carries dollar amounts.
 * - `src`: ` (user)` when a LiteLLM gauge is drawn from the internal user
 *   limit, which is not the limit that blocks requests.
 */
function windowSegParts(labels, info, isIcon, g) {
  const clock = labels.resetStyle === 'countdown'
    ? formatResetIn(info.resetsAt)
    : formatResetClock(info.resetsAt);
  const tail = clock ? (isIcon ? ` ${g.reset} ${clock}` : ` resets ${clock}`) : '';
  const money =
    Number.isFinite(info.maxBudget) && info.maxBudget > 0
      ? ` ${formatMoney(Number(info.spend) || 0)}/${formatMoney(info.maxBudget)}`
      : '';
  const src = info.source === 'user' ? ' (user)' : '';
  return { tail, money, src };
}

// Room Claude Code keeps for its own padding around the statusline. A guess
// from observed truncation, so it may be tuned.
const STATUSLINE_MARGIN = 4;
const CHIP_SEP = ' · ';
const SEP_WIDTH = 3;
// Continuation rows of a wrapped headline start indented, so they read as the
// rest of the line above rather than as a new headline.
const HEADLINE_INDENT = '  ';

const availWidth = (columns) => Math.max(20, columns - STATUSLINE_MARGIN);

/** Width assumed for the statusline when neither `--columns` nor COLUMNS says. */
export const DEFAULT_COLUMNS = 120;
/** Model pairs the routing headline keeps when it has to shorten itself. */
const HEADLINE_PAIRS_SHORT = 2;

/**
 * A headline split at its joints: sections joined by a gray `|`, items by a
 * gray `·`. Each piece carries the separator that precedes it.
 */
function splitHeadline(line, c) {
  const bar = `  ${c(GRAY)}|${c(RESET)}  `;
  const dot = ` ${c(GRAY)}·${c(RESET)} `;
  const pieces = [];
  line.split(bar).forEach((section, i) => {
    section.split(dot).forEach((text, j) => pieces.push({ text, sep: j ? dot : i ? bar : '' }));
  });
  return pieces;
}

/**
 * One headline on one row. A headline that is too wide gives up its tail items,
 * lowest priority first (they are listed biggest first), and ends in `…`; it is
 * not wrapped onto more rows. The routing headline tries its short form (top
 * pairs plus `+N`) before anything is cut. The first piece always stays.
 *
 * @param {{ line: string, short?: string|null }} h
 * @param {number} avail cells available for the row
 * @param {(v: string) => string} c
 * @param {string} [lead] text that will sit in front of the row (width only)
 */
function fitHeadline(h, avail, c, lead = '') {
  const room = avail - cellWidth(lead);
  if (cellWidth(h.line) <= room) return h.line;
  const body = h.short && cellWidth(h.short) <= room ? h.short : (h.short || h.line);
  if (cellWidth(body) <= room) return body;
  const marker = ` ${c(GRAY)}…${c(RESET)}`;
  const markerW = 2;
  const kept = [];
  let used = 0;
  for (const { text, sep } of splitHeadline(body, c)) {
    const w = cellWidth(text) + (kept.length ? cellWidth(sep) : 0);
    if (kept.length && used + w + markerW > room) break;
    used += w;
    kept.push(kept.length ? sep + text : text);
  }
  return kept.join('') + marker;
}

/**
 * Wrap one headline line to `avail` cells. A headline is sections joined by a
 * gray `|`, and a section is items joined by a gray `·` (see buildDelegatedSeg
 * and buildDoc2mdSeg), so it breaks at those joints and never inside an item.
 * The routing line lists every model pair on purpose, which makes it the
 * widest line of the statusline: unwrapped, the terminal cut it at the total
 * and hid the whole breakdown.
 */
function wrapHeadline(line, avail, c) {
  if (cellWidth(line) <= avail) return [line];
  const pieces = splitHeadline(line, c);
  const rows = [];
  let row = '';
  let used = 0;
  for (const { text, sep } of pieces) {
    const w = cellWidth(text);
    const sepW = cellWidth(sep);
    if (row && used + sepW + w > avail) {
      rows.push(row);
      row = HEADLINE_INDENT + text;
      used = HEADLINE_INDENT.length + w;
    } else {
      used += (row ? sepW : 0) + w;
      row += (row ? sep : '') + text;
    }
  }
  if (row) rows.push(row);
  return rows;
}

/**
 * Join chips into statusline lines no wider than the terminal. Without a known
 * width Claude Code truncates the single line with an ellipsis, which hides the
 * chips at the tail; wrapping at chip boundaries keeps every one readable.
 *
 * Chips arrive in priority order, so when the wrap needs more than `maxLines`
 * lines the lowest-priority tail is dropped and counted in a `+N` chip.
 * `protectedSegs` (the chips that stop the work) are never dropped, even if the
 * result then overflows `maxLines`.
 *
 * @param {string[]} segs
 * @param {object} [o]
 * @param {number} [o.columns] - terminal width; falsy returns the legacy one-line join
 * @param {number} [o.maxLines=3]
 * @param {string} [o.eol=''] - erase-to-end-of-line suffix, appended to every line
 * @param {Set<string>} [o.protectedSegs]
 * @param {boolean} [o.color=true] - gray the `+N` chip
 * @returns {string} lines joined by `eol + '\n'`; no trailing newline
 */
export function layoutChips(segs, o = {}) {
  return fitChips(segs, o).text;
}

// layoutChips plus how many chips it had to drop, so formatReport can tell a
// clean fit from one that cost chips.
function fitChips(segs, { columns, maxLines = 3, eol = '', protectedSegs = new Set(), color = true } = {}) {
  if (!columns || !Number.isFinite(columns)) return { text: segs.join(CHIP_SEP) + eol, dropped: 0 };
  const avail = availWidth(columns);
  const widths = new Map();
  const widthOf = (chip) => {
    let w = widths.get(chip);
    if (w === undefined) { w = cellWidth(chip); widths.set(chip, w); }
    return w;
  };
  const wrap = (chips) => {
    const lines = [];
    let line = [];
    let used = 0;
    for (const chip of chips) {
      const w = widthOf(chip);
      if (line.length && used + SEP_WIDTH + w > avail) {
        lines.push(line);
        line = [];
        used = 0;
      }
      used += (line.length ? SEP_WIDTH : 0) + w;
      line.push(chip);
    }
    if (line.length) lines.push(line);
    return lines;
  };

  let kept = segs;
  let dropped = 0;
  let lines = wrap(kept);
  while (lines.length > maxLines) {
    // Drop from the tail, skipping protected chips and any `+N` already added.
    let at = kept.length - 1;
    if (dropped) at -= 1;
    while (at >= 0 && protectedSegs.has(kept[at])) at -= 1;
    if (at < 0) break;
    const base = dropped ? kept.slice(0, -1) : kept;
    dropped += 1;
    const rest = base.filter((_, i) => i !== at);
    const more = `${color ? GRAY : ''}+${dropped}${color ? RESET : ''}`;
    kept = [...rest, more];
    lines = wrap(kept);
  }
  return { text: lines.map((l) => l.join(CHIP_SEP) + eol).join('\n'), dropped };
}

/**
 * Fallback line for when no session data exists in the analysis window.
 * The stdin payload (rate limits, model) is still live in that case, and a
 * 90%+ cap warning is exactly the kind of signal that must not disappear
 * just because the user has been idle past the window — so cap-warn,
 * harness, model, and effort chips still render around the "no session data"
 * note. With `columns` the chips wrap onto at most `maxLines` lines (see
 * layoutChips).
 */
export function formatNoSession({ caps = null, model = null, effort = null, ultra = null, windowLabel = '', version = '', update = null, team = null } = {}, { color = true, mode = 'icon', segments = null, columns = 0, maxLines: maxLinesOpt = 3, compactLevel = 0 } = {}) {
  const c = (v) => (color ? v : '');
  // narrow shares the icon layout and swaps only the glyphs, so both modes take
  // the same branches from here on.
  const isIcon = mode === 'icon' || mode === 'narrow';
  const g = glyphsFor(mode);
  // Compact level, as in formatReport. The chip trim is skipped when the caller
  // named `segments`, which keeps this line's existing behaviour for them.
  const level = normalizeCompactLevel(compactLevel);
  const maxLines = level >= 3 ? 1 : level >= 2 ? Math.min(maxLinesOpt, 2) : maxLinesOpt;
  const trim = !(segments && segments.length);
  const dropUnder2 = trim && level >= 2;
  const onlyCore = trim && level >= 3;
  const segs = [];
  const capSeg = buildCapWarnSeg(pickCapWarn(caps), c, isIcon, g, color, mode);
  if (capSeg) segs.push(capSeg);
  const versionSeg = buildVersionSeg(version, update, c, isIcon, false, g);
  if (versionSeg && update && update.available && !onlyCore) segs.push(versionSeg);
  // Same rule as the full report: a healthy 🅷 stays off the line unless
  // `--segments` named it. This line has no other opt-in, so `segments` is only
  // read for that one name.
  const named = (name) => !!(segments && segments.some((s) => String(s).toLowerCase() === name));
  const harnessSeg = dropUnder2 ? null : buildHarnessSeg(c, isIcon, g, null, named('harness'));
  if (harnessSeg) segs.push(harnessSeg);
  const modelSeg = onlyCore ? null : buildModelSeg(model, c, isIcon, g);
  if (modelSeg) segs.push(modelSeg);
  const effortSeg = onlyCore ? null : buildEffortSeg(effort, c, isIcon, g);
  if (effortSeg) segs.push(effortSeg);
  const ultraSeg = onlyCore ? null : buildUltraSeg(ultra, c, isIcon, g);
  if (ultraSeg) segs.push(ultraSeg);
  const noSessionSeg = `${c(GRAY)}${g.hit} no session data${windowLabel ? ` · ${windowLabel}` : ''}${c(RESET)}`;
  segs.push(noSessionSeg);
  const teamSeg = dropUnder2 ? null : buildTeamSeg(team, c, mode);
  if (teamSeg) segs.push(teamSeg);
  if (versionSeg && !(update && update.available) && !dropUnder2) segs.push(versionSeg);
  // At level 3 the line is these two chips only, so the second must survive the
  // one-line budget.
  const protectedSegs = new Set(capSeg ? [capSeg] : []);
  if (onlyCore) protectedSegs.add(noSessionSeg);
  return layoutChips(segs, {
    columns, maxLines, eol: color ? '\x1b[K' : '', protectedSegs, color,
  });
}

/**
 * Cache hit-rate chip. The color is the signal: green at 85%+, yellow from 70%,
 * red below.
 */
function buildHitSeg(hitRate, c, isIcon, verbose, g) {
  // Hit rate → color signal
  const hitColor =
    hitRate >= 0.85 ? GREEN :
    hitRate >= 0.70 ? YELLOW :
    RED;

  // Labels per mode.
  //   text:       "Cache hit 98.3%"                 |  verbose: "Cache hit 98.3%"
  //   icon:       "🧠 98.3%"                          |  verbose: "🧠 Cache hit 98.3%"
  const hitLabel = isIcon
    ? (verbose ? `${g.hit} Cache hit` : g.hit)
    : 'Cache hit';
  return `${c(BOLD)}${hitLabel}${c(RESET)} ${c(hitColor)}${formatPct(hitRate)}${c(RESET)}`;
}

/**
 * Prompt-cache savings chip, over the analysis window. A different number from
 * the routing and doc2md totals, which are lifetime figures from their ledgers.
 */
function buildSavedSeg(cost, c, isIcon, verbose, g) {
  // noCache − actual goes negative in write-heavy sessions (cache writes bill
  // 1.25×/2× with few reads yet); "$-0.42" is not a saving, so floor at zero.
  const savings = Math.max(0, cost?.savings ?? 0);

  //   text:       "Cache saved $1.5K"                |  same in verbose
  //   icon:       "💰 $1.5K"                          |  verbose: "💰 Cache saved $1.5K"
  const saveLabel = isIcon
    ? (verbose ? `${g.saved} Cache saved` : g.saved)
    : 'Cache saved';
  return `${c(CYAN)}${saveLabel}${c(RESET)} ${formatMoney(savings)}`;
}

/**
 * The analysis-window label, as a qualifier on the hit-rate and savings chips
 * before it.
 */
function buildPeriodSeg(options, c, verbose) {
  // Period label honors hour-precision configs (`mode 6h` → "6h", `mode 1d` → "1d").
  // Fall back to legacy `${days}d` when callers haven't supplied a label.
  const periodLabel = options.windowLabel || `${options.days}d`;
  // Parenthesized so it reads as a qualifier on the two chips before it rather
  // than as one more independent chip.
  return verbose
    ? `${c(GRAY)}(last ${periodLabel})${c(RESET)}`
    : `${c(GRAY)}(${periodLabel})${c(RESET)}`;
}

/**
 * Which cache bucket the session is in, and the countdown length that follows
 * from it: `{ is1h, bucketLabel, bucketColor, ttlSeconds }`.
 */
function resolveTtlBucket(ttl, ttlBucket, promptCache) {
  // Claude Code's own report of the bucket the last request wrote is a
  // measurement of this very session, so it settles what the transcript split
  // and the gateway guess below can only estimate. A pinned bucket still wins:
  // it exists for providers whose reports cannot be trusted.
  if (promptCache && (promptCache.ttl === '5m' || promptCache.ttl === '1h') && ttlBucket !== '5m' && ttlBucket !== '1h') {
    const is1h = promptCache.ttl === '1h';
    return { is1h, bucketLabel: promptCache.ttl, bucketColor: is1h ? GREEN : YELLOW, ttlSeconds: is1h ? 3600 : 300 };
  }
  // TTL dominance → color signal (1h = good, 5m = warning).
  // The subscription plan fixes this, so the bucket rarely changes — it's the countdown that matters.
  // When ttl.total === 0 (no cache writes observed in the window), we cannot
  // infer the bucket. Default to 1h-sized countdown rather than 5m so Max
  // users on idle don't see a misleading "Cache expires 5:00". The bucket
  // label is shown as "?" so the uncertainty is visible.
  //
  // That default is exactly backwards behind a gateway. Bedrock and Vertex
  // never report the per-bucket split, so ttl.total stays 0 there forever, and
  // they offer only the 5m bucket: the countdown opened at 59:59 for a window
  // that was really 5:00, overstating it twelvefold. So the fallback now
  // follows the evidence — gateway seen, assume 5m; otherwise keep 1h. An
  // explicit `ttlBucket` setting outranks both, so a gateway that starts
  // reporting the split correctly does not need a release to be believed.
  const hasTtlData = ttl.total > 0;
  const override = ttlBucket === '5m' || ttlBucket === '1h' ? ttlBucket : null;
  const is1h = override ? override === '1h' : (hasTtlData ? ttl.pct1h >= 0.5 : !ttl.gatewayObserved);
  // Three grades of certainty, three labels: measured (`1h`/`5m`), inferred
  // from a gateway model id (`5m?`), and unknown (`?`). Folding the middle
  // case into `?` would hide a judgement the user could otherwise check.
  const bucketKnown = hasTtlData || !!override;
  const bucketLabel = bucketKnown
    ? (is1h ? '1h' : '5m')
    : (ttl.gatewayObserved ? '5m?' : '?');
  const bucketColor = bucketKnown
    ? (is1h ? GREEN : YELLOW)
    : (ttl.gatewayObserved ? YELLOW : GRAY);
  const ttlSeconds = is1h ? 3600 : 300;
  return { is1h, bucketLabel, bucketColor, ttlSeconds };
}

/**
 * Cache TTL chip: the countdown on the last call's cache entry, or just the
 * bucket when the timer is off or there is no last call.
 */
function buildTtlSeg({ ttl, ttlBucket, lastActivity, promptCache }, timer, c, isIcon, verbose, g) {
  const { is1h, bucketLabel, bucketColor, ttlSeconds } = resolveTtlBucket(ttl, ttlBucket, promptCache);
  // With Claude Code's figures in hand the countdown runs to its expiry time.
  // A null expiry there means the last response cached nothing, so there is no
  // clock to show, only the bucket; estimating one from other sessions'
  // activity would count down a cache this session does not have.
  const reported = promptCache && (promptCache.ttl === '5m' || promptCache.ttl === '1h');
  if (reported) {
    lastActivity = Number.isFinite(promptCache.expiresAtMs) ? promptCache.expiresAtMs - ttlSeconds * 1000 : null;
  }

  // TTL countdown — how much time is left on the last API call's cache entry.
  // Matches Anthropic's actual prompt-cache behaviour: each call starts a fresh
  // TTL window, and the next call (hit) within that window resets it. So the
  // countdown visibly ticks down between prompts, and "resets" happens as a
  // jump back toward the bucket max the moment you send another message.
  // Compact modes drop the bucket label — it's read as part of the clock
  // ("1h 59:58" gets parsed as "1 hour 59 minutes 58 seconds"). The bucket
  // is plan-determined and rarely changes, so verbose mode is where it belongs.
  //   text compact:   "Expires 59:58"
  //   text verbose:   "1h bucket · expires in 59:58"
  //   icon compact:   "⏳ 59:58"
  //   icon verbose:   "⏳ Expires 1h 59:58"
  let ttlSeg;
  if (timer && lastActivity) {
    // Coerce to a numeric ms timestamp. Some upstream paths handed in a Date,
    // a stringified ISO timestamp, or epoch-seconds — any of which silently
    // produces NaN/huge values when subtracted from Date.now(), which then
    // bypasses formatTimer's normal MM:SS shape.
    const laMs =
      typeof lastActivity === 'number'
        ? (lastActivity < 1e12 ? lastActivity * 1000 : lastActivity) // seconds → ms
        : (lastActivity instanceof Date ? lastActivity.getTime() : Date.parse(lastActivity));
    const elapsed = Number.isFinite(laMs) ? (Date.now() - laMs) / 1000 : Infinity;
    // Clamp remaining into the bucket so a clock-skew or stale-state edge case
    // can't display a value larger than the bucket itself.
    const remaining = Math.min(ttlSeconds, ttlSeconds - elapsed);
    const text = formatTimer(remaining);
    const pct = remaining / ttlSeconds;
    // Percentages are the wrong unit in a 5-minute bucket: 30% of it is 90
    // seconds, and green there reads as comfort the user does not have. Below
    // an hour the thresholds are absolute, so the color tracks whether there
    // is time to finish a thought rather than a share of a short window.
    const timerColor =
      remaining <= 0 ? RED :
      is1h
        ? (pct > 0.30 ? GREEN : pct > 0.10 ? YELLOW : RED)
        : (remaining > 60 ? GREEN : remaining > 30 ? YELLOW : RED);

    if (isIcon && verbose) {
      // Drop bucket here too — `⏳ Expires 1h 57:20` reads as "1h 57m 20s left"
      // for the same reason the compact form did. The bucket lives in the
      // text-verbose layout where the "bucket" word + `·` separator make it
      // unambiguous.
      ttlSeg = `${c(timerColor)}${g.ttl} Cache expires ${text}${c(RESET)}`;
    } else if (isIcon) {
      ttlSeg = `${c(timerColor)}${g.ttl} ${text}${c(RESET)}`;
    } else if (verbose) {
      ttlSeg = `${c(bucketColor)}Cache ${bucketLabel} bucket${c(RESET)} · ${c(timerColor)}expires in ${text}${c(RESET)}`;
    } else {
      ttlSeg = `${c(timerColor)}Cache expires ${text}${c(RESET)}`;
    }
  } else {
    // No-timer fallback: only the bucket is available, so we show just that.
    if (isIcon) {
      const prefix = verbose ? `${g.ttl} Cache bucket ` : `${g.ttl} `;
      ttlSeg = `${c(bucketColor)}${prefix}${bucketLabel}${c(RESET)}`;
    } else if (verbose) {
      ttlSeg = `${c(bucketColor)}Cache ${bucketLabel} bucket${c(RESET)}`;
    } else {
      ttlSeg = `${c(bucketColor)}Cache bucket ${bucketLabel}${c(RESET)}`;
    }
  }
  return ttlSeg;
}

/**
 * Context chip, from the live fill level when Claude Code sent one and from the
 * transcript-inferred window otherwise.
 */
function buildCtxSeg(ctxLive, contextWindow, c, isIcon, verbose, g) {
  // Context chip. Two data sources, best first:
  //
  //  1. Live fill level from Claude Code's stdin (`context_window.used_percentage`)
  //     — the current session's actual usage, refreshed every render. The
  //     percentage counts against the auto-compact window when one is set
  //     (`Ctx 68% of 500k`), the same base Claude Code 2.1.336+ uses. Payloads
  //     from older builds and the desktop mod arrive against the full window;
  //     src/ctx-fill.js recomputes those, so every screen agrees. `verbose` adds
  //     the full-window figure (`(34% of 1M)`). Rendered as `📦 68%` and colored
  //     by that percentage (green <70, yellow 70–89, red 90+), matching the
  //     cap-segment tone scale.
  //  2. Fallback (table view / older Claude Code): transcript-inferred window
  //     size. Note the semantics: `size === '1M'` means a real request already
  //     carried >210k input tokens — actual heavy usage, not just the model
  //     supporting 1M. Current models are all 1M by default with no price
  //     premium, so this renders yellow ("your context is genuinely big"),
  //     not red ("expensive mode on") like it used to.
  let ctxSeg = null;
  if (ctxLive && Number.isFinite(ctxLive.usedPct)) {
    const pct = Math.max(0, Math.round(ctxLive.usedPct));
    const tone = pct >= 90 ? RED : pct >= 70 ? YELLOW : GREEN;
    // A fixture without `window` is a plain full-window reading.
    const win = ctxLive.window !== undefined ? ctxLive.window : ctxLive.size;
    const windowLabel = (n) => (n >= 900_000 ? '1M' : `${Math.round(n / 1000)}k`);
    const sizeLabel = win ? windowLabel(win) : null;
    let longLabel = sizeLabel ? `${pct}% of ${sizeLabel}` : `${pct}%`;
    if (
      verbose && ctxLive.basis === 'compact' && Number.isFinite(ctxLive.fullPct)
      && ctxLive.size && win && win < ctxLive.size
    ) {
      longLabel += ` (${ctxLive.fullPct}% of ${windowLabel(ctxLive.size)})`;
    }
    if (isIcon && verbose) {
      ctxSeg = `${c(tone)}${g.ctx} Ctx ${longLabel}${c(RESET)}`;
    } else if (isIcon) {
      ctxSeg = `${c(tone)}${g.ctx} ${pct}%${c(RESET)}`;
    } else {
      ctxSeg = `${c(tone)}Ctx ${longLabel}${c(RESET)}`;
    }
  } else if (contextWindow && contextWindow.size && contextWindow.size !== 'unknown') {
    const label = contextWindow.size === '1M' ? '1M' : '200k';
    // Yellow is reserved for the 500k warn line. A 1M window by itself is the
    // default on every current model, so colouring it yellow cried wolf.
    const ctxColor = contextWindow.overWarn ? YELLOW : GREEN;
    if (isIcon && verbose) {
      ctxSeg = `${c(ctxColor)}${g.ctx} Ctx ${label}${c(RESET)}`;
    } else if (isIcon) {
      ctxSeg = `${c(ctxColor)}${g.ctx} ${label}${c(RESET)}`;
    } else {
      ctxSeg = `${c(ctxColor)}Ctx ${label}${c(RESET)}`;
    }
  }
  return ctxSeg;
}

/**
 * How many times this session's conversation was compacted: `Compacted 3×`.
 * Each compaction replaces the earlier conversation with a summary, so what was
 * decided early gets blurrier with every pass, and the tone darkens with the
 * count: gray at 1, yellow at 2, red from 3. Nothing at 0. It sits right after
 * the context chip because it is the history of that same fill level.
 */
function buildCompactionsSeg(count, c, isIcon, verbose, g) {
  if (!Number.isInteger(count) || count < 1) return null;
  const tone = count >= 3 ? RED : count === 2 ? YELLOW : GRAY;
  const words = `Compacted ${count}×`;
  let text = words;
  if (isIcon && g.compactions) text = verbose ? `${g.compactions} ${words}` : `${g.compactions} ${count}×`;
  return `${c(tone)}${text}${c(RESET)}`;
}

/** The warning chip the analyzer raised for this window, if any. */
function buildSpikeSeg(spikeChip, c) {
  // Spike chip — one word only, keeps the statusline single-line.
  return spikeChip ? `${c(RED)}${spikeChip}${c(RESET)}` : null;
}

/** Calendar-month spend chip. */
function buildMonthSeg(month, c, isIcon, verbose, g) {
  // 이번 달 지출 세그먼트. 달력 월(1일 00시 기준) 지출 추정치라서 cap 이 없는
  // 게이트웨이 사용자에게도 항상 의미가 있다. 정보성 지표이므로 회색으로,
  // 게이지들 뒤에 조용히 놓는다.
  //   icon:    "💵 Sep $42.1"
  //   text:    "Sep spend $42.1"
  //   verbose: "Sep spend $42.1 (since Sep 1)"
  let monthSeg = null;
  // Gateway sessions whose model the gateway does not price are left out of the
  // sum and counted, so a partial total says so and an all-unpriced month is n/a.
  const monthUnpriced = Number(month?.unpriced) || 0;
  if (month && (Number(month.usd) > 0 || monthUnpriced > 0)) {
    const amt = (Number(month.usd) > 0 ? formatMoney(Number(month.usd)) : 'n/a') +
      (monthUnpriced > 0 ? ` +${monthUnpriced} unpriced` : '');
    if (isIcon) {
      monthSeg = `${c(GRAY)}${g.month} ${month.label} ${amt}${c(RESET)}`;
    } else if (verbose) {
      monthSeg = `${c(GRAY)}${month.label} spend ${amt} (since ${month.label} 1)${c(RESET)}`;
    } else {
      monthSeg = `${c(GRAY)}${month.label} spend ${amt}${c(RESET)}`;
    }
  }
  return monthSeg;
}

// Always-on usage segments — what /usage shows in Claude Code, mirrored
// to the statusline so the user doesn't have to slash-command for it.
// Today the stdin payload exposes the 5h ("Current session") and 7-day
// rolling ("Current week") windows; if Anthropic ships more (e.g. a
// Sonnet-only weekly), they render automatically with derived labels.
// Each renders as `{label} {pct}% · {countdown}`. The window promoted to the
// cap-warn chip is suppressed here to avoid duplicate noise — but ONLY that
// one. When several windows are at 90%+ the chip shows just the most
// imminent, so the others must keep their always-on segment (red) or they'd
// vanish from the statusline entirely at the worst possible moment.
function buildUsageSeg({ labels, info, tone, suppressed }, c, isIcon, verbose, g, color, mode) {
  if (!info || !Number.isFinite(info.usedPct)) return null;
  if (suppressed) return null; // cap-warn chip handles this window
  const pct = Math.round(info.usedPct);
  // Show only the wall-clock reset time (e.g. `🔄 21:10`). Absolute time
  // doesn't tick second-by-second so the statusline reads stable, and the
  // 🔄 icon itself separates the percent from the clock — no extra `·` needed.
  // A gateway budget can reset weeks out, where a wall-clock time says almost
  // nothing ("Thu 00:00" — which Thursday?). Those windows report how long is
  // left instead. Short windows keep the clock, which is the more useful form
  // when the reset is later today.
  // `cap` reads as a rate-limit ceiling rather than a duration. Icon mode
  // leans on the icon to identify the window (✦ = session/now, 📅 = week),
  // so the 5H label is empty while the 7D label spells out "weekly". Text and
  // verbose modes keep the `5H`/`7D` short label since they have no icon.
  // Icon mode renders an inline ▰▱ gauge instead of the literal "cap used" —
  // a glance at the bar conveys urgency faster than parsing a percent number,
  // and the gauge stays the same width as the percent climbs.
  // LiteLLM 예산 윈도우는 퍼센트만으로는 감이 안 오므로(예산 크기를 모름)
  // 금액을 함께 보여 준다: `💳 budget ▰▱ 34% $34/$100`.
  // LiteLLM 의 internal user 한도는 차단 판정에 쓰이는 값이 아니라서, 팀
  // 멤버십 한도와 수백 배 어긋나는 배포가 있습니다. 그 한도로 그린 게이지는
  // 출처를 밝혀 두어야 사용자가 정확한 값으로 오해하지 않습니다.
  // 리셋 시각, 금액, 출처는 cap-warn 칩과 같은 함수로 만듭니다.
  const { tail, money, src } = windowSegParts(labels, info, isIcon, g);
  if (isIcon) {
    const labelPart = labels.usageLabel ? `${labels.usageLabel}${src} ` : '';
    const bar = gaugeColored(pct, c, tone, color, mode);
    const winGlyph = mode === 'narrow' ? (labels.narrowIcon || labels.icon) : labels.icon;
    return `${c(tone)}${winGlyph} ${labelPart}${bar} ${pct}%${money}${tail}${c(RESET)}`;
  }
  if (verbose) {
    return `${c(tone)}${labels.short}${src} cap ${pct}% used${money}${tail}${c(RESET)}`;
  }
  return `${c(tone)}${labels.short}${src} cap ${pct}%${money}${tail}${c(RESET)}`;
}

// Color tone: green <70%, yellow 70-89%, red 90+% (a 90+% window only
// renders here when a *different* window won the cap-warn chip slot).
function usageTone(info) {
  if (!info || !Number.isFinite(info.usedPct)) return GRAY;
  if (info.usedPct >= 90) return RED;
  if (info.usedPct >= 70) return YELLOW;
  return GREEN;
}

/**
 * One always-on segment per rate-limit window, in payload order. The window
 * promoted to the cap-warn chip is suppressed, and only that one.
 * @returns {{ key: string, seg: string }[]}
 */
function buildUsageSegs(caps, capWarn, c, isIcon, verbose, g, color, mode) {
  const usageSegs = [];
  if (caps && Array.isArray(caps.windows)) {
    for (const win of caps.windows) {
      const labels = labelForKey(win.key);
      const seg = buildUsageSeg(
        { labels, info: win, tone: usageTone(win), suppressed: !!capWarn && capWarn.key === win.key },
        c, isIcon, verbose, g, color, mode,
      );
      if (seg) usageSegs.push({ key: win.key, seg });
    }
  }
  return usageSegs;
}

/**
 * The reset mark a savings counter counts from, in the two shapes the chips use.
 * `word` is the sentence form (` since 10/9`). `inline` is what rides on a chip:
 * the same, except compact icon mode, which has no room for a sentence and gets
 * `(10/9~)`. Both are empty for a counter that was never reset.
 */
function sinceFormatters(c, isIcon, verbose) {
  const word = (since) => (since ? ` ${c(GRAY)}since ${since}${c(RESET)}` : '');
  const compact = (since) => (since ? ` ${c(GRAY)}(${since}~)${c(RESET)}` : '');
  return { word, inline: isIcon && !verbose ? compact : word };
}

/**
 * Routing-savings chips and headline line.
 *
 * Returns the chips for the `delegated` slot and, in the multi-line layout, the
 * headline line that takes row 1. The two are alternatives: when the headline
 * owns the story the chip steps aside, so line 2 does not repeat it.
 *
 * @returns {{ chips: (string|null)[], headline: { usd: number, line: string } | null }}
 */
function buildDelegatedSeg(data, singleLine, c, isIcon, verbose, g) {
  // Delegation savings — a DIFFERENT number from the "Cache saved" chip, which
  // covers the prompt cache only. This one is what running work on a cheaper
  // tier saved, the lifetime total of the delegation ledger (counted from the
  // last `sprag saved reset`, when there was one). Hidden when zero or absent
  // and never reset: a permanent "$0" is noise for direct-API users and for
  // anyone who has not delegated yet.
  // "Routing saved" says what earned the money — work that ran on a cheaper
  // model instead of this one. It leads the line rather than trailing it
  // because it is the headline number of the whole tool, not a footnote.
  //   text:       "Routing saved $3.2"                |  same in verbose
  //   icon:       "🔀 $3.2"                           |  verbose: "🔀 Routing saved $3.2"
  const delegationSaved = Number(data.delegationSaved) || 0;
  const delegateLabel = isIcon
    ? (verbose ? `${g.routing} Routing saved` : g.routing)
    : 'Routing saved';
  // Zero savings has two very different causes and, until now, one appearance:
  // nothing at all. "Never delegated" and "delegated plenty, but every run was
  // dropped because the gateway model id could not be resolved" looked
  // identical, so users in the second case had no reason to suspect anything
  // was wrong. The count gets a chip; the explanation stays in `route-scan
  // rules`, where there is room for it.
  //
  // But only once there are enough of them to mean anything. A gateway reports
  // an opaque profile ARN, and the fix for that is learned from observed runs —
  // which needs MIN_VOTES of them before it can conclude anything. Below that
  // threshold an unresolved run is not a problem, it is the first day of a
  // working mechanism, and warning about it makes a fresh install look broken.
  // Tied to MIN_VOTES rather than a literal so the two cannot drift: the chip
  // appears exactly when learning has had its chance and still came up short.
  const unresolvedRuns = Number(data.unresolvedRuns) || 0;
  const unresolvedSeg = unresolvedRuns >= MIN_VOTES
    ? `${c(YELLOW)}${g.routing} ${unresolvedRuns} unresolved${c(RESET)}`
    : null;

  // The counter's reset mark ("since 10/9"), when `sprag saved reset` was run.
  // After a reset the total is legitimately zero, and a chip that vanished at
  // zero made "just reset" look the same as "feature off". With a mark on
  // record a zero is shown, dated; with none it stays hidden as before.
  // Compact icon mode has no room for a sentence, so it gets `(10/9~)`.
  const totals = data.delegationTotals;
  const routingSince = formatSince(totals && totals.since);
  const { word: sinceWord, inline: sinceInline } = sinceFormatters(c, isIcon, verbose);

  // Savings come from the ledger route-scan fills, so they are only as fresh as
  // the last scan. Said only once that has gone stale: a recent scan is the
  // normal case and needs no caveat.
  const scanAt = toEpochMs(data.routeScanAt);
  const scanAge = scanAt !== null && Date.now() - scanAt > SCAN_STALE_MS ? formatAge(Date.now() - scanAt) : null;
  const scanTag = scanAge
    ? ` ${c(GRAY)}${verbose ? `last scan ${scanAge} ago` : `scan ${scanAge}`}${c(RESET)}`
    : '';

  // What the delegated runs cost on their own models is no longer drawn here.
  // Wedged between the saving and its date it read as one more saving, so it
  // moved to `sprag saved`, which has room to say what it is.

  const savedTone = delegationSaved < 0 ? RED : delegationSaved > 0 ? GREEN : GRAY;
  const savingsChip = delegationSaved !== 0 || routingSince
    ? `${c(savedTone)}${delegateLabel}${c(RESET)} ${formatMoney(delegationSaved)}${sinceInline(routingSince)}${scanTag}`
    : null;
  // The unresolved count stands in only while there are no savings to show, so
  // a dated zero keeps both: the reset and the dropped runs are separate facts.
  // The Model used share is no longer attached here: it has its own chip
  // (buildShareSeg), so it survives when there is no savings figure to carry it.
  const delegateSeg = savingsChip || (delegationSaved === 0 ? unresolvedSeg : null);
  const delegateExtra = savingsChip && delegationSaved === 0 ? unresolvedSeg : null;

  // The effort guard: Sonnet delegations the guard ran at high effort because
  // the call passed none (effort-raise-ledger's totals). It is a quality
  // measure, not a saver. A raise costs tokens, and what it prevents is a
  // silently wrong result that nobody would know to rerun, so no amount is
  // claimed for it. The chip is the count alone, gray, as a bare document
  // count is for Doc2md; the multi-line layout gives the guard the top line
  // (guardLine below) and the chip steps aside.
  //   icon "🔬↑3"  |  text "effort↑3"  |  verbose "effort guard ×3"
  const raisedInfo = data.effortRaises;
  const raised = Number(raisedInfo && raisedInfo.count) || 0;
  const raisedSince = formatSince(raisedInfo && raisedInfo.since);
  const raisedSeg = raised > 0
    ? `${c(GRAY)}${verbose ? `effort guard ×${raised}` : isIcon ? `${g.effort}↑${raised}` : `effort↑${raised}`}${c(RESET)}`
    : null;

  // The delegation grade's own count (grade-counts.js): judgement delegations
  // the guard sent to Opus (`model↑N`). Same gray count chip as the effort
  // guard, same reset mark, hidden at zero. It always stays a chip: the guard
  // line above is about effort, and this one has no line of its own.
  //   icon "🤖↑2"  |  text "model↑2"  |  verbose "model guard ×2"
  const gradeInfo = data.gradeActions;
  const modelUp = Number(gradeInfo && gradeInfo.raised) || 0;
  const modelUpSeg = modelUp > 0
    ? `${c(GRAY)}${verbose ? `model guard ×${modelUp}` : isIcon ? `${g.model}↑${modelUp}` : `model↑${modelUp}`}${c(RESET)}`
    : null;
  // The relax window, only while one is open: the default behaviour gets no
  // chip. data.relaxUntil is the deadline in epoch ms (null when closed).
  //   text "relax →21:30"  |  verbose "relax until 21:30"
  const relaxMs = Number(data.relaxUntil);
  const relaxClockText = Number.isFinite(relaxMs) && relaxMs > Date.now() ? formatResetClock(relaxMs / 1000) : null;
  const gradeSeg = relaxClockText
    ? `${c(GRAY)}${verbose ? `relax until ${relaxClockText}` : `relax →${relaxClockText}`}${c(RESET)}`
    : null;
  // The delegation level the prompt hook is applying because a usage window is
  // filling up (capPressure: L1 from 70%, L2 from 90%). It says what the hook
  // adds at that level, so the user can see the leaning is on. Hidden below 70%,
  // while routing is off, and while a relax window is open (the relax chip
  // already says delegation is widened).
  //   text "L1 delegate if unsure"  |  icon "🔀L1 delegate if unsure"
  //   verbose "delegation L1 at 7D 80%: delegate when unsure (sprag routing relax widens it)"
  const lv = data.delegationLevel;
  const lvN = lv && lv.level === 'critical' ? 2 : lv && lv.level === 'high' ? 1 : 0;
  let levelSeg = null;
  if (lvN && !relaxClockText) {
    const what = lvN === 2 ? 'delegate multi-step too' : 'delegate if unsure';
    const at = `${labelForKey(lv.key).short} ${Math.round(Number(lv.pct) || 0)}%`;
    const body = verbose
      ? (lvN === 2
        ? `delegation L2 at ${at}: multi-step work too, consider /model`
        : `delegation L1 at ${at}: delegate when unsure (sprag routing relax widens it)`)
      : isIcon ? `${g.routing}L${lvN} ${what}` : `L${lvN} ${what}`;
    levelSeg = `${c(lvN === 2 ? ORANGE : YELLOW)}${body}${c(RESET)}`;
  }

  // Routing-savings headline line (multi-line layout). The lifetime sum from
  // the delegation ledger — the number the whole tool exists to grow, so it
  // gets line 1 to itself while the diagnostics move to line 2.
  //
  // One figure, not three. The weekly and monthly sums used to sit here too,
  // but the per-model breakdown that follows is a lifetime split, and next to
  // a row of rolling windows it read as a breakdown of whichever one it
  // touched. A single lifetime total makes the whole line one timeframe with
  // nothing to mismatch.
  //   icon:  "🔀 Routing saved $9.8 | opus→haiku ×2 $6.4 · fable→sonnet ×1 $3.4"
  //   text:  "Routing saved $9.8 | opus→haiku ×2 $6.4 · fable→sonnet ×1 $3.4"
  let totalsLine = null;
  let totalsShort = null;
  const totalsNum = Number(totals && totals.total);
  // A zero total gets its line only when a reset mark explains it; see the
  // note above `routingSince`.
  if (!singleLine && totals && Number.isFinite(totalsNum) && (totalsNum !== 0 || routingSince)) {
    const head = isIcon ? `${g.routing} Routing saved` : 'Routing saved';
    // Model changes behind the total, family-level and version-free: `opus →
    // haiku 2× $0.6`. Versions bump constantly and add nothing here — the
    // shape of the trade is the point.
    //
    // Every pair is listed, not a top-N: the amounts are shown next to a
    // total, so a truncated list reads as "this is what the total is made of"
    // and quietly misstates it. Families collapse the list on their own —
    // there are only so many tier-to-tier moves — so it stays short without
    // being cut.
    const pairs = Array.isArray(totals.pairs) ? totals.pairs : [];
    // The breakdown stays entirely gray, amounts included. Only the total is
    // green: it is the headline figure, and repeating that green on every
    // component would flatten the line into one loud block with nothing to
    // land on first.
    const pairText = pairs
      .map((p) => `${c(GRAY)}${p.from}→${p.to} ×${p.runs} ${formatMoney(p.usd)}${c(RESET)}`)
      .join(` ${c(GRAY)}·${c(RESET)} `);
    // A net loss must not read as a win, and a zero is neither.
    const tone = totalsNum < 0 ? RED : totalsNum > 0 ? GREEN : GRAY;
    const compose = (text) =>
      `${c(tone)}${c(BOLD)}${head}${c(RESET)} ` +
      `${c(tone)}${formatMoney(totalsNum)}${c(RESET)}` +
      sinceWord(routingSince) + scanTag +
      (text ? `  ${c(GRAY)}|${c(RESET)}  ${text}` : '');
    totalsLine = compose(pairText);
    // The short form for a line that is too wide: the two biggest moves (the
    // ledger lists them biggest first) and the count of the rest. The full list
    // stays the default whenever it fits, and a user who named `delegated` in
    // `--segments` always gets it (see buildHeadlines).
    if (pairs.length > HEADLINE_PAIRS_SHORT) {
      const top = pairs.slice(0, HEADLINE_PAIRS_SHORT)
        .map((p) => `${c(GRAY)}${p.from}→${p.to} ×${p.runs} ${formatMoney(p.usd)}${c(RESET)}`)
        .join(` ${c(GRAY)}·${c(RESET)} `);
      totalsShort = compose(`${top} ${c(GRAY)}·${c(RESET)} ${c(GRAY)}+${pairs.length - HEADLINE_PAIRS_SHORT}${c(RESET)}`);
    }
  }

  // The effort guard line (multi-line layout): the top line of the statusline,
  // above the savings, since what it stands for is the quality of the
  // delegated work the savings rest on. The count, with the same reset mark as
  // Routing saved, then the raise itself (`sonnet medium→high`, Claude Code's
  // default effort to the one the guard set). No money: what a guarded run
  // saved by routing is Routing saved's figure, and what the guard prevented
  // (a silently wrong result) has no price anyone measured. Bold in the flame
  // tone, with 🔥 after 🔬 where the font has it.
  //   icon:  "🔬🔥 Effort guard ×3 since 11/1  |  sonnet medium→high"
  //   text:  "Effort guard ×3 since 11/1  |  sonnet medium→high"
  let guardLine = null;
  if (!singleLine && raised > 0) {
    const head = isIcon ? `${g.effort}${g.flame} Effort guard` : 'Effort guard';
    guardLine =
      `${c(ORANGE)}${c(BOLD)}${head}${c(RESET)} ` +
      `${c(ORANGE)}×${raised}${c(RESET)}` +
      sinceWord(raisedSince) +
      `  ${c(GRAY)}|${c(RESET)}  ${c(GRAY)}sonnet medium→high${c(RESET)}`;
  }

  return {
    // Dropped when the same story already owns a headline line above, which
    // would otherwise repeat it on line 2. The unresolved-runs chip survives the
    // headline when that headline is a dated zero, since a zero is exactly when
    // the dropped runs matter. The raise chip steps aside for its own line the
    // same way, and stays on line 2 while there is no line to carry it.
    chips: totalsLine
      ? (totalsNum === 0
        ? [unresolvedSeg, guardLine ? null : raisedSeg, modelUpSeg, gradeSeg, levelSeg]
        : [guardLine ? null : raisedSeg, modelUpSeg, gradeSeg, levelSeg])
      : [delegateSeg, guardLine ? null : raisedSeg, modelUpSeg, gradeSeg, levelSeg, delegateExtra],
    headline: totalsLine ? { usd: Number(totals && totals.total) || 0, line: totalsLine, short: totalsShort } : null,
    guardLine,
  };
}

/**
 * What the spend was made of, as its own chip: "◩ Model used ● Opus 90%  ●
 * Sonnet 10% (since 10/9)". It used to ride behind the routing savings and
 * vanished whenever there was no savings figure. The period is dated every time
 * because it differs from the other chips: the routing reset mark, the start of
 * the month when never reset, or the 90-day cap (see loadModelShare). Absent
 * when switched off (`mode no-share`) or empty.
 */
function buildShareSeg(ms, c, isIcon, g, color) {
  if (!(ms && Number(ms.totalUsd) > 0 && Array.isArray(ms.families) && ms.families.length)) return null;
  const usedLabel = isIcon ? `${g.used} Model used` : 'Model used';
  const date = formatSince(ms.since);
  const sinceText = date ? ` ${c(GRAY)}(since ${date})${c(RESET)}` : '';
  return `${c(GREEN)}${usedLabel}${c(RESET)} ${shareLegend(ms.families, { color })}${sinceText}`;
}

/** The one-time star ask (see star-note.js); null unless the CLI passed a chip. */
function buildStarSeg(star, c, isIcon) {
  if (!star || typeof star !== 'object' || !Number.isFinite(star.usd)) return null;
  const text = `${isIcon ? '⭐ ' : ''}${formatMoney(star.usd)} saved · star ${STAR_URL}`;
  return `${c(YELLOW)}${text}${c(RESET)}`;
}

/**
 * Doc2md chip and headline line. As with routing, they are alternatives: money
 * earns the headline line, and the chip is for what a line would be all frame
 * for (a document count, a dated zero).
 *
 * @returns {{ chip: string|null, headline: { usd: number, line: string } | null }}
 */
function buildDoc2mdSeg(doc2md, singleLine, c, isIcon, verbose, g) {
  const { word: sinceWord, inline: sinceInline } = sinceFormatters(c, isIcon, verbose);
  // Document conversions — the same kind of number as "Routing saved", earned
  // a different way: a document read as Markdown instead of attached whole.
  // Kept as its own chip rather than folded into the routing total, because a
  // single figure could not tell the reader which habit earned it.
  //
  // Conversions that saved nothing measurable still show as a count. For
  // pptx/xlsx/docx the honest saving is zero — the client extracts much the
  // same text — and a chip that disappeared on those would read as "doc2md
  // did nothing" on the very formats it is the only way to open.
  //   icon:  "📄 $0.42"   verbose: "📄 Doc2md saved $0.42 · 12 docs"
  //   text:  "Doc2md saved $0.42"
  const doc2mdUsd = Number(doc2md && doc2md.total) || 0;
  const doc2mdDocs = Number(doc2md && doc2md.docs) || 0;
  // Same reset mark as the routing counter, and the same reason to show a dated
  // zero: after `sprag saved reset` an empty counter and a disabled feature
  // would otherwise look alike.
  const doc2mdSince = formatSince(doc2md && doc2md.since);
  const doc2mdLabel = isIcon
    ? (verbose ? `${g.doc} Doc2md saved` : g.doc)
    : 'Doc2md saved';
  let doc2mdSeg = null;
  if (doc2mdUsd > 0) {
    doc2mdSeg = `${c(GREEN)}${doc2mdLabel}${c(RESET)} ${formatMoney(doc2mdUsd)}${sinceInline(doc2mdSince)}`
      + (verbose ? ` ${c(GRAY)}· ${doc2mdDocs} docs${c(RESET)}` : '');
  } else if (doc2mdDocs > 0) {
    const label = isIcon ? g.doc : 'Doc2md';
    doc2mdSeg = `${c(GRAY)}${label} ${doc2mdDocs} docs${doc2mdSince ? ` ${isIcon && !verbose ? `(${doc2mdSince}~)` : `since ${doc2mdSince}`}` : ''}${c(RESET)}`;
  } else if (doc2mdSince) {
    // "$0", not formatMoney's "$0.00": a counter that was just reset has nothing
    // to resolve to the cent, and the extra zeros read as a measured amount.
    doc2mdSeg = `${c(GRAY)}${doc2mdLabel} $0${isIcon && !verbose ? ` (${doc2mdSince}~)` : ` since ${doc2mdSince}`}${c(RESET)}`;
  }

  // Doc2md's own headline line, same anatomy as the routing one: a green
  // lifetime total, then a gray per-format breakdown. Only built when there
  // is money to report — a bare document count stays an inline chip, since a
  // whole line for "3 docs" would be all frame and no figure.
  //   icon:  "📄 Doc2md saved $1.8 | pptx ×1 $1.55 · pdf ×2 $0.27"
  let doc2mdLine = null;
  if (!singleLine && doc2mdUsd > 0) {
    const head = isIcon ? `${g.doc} Doc2md saved` : 'Doc2md saved';
    const byExt = Array.isArray(doc2md.byExt) ? doc2md.byExt : [];
    // Formats that earned money show it; formats with no baseline to measure
    // against are counted instead. Printing "$0.00" next to real amounts reads
    // as "this format saved nothing", when what it means is that nobody has
    // measured what the alternative costs. Only .xls sits there now — the
    // pre-2007 binary, which has no container to price against.
    const paid = byExt.filter((r) => r.usd > 0);
    const unpriced = byExt.filter((r) => !(r.usd > 0));
    const parts = paid.map((r) => `${c(GRAY)}${r.ext} ×${r.docs} ${formatMoney(r.usd)}${c(RESET)}`);
    if (unpriced.length) {
      const counted = unpriced.map((r) => `${r.ext} ×${r.docs}`).join(' · ');
      parts.push(`${c(GRAY)}${counted} ${verbose ? '(no baseline)' : '(n/a)'}${c(RESET)}`);
    }
    const extText = parts.join(` ${c(GRAY)}·${c(RESET)} `);
    doc2mdLine =
      `${c(GREEN)}${c(BOLD)}${head}${c(RESET)} ` +
      `${c(GREEN)}${formatMoney(doc2mdUsd)}${c(RESET)}` +
      sinceWord(doc2mdSince) +
      (extText ? `  ${c(GRAY)}|${c(RESET)}  ${extText}` : '');
  }

  return {
    chip: doc2mdSeg,
    headline: doc2mdLine ? { usd: doc2mdUsd, line: doc2mdLine } : null,
  };
}

/**
 * Default segment order, most actionable first. A rate-limit block or a full
 * context window stops the work outright, so those lead. Cache and cost numbers
 * shape habits rather than the next keystroke, and harness / Korean-style are
 * near-constant identity: they sit at the tail, where a narrow terminal clips
 * the least useful end of the line instead of the most useful one.
 *
 * Both stay listed even though their builders return null in the healthy case
 * (see buildHarnessSeg / buildKoreanSeg). The order is where a chip goes when it
 * has something to say, so a harness warning still lands at the tail, and
 * keeping the names here is what lets the "every name is known" test cover them.
 *
 * `version` is listed once, at its identity position. formatReport() moves it
 * forward when an upgrade is actually available, since it becomes an
 * "act on this" chip then.
 *
 * Exported so a test can assert every name here is one the renderer knows:
 * the order list and the segment registry are separate structures, and a name
 * added to only one of them would be dropped in silence.
 */
export const DEFAULT_SEGMENT_ORDER = [
  'cap-warn', 'spike',
  'usage', 'ctx',
  // Right after the context chip: how many times that context was compacted.
  'compactions',
  'ttl',
  'model', 'effort', 'ultra',
  // Grouped by the timeframe each figure covers, because mixing them was the
  // problem: a lifetime total, a windowed rate and a calendar-month estimate sat
  // interleaved, with one window label at the end of the line that appeared to
  // qualify all of them.
  //
  // Lifetime, from the savings ledgers. Delegation stays ahead of the cache
  // figure: routing is what the tool is for, the cache number is a brag stat.
  // `delegated` also carries the guard chips (effort↑N, model↑N) and the
  // grade chip (C), so one name in `--segments` shows or hides all of them.
  'delegated', 'doc2md',
  // Same period as the routing counter, so it sits after the lifetime routing
  // figures but carries its own since date.
  'share',
  // One-time star ask; renders only while readStarChip returns an object.
  'star',
  // Analysis window. These two are the only chips measured over it, so the label
  // sits with them and the three render as one group.
  'hit', 'saved', 'period',
  // Calendar month.
  'month',
  'harness', 'korean',
  // Joined machines only: member id and office animal. Identity, so it sits with version.
  'team', 'version',
];

// Legacy `--segments` aliases: `5h` ↔ `five_hour`, `7d` ↔ `seven_day`.
const USAGE_ALIASES = { '5h': 'five_hour', '7d': 'seven_day' };

/**
 * Which chips a name in the segment list stands for. A name maps to the chips it
 * contributes, so the sequence is data instead of the order of push calls. That is
 * what lets a caller reorder: `--segments` used to filter only, and its order was
 * silently discarded, so a user who wanted Ctx first had no way to ask.
 *
 * @param {string} name
 * @param {object} s the built chips, by slot (see formatReport)
 * @param {Map<string, string>} usageByKey the usage chips by window key
 * @returns {(string|null)[]}
 */
function segmentsNamed(name, s, usageByKey) {
  switch (name) {
    case 'cap-warn':  return [s.capWarn];
    case 'spike':     return [s.spike];
    case 'version':   return [s.version];
    // `rules` renders only when asked for by name. Verbose is the shipped
    // default, so riding with the harness chip would put it on everyone's
    // line, and its ⚠ count repeats what `rule-health` already raises there.
    case 'harness':   return [s.harness];
    case 'rules':     return [s.rules];
    case 'subagents': return [s.subagents];
    case 'korean':    return [s.korean];
    case 'team':      return [s.team];
    case 'model':     return [s.model];
    case 'effort':    return [s.effort];
    case 'ultra':     return [s.ultra];
    // The routing chips (already empty when a headline line owns the story), then
    // the session's own subagent runs.
    case 'delegated': return [...s.delegated, s.subagents];
    case 'doc2md':    return s.doc2md;
    case 'share':     return [s.share];
    case 'star':      return [s.star];
    case 'hit':       return [s.hit];
    case 'ttl':       return [s.ttl];
    case 'month':     return [s.month];
    case 'ctx':       return [s.ctx];
    case 'compactions': return [s.compactions];
    case 'saved':     return [s.saved];
    case 'period':    return [s.period];
    // Every rate-limit window, in payload order.
    case 'usage':     return s.usage.map(({ seg }) => seg);
    default: {
      const seg = usageByKey.get(USAGE_ALIASES[name] || name);
      return seg ? [seg] : [];
    }
  }
}

/**
 * `compactLevel` as an integer 0..3; anything else reads as 0.
 * 0 = verbose labels, 1 = short labels, 2 = also fewer chips and no headline
 * lines, 3 = only the chips that stop the work.
 */
function normalizeCompactLevel(level) {
  const n = Math.trunc(Number(level));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 3) : 0;
}

// Names kept in the default order at compact level 2 and 3. `usage` stands for
// every rate-limit window; `version` joins only while an upgrade is available.
const COMPACT_KEEP_3 = ['cap-warn', 'spike', 'usage', 'ctx', 'ttl'];
// `compactions` stays at level 2 but not 3: it is a health signal about the
// session, not a chip that stops the work.
const COMPACT_KEEP_2 = [...COMPACT_KEEP_3, 'compactions', 'model', 'effort', 'ultra', 'delegated'];

/** The default-order names a compact level keeps, or null when it keeps all. */
function compactKeepNames(level, updateAvailable) {
  if (level >= 3) return new Set(COMPACT_KEEP_3);
  if (level >= 2) return new Set(updateAvailable ? [...COMPACT_KEEP_2, 'version'] : COMPACT_KEEP_2);
  return null;
}

/**
 * The names to render, in order: the default sequence, or the caller's list.
 */
function resolveSegmentOrder(segments, caps, updateAvailable, compactLevel = 0) {
  // An available upgrade is an "act on this" chip, so it moves up behind the
  // warning chips. With nothing to upgrade to it stays pure identity, at the
  // tail position DEFAULT_SEGMENT_ORDER gives it.
  let defaultOrder = DEFAULT_SEGMENT_ORDER;
  if (updateAvailable) {
    const rest = DEFAULT_SEGMENT_ORDER.filter((n) => n !== 'version');
    const usageAt = rest.indexOf('usage');
    defaultOrder = [...rest.slice(0, usageAt), 'version', ...rest.slice(usageAt)];
  }
  // A gateway that reports its own spend makes the month chip the second dollar
  // figure on the line, and the two never agree: the budget counts every call
  // that key served, while the month chip estimates from this machine's session
  // logs alone. Two numbers for what looks like one question is worse than one
  // number, so the estimate steps aside when the measured value is present.
  // `--segments month` still asks for it explicitly and still gets it.
  const hasGatewayBudget = !!(caps && Array.isArray(caps.windows)
    && caps.windows.some((w) => w && (w.key === 'litellm_budget' || w.key === 'spend_limit')));
  if (hasGatewayBudget) defaultOrder = defaultOrder.filter((n) => n !== 'month');

  // The compact level trims the default chip set. A caller-supplied list below
  // replaces the default order, so it is never filtered by the level.
  const levelKeep = compactKeepNames(compactLevel, updateAvailable);
  if (levelKeep) defaultOrder = defaultOrder.filter((n) => levelKeep.has(n));

  // A caller-supplied list sets the filter AND the order. Warning chips keep
  // the lead wherever they were written: being seen first is their whole job,
  // and someone reordering segments is not asking to bury an alarm.
  const LEAD = ['cap-warn', 'spike'];
  let order = defaultOrder;
  if (segments && segments.length) {
    const names = segments.map((s) => String(s).toLowerCase());
    const lead = LEAD.filter((n) => names.includes(n));
    order = lead.concat(names.filter((n) => !LEAD.includes(n)));
  }
  return order;
}

/**
 * Walk the order and collect the chips, then fuse the analysis-window group.
 * @returns {string[]}
 */
function arrangeSegments(order, s) {
  const usageByKey = new Map(s.usage.map(({ key, seg }) => [key, seg]));
  const segs = [];
  // Dedupe so overlapping names (e.g. `usage,five_hour`) cannot print the same
  // chip twice.
  const seen = new Set();
  for (const name of order) {
    for (const seg of segmentsNamed(name, s, usageByKey)) {
      if (!seg || seen.has(seg)) continue;
      seen.add(seg);
      segs.push(seg);
    }
  }
  // Fuse the analysis-window group with spaces instead of `·`. Separated, each
  // piece reads as an independent chip and the label appears to qualify only the
  // one immediately before it; joined, the three read as a single group and the
  // label covers all of it. Only fused when they actually ended up adjacent, so
  // a caller-supplied order is left alone. Identity comparison is safe here
  // because these are the very strings pushed into `segs`, not rebuilt copies.
  const windowGroup = [s.hit, s.saved, s.period].filter((seg) => seg && segs.includes(seg));
  if (windowGroup.length > 1) {
    const at = segs.indexOf(windowGroup[0]);
    const adjacent = windowGroup.every((seg, i) => segs[at + i] === seg);
    if (adjacent) segs.splice(at, windowGroup.length, windowGroup.join(' '));
  }
  return segs;
}

/**
 * The headline lines that sit above the chips, as one string of `line\n` pairs.
 */
function buildHeadlines(delegated, doc2md, want, eol, columns = 0, c = (v) => v, teamLine = null, { trim = false, lead = null } = {}) {
  // Each savings source that earned real money gets a headline line, ordered
  // biggest saver first — the top line is the one the eye lands on, so it
  // goes to whichever habit is actually paying for the tool. The diagnostics
  // line always closes.
  const headlines = [];
  if (delegated.headline && want('delegated')) headlines.push(delegated.headline);
  if (doc2md.headline && want('doc2md')) headlines.push(doc2md.headline);
  headlines.sort((a, b) => b.usd - a.usd);
  // The effort guard line leads them all: it stands for the quality of the
  // delegated work the savings rest on, and it claims no money of its own.
  if (delegated.guardLine && want('delegated')) headlines.unshift({ usd: 0, line: delegated.guardLine });
  // The team line comes last: identity and standing, after the money.
  if (teamLine && want('team')) headlines.push(teamLine);
  // The running-subagents chip leads the first row. It is joined before the
  // row is fitted so its width counts, and it is never the part that is cut.
  const join = lead && headlines.length ? `${lead}${CHIP_SEP}` : '';
  const rows = columns
    ? headlines.flatMap((h, i) => {
      const prefix = i === 0 ? join : '';
      // `trim` is the default layout: one row per headline, tail given up with
      // `…`. A user who picked the segments gets every item, wrapped instead.
      if (trim) return [prefix + fitHeadline(h, availWidth(columns), c, prefix)];
      return wrapHeadline(prefix + h.line, availWidth(columns), c);
    })
    : headlines.map((h, i) => (i === 0 ? join : '') + h.line);
  return rows.map((row) => row + eol + '\n').join('');
}

/**
 * @param {object} data - output of main report pipeline (summary, ttl, cost, options, lastActivity)
 * @param {object} [opts]
 * @param {boolean} [opts.color=true] - emit ANSI escape codes
 * @param {boolean} [opts.verbose=false] - longer layout with labels
 * @param {boolean} [opts.timer=true] - show TTL countdown segment
 * @param {'text'|'icon'} [opts.mode='text'] - label style. 'icon' uses 🧠 ⏳ 💰 instead of word labels.
 * @param {string[]|null} [opts.segments] - segments to render, in the order given. Names: cap-warn, spike, version, harness (a full score with no warning draws only when named here), korean (draws only when named here), team (member id and office animal; joined machines only), model, effort, ultra (ultracode on/off; live statusline only), hit, ttl, month, saved, delegated (Routing saved plus the effort↑N, model↑N and grade chips), doc2md, share (Model used by family, dated), star, ctx, period, `subagents` (this session's subagent runs; also rides with `delegated`), `rules` (only when named here), `usage` (every rate-limit window), plus per-window keys (`five_hour`, `seven_day`, …). `5h`/`7d` are kept as aliases for back-compat. cap-warn and spike keep the lead regardless of where they appear. Null/undefined = all, in the default order.
 * @param {boolean} [opts.singleLine=false] - force the legacy one-line layout. By default, when the delegation ledger has lifetime savings, the routing totals lead on their own first line and everything else moves to line 2 (Claude Code renders multi-line statuslines; `--single-line` is the escape hatch for terminals that only show the first line). It also ignores `columns`.
 * @param {number} [opts.columns=0] - terminal width in cells (Claude Code exports it as COLUMNS). When set, the chips wrap at chip boundaries instead of being truncated by the terminal; 0 keeps one unbounded line. A verbose layout that would need chips dropped is re-rendered once in the compact layout first.
 * @param {number} [opts.maxLines=3] - most chip lines when `columns` is set; lower-priority tail chips collapse into a `+N` chip beyond that. Counts the chip lines only: the headline lines above them wrap at their own `|` and `·` joints and are not included. Cap, usage, ctx, spike chips are never dropped.
 * @param {number} [opts.compactLevel=0] - 0 keeps `verbose` as given, 1 forces short labels, 2 adds folded headline lines (chips instead), the default chip set cut to cap-warn, spike, usage, ctx, compactions, ttl, model, effort, ultra, delegated (plus version while an upgrade is available) and at most 2 chip lines, 3 keeps cap-warn, spike, usage, ctx, ttl on one line. An explicit `segments` list is never filtered by the level.
 */
export function formatReport(data, { color = true, verbose: verboseOpt = false, timer = true, mode = 'text', segments = null, singleLine = false, columns = 0, maxLines: maxLinesOpt = 3, compactLevel = 0 } = {}) {
  // Compact level: 1+ means short labels, 2+ folds the headline lines and trims
  // the default chips, 3 keeps only the chips that stop the work. `foldHeadlines`
  // is separate from `singleLine` on purpose: it makes the headline builders hand
  // back chips, but the columns-based wrap below still applies.
  const level = normalizeCompactLevel(compactLevel);
  const verbose = verboseOpt && level === 0;
  const foldHeadlines = level >= 2;
  const maxLines = level >= 3 ? 1 : level >= 2 ? Math.min(maxLinesOpt, 2) : maxLinesOpt;
  const { summary, ttl, cost, options, lastActivity, contextWindow, ctxLive, spikeChip, caps, model, effort, ultra, liveModel } = data;

  const c = (v) => (color ? v : '');
  // narrow shares the icon layout and swaps only the glyphs, so both modes take
  // the same branches from here on.
  const isIcon = mode === 'icon' || mode === 'narrow';
  const g = glyphsFor(mode);

  // The `--segments` filter, lowercased. Built first because two chips (harness,
  // Korean style) draw only when it is null-or-names-them, so their builders
  // need the answer.
  const allow = segments && segments.length
    ? new Set(segments.map((s) => String(s).toLowerCase()))
    : null;

  // Still needed by the headline lines, which are not part of the ordered
  // segment list.
  const want = (name) => !allow || allow.has(name);

  // Cap-warn chip — leads everything when ANY rate-limit window is at 90%+.
  // It's the most actionable signal we can show: no point optimizing cache
  // hits if you're about to be rate-limited anyway. The chip body matches the
  // English shape `🚨 5H 94%` / `🚨 7D 92%` so history parsers can dedupe on it.
  // Computed before the usage segments so they know which window it claimed.
  //
  // Warning chips lead — a glance at the statusline catches "something's wrong"
  // before parsing any numbers. Healthy states have no chip and look unchanged.
  // Cap-warn outranks spike: an imminent rate-limit block is more urgent than
  // a single spiking session.
  const capWarn = pickCapWarn(caps);

  // Routing and doc2md each return a chip and, for real money, a headline line.
  const delegated = buildDelegatedSeg(data, singleLine || foldHeadlines, c, isIcon, verbose, g);
  const doc2md = buildDoc2mdSeg(data.doc2mdTotals, singleLine || foldHeadlines, c, isIcon, verbose, g);

  // An available upgrade moves the version chip forward (see resolveSegmentOrder).
  const updateAvailable = !!(data.update && data.update.available);

  // One slot per chip; segmentsNamed() maps the names in the segment list onto
  // these slots, so this is the only place that knows how each chip is built.
  // The team gets a line of its own in the multi-line layout (buildTeamLine),
  // and its chip steps aside; the single-line layout keeps the chip.
  const teamLine = singleLine || foldHeadlines ? null : buildTeamLine(data.team, c, isIcon, g, mode, Date.now(), color);
  const built = {
    capWarn: buildCapWarnSeg(capWarn, c, isIcon, g, color, mode),
    spike: buildSpikeSeg(spikeChip, c),
    usage: buildUsageSegs(caps, capWarn, c, isIcon, verbose, g, color, mode),
    ctx: buildCtxSeg(ctxLive, contextWindow, c, isIcon, verbose, g),
    compactions: buildCompactionsSeg(data.compactions, c, isIcon, verbose, g),
    ttl: buildTtlSeg({ ttl, ttlBucket: data.ttlBucket, lastActivity, promptCache: data.promptCache }, timer, c, isIcon, verbose, g),
    // Model, then the effort that qualifies it: the same model answers
    // differently at `low` and at `max`, and the pair is one glance.
    model: buildModelSeg(model, c, isIcon, g),
    effort: buildEffortSeg(effort, c, isIcon, g),
    // Its own chip, not a level: ultracode works at any effort (see buildUltraSeg).
    ultra: buildUltraSeg(ultra, c, isIcon, g),
    delegated: delegated.chips,
    // The inline chip steps aside when a headline line owns the story.
    doc2md: doc2md.headline ? [] : [doc2md.chip],
    share: buildShareSeg(data.modelShare, c, isIcon, g, color),
    star: buildStarSeg(data.star, c, isIcon),
    // This session's subagent runs by model family. It is a session figure, so
    // it sits with the routing chips rather than with the lifetime totals.
    subagents: buildSessionDelegationSeg(data.sessionDelegation, c, isIcon, verbose, g),
    hit: buildHitSeg(summary.hitRate, c, isIcon, verbose, g),
    saved: buildSavedSeg(cost, c, isIcon, verbose, g),
    period: buildPeriodSeg(options, c, verbose),
    month: buildMonthSeg(data.monthSpend, c, isIcon, verbose, g),
    // Harness 🅷 N/5 — project-scoped completeness of CLAUDE.md harness rules.
    // Silent when the project hasn't opted in (no CLAUDE.md and no .claude/), and
    // silent at a full 5/5 with no warning unless `--segments` names it. Otherwise
    // 🅷 N/5 (yellow) so the user can spot a missing section at a glance and know
    // to run `harness init`, or the red warning chip.
    harness: buildHarnessSeg(c, isIcon, g, ctxLive?.size ?? null, !!allow && allow.has('harness'), liveModel ?? null),
    // Korean-style chip — rendered only when named and the injection is on.
    korean: buildKoreanSeg(c, isIcon, verbose, g, !!allow && allow.has('korean')),
    // Version / upgrade chip. Read from a cache written by a detached background
    // check — this render path never touches the network.
    version: buildVersionSeg(options.version, data.update, c, isIcon, verbose, g),
    // Member id and office animal, from team.json; null unless this machine joined a team.
    // Null when the team line carries it (multi-line layout), so no empty slot is drawn.
    team: teamLine ? null : buildTeamSeg(data.team, c, mode),
    // Delegation-rule registry (`rules 10 · ⚠1`), opt-in through `--segments`.
    rules: buildRulesSeg(data.ruleStats, c, g),
  };

  const order = resolveSegmentOrder(segments, caps, updateAvailable, level);
  const segs = arrangeSegments(order, built);

  // Leads the first line, ahead of every segment. A caller's `--segments` list
  // is a filter, so the chip needs a name in it too: `running`, or the
  // subagent names it belongs with.
  const runningSeg = (allow ? ['running', 'subagents', 'delegated'].some((n) => allow.has(n)) : level < 3)
    ? buildRunningSeg(data.runningSubagents, c, isIcon, g)
    : null;
  // Items the user picked are never given up for width: only the default layout
  // trims a headline to one row with `…`; an explicit list wraps instead.
  const trim = !allow;

  // Trailing erase-to-end-of-line so any leftover characters from a previous
  // (longer) statusline render don't bleed into ours. \x1b[K is the standard
  // "erase from cursor to EOL" CSI. Only emitted when color (i.e. ANSI) is
  // allowed — --no-color/NO_COLOR consumers expect escape-free output.
  const eol = color ? '\x1b[K' : '';
  // With a headline row the chip joins that row; without one it is the first chip.
  const hasHeadline = !!((delegated.headline && want('delegated')) || (delegated.guardLine && want('delegated'))
    || (doc2md.headline && want('doc2md')) || (teamLine && want('team')));
  const lead = runningSeg && hasHeadline ? runningSeg : null;
  if (runningSeg && !lead) segs.unshift(runningSeg);
  if (singleLine || !columns) return buildHeadlines(delegated, doc2md, want, eol, 0, c, teamLine, { lead }) + segs.join(' · ') + eol;
  const headlines = buildHeadlines(delegated, doc2md, want, eol, columns, c, teamLine, { trim, lead });

  // The chips that stop the work: layoutChips drops from the tail when the
  // terminal is narrow, and these must survive that.
  const protectedSegs = new Set([built.capWarn, built.spike, built.ctx, ...built.usage.map((u) => u.seg)].filter(Boolean));
  // The running chip, and everything the user named in `--segments`, is kept
  // whatever the width: the chip budget gives up the default tail instead.
  if (runningSeg && !lead) protectedSegs.add(runningSeg);
  if (allow) for (const seg of segs) protectedSegs.add(seg);
  const fitted = fitChips(segs, { columns, maxLines, eol, protectedSegs, color });
  // Verbose labels are the first thing to give up: if they only fit by dropping
  // chips, the compact layout (same chips, shorter text) may keep all of them.
  if (verbose && fitted.dropped) {
    return formatReport(data, { color, verbose: false, timer, mode, segments, singleLine, columns, maxLines: maxLinesOpt, compactLevel });
  }
  return headlines + fitted.text;
}
