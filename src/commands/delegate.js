/**
 * Subcommand: delegate — rewrite Task/Agent delegation prompts before they
 * spawn a subagent, appending bounds, (conditionally) Korean style guidance,
 * a ratchet pointer, and paths the session already read.
 *
 *   sprag delegate            # status
 *   sprag delegate on|off     # register / remove the PreToolUse, SubagentStart and SubagentStop hooks
 *   sprag delegate verify on|off  # check when a delegated run ends whether it stopped early
 *   sprag delegate --hook     # PreToolUse entry point
 *   sprag delegate --subagent-start  # SubagentStart entry point (auto mode delivery)
 *   sprag delegate --subagent-stop   # SubagentStop entry point (run verdict, prints nothing)
 */


/**
 * Whether the PreToolUse hook (and its SubagentStart and SubagentStop partners) is actually in settings.json, and why not when
 * it is not.
 *
 * Reporting "on" from config alone while the hook itself is missing would tell
 * the user the feature is live when nothing will ever call it — the reason
 * doc2md.js grew the same check. The traversal lives in installer.js beside
 * install and remove rather than being written a third time here, which also
 * lets status say `hooks.PreToolUse is not an array` instead of reporting a
 * file it refused to touch the same way as a file with no hook in it.
 */
async function hookState() {
  try {
    const { delegationGuardHookState } = await import('../installer.js');
    return delegationGuardHookState();
  } catch {
    return { registered: false, subagentStart: false, subagentStop: false };
  }
}

