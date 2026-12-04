/**
 * brief — UserPromptSubmit hook: per-session, change-triggered briefing.
 *
 * The statusline can only show chips (`ctx 82%`, `route? R1`, `rule-health`),
 * and the model cannot see the statusline at all — so a mid-session state
 * change is invisible to the conversation unless a hook injects it. This
 * module runs on every prompt submit, compares the CURRENT session's state
 * against what was already briefed for that session, and emits a short
 * briefing instruction only when something NEW crossed a threshold. No
 * change → completely silent (zero context cost).
 *
 * Per-session by design (user requirement): context size is a property of
 * one session's transcript, so both the measurement (from this session's
 * transcript_path) and the "already briefed" markers are keyed by session_id.
 *
 * State: <stateDir>/brief-state.json
 *   { sessions: { [session_id]: { ts, ctxTier, startedAt, briefed: [signature] } } }
 * startedAt caches the transcript's first timestamp for the session-age warning.
 * Sessions untouched for 7 days are pruned on every write.
 *
 * Division of labor with the SessionStart hook: SessionStart prints the
 * session-start snapshot and records the signatures it actually briefed via
 * seedSessionBriefed(); this hook emits anything NOT in that record. A
 * candidate that lands after the SessionStart read (e.g. the detached rescan
 * finishing between session start and the first prompt) is therefore briefed
 * on the next prompt instead of being lost for the whole session.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { userDataDir } from './paths.js';
import { resolveModelId, isOneMillionModel, effectiveWindow, canonicalModelId } from './compact-window.js';
import { liveWindowFor, liveCompactWindowFor, liveModelFor, liveWindowsByModel } from './ctx-window-cache.js';
import { routingEnabled } from './routing-switch.js';

// Context tiers as a fraction of the session's context window. Tier 1 warns
// (compaction/cost territory ahead), tier 2 urges wrapping up. A session only
// ever hears about each tier once, and only on upward crossings.
export const CTX_TIERS = [
  { tier: 1, pct: 0.8 },
  { tier: 2, pct: 0.95 },
];
// Requests above this input size can only exist on a 1M window. Used as a
// fallback signal only — a 1M session that has not yet grown past 250k is
// still a 1M session, so the configured model decides first (see sessionCtx).
const WINDOW_1M_MIN_INPUT = 250_000;
const PRUNE_MS = 7 * 24 * 60 * 60 * 1000;
const TAIL_BYTES = 256 * 1024;

// See the note in route-scan.js — paths.js is the only place that resolves
// this, so an XDG_CONFIG_HOME override moves every state file together.
const stateDir = userDataDir;

export function briefStatePath() {
  return join(stateDir(), 'brief-state.json');
}

function loadState() {
  try {
    const s = JSON.parse(readFileSync(briefStatePath(), 'utf8'));
    return s && typeof s.sessions === 'object' ? s : { sessions: {} };
  } catch {
    return { sessions: {} };
  }
}

function saveState(state, now) {
  for (const [id, s] of Object.entries(state.sessions)) {
    if (!s?.ts || now - s.ts > PRUNE_MS) delete state.sessions[id];
  }
  const dir = stateDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(briefStatePath(), JSON.stringify(state) + '\n');
}

/**
 * The window a tier crossing should be measured against.
 *
 * Two corrections over "infer from the biggest request seen":
 *  - The configured model decides the ceiling. A 1M session that has not yet
 *    grown past 250k is still a 1M session; judging it against 200k fired the
 *    80% warning at 160k, less than a fifth of the real window.
 *  - `autoCompactWindow` lowers that ceiling. Once compaction is pinned at
 *    400k, 400k — not 1M — is where the session actually turns over, so that
 *    is the number a "you are at 80%" warning has to mean.
 *
 * `observedMax` stays as a floor: it proves a 1M window even when the model id
 * is unreadable (env override, settings we do not resolve).
 *
 * `liveWindow` outranks both. It is the size Claude Code reported to the
 * statusline for this session, so the briefing and the statusline count against
 * the same window. The model id cannot stand in for it: a model that is 1M
 * without a `[1m]` suffix reads as 200k there.
 *
 * `liveCompact` is the auto-compact window the statusline actually counted this
 * session against. It outranks the settings lookup for the cap: the statusline
 * also sees a window no settings file mentions (the server's default for the
 * account), and the briefing has to warn at the same fill the statusline shows.
 */
