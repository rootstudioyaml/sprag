/**

 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
import { readStdinJson } from '../stdin-payload.js';
import { debug } from '../debug.js';
import { parseJsonText } from '../json-text.js';
import { routingEnabled } from '../routing-switch.js';
import { signedUsd } from '../money.js';
import { agentForRule, TIER_MODEL } from '../agents.js';
import { claudeConfigDir } from '../paths.js';

/**
 * Whether the user turned doc2md on.
 *
 * Read from settings.json rather than from a config flag because the hook
 * registration *is* the switch: a note telling the model how to convert
 * documents is noise in a session where nothing will convert them.
 */
function doc2mdHookRegistered() {
  try {
    const settings = parseJsonText(readFileSync(join(claudeConfigDir(), 'settings.json'), 'utf8'));
    return Object.values(settings?.hooks || {}).some((matchers) =>
      (matchers || []).some((m) =>
        (m.hooks || []).some((h) => typeof h.command === 'string' && h.command.includes('doc2md --hook')),
      ),
    );
  } catch (e) {
    debug('route-scan:doc2md-registered', e);
    return false;
  }
}

/** This package's own version — the baseline the upgrade offer compares against. */
function readPackageVersion() {
  try {
    const pkg = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json');
    return JSON.parse(readFileSync(pkg, 'utf8')).version || null;
  } catch (e) {
    debug('route-scan:pkg-version', e);
    return null;
  }
}

/**
 * macOS menu bar app: start it, or start building it, when a session starts.
 * Called after the hook has printed everything, and it can neither throw nor
 * delay the hook past a few file reads: the compile runs in a detached child.
 */
async function startBarApp(lang) {
  try {
    const bar = await import('../bar-app.js');
    // A failed compile holds the app back for a day; say so, or the user only sees an empty menu bar.
    if (bar.ensureBar() === 'build-failed') {
      const notice = bar.barBuildBlockedNotice({ lang });
      if (notice) console.log(notice);
    }
  } catch (e) { debug('route-scan:bar-app', e); }
}