export async function run({ args, hasFlag }) {
  const sub = args[1];

  // Hook path first and cheap: this runs on every Task/Agent call, so
  // nothing above it may cost a syscall.
  if (hasFlag?.('--hook') || sub === '--hook') {
    let out = null;
    try {
      // Reading stdin is inside the try for the same reason the rewrite is: a
      // synchronous read can throw on the pipe state it is handed, and a
      // malformed payload is exactly the case this path has to survive. An
      // escape here would end the hook process on a stack trace, which Claude
      // Code surfaces on every delegation — the loudest possible failure in
      // the one place that has to stay quiet.
      const { readStdinJson } = await import('../stdin-payload.js');
      const payload = readStdinJson();
      if (!payload) return;
      const { decideForDelegation, formatHookOutput } = await import('../delegation-guard.js');
      out = formatHookOutput(await decideForDelegation(payload));
    } catch {
      // Printing nothing leaves Claude Code to run the call exactly as given.
      return;
    }
    if (out) console.log(out);
    return;
  }

  // SubagentStart path, same rules as above: cheap, quiet on every failure.
  // It hands over the appendix the PreToolUse side parked for this subagent
  // (auto mode cannot change the call's input, see subagent-context.js). No
  // match prints nothing, which is right for a resumed subagent.
  if (hasFlag?.('--subagent-start') || sub === '--subagent-start') {
    let out = null;
    try {
      const { readStdinJson } = await import('../stdin-payload.js');
      const payload = readStdinJson();
      if (!payload) return;
      const { takeSubagentContext } = await import('../subagent-context.js');
      const entry = takeSubagentContext({ session: payload.session_id, type: payload.agent_type });
      if (!entry) return;
      out = JSON.stringify({ hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: entry.text } });
    } catch {
      return;
    }
    console.log(out);
    return;
  }

  // SubagentStop path: judge the finished run and leave the notice for the main
  // session (delegation-verdict.js). Any output here could hold the subagent
  // back, so it never prints, whatever the outcome.
  if (hasFlag?.('--subagent-stop') || sub === '--subagent-stop') {
    try {
      const { readStdinJson } = await import('../stdin-payload.js');
      const payload = readStdinJson();
      if (!payload) return;
      const { recordVerdict } = await import('../delegation-verdict.js');
      await recordVerdict(payload);
    } catch { /* the run stays unjudged */ }
    return;
  }

  const { userLanguage } = await import('../config.js');
  const lang = userLanguage();

  // `delegate agents` manages the tool-restricted subagent files. It is split
  // off by the second word so it never mixes with the on/off PreToolUse guard.
  if (sub === 'agents') {
    await agentsCommand(args[2], lang);
    return;
  }

  if (sub === 'verify') {
    await verifyCommand(args[2], lang);
    return;
  }

  if (sub === 'on') {
    // Install first, and only record the feature as on once that worked.
    // Saving the flag first left `delegate: on, hook not registered` behind
    // whenever settings.json could not be written — a feature the user
    // believes they turned on, with nothing registered to ever call it. The
    // risk only runs this way: with the flag off, a hook that is still
    // registered returns early in delegateEnabled() and changes nothing.
    const { installDelegationGuardHook } = await import('../installer.js');
    // A settings.json that cannot be parsed or is the wrong shape comes back as
    // 'skipped', but those are not the only ways writing it fails: mkdirSync and
    // writeFileSync throw on an unwritable home or a read-only filesystem. Every
    // other failure of this command ends in one line of guidance, so this one
    // should too rather than printing a stack trace at a user who typed
    // `delegate on`. The invariant holds either way — the flag below is never
    // reached.
    let res;
    try {
      res = installDelegationGuardHook();
    } catch (e) {
      res = { action: 'skipped', reason: `could not write settings.json (${e.message})` };
    }
    if (res.action === 'skipped') {
      console.log(`✗ ${res.reason}`);
      console.log(lang === 'ko'
        ? 'settings.json 을 고친 뒤 다시 실행하십시오. 기능은 꺼진 상태로 둡니다.'
        : 'Fix settings.json and run this again. The feature is left off.');
      return;
    }
    const { setDelegateEnabled } = await import('../delegation-guard.js');
    setDelegateEnabled(true);
    console.log(`✓ PreToolUse hook ${res.action} (${res.path})`);
    console.log(lang === 'ko' ? '  SubagentStart 훅도 함께 등록했습니다 (auto 모드 전달용).' : '  SubagentStart hook registered too (delivery in auto mode).');
    console.log(lang === 'ko' ? '  SubagentStop 훅도 함께 등록했습니다 (위임 결과 검증용).' : '  SubagentStop hook registered too (checks delegated runs when they end).');
    console.log(lang === 'ko'
      ? '다음 서브에이전트 위임부터 프롬프트에 상한과 멈춤 표지 안내(위임 검증이 켜져 있을 때), 필요한 경우 한국어 지침, 최근에 읽은 경로가 덧붙습니다. effort 없이 Sonnet에 보낸 위임은 high로 올립니다.'
      : 'From the next delegation, prompts get bounds, a request to mark a report that stopped early (while the delegation check is on), Korean guidance when it applies, and already-touched paths appended. A Sonnet delegation sent without an effort runs at high.');
    return;
  }

  if (sub === 'off') {
    const { setDelegateEnabled } = await import('../delegation-guard.js');
    setDelegateEnabled(false);
    const { removeDelegationGuardHook } = await import('../installer.js');
    const res = removeDelegationGuardHook();
    console.log(res.action === 'skipped' ? `✗ ${res.reason}` : `✓ PreToolUse hook ${res.action}`);
    console.log(lang === 'ko'
      ? 'delegate off: 더 이상 위임 프롬프트를 고치지 않습니다.'
      : 'delegate off — delegation prompts are no longer rewritten.');
    return;
  }

  // status (default)
  const { delegateEnabled, delegateDecided, BOUNDS_PATH } = await import('../delegation-guard.js');
  const { koreanStyleEnabled } = await import('../korean-style.js');
  const enabled = delegateEnabled();
  const byDefault = enabled && !delegateDecided();
  const { registered: hookOn, subagentStart, subagentStop, reason } = await hookState();
  const { verdictEnabled } = await import('../delegation-verdict.js');
  const verifyOn = verdictEnabled();
  const hookMissing = !hookOn || !subagentStart || (verifyOn && !subagentStop);
  if (lang === 'ko') {
    console.log(`delegate: ${enabled ? 'on' : 'off'}${byDefault ? ' (기본값)' : ''}, hook ${hookOn ? '등록됨' : '미등록'}`);
    if (reason) console.log(`  settings.json: ${reason}`);
    console.log(`SubagentStart 훅: ${subagentStart ? '등록됨' : '미등록 (auto 모드에서 덧붙임이 전달되지 않습니다)'}`);
    console.log(`위임 검증: ${verifyOn ? 'on' : 'off'}, SubagentStop 훅 ${subagentStop ? '등록됨' : '미등록'}`);
    console.log(`bounds 파일: ${BOUNDS_PATH}`);
    console.log(koreanStyleEnabled()
      ? 'korean 지침이 켜져 있어서 한글이 들어간 위임 프롬프트에는 같은 지침이 함께 붙습니다.'
      : 'korean 지침이 꺼져 있어서 위임 프롬프트에는 상한과 경로 안내만 붙습니다.');
    if (enabled && hookMissing) console.log('훅을 등록하려면: sprag delegate on');
    console.log(enabled ? '끄기: sprag delegate off' : '켜기: sprag delegate on');
  } else {
    console.log(`delegate: ${enabled ? 'on' : 'off'}${byDefault ? ' (default)' : ''}, hook ${hookOn ? 'registered' : 'not registered'}`);
    if (reason) console.log(`  settings.json: ${reason}`);
    console.log(`SubagentStart hook: ${subagentStart ? 'registered' : 'not registered (auto mode will not deliver the appendix)'}`);
    console.log(`delegation check: ${verifyOn ? 'on' : 'off'}, SubagentStop hook ${subagentStop ? 'registered' : 'not registered'}`);
    console.log(`bounds file: ${BOUNDS_PATH}`);
    console.log(koreanStyleEnabled()
      ? 'Korean guidance is on, so a delegation prompt containing Hangul also gets that guidance appended.'
      : 'Korean guidance is off, so delegation prompts only get bounds and touched-path notes appended.');
    if (enabled && hookMissing) console.log('Register the hooks with: sprag delegate on');
    console.log(enabled ? 'Disable with: sprag delegate off' : 'Enable with: sprag delegate on');
  }
}