export function ctxWindowFor(observedMax = 0, root = process.cwd(), { liveWindow = null, liveCompact = null } = {}) {
  let modelWindow = observedMax > WINDOW_1M_MIN_INPUT ? 1_000_000 : 200_000;
  const reported = Number.isFinite(liveWindow) && liveWindow > 0;
  if (reported) modelWindow = liveWindow;
  let window = modelWindow;
  let compactCapped = false;
  try {
    const { model } = resolveModelId(root);
    if (!reported && isOneMillionModel(model)) modelWindow = window = 1_000_000;
    // No report for this session yet and no `[1m]` in the id: a model Claude
    // Code runs at 1M by default (Opus 5.5 as `opus`) read as 200k until its
    // biggest request passed 250k, so the 80% briefing fired at ~160k (#14).
    // The window another session's statusline reported for the same model is
    // the best evidence there is; the observed-size guess stays the last resort.
    else if (!reported) {
      // A bare alias (`opus`) names whichever version Claude Code resolves it
      // to today, and the statusline records the full id, so an alias matches
      // the newest report of its family.
      const key = canonicalModelId(model);
      const alias = key && /^(opus|sonnet|haiku|fable|mythos)$/.test(key) ? key : null;
      const same = (id) => {
        const c = canonicalModelId(id);
        return c === key || (alias !== null && (c === `claude-${alias}` || (c || '').startsWith(`claude-${alias}-`)));
      };
      const seen = key ? liveWindowsByModel().find((e) => same(e.model)) : null;
      if (seen) modelWindow = window = Math.max(seen.size, modelWindow);
    }
    const cap = Number.isFinite(liveCompact) && liveCompact > 0 ? liveCompact : effectiveWindow(root).value;
    if (cap !== null && cap < window) {
      window = cap;
      compactCapped = true;
    }
  } catch { /* settings unreadable — the observed-size fallback still holds */ }
  return { window, modelWindow, compactCapped };
}

/**
 * Last request's input size for THIS session, from the transcript tail.
 * Reads at most TAIL_BYTES — prompt-submit hooks must stay fast.
 */
export function sessionCtx(transcriptPath, { root = process.cwd(), liveWindow = null, liveCompact = null } = {}) {
  let size;
  try { size = statSync(transcriptPath).size; } catch { return null; }
  const start = Math.max(0, size - TAIL_BYTES);
  const buf = Buffer.alloc(size - start);
  let fd;
  try {
    fd = openSync(transcriptPath, 'r');
    readSync(fd, buf, 0, buf.length, start);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* already closed */ }
  }
  const lines = buf.toString('utf8').split('\n');
  let input = null;
  let maxInput = 0;
  for (const line of lines) {
    if (!line.includes('"usage"')) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    const u = e?.message?.usage;
    if (!u) continue;
    const total = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    if (total > 0) { input = total; maxInput = Math.max(maxInput, total); }
  }
  if (input == null) return null;
  const { window, modelWindow, compactCapped } = ctxWindowFor(maxInput, root, { liveWindow, liveCompact });
  return { input, window, modelWindow, compactCapped, pct: input / window };
}

function ctxTierOf(pct) {
  let t = 0;
  for (const { tier, pct: p } of CTX_TIERS) if (pct >= p) t = tier;
  return t;
}

export const BRIEF_HEADER = '✇ [sprag 브리핑] 아래 상태 변화를 사용자에게 알려주세요. 진행 중인 답변 흐름을 끊지 말고, 답변 말미에 `✇ [sprag]` 라벨을 달아 각 항목을 1~2줄로 요약해 전달하면 됩니다 (이 브리핑은 항목당 한 번만 주입됩니다):';
export const URGENT_BRIEF_HEADER = '✇ [sprag 브리핑, 지금 전달] 아래 항목은 시간이 지나면 틀린 정보가 됩니다. 이번 답변의 첫 줄에 `✇ [sprag]` 라벨을 달아 한 줄로 전하고 그다음에 작업을 이어가십시오. 도구 호출이 끝날 때까지 미루지 마십시오. 대화 앞부분이 이미 요약으로 바뀌었다면 압축이 끝난 것이니 이 항목은 전하지 마십시오:';