export async function run({ args, hasFlag, numArg }) {
    const rs = await import('../route-scan.js');
    const { userLanguage } = await import('../config.js');
    const lang = userLanguage();

    // route-scan savings — the delegation ledger behind the statusline's
    // "Routing saved" headline. The headline is one number; this is the
    // evidence for it: which rule fired, which model the work moved off, and
    // which model actually ran it.
    if (args[1] === 'savings') {
      const { loadLedger, delegationSavedTotals } = await import('../savings-ledger.js');
      // Runs from before `sprag saved reset` are kept in the ledger but not listed.
      const { readResetMarks, isBeforeReset } = await import('../saved-reset.cjs');
      const { userDataDir } = await import('../paths.js');
      const since = readResetMarks(userDataDir()).routing;
      const events = Object.entries(loadLedger().events)
        .map(([key, e]) => ({ key, ...e }))
        .filter((e) => !isBeforeReset(e.ts, since))
        .sort((a, b) => b.ts - a.ts);
      if (events.length === 0 && since !== null) {
        // After a reset an empty list is the expected state, not a setup gap.
        const at = new Date(since).toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-US');
        console.log(lang === 'ko'
          ? `${at}에 카운터를 초기화한 뒤로 기록된 라우팅 절감이 아직 없습니다. 되돌리려면 \`sprag saved undo\` 를 실행하십시오.`
          : `No routing savings recorded since the counter was reset at ${at}. Run \`sprag saved undo\` to restore it.`);
        return;
      }
      if (events.length === 0) {
        console.log(lang === 'ko'
          ? '기록된 라우팅 절감 없음. 승격된 룰이 실제로 위임을 일으킨 뒤 `route-scan --refresh` 를 돌리면 채워집니다.'
          : 'No routing savings recorded yet. Promote a rule, let it delegate, then run `route-scan --refresh`.');
        return;
      }
      const t = delegationSavedTotals();
      const money = (v) => (v < 0 ? `-$${(-v).toFixed(2)}` : `$${v.toFixed(2)}`); // sign before the symbol
      // Lifetime leads (it is what the breakdown below adds up to); the
      // rolling windows follow as context rather than as competing headlines.
      console.log(lang === 'ko'
        ? `🔀 라우팅 절감 누적 ${money(t.total)}  (최근 7일 ${money(t.week)} · 30일 ${money(t.month)})`
        : `🔀 Routing saved, lifetime ${money(t.total)}  (last 7d ${money(t.week)} · 30d ${money(t.month)})`);
      if (since !== null) {
        const at = new Date(since).toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-US');
        console.log(lang === 'ko'
          ? `  ${at}에 카운터를 초기화했습니다. 이후 기록만 집계합니다.`
          : `  Counter reset at ${at}; only later runs are counted.`);
      }

      // Per model-pair rollup first: the "what moved where" question is what
      // this view exists to answer, and it is easier to read than the log.
      const pairs = new Map();
      for (const e of events) {
        const k = `${e.from || '?'} → ${e.to || '?'}`;
        const p = pairs.get(k) || { runs: 0, usd: 0 };
        p.runs += 1;
        p.usd += Number(e.usd) || 0;
        pairs.set(k, p);
      }
      console.log('');
      console.log(lang === 'ko' ? '모델 이동별:' : 'By model change:');
      for (const [k, p] of [...pairs].sort((a, b) => b[1].usd - a[1].usd)) {
        const runs = lang === 'ko' ? `${p.runs}회` : `${p.runs} run${p.runs === 1 ? '' : 's'}`;
        console.log(`  ${k}  —  ${runs}, ${money(p.usd)}`);
      }

      console.log('');
      console.log(lang === 'ko' ? '실행별 (최근순):' : 'By run (newest first):');
      for (const e of events) {
        const when = new Date(e.ts).toISOString().slice(0, 10);
        console.log(`  ${when}  ${money(Number(e.usd) || 0).padStart(7)}  ${e.from || '?'} → ${e.to || '?'}`);
        console.log(`            ${lang === 'ko' ? '룰' : 'rule'}: ${e.rule || '(unattributed)'}`);
      }
      console.log('');
      const v3Runs = events.filter((e) => e.basis === 'v3').length;
      console.log(lang === 'ko'
        ? '금액은 실행 1건마다 "그 에피소드에서 가장 비싼 모델이 같은 일을 직접 했을 때의 비용"에서 실제로 든 비용을 뺀 값입니다. 직접 했다면 호출마다 다시 읽었을 캐시 컨텍스트와 이후 호출에 쌓였을 도구 결과를 앞쪽에 넣고, 위임 프롬프트와 돌아온 결과를 다시 읽는 비용은 실제 비용 쪽에 넣습니다.'
        : 'Each amount, per run, is what the most expensive model in that episode would have cost doing the same work itself, minus what delegating actually cost. The first side counts the cached context it would have re-read on every call and the tool results it would have carried into later calls; the second adds the delegation prompt and the returned report, re-read on later calls.');
      console.log(lang === 'ko'
        ? `메인 세션 기록을 읽지 못한 실행과 이 계산법 이전 기록(${events.length - v3Runs}건)은 토큰 수를 고정하고 모델 가격 차이만 본 이전 방식입니다. 이번 목록에서 새 방식은 ${v3Runs}건입니다.`
        : `Runs whose main-session numbers could not be read, and records from before this method (${events.length - v3Runs}), use the older price-gap method with token counts held constant. ${v3Runs} in this list use the new one.`);
      return;
    }

    // route-scan rules [rm <N>] — the model-fitting rule registry (rules
    // promoted from candidates; auto-refreshed from logs on every rescan).
    if (args[1] === 'rules') {
      const mr = await import('../model-rules.js');
      if (args[2] === 'rm') {
        const n = parseInt(args[3], 10);
        const removed = Number.isFinite(n) ? mr.removeModelRule(n) : null;
        if (!removed) {
          console.error('Usage: sprag route-scan rules rm <N>   # N from `route-scan rules`');
          process.exit(1);
        }
        // A target whose last rule was removed gets its (tool-owned) file deleted.
        mr.syncAllFiles({ previousPaths: [mr.modelRatchetPathFor(removed.scope, removed.targetRoot)] });
        console.log(`Removed model-fitting rule #${n}: ${removed.rule}`);
        return;
      }
      const { rules } = mr.loadModelRules();
      if (rules.length === 0) {
        console.log(lang === 'ko' ? '등록된 모델 피팅 룰 없음.' : 'No model-fitting rules registered.');
        return;
      }
      console.log(lang === 'ko' ? '📐 모델 피팅 룰 (로그 기반 자동 갱신):' : '📐 Model-fitting rules (auto-refreshed from logs):');
      // A T1 rule delegates to sonnet, so in a session whose own model is
      // already sonnet it can never save anything. That is correct behaviour,
      // but listed as "measured delegations — (none yet)" it reads as a
      // promise of savings that will never arrive.
      const { aliasForRole } = await import('../model-alias.js');
      const { modelRank } = await import('../cost.js');
      const sessionModel = aliasForRole('main');
      const sessionRank = sessionModel ? modelRank(sessionModel) : null;
      // Read once: how the hinted turns of each category ended (src/route-follow.js).
      let follow = new Map();
      try { follow = (await import('../route-follow.js')).followStats({ days: 14, agent: 'claude' }); } catch (e) { debug('route-scan:follow-stats', e); }
      rules.forEach((r, i) => {
        const health = r.status === 'review'
          ? (lang === 'ko' ? '  ⚠ 에러율 초과 — 재검토 필요' : '  ⚠ error rate over threshold — needs review')
          : '';
        // A seeded rule has no recurrence of its own until a scan measures one,
        // so "반복 0회 / seen ×0" would misreport a curated preset as work that
        // never happens.
        const evidence = r.origin === 'preset' && !r.count
          ? (lang === 'ko' ? '동봉 프리셋 (로그 누적 전)' : 'bundled preset (no local history yet)')
          : (lang === 'ko'
            ? `반복 ${r.count || 0}회 · 에러율 ${Math.round((r.errRate || 0) * 100)}%`
            : `seen ×${r.count || 0} · err ${Math.round((r.errRate || 0) * 100)}%`);
        const stat = lang === 'ko'
          ? `${r.tier} (${rs.tierLabel(r.tier)}) · ${rs.scopeLabel(r.scope)} · ${evidence}`
          : `${r.tier} (${rs.tierLabel(r.tier, 'en')}) · ${rs.scopeLabel(r.scope, 'en')} · ${evidence}`;
        console.log(`  #${i + 1} ${stat}${health}`);
        // Measured outcome of the rule actually firing, plus what it saved.
        // A rule with no measured delegations shows "—", never "$0.00": the
        // two mean opposite things (no data vs. data showing no value).
        // The session model's own failure rate on the same work, so the user
        // can tell a downgrade that hurts from work that fails on any model.
        const base = r.baselineSample >= mr.HEALTH_MIN_SAMPLE && Number.isFinite(r.baselineErrRate)
          ? (lang === 'ko'
            ? ` (직접 처리 시 ${Math.round(r.baselineErrRate * 100)}%)`
            : ` (session model ${Math.round(r.baselineErrRate * 100)}%)`)
          : '';
        const measured = r.delegatedRuns
          ? (lang === 'ko'
            ? `실제 위임 ${r.delegatedRuns}건 · 에러율 ${Math.round((r.delegatedErrRate || 0) * 100)}%${base} · 절감 ~${signedUsd(r.savedUsd || 0)}`
            : `measured ×${r.delegatedRuns} · err ${Math.round((r.delegatedErrRate || 0) * 100)}%${base} · saved ~${signedUsd(r.savedUsd || 0)}`)
          : (sessionRank !== null && !rs.worthDelegating(r.tier, sessionRank)
            ? (lang === 'ko'
              ? `이 규칙은 현재 기본 모델(${sessionModel}) 기준으로는 적용되지 않습니다. 세션 모델이 이미 위임 목표와 같은 급이어서 절감이 발생하지 않습니다.`
              : `not in effect for the current default model (${sessionModel}) — the session already runs at the delegation target's tier`)
            : (lang === 'ko'
              ? '실제 위임 기록이 아직 없습니다.'
              : 'measured delegations — (none yet)'));
        console.log(`      ${measured}`);
        const f = follow.get(r.category);
        if (f && f.hints > 0) {
          console.log(lang === 'ko'
            ? `      위임 힌트 ${f.hints}회 · 즉시 위임 ${f.delegatedAtOnce} · 재촉 ${f.nudged}회 → 위임 ${f.delegatedAfterNudge} (최근 14일)`
            : `      hints ×${f.hints} · delegated at once ${f.delegatedAtOnce} · nudged ${f.nudged} → delegated ${f.delegatedAfterNudge} (last 14 days)`);
        }
        // Same composer the md file uses, so what is listed here is exactly
        // what the model reads.
        console.log(`      ${mr.composeRuleText(r.rule, r, lang)}`);
      });
      // What the SubagentStop check saw (src/delegation-verdict.js), all rules together.
      try {
        const v = (await import('../delegation-verdict.js')).verdictStats({ days: 14 });
        if (v.runs > 0) {
          const pct = Math.round((v.failed / v.runs) * 100);
          console.log(lang === 'ko'
            ? `위임 검증 (최근 14일): 실행 ${v.runs}건 중 멈춤 신호 ${v.failed}건 (${pct}%) · 상한 ${v.cap}건 · 막힘 ${v.blocked}건 · 실패 반복 ${v.error}건 · 출력 끊김 ${v.truncated}건`
            : `delegation checks (last 14 days): ${v.failed} of ${v.runs} runs flagged (${pct}%) · cap ${v.cap} · blocked ${v.blocked} · repeated failure ${v.error} · truncated ${v.truncated}`);
        }
      } catch (e) { debug('route-scan:verdict-stats', e); }
      // Runs on a model id we cannot price never reach the aggregate, so a
      // rule whose tier runs entirely on such an id reads as "never fired".
      // Say so here rather than leaving the zero unexplained.
      const scan = rs.readRouteScan();
      if (scan?.unresolvedRuns > 0) {
        const ids = (scan.unresolvedModels || []).join(', ');
        // Unlike the statusline chip, this listing reports even a single one: the
        // user ran this command to find out why a rule reads as never fired, and
        // there is room here to answer properly. But a gateway's opaque profile
        // ARN is normally resolved by learning from observed runs, which needs
        // MIN_VOTES of them — so below that, the honest advice is to wait rather
        // than to go edit a config file.
        const { MIN_VOTES } = await import('../model-alias.js');
        const learning = scan.unresolvedRuns < MIN_VOTES;
        const remedyKo = learning
          ? `\n  위임이 ${MIN_VOTES}건 이상 쌓이면 자동으로 해석될 수 있습니다. 그때까지 기다리는 동안`
            + '\n  sprag profile-map --refresh 를 먼저 실행해 보십시오. LiteLLM 게이트웨이라면 배포 목록에서'
            + '\n  매핑을 곧바로 가져옵니다. 그래도 남는 ID 는 profile-map.json 의 modelAliases 에 직접'
            + '\n  매핑한 뒤 route-scan --refresh 를 실행하십시오.'
          : '\n  sprag profile-map --refresh 를 먼저 실행해 보십시오. LiteLLM 게이트웨이라면 배포 목록에서 매핑을 곧바로 가져옵니다.'
            + '\n  그래도 남는 ID 는 profile-map.json 의 modelAliases 에 직접 매핑한 뒤 route-scan --refresh 를 실행하십시오.';
        const remedyEn = learning
          ? `\n  These may resolve on their own once ${MIN_VOTES} or more delegated runs accumulate; check again then.`
            + '\n  Meanwhile, try sprag profile-map --refresh first: on a LiteLLM gateway it pulls the mapping'
            + '\n  straight from the deployment list. Anything still left over, map it under modelAliases in'
            + '\n  profile-map.json and run route-scan --refresh.'
          : '\n  Try sprag profile-map --refresh first: on a LiteLLM gateway it pulls the mapping straight from the deployment list.'
            + '\n  Anything still left over, map it under modelAliases in profile-map.json and run route-scan --refresh.';
        console.log(lang === 'ko'
          ? `\n⚠ 해석되지 않은 모델 ID 때문에 위임 ${scan.unresolvedRuns}건이 집계에서 제외됐습니다${ids ? ` (${ids})` : ''}.` + remedyKo
          : `\n⚠ ${scan.unresolvedRuns} delegated run(s) were excluded — unpriceable model id${ids ? ` (${ids})` : ''}.` + remedyEn);
      }
      console.log(lang === 'ko'
        ? '\n제거: sprag route-scan rules rm <N>'
        : '\nRemove with: sprag route-scan rules rm <N>');
      return;
    }

    if (args[1] === 'dismiss') {
      const n = parseInt(args[2], 10);
      if (!Number.isFinite(n)) {
        console.error('Usage: sprag route-scan dismiss <N>   # N from `route? R<N>`');
        process.exit(1);
      }
      const cand = rs.resolveCandidate(n);
      if (!cand) {
        console.error(`No route candidate R${n}. Run: sprag route-scan`);
        process.exit(1);
      }
      console.log(lang === 'ko'
        ? `R${n} 무시 처리: ${cand.label} (${cand.project}) — 재스캔에도 다시 뜨지 않습니다.`
        : `Dismissed R${n}: ${cand.label} (${cand.project}) — won't resurface on rescans.`);
      return;
    }

    // --hook-delegated: PostToolUse hook for Task/Agent. A delegation just
    // finished, which is the one event guaranteed to change what a scan
    // produces — its savings and its error rate both move. Kicks a detached
    // refresh so the statusline shows the new figure on its next render
    // instead of waiting out the hourly gate, and prints nothing: a tool
    // result is not a place for our commentary.
    if (hasFlag('--hook-delegated')) {
      const payload = readStdinJson() || {};
      // Claude Code matches the hook by tool name already, but the payload is
      // the only thing that proves it: a mis-registered matcher would otherwise
      // have us rescanning after every Read.
      const tool = payload.tool_name;
      if (tool !== 'Task' && tool !== 'Agent') return;
      try {
        const cache = rs.readRouteScan();
        if (!(await rs.shouldRescan(cache, { afterDelegation: true }))) return;
        const { spawnDetachedCli } = await import('../cli-entry.js');
        spawnDetachedCli(['route-scan', '--refresh', '--quiet']);
      } catch (e) {
        // A missed refresh only means the figure lags, which is what happened
        // before this hook existed. Never fail the tool call over it.
        debug('route-scan:delegated-refresh', e);
      }
      return;
    }

    // --hook-compact: SessionStart hook for source "compact". Tells the model
    // that a context warning it received before the compaction is out of date.
    // Read-only and instant: no scan, no cache read, no child process.
    if (hasFlag('--hook-compact')) {
      try {
        const payload = readStdinJson() || {};
        if (payload.source !== undefined && payload.source !== 'compact') return;
        const { compactionNotice } = await import('../brief.js');
        const text = compactionNotice({ sessionId: payload.session_id, lang });
        if (text) console.log(text);
      } catch (e) {
        debug('route-scan:compact-notice', e);
      }
      return;
    }

    // --hook: SessionStart hook mode. Never scans inline (session start must
    // stay fast) — reads the cache, kicks a detached refresh when stale, and
    // prints delegation-candidate context for the new session.
    if (hasFlag('--hook')) {
      const hookCtx = readStdinJson() || {};
      let cache = rs.readRouteScan();
      if (await rs.shouldRescan(cache)) {
        try {
          const { spawnDetachedCli } = await import('../cli-entry.js');
          spawnDetachedCli(['route-scan', '--refresh', '--quiet']);
        } catch (e) { debug('route-scan:spawn-refresh', e); /* stale cache is still usable below */ }
      }
      // Routing master switch off: no candidate and no rule-health briefing goes
      // to the session. The scan, agent files and ratchet files below still run,
      // because the off state is rendered inside syncAllFiles and
      // preparePresetRatchet.
      const routingOn = routingEnabled();
      const open = routingOn ? rs.openCandidates(cache) : [];
      // Rule text shown to the model must be composed the same way the md file
      // composes it, budget clause included — otherwise the briefing promises
      // one rule and the file carries another.
      const mrHook = await import('../model-rules.js');
      const composed = (base, c) => mrHook.composeRuleText(base, c, lang);
      // Re-render ratchet-model.md from THIS version's template. Rule text is
      // composed in code, so an upgrade that rewords it leaves every existing
      // file stale, and the rewrite used to ride along with refreshModelRules
      // — which only runs on a rescan. A session that starts on a warm cache
      // would keep reading the old wording indefinitely. The call writes only
      // when the rendering differs, so the common case is a read and a string
      // compare.
      // Central presets: kick the detached, read-only fetch when a day has
      // passed. What it fetches is applied by the renders below at the NEXT
      // session start; this one uses whatever was already cached.
      try { (await import('../preset-sync.js')).spawnPresetSyncIfDue(); } catch (e) { debug('route-scan:preset-sync', e); }
      // Agent files come first so the ratchet-model.md rendered next names them.
      let agentsFirstBlock = null;
      let agentsSync = null;
      let da = null;
      try {
        da = await import('../delegation-agents.js');
        agentsSync = da.syncDelegationAgents();
      } catch (e) { debug('route-scan:delegation-agents', e); }
      try { if (da && agentsSync) agentsFirstBlock = da.firstInstallNotice(agentsSync, { lang }); } catch (e) { debug('route-scan:agents-first', e); }
      // The session's project is passed so its rule-less file follows the
      // routing switch as well (see syncAllFiles).
      try {
        const { findProjectRoot } = await import('../harness.js');
        mrHook.syncAllFiles({ roots: [findProjectRoot(hookCtx.cwd || process.cwd())] });
      } catch (e) { debug('route-scan:sync-ratchet', e); }
      // Same reason for the preset ratchet: an upgrade that rewords or drops a
      // bundled rule reaches ratchet-preset.md here, without a reinstall. It
      // also moves presets older versions appended to ratchet.md.
      try { (await import('../preset-ratchet.js')).preparePresetRatchet(); } catch (e) { debug('route-scan:sync-preset', e); }
      // Team layer (opt-in): re-render the team ratchet file from the cached rules,
      // keep the CLAUDE.md import in step with the file, and kick the detached sync
      // when it is due. Nothing here touches the network.
      let teamBlock = null;
      try {
        const tr = await import('../team-ratchet.js');
        tr.syncTeamRatchet({ lang });
        tr.ensureTeamImport();
        tr.spawnTeamSyncIfDue();
        teamBlock = tr.autoJoinNoticeBlock(undefined, lang);
      } catch (e) { debug('route-scan:team', e); }
      // Cowork cannot follow the ~/.claude imports, so it gets a pasted copy.
      try { (await import('../cowork-sync.js')).syncCoworkRatchets({ discover: true }); } catch (e) { debug('route-scan:cowork-sync', e); }
      // Registered rules whose delegated-category error rate crossed the
      // health threshold since promotion — the user approved these, so a
      // status change must be briefed, not just written into the md file.
      let reviewRules = [];
      try {
        const mr = mrHook;
        if (routingOn) reviewRules = mr.loadModelRules().rules
          .map((r, i) => ({ ...r, n: i + 1 }))
          .filter((r) => r.status === 'review');
      } catch (e) { debug('route-scan:load-rules', e); /* candidate briefing still goes out */ }
      // Korean writing guidance, when the user enabled it. Printed before the
      // route-scan briefing and independently of it: the style has to reach a
      // session even when there is no candidate to report, which is the usual
      // case. Injecting here rather than through a separate hook keeps it on
      // one SessionStart round-trip and one cached prefix.
      let koreanBlock = null;
      try {
        const { koreanStyleInjection } = await import('../korean-style.js');
        koreanBlock = koreanStyleInjection();
      } catch (e) { debug('route-scan:korean-style', e); /* style is optional */ }

      // English cohesion guidance, when enabled. Same round-trip; skipped
      // internally when the Korean guidance already carries the same rules.
      let cohesionBlock = null;
      try {
        const { cohesionInjection } = await import('../cohesion.js');
        cohesionBlock = await cohesionInjection();
      } catch (e) { debug('route-scan:cohesion', e); /* the guidance is optional */ }

      // doc2md's standing note, only when the user turned the feature on.
      // Rides the same SessionStart round-trip as the style block for the same
      // reason: one injection, one cached prefix. It carries the two things the
      // model cannot work out for itself — that a binary-file refusal has a
      // one-command answer, and that an attached document costs far more than
      // the path to it.
      let doc2mdBlock = null;
      try {
        if (doc2mdHookRegistered()) doc2mdBlock = require('../doc2md.cjs').sessionNote(lang);
      } catch (e) { debug('route-scan:doc2md-note', e); /* the note is optional */ }

      // Secrets that "don't ask again" saved in an approval list. One line per
      // settings file, once per modification time (see permission-secrets.js);
      // `sprag secrets off` switches it off.
      let secretsBlock = null;
      try {
        const { loadConfig } = await import('../config.js');
        if (loadConfig().secretScan !== false) {
          const { secretsNotice } = await import('../permission-secrets.js');
          const { findProjectRoot } = await import('../harness.js');
          secretsBlock = secretsNotice({ root: findProjectRoot(hookCtx.cwd || process.cwd()), lang });
        }
      } catch (e) { debug('route-scan:secrets-notice', e); /* the notice is optional */ }

      // Starter rules that the user has not answered yet (bundled presets, both
      // model-fitting and ratchet). A fresh install has an empty model ratchet
      // and an empty ratchet.md, so without this the tool delegates nothing
      // until the user's own history is long enough to propose a candidate.
      // The asking happens here because a CLI prompt cannot reach a user whose
      // only interface is the chat: the model gets the list and asks one rule
      // at a time. Silent — and free — once everything has an answer.
      let seedBlock = null;
      try {
        const { seedOfferBlock } = await import('../seed-rules.js');
        seedBlock = seedOfferBlock({ lang });
      } catch (e) { debug('route-scan:seed-offer', e); /* the offer is optional */ }

      // Upgrade offer. A statusline cannot open a dialog, so session start is
      // where the *asking* happens: the model gets one line telling it a newer
      // version exists and to ask before installing anything. Cached read only
      // — the refresh runs detached off the statusline path, never here.
      let driftBlock = null;
      try { driftBlock = (await import('../delegation-agents.js')).takeAgentDriftNotice({ lang }); } catch (e) { debug('route-scan:agent-drift', e); }
      let updateBlock = null;
      try {
        const { updateOffer } = await import('../update-notice.js');
        const pkgVersion = readPackageVersion();
        // Session start is the one moment where a stale cache matters most, so
        // kick the detached refresh here too, on a shorter interval than the
        // statusline's 24h: releases can land several times a day, and a
        // session opened that afternoon should hear about them. It lands in
        // time for the statusline and for the next session, not for this line.
        if (pkgVersion) updateBlock = updateOffer(pkgVersion, { agent: 'claude', lang });
      } catch (e) { debug('route-scan:update-check', e); /* the offer is optional */ }

      // Once-a-month nudge to reset the saved counters; null unless they have
      // gone a whole month without one and there is something to reset.
      let monthlyResetBlock = null;
      try {
        const { monthlyResetOffer, offersOnSessionSource } = await import('../monthly-reset-offer.js');
        if (offersOnSessionSource(hookCtx.source)) monthlyResetBlock = monthlyResetOffer({ lang });
      } catch (e) { debug('route-scan:monthly-reset', e); /* the offer is optional */ }

      if (open.length === 0 && reviewRules.length === 0) {
        if (secretsBlock) console.log(secretsBlock);
        if (teamBlock) console.log(teamBlock);
        if (updateBlock) console.log(updateBlock);
        if (monthlyResetBlock) console.log(monthlyResetBlock);
        if (driftBlock) console.log(driftBlock);
        if (agentsFirstBlock) console.log(agentsFirstBlock);
        if (seedBlock) console.log(seedBlock);
        if (doc2mdBlock) console.log(doc2mdBlock);
        if (koreanBlock) console.log(koreanBlock);
        if (cohesionBlock) console.log(cohesionBlock);
        await startBarApp(lang);
        return; // nothing else to inject
      }
      if (secretsBlock) console.log(secretsBlock);
      if (teamBlock) console.log(teamBlock);
      if (updateBlock) console.log(updateBlock);
      if (monthlyResetBlock) console.log(monthlyResetBlock);
      if (driftBlock) console.log(driftBlock);
      if (agentsFirstBlock) console.log(agentsFirstBlock);
      if (seedBlock) console.log(seedBlock);
      if (doc2mdBlock) console.log(doc2mdBlock);
      // This text is injected straight into the model's context, so it must
      // follow the user's configured language — a Korean-only briefing in an
      // English session steers the whole first response into Korean.
      const lines = [];
      if (open.length > 0) {
        if (lang === 'ko') {
          lines.push(`✇ [sprag route-scan] 최근 ${cache.days}일 세션에서 비싼 모델(opus/fable)이 반복 처리해 온, 더 싼 모델로 넘겨도 되는 작업이 감지되었습니다.`);
          lines.push('(R<N>은 후보 번호, T2/T1/T1H는 난이도 등급입니다 — 사용자에게 전달할 때는 코드가 아니라 아래 풀어쓴 설명으로 브리핑하세요)');
        } else {
          lines.push(`✇ [sprag route-scan] Over the last ${cache.days} days, expensive models (opus/fable) repeatedly handled work that a cheaper model could take.`);
          lines.push('(R<N> is the candidate id, T2/T1/T1H the difficulty tier — brief the user with the spelled-out wording below, not the codes.)');
        }
        for (const c of open) {
          const tier = c.tier || 'T2';
          const label = lang === 'ko' ? c.label : (c.labelEn || c.label);
          const rule = composed(lang === 'ko' ? c.rule : (c.ruleEn || c.rule), c);
          if (lang === 'ko') {
            lines.push(`  후보 R${c.id} — "${label}" 유형, ${c.count}회 반복 (프로젝트: ${c.project})`);
            lines.push(`      판정: ${tier} (${rs.tierLabel(tier)}) → ${agentForRule(c) ?? TIER_MODEL[tier]} 서브에이전트 위임 권장 · 적용 범위 제안: ${rs.scopeLabel(c.suggestedScope)}`);
            lines.push(`      예시 요청: "${c.example}"`);
            lines.push(`      등록 시 ratchet-model.md에 기록될 룰: "${rule}"`);
          } else {
            lines.push(`  Candidate R${c.id} — "${label}", seen ×${c.count} (project: ${c.project})`);
            lines.push(`      verdict: ${tier} (${rs.tierLabel(tier, 'en')}) → delegate to the ${agentForRule(c) ?? TIER_MODEL[tier]} subagent · suggested scope: ${rs.scopeLabel(c.suggestedScope, 'en')}`);
            lines.push(`      example request: "${c.example}"`);
            lines.push(`      rule that would be written to ratchet-model.md: "${rule}"`);
          }
        }
        if (lang === 'ko') {
          lines.push('등록하면 다음 세션부터 자동 위임됩니다. 사용자에게 등록 여부를 물을 때 위 룰 원문을 그대로 보여주고, 적용 범위까지 확인한 뒤 실행하세요:');
          lines.push('  sprag harness promote R<N> --global|--project   # 적용 범위는 반드시 사용자에게 확인');
          lines.push('  sprag route-scan dismiss <N>                    # 사용자가 원치 않으면');
        } else {
          lines.push('Once registered, delegation happens automatically from the next session. Show the user the rule text verbatim, confirm the scope with them, then run:');
          lines.push('  sprag harness promote R<N> --global|--project   # ALWAYS confirm the scope with the user first');
          lines.push('  sprag route-scan dismiss <N>                    # if they do not want it');
        }
      }
      if (reviewRules.length > 0) {
        lines.push(lang === 'ko'
          ? '✇ [sprag rule-health] 사용자가 승인한 위임 룰 중, 위임 대상 유형의 최근 에러율이 룰별 기준을 넘어 재검토가 필요한 룰이 있습니다. 사용자에게 브리핑하고 조건 좁히기/제거를 상의하세요:'
          : '✇ [sprag rule-health] Some user-approved delegation rules now exceed their error-rate threshold for the delegated category — brief the user and discuss narrowing or removing them:');
        for (const r of reviewRules) {
          // Say WHICH signal tripped: a measured delegation failure rate is a
          // much stronger claim than the shape-based proxy, and the user's
          // decision (narrow vs. remove) depends on knowing which it is.
          const measured = r.healthSource === 'delegated';
          const rate = Math.round(((measured ? r.delegatedErrRate : r.errRate) || 0) * 100);
          const bar = Math.round(mrHook.ruleReviewThreshold(r) * 100);
          const evidence = lang === 'ko'
            ? (measured ? `실제 위임 ${r.delegatedRuns}건 실측 에러율 ${rate}% (기준 ${bar}%)` : `유형 에러율 ${rate}% (형태 기반 추정, 기준 ${bar}%)`)
            : (measured ? `${rate}% measured across ${r.delegatedRuns} real delegations (threshold ${bar}%)` : `${rate}% for the category (shape-based proxy, threshold ${bar}%)`);
          lines.push(lang === 'ko'
            ? `  룰 #${r.n} (${r.tier} ${rs.tierLabel(r.tier)} · ${rs.scopeLabel(r.scope)}) — ${evidence}`
            : `  rule #${r.n} (${r.tier} ${rs.tierLabel(r.tier, 'en')} · ${rs.scopeLabel(r.scope, 'en')}) — ${evidence}`);
          lines.push(`      "${r.rule}"`);
        }
        lines.push(lang === 'ko'
          ? '  제거: sprag route-scan rules rm <N>'
          : '  remove with: sprag route-scan rules rm <N>');
      }
      lines.push(lang === 'ko'
        ? '위 내용은 사용자의 첫 메시지 주제와 무관하더라도(단순 인사여도) 첫 응답 말미에 `✇ [sprag]` 라벨을 달아 요약 브리핑하세요 — 사용자가 물어볼 때까지 기다리지 말 것.'
        : 'Summarize the above at the end of your first response under a `✇ [sprag]` label, even if the user\'s first message is unrelated (a bare greeting counts) — do not wait to be asked.');
      // Style first, briefing second: the briefing is Korean prose too, so the
      // guidance has to be in context before the model reads it.
      if (koreanBlock) console.log(koreanBlock + '\n');
      if (cohesionBlock) console.log(cohesionBlock + '\n');
      console.log(lines.join('\n'));
      // Record what was actually briefed so the UserPromptSubmit brief hook
      // suppresses exactly these — a candidate landing after this read (e.g.
      // the detached rescan above finishing) still gets briefed next prompt.
      try {
        const { seedSessionBriefed } = await import('../brief.js');
        seedSessionBriefed(hookCtx.session_id, [
          ...open.map((c) => `route|${c.signature}`),
          ...reviewRules.map((r) => `health|${r.signature}|${r.scope}`),
        ]);
      } catch (e) { debug('route-scan:seed-briefed', e); /* worst case is one duplicate brief */ }
      await startBarApp(lang);
      return;
    }

    const days = numArg('--days', { dflt: 14, min: 0 });
    let cache = rs.readRouteScan();
    if (hasFlag('--refresh') || (cache && cache.days !== days) || await rs.shouldRescan(cache, { days })) {
      cache = await rs.runRouteScan({ days });
      // model-rules were rewritten by the scan; carry them to the Cowork copies.
      try { (await import('../cowork-sync.js')).syncCoworkRatchets({ discover: true }); } catch (e) { debug('route-scan:cowork-sync', e); }
    }
    if (hasFlag('--quiet')) return;
    if (hasFlag('--json')) {
      console.log(JSON.stringify(cache, null, 2));
      return;
    }
    const easyPct = cache.totalEpisodes ? Math.round(cache.easyEpisodes / cache.totalEpisodes * 100) : 0;
    console.log(lang === 'ko'
      ? `route-scan — 최근 ${cache.days}일: 에피소드 ${cache.totalEpisodes}건 중 easy ${cache.easyEpisodes}건 (${easyPct}%)  [스캔: ${cache.scannedAt}]`
      : `route-scan — last ${cache.days}d: ${cache.easyEpisodes}/${cache.totalEpisodes} episodes easy (${easyPct}%)  [scanned: ${cache.scannedAt}]`);
    if (!routingEnabled()) {
      console.log(lang === 'ko'
        ? 'routing 이 꺼져 있어 후보를 세션에 알리지 않습니다. 켜기: sprag routing on'
        : 'Routing is off, so candidates are not announced to the session. Enable with: sprag routing on');
    }
    const open = rs.openCandidates(cache);
    if (open.length === 0) {
      console.log(lang === 'ko'
        ? '위임 후보 없음 (반복 3회 미만이거나 이미 처리됨).'
        : 'No delegation candidates (below recurrence threshold or already resolved).');
      (await import('../first-run-note.js')).printOnce('route-scan', lang);
      return;
    }
    console.log(lang === 'ko' ? '\n위임 후보 (R<N>=후보 번호, T2/T1/T1H=난이도 등급):' : '\nDelegation candidates (R<N> = candidate id, T2/T1/T1H = difficulty tier):');
    for (const c of open) {
      const tier = c.tier || 'T2';
      if (lang === 'ko') {
        console.log(`  R${c.id}  "${c.label}" ×${c.count}회 [${c.project}]`);
        console.log(`       판정: ${tier} (${rs.tierLabel(tier)}) → ${agentForRule(c) ?? TIER_MODEL[tier]} 위임 권장 · 적용 범위 제안: ${rs.scopeLabel(c.suggestedScope)}`);
      } else {
        console.log(`  R${c.id}  "${c.labelEn || c.label}" ×${c.count} [${c.project}]`);
        console.log(`       verdict: ${tier} (${rs.tierLabel(tier, 'en')}) → delegate to ${agentForRule(c) ?? TIER_MODEL[tier]} · suggested scope: ${rs.scopeLabel(c.suggestedScope, 'en')}`);
      }
      console.log(`       ${lang === 'ko' ? '예시' : 'example'}: "${c.example}"`);
      const mrList = await import('../model-rules.js');
      const base = lang === 'ko' ? c.rule : (c.ruleEn || c.rule);
      console.log(`       ${lang === 'ko' ? '룰' : 'rule'}: ${mrList.composeRuleText(base, c, lang)}`);
    }
    console.log('');
    console.log(lang === 'ko' ? '등록 / 무시:' : 'Promote / dismiss:');
    console.log('  sprag harness promote R<N> --global|--project');
    console.log('  sprag route-scan dismiss <N>');
    // 최초 1회만 — 매번 찍으면 도구가 광고판이 된다 (SPRAG_NO_NOTE=1 로 끔)
    (await import('../first-run-note.js')).printOnce('route-scan', lang);
    return;
}