/** `delegate verify on|off`. Anything else prints the usage and changes nothing. */
async function verifyCommand(action, lang) {
  const ko = lang === 'ko';
  if (action !== 'on' && action !== 'off') {
    console.log(ko ? '사용법: sprag delegate verify on|off' : 'Usage: sprag delegate verify on|off');
    return;
  }
  const { setVerdictEnabled } = await import('../delegation-verdict.js');
  setVerdictEnabled(action === 'on');
  if (action === 'off') {
    console.log(ko
      ? '✓ 위임 검증을 껐습니다. 끝난 위임 실행을 더 이상 판정하지 않습니다.'
      : '✓ Delegation check is off. Finished runs are no longer judged.');
    return;
  }
  console.log(ko
    ? '✓ 위임 검증을 켰습니다. 위임 실행이 끝내지 못하고 멈추면 메인 세션에 한 번 알립니다.'
    : '✓ Delegation check is on. The main session is told once when a delegated run stops early.');
  const { subagentStopHookRegistered } = await import('../installer.js');
  const { delegateEnabled } = await import('../delegation-guard.js');
  if (!subagentStopHookRegistered() || !delegateEnabled()) {
    console.log(ko
      ? '  SubagentStop 훅이 등록되지 않았거나 delegate 가 꺼져 있어 아직 동작하지 않습니다. 실행: sprag delegate on'
      : '  It is not active yet: the SubagentStop hook is not registered or delegate is off. Run: sprag delegate on');
  }
}

async function agentsCommand(action, lang) {
  const ko = lang === 'ko';
  const da = await import('../delegation-agents.js');
  const report = (r) => {
    for (const n of r.written) console.log(ko ? `✓ ${n} 에이전트를 설치했습니다.` : `✓ installed agent ${n}`);
    for (const n of r.unchanged) console.log(ko ? `  ${n} 에이전트는 이미 최신입니다.` : `  agent ${n} is already current`);
    for (const k of r.skipped) {
      console.log(ko
        ? `✗ ${k.name} 에이전트는 건너뛰었습니다 (${k.reason === 'not-owned' ? '직접 만든 같은 이름의 파일이 있습니다' : k.reason}).`
        : `✗ skipped agent ${k.name} (${k.reason})`);
    }
    for (const n of r.removed) console.log(ko ? `✓ ${n} 에이전트를 제거했습니다.` : `✓ removed agent ${n}`);
  };
  const rerender = async () => {
    try { (await import('../model-rules.js')).syncAllFiles(); } catch { /* the next session start re-renders */ }
  };

  if (action === 'on' || action === 'off') {
    const { loadConfig, saveConfig } = await import('../config.js');
    saveConfig({ ...loadConfig(), delegationAgents: action === 'on' });
    const r = action === 'on' ? da.syncDelegationAgents() : da.removeDelegationAgents();
    await rerender();
    report(r);
    if (r.createdDir) console.log(da.firstInstallCliLine({ lang: ko ? 'ko' : 'en' }));
    console.log(action === 'on'
      ? (ko ? '위임 전용 에이전트를 켰습니다. 래칫 문구가 에이전트 이름으로 다시 만들어졌습니다.' : 'Delegation agents are on. The ratchet wording was re-rendered with the agent names.')
      : (ko ? '위임 전용 에이전트를 껐습니다. 래칫 문구가 model 지정 방식으로 다시 만들어졌습니다.' : 'Delegation agents are off. The ratchet wording was re-rendered with plain model tiers.'));
    return;
  }

  const st = da.delegationAgentStatus();
  console.log(ko ? `delegate agents: ${st.enabled ? 'on' : 'off'}` : `delegate agents: ${st.enabled ? 'on' : 'off'}`);
  const label = { 'installed-by-sprag': ko ? 'sprag 가 설치함' : 'installed by sprag', 'user-file': ko ? '직접 만든 파일' : 'user file', absent: ko ? '없음' : 'absent' };
  for (const a of st.agents) {
    let extra = '';
    if (a.drift) {
      const { file, preset } = a.drift;
      const parts = [`effort ${file.effort || '-'}`];
      const ps = [`effort ${preset.effort || '-'}`];
      if (da.modelFamily(file.model) !== da.modelFamily(preset.model)) {
        parts.push(ko ? `모델 ${file.model || '-'}` : `model ${file.model || '-'}`);
        ps.push(ko ? `모델 ${preset.model || '-'}` : `model ${preset.model || '-'}`);
      }
      extra = ko ? ` · ${parts.join(' · ')}, 프리셋 ${ps.join(' · ')}` : ` · ${parts.join(' · ')}, preset ${ps.join(' · ')}`;
    }
    console.log(`  ${a.name}: ${a.state} (${label[a.state]}${extra})`);
  }
  console.log(ko ? '켜기 또는 끄기: sprag delegate agents on|off' : 'Toggle with: sprag delegate agents on|off');
}