const COMPACTION_NOTICE_KO = '✇ [sprag] 방금 이 세션의 대화가 압축됐습니다. 압축 전에 받은 컨텍스트 경고(컨텍스트가 창의 80%나 95%를 넘었다는 sprag 브리핑)는 이제 지난 정보입니다. 아직 사용자에게 전하지 않았다면 전하지 마십시오. 대신 이번 답변 끝에 `✇ [sprag]` 라벨로 압축이 돌아 컨텍스트가 줄었다는 것만 한 줄로 알리십시오.';
const COMPACTION_NOTICE_EN = "✇ [sprag] This session's conversation was just compacted. Any context warning received before that (a sprag briefing that the context passed 80% or 95% of the window) is now out of date: if you have not relayed it to the user yet, do not. Instead add one line at the end of this reply, under a `✇ [sprag]` label, saying that compaction ran and the context is smaller now.";

const fmtK = (n) => `${Math.round(n / 1000)}k`;

// A session left open for days re-reads everything it ever loaded on every
// request, and each auto-compaction blurs the decisions made early on. Past a
// day the briefing asks the model to write a handoff and send the user to a
// new session, once per whole day of age.
export const SESSION_AGE_DAY_MS = 24 * 60 * 60 * 1000;
const HEAD_BYTES = 64 * 1024;

/**
 * When THIS session started: the first `timestamp` in the transcript head.
 * A resumed session keeps its original messages, so the age counts from the
 * first request rather than from the resume. Falls back to the file's birth
 * time; null when neither is readable.
 */
export function sessionStartedAt(transcriptPath) {
  let fd;
  try {
    fd = openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    for (const m of buf.toString('utf8', 0, n).matchAll(/"timestamp"\s*:\s*"([^"]+)"/g)) {
      const t = Date.parse(m[1]);
      if (Number.isFinite(t)) return t;
    }
  } catch {
    return null;
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* already closed */ }
  }
  try {
    const b = statSync(transcriptPath).birthtimeMs;
    return b > 0 ? b : null;
  } catch {
    return null;
  }
}

const pad2 = (n) => String(n).padStart(2, '0');
const fmtLocal = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

export function sessionAgeMessage(days, startedAt) {
  return `이 세션을 시작한 지 ${days}일이 넘었습니다(시작 ${fmtLocal(startedAt)}). 오래 켜 둔 세션은 요청마다 그동안 쌓인 대화를 다시 읽어 비용이 커집니다. 자동 압축을 거칠 때마다 앞서 정한 내용도 흐려집니다. 사용자에게 이 사실을 알리고 지금 하던 일을 마무리한 뒤 \`sprag handoff\`로 핸드오프 파일을 만들어 빈 칸(한 일, 남은 일, 이어갈 지점, 주의할 점)을 채우십시오. 그다음 사용자에게 새 세션을 열어 "<만든 핸드오프 파일 경로> 핸드오프 이어서 해줘"라고 입력하라고 파일 경로를 넣은 문장 그대로 안내하십시오.`;
}

/**
 * Called by the SessionStart hook after it prints the session-start snapshot:
 * records the signatures it actually briefed so runBrief suppresses exactly
 * those and nothing more. Signature format matches runBrief:
 * `route|<sig>` / `health|<sig>|<scope>`.
 */
export function seedSessionBriefed(sessionId, signatures, now = Date.now()) {
  if (!sessionId || !Array.isArray(signatures) || signatures.length === 0) return;
  const state = loadState();
  const s = state.sessions[sessionId] || { ctxTier: 0, briefed: [] };
  s.briefed = [...new Set([...(s.briefed || []), ...signatures])];
  s.ts = now;
  state.sessions[sessionId] = s;
  saveState(state, now);
}

/**
 * Compute the briefing for one prompt-submit event. Returns the text to
 * inject, or null when nothing new happened. Mutates + persists state.
 *
 * Route/rule-health signatures already briefed by the SessionStart hook
 * (recorded via seedSessionBriefed) are skipped; every other fresh signature
 * is emitted, including on the session's first event.
 */
export async function runBrief({ sessionId, transcriptPath, root = process.cwd(), now = Date.now() }) {
  if (!sessionId) return null;
  const liveWindow = liveWindowFor(sessionId);
  const liveCompact = liveCompactWindowFor(sessionId);
  const liveModel = liveModelFor(sessionId);
  const state = loadState();
  const s = state.sessions[sessionId] || { ctxTier: 0, briefed: [] };
  const items = [];
  const urgent = [];

  // ── context tier crossing (per-session) ──
  const ctx = transcriptPath ? sessionCtx(transcriptPath, { root, liveWindow, liveCompact }) : null;
  if (ctx) {
    const tier = ctxTierOf(ctx.pct);
    // The tier is not monotonic: auto-compaction drops the live context back to
    // a fraction of the window, which starts a new fill cycle. Holding the old
    // high-water tier meant a session that compacted at 80% was never warned
    // again — it silently refilled to the cap with no signal at all.
    if (tier < (s.ctxTier || 0)) s.ctxTier = tier;
    if (tier > (s.ctxTier || 0)) {
      // Name both denominators when they differ. Claude Code's own UI counts
      // against the model window, so a bare "400k 창의 80%" reads as wrong to
      // anyone looking at a statusline that says 32% of 1M — same session,
      // two different windows, no way to reconcile them from the text alone.
      const winLabel = ctx.window >= 1_000_000 ? '1M' : fmtK(ctx.window);
      const modelPct = Math.round((ctx.input / ctx.modelWindow) * 100);
      const modelLabel = ctx.modelWindow >= 1_000_000 ? '1M' : fmtK(ctx.modelWindow);
      const capNote = ctx.compactCapped ? `, 화면의 ${modelLabel} 창 기준으로는 ${modelPct}%` : '';
      // With autoCompactWindow set, crossing the threshold means compaction is
      // about to run on its own. Telling the user to start a new session there
      // would be advice for a problem the setting already handles.
      // The 95% item goes into its own block that tells the model to relay it
      // first: in a turn with many tool calls, compaction can run before the
      // answer ends, and an item delivered at the end would then be false.
      const cap = ctx.compactCapped;
      const item = tier === 2
        ? (cap
            ? `이 세션의 컨텍스트가 자동 압축 창(${winLabel})의 95%를 넘었습니다(직전 요청 입력 ${fmtK(ctx.input)}${capNote}). 이 답변이 끝나기 전에 자동 압축이 돌 수 있습니다. 이어서 할 일을 지금 파일에 적어 두면 압축 뒤에도 안전합니다.`
            : `이 세션의 컨텍스트가 ${winLabel} 창의 95%를 넘었습니다(직전 요청 입력 ${fmtK(ctx.input)}). 이 답변이 끝나기 전에 자동 압축이 돌 수 있고 그때 앞부분 맥락이 요약으로 줄어듭니다. 진행 중인 작업을 일단락하고 새 세션을 시작하는 편이 좋습니다.`)
        : (cap
            ? `이 세션의 컨텍스트가 자동 압축 창(${winLabel})의 80%를 넘었습니다(직전 요청 입력 ${fmtK(ctx.input)}${capNote}). 설정해 둔 압축 지점이 가까워졌습니다. 압축은 알아서 돌아가니 새 세션을 서두를 필요는 없습니다. 여기까지의 결정과 다음 할 일만 파일에 남겨 두면 됩니다.`
            : `이 세션의 컨텍스트가 ${winLabel} 창의 80%를 넘었습니다(직전 요청 입력 ${fmtK(ctx.input)}). 이후 요청은 비용이 커지는 구간입니다. 작업이 일단락되면 새 세션 시작을 권합니다.`);
      (tier === 2 ? urgent : items).push(item);
      s.ctxTier = tier;
    }
  }

  // ── session age (per-session, once per whole day) ──
  if (s.startedAt == null && transcriptPath) s.startedAt = sessionStartedAt(transcriptPath);
  const ageDays = s.startedAt ? Math.floor((now - s.startedAt) / SESSION_AGE_DAY_MS) : 0;
  if (ageDays >= 1) {
    const sig = `age|${ageDays}`;
    const briefed = new Set(s.briefed || []);
    if (!briefed.has(sig)) {
      briefed.add(sig);
      s.briefed = [...briefed];
      items.push(sessionAgeMessage(ageDays, s.startedAt));
    }
  }

  // ── mid-session route-scan / rule-health changes (global state, briefed
  //    at most once per session per signature). Skipped while the routing
  //    master switch is off. ──
  if (routingEnabled()) try {
    const rs = await import('./route-scan.js');
    const mr = await import('./model-rules.js');
    const briefed = new Set(s.briefed || []);
    const fresh = [];
    for (const c of rs.openCandidates(rs.readRouteScan())) {
      const sig = `route|${c.signature}`;
      if (briefed.has(sig)) continue;
      briefed.add(sig);
      fresh.push(['route', c]);
    }
    for (const r of mr.loadModelRules().rules) {
      if (r.status !== 'review') continue;
      const sig = `health|${r.signature}|${r.scope}`;
      if (briefed.has(sig)) continue;
      briefed.add(sig);
      fresh.push(['health', r]);
    }
    for (const [kind, x] of fresh) {
      items.push(kind === 'route'
        ? `새 위임 후보가 감지되었습니다 — "${x.label}" 유형 ${x.count}회 반복(statusline의 route? R${x.id} 칩). 등록: sprag harness promote R${x.id} --global|--project (적용 범위는 사용자에게 확인) / 무시: route-scan dismiss ${x.id}`
        : `승인된 위임 룰의 최근 에러율이 기준(${Math.round(mr.ruleReviewThreshold(x) * 100)}%)을 넘었습니다. "${x.label}" (${x.healthSource === 'delegated' ? `위임 실행 ${x.delegatedRuns}건 중 에러율 ${Math.round((x.delegatedErrRate || 0) * 100)}%` : `유사 에피소드 기준 에러율 ${Math.round((x.errRate || 0) * 100)}%`}, statusline의 rule-health 칩). 조건 좁히기/제거를 사용자와 상의하세요: sprag route-scan rules`);
    }
    s.briefed = [...briefed];
  } catch { /* caches unreadable — ctx briefing above still applies */ }

  // ── auto-compact window misconfigured on a 1M model (once per session) ──
  // Config defect, not a usage trend: a native 1M model compacts at about
  // 967k by default, so every request until then re-bills a context the session
  // never needed. 200k sessions are exempt (their window is already <= 200k).
  // `sprag compact-window off` silences this as well as the statusline chip.
  try {
    const cw = await import('./compact-window.js');
    const { loadConfig } = await import('./config.js');
    const st = cw.compactWindowWarningEnabled(loadConfig())
      ? cw.compactWindowStatus({ root, liveWindow, liveModel })
      : null;
    if (st && !st.ok) {
      const sig = `compact-window|${st.reason}`;
      const briefed = new Set(s.briefed || []);
      if (!briefed.has(sig)) {
        briefed.add(sig);
        s.briefed = [...briefed];
        const now = st.window ? `현재 ${fmtK(st.window)}` : '현재 미설정';
        items.push(`1M 컨텍스트 모델(${st.model || 'Claude Code 기본 모델'})인데 autoCompactWindow가 ${now}입니다. 자동 압축이 약 97만 토큰(창이 거의 찰 때)에서야 걸려 그전까지 모든 요청이 전체 컨텍스트를 재과금합니다. 1M은 너무 크니 ${fmtK(st.recommendedMin)}~${fmtK(st.recommendedMax)} 범위를 권장합니다(그 범위 안이면 경고하지 않습니다). 1M 창 자체는 그대로 두고 압축 시점만 앞당깁니다. 등록: sprag compact-window set --global|--project --all-models|--model <모델 id> [--value ${fmtK(st.recommendedMax)}] (기본 ${fmtK(st.recommended)}, 적용 범위와 모든 모델에 같은 값을 쓸지 모델별로 쓸지는 사용자에게 확인). ${cw.modelSettingsNotice(cw.claudeCodeVersion(), true)} 끄기: sprag compact-window off`);
      }
    }
  } catch { /* settings unreadable — other briefings above still apply */ }

  s.ts = now;
  state.sessions[sessionId] = s;
  saveState(state, now);

  if (items.length === 0 && urgent.length === 0) return null;
  const blocks = [];
  if (urgent.length > 0) blocks.push([URGENT_BRIEF_HEADER, ...urgent.map((it) => `- ${it}`)].join('\n'));
  if (items.length > 0) blocks.push([BRIEF_HEADER, ...items.map((it) => `- ${it}`)].join('\n'));
  return blocks.join('\n\n');
}

/**
 * Text for the SessionStart hook that runs after a compaction, or null when no
 * context warning was injected in this fill cycle (ctxTier >= 1).
 *
 * Read-only on purpose. Right after a compaction the transcript's last recorded
 * usage can still be the pre-compaction one, so resetting the tier here would
 * make the next prompt fire the 95% warning again. The lazy drop in runBrief
 * lowers the tier once a smaller reading arrives.
 */
export function compactionNotice({ sessionId, lang } = {}) {
  if (!sessionId) return null;
  const s = loadState().sessions[sessionId];
  if (!s || !((s.ctxTier || 0) >= 1)) return null;
  return lang === 'ko' ? COMPACTION_NOTICE_KO : COMPACTION_NOTICE_EN;
}
