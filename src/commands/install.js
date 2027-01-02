/**
 * Subcommand: install — write the Claude Code auto-trigger skill so the
 * user can just mention chip wording and Claude responds. v2.6.0 dropped
 * the redundant /token-monitor slash command in favor of the skill alone;
 * a legacy command file is removed automatically. Cross-platform.
 *   sprag install              # install/update the skill
 *   sprag install --force      # overwrite existing skill file
 *   sprag install --manual     # ask before each optional step instead
 *
 * The default is automatic: nothing is asked, the bundled presets are
 * registered globally, and Codex is set up too when ~/.codex exists. `--manual`
 * restores the step-by-step questions (they still need a terminal attached).
 * `--yes` and `--no-input` are accepted as the explicit spelling of the default.
 *
 * One question survives the automatic mode: when a statusline that is not ours
 * is already configured and a terminal is attached, the install asks whether to
 * merge (theirs first, sprag below; default), replace, or keep. Without a
 * terminal (postinstall, CI, pipes) it keeps theirs, as before.
 */

import { envVar } from '../env.js';
import { debug } from '../debug.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { claudeConfigDir } from '../paths.js';

/** Thrown when the user declines an optional step, so it is not reported as a failure. */
class SkipStep extends Error {}

export async function run({ hasFlag }) {
    const { installAll } = await import('../installer.js');
    const { userLanguage, languageDecided, setUserLanguage } = await import('../config.js');
    const { canPrompt, confirm, choose } = await import('../prompt.js');
    const force = hasFlag('--force');
    // Automatic unless asked otherwise. A question per step turned the install
    // into a dozen answers before any work, and every answer has a sensible
    // default: the harness and presets are what make the first session save
    // tokens. `--manual` brings the questions back, and only with a terminal
    // attached, so postinstall, CI and pipes never wait on input.
    const manual = hasFlag('--manual') && !hasFlag('--yes') && !hasFlag('--no-input');
    const interactive = manual && canPrompt();
    // The foreign-statusline question is asked in the automatic install too: it
    // is the one decision with no safe default that preserves both parties.
    const tty = canPrompt();

    // Output language, decided first because every line below it — and every
    // briefing the hooks inject from here on — is written in it. Until now it
    // fell back to English with no question asked, so a Korean user read English
    // reports until they happened to find `mode ko`.
    //
    // The locale is the default, not the answer: a terminal user gets to
    // overrule it either way. An unattended install records the detected locale
    // rather than leaving the setting blank, because "blank" silently means
    // English — the one outcome a Korean-locale machine should not get by
    // default. Already decided means never asked again.
    try {
      if (!languageDecided() && !envVar('LANG')) {
        const { koreanLocaleDetected } = await import('../korean-style.js');
        const detected = koreanLocaleDetected() ? 'ko' : 'en';
        console.log('');
        console.log('  language: reports, warnings and session briefings are written in this language.');
        console.log(`            detected locale: ${detected === 'ko' ? 'Korean' : 'not Korean (English)'}`);
        let chosen = detected;
        if (interactive) {
          const ko = await confirm('            Use Korean? (no = English)', { defaultValue: detected === 'ko' });
          chosen = ko ? 'ko' : 'en';
        }
        setUserLanguage(chosen);
        console.log(`  language: set to ${chosen === 'ko' ? '한국어' : 'English'} — change it any time with \`sprag mode lang=${chosen === 'ko' ? 'en' : 'ko'}\``);
      } else if (envVar('LANG')) {
        // Escape hatch for scripted installs, which cannot answer a prompt but
        // do know which language the machine's user reads.
        const forced = setUserLanguage(envVar('LANG'));
        console.log('');
        console.log(forced
          ? `  language: set to ${forced} (SPRAG_LANG)`
          : `  language: ignored SPRAG_LANG=${envVar('LANG')} — use 'ko' or 'en'`);
      }
    } catch (e) {
      debug('install:language', e); // the English fallback still works
    }
    const lang = userLanguage();

    const print = (kind, r) => {
      const verb = r.action === 'exists' ? 'already exists' : r.action;
      console.log(`  ${kind}: ${r.path} (${verb})`);
    };
    const r = installAll({ force });
    print('skill', r.skill);
    print('SessionStart hook (route-scan)', r.sessionStartHook);
    print('SessionStart hook (compaction notice)', r.compactNoticeHook);
    print('PostToolUse hook (delegation rescan)', r.delegationHook);
    print('mod (delegation meter, Claude Code 2.1.287+)', r.delegationMeterMod);
    if (r.delegationMeterMod.reason) console.log(`    ${r.delegationMeterMod.reason}`);
    print('mod (desktop statusline, Claude Code 2.1.287+)', r.statuslineMod);
    if (r.statuslineMod.reason) console.log(`    ${r.statuslineMod.reason}`);
    print('UserPromptSubmit hook (brief)', r.briefHook);
    print('PostToolUse hook (delegation follow-up)', r.routeFollowHook);
    {
      let s = r.statusline;
      // A different statusline is already installed. Replacing it silently
      // would be rude and leaving it silently loses the tool's main surface,
      // so with a human attached the install asks. Default is "merge": their
      // output stays and ours goes below it, so nobody loses anything.
      if (s.action === 'skipped' && s.conflict && tty) {
        const { installStatusline } = await import('../installer.js');
        console.log('');
        console.log(lang === 'ko'
          ? `  statusline: 기존 statusline이 이미 설정되어 있습니다: ${s.existingCommand}`
          : `  statusline: an existing statusline is already configured: ${s.existingCommand}`);
        // A wrapper around our own CLI is worth naming here too: the non-tty line
        // below prints the same sentence, so both paths say what the entry is.
        if (s.wrapper) console.log(`              ${s.reason}`);
        const pick = await choose(lang === 'ko'
          ? '              statusline을 어떻게 표시할까요?'
          : '              How should the statusline be shown?', [
          { key: 'merge', label: lang === 'ko' ? '함께 표시: 기존 출력 아래에 sprag 줄을 붙입니다' : 'merge: your output first, sprag lines below' },
          { key: 'replace', label: lang === 'ko' ? '교체: sprag statusline만 표시하고 기존 설정은 지웁니다' : 'replace: sprag statusline only, the old one is removed' },
          { key: 'keep', label: lang === 'ko' ? '유지: 기존 statusline만 두고 sprag은 표시하지 않습니다' : 'keep: leave yours, no sprag statusline' },
        ], { defaultIndex: 0, defaultHint: lang === 'ko' ? '(기본값)' : '(default)' });
        if (pick === 'merge') {
          s = installStatusline({ merge: true });
        } else if (pick === 'replace') {
          s = installStatusline({ force: true });
        } else {
          s = { ...s, reason: lang === 'ko'
            ? '기존 statusline을 유지했습니다. 바꾸려면 `sprag install --force`'
            : 'kept your statusline — replace later with `sprag install --force`' };
        }
      }
      const verb = s.action === 'exists' ? 'already configured (refreshInterval=5)'
        : s.action === 'skipped' ? `skipped — ${s.reason}`
        : s.reason ? `${s.action} — ${s.reason}`
        : s.action;
      console.log(`  statusline: ${s.path} (${verb})`);
    }
    if (r.legacy.action === 'removed') {
      print('legacy /token-monitor', r.legacy);
      console.log('  (consolidated into the skill — same workflow, triggered by intent)');
    }
    // First-time setup: analyze existing session logs right away so the
    // very first session already sees delegation candidates — without this,
    // the initial scan would only start from the first session's hook and
    // its results would surface one session late. Runs inline (a few
    // seconds on a typical 14-day history): a detached child can be reaped
    // by sandboxed installers before it finishes, and postinstall carries
    // `|| true` so a failure here never breaks the install.
    {
      const rs = await import('../route-scan.js');
      if (!rs.readRouteScan()) {
        try {
          console.log('');
          console.log(lang === 'ko'
            ? '  route-scan: 기존 세션 로그의 사용 패턴을 분석하는 중...'
            : '  route-scan: analyzing usage patterns in your existing session logs...');
          const cache = await rs.runRouteScan({ days: 14 });
          console.log(lang === 'ko'
            ? `  route-scan: 에피소드 ${cache.totalEpisodes}건 분석 완료 — 위임 후보 ${cache.candidates.length}건.`
            : `  route-scan: analyzed ${cache.totalEpisodes} episodes — ${cache.candidates.length} delegation candidate(s).`);
          console.log(lang === 'ko'
            ? '              (다음 Claude Code 세션에서 티어 위임 후보가 표시됩니다)'
            : '              (candidates surface in your next Claude Code session)');
        } catch (e) { debug('install:route-scan-seed', e); /* hook-triggered scan covers it on the first session instead */ }
      }
    }
    // Harness, set up as part of the install rather than left as a manual
    // follow-up step. The 🅷 statusline segment and the ratchet rules that
    // route-scan promotes both depend on the block existing in CLAUDE.md, so
    // an install without it ships a tool that is half wired up.
    //
    // Scope is global (~/.claude/CLAUDE.md): a global install is not tied to
    // any one project, and the harness principles are project-independent.
    // Only ever ADDS — harnessInit appends its own marked block, backs up the
    // previous file, and leaves surrounding content untouched. Skipped when a
    // block is already there (nothing to do) and when SPRAG_NO_HARNESS=1 is set,
    // for anyone who wants the statusline without the CLAUDE.md rules.
    try {
      const { harnessInit, harnessStatus } = await import('../harness.js');
      const before = harnessStatus(undefined, { scope: 'global' });
      if (envVar('NO_HARNESS') === '1') {
        console.log('');
        console.log(lang === 'ko'
          ? '  harness: SPRAG_NO_HARNESS=1 이므로 건너뜁니다 (나중에 `harness init --global`).'
          : '  harness: skipped (SPRAG_NO_HARNESS=1) — run `harness init --global` later.');
      } else if (before.hasBlock) {
        console.log('');
        console.log(lang === 'ko'
          ? `  harness: 이미 설정됨 — 🅷 ${before.configured}/${before.total} (${before.file})`
          : `  harness: already set up — 🅷 ${before.configured}/${before.total} (${before.file})`);
      } else {
        // Show the five principle headings before writing them. The block goes
        // into the file the model reads at the start of every session, so the
        // user should see its contents before agreeing, not after.
        const { HARNESS_SECTIONS, harnessHeading } = await import('../harness-templates.js');
        console.log('');
        console.log(lang === 'ko'
          ? '  harness: 다음 5원칙을 ~/.claude/CLAUDE.md 에 추가합니다 (모든 프로젝트에 적용).'
          : '  harness: the following 5 principles would be added to ~/.claude/CLAUDE.md (all projects).');
        for (const s of HARNESS_SECTIONS) {
          console.log(`           ${harnessHeading(s, lang).replace(/^###\s*/, '')}`);
        }
        console.log(lang === 'ko'
          ? '           기존 내용은 지우지 않고 뒤에 덧붙이며, 원본은 .bak 으로 백업됩니다.'
          : '           existing content is kept — the block is appended and the original is backed up as .bak.');
        let proceed = true;
        if (interactive) {
          proceed = await confirm(lang === 'ko' ? '           지금 설정할까요?' : '           Set this up now?', { defaultValue: true });
        }
        if (!proceed) {
          console.log(lang === 'ko'
            ? '  harness: 건너뛰었습니다 — 나중에 `sprag harness init --global` 로 설정할 수 있습니다.'
            : '  harness: skipped — set it up later with `sprag harness init --global`.');
          throw new SkipStep();
        }
        const h = harnessInit({ scope: 'global' });
        console.log('');
        for (const p of h.backedUp) {
          console.log(lang === 'ko' ? `  harness: 백업 ${p}` : `  harness: backed up ${p}`);
        }
        for (const p of h.wrote) {
          console.log(lang === 'ko' ? `  harness: 작성 ${p}` : `  harness: wrote ${p}`);
        }
        console.log(lang === 'ko'
          ? '  harness: 5원칙을 ~/.claude/CLAUDE.md 에 설정했습니다. 점수가 5/5에 못 미치거나 경고가 있을 때 statusline에 🅷 가 표시됩니다.'
          : '  harness: 5 principles installed in ~/.claude/CLAUDE.md. The statusline shows 🅷 when the score drops below 5/5 or a warning is due.');
        console.log(lang === 'ko'
          ? '           되돌리려면: sprag harness uninit --global'
          : '           to undo: sprag harness uninit --global');
      }
    } catch (e) {
      // A declined prompt already printed its own line; only real failures fall
      // through to the advice below.
      if (e instanceof SkipStep) { /* user said no — nothing to report */ }
      else {
      // Never fail an install over this — the statusline and Skill are already
      // in place, and `harness init` remains available as a manual step.
      debug('install:harness-init', e);
      console.log(lang === 'ko'
        ? '  harness: 자동 설정을 건너뛰었습니다 — `sprag harness init --global` 로 직접 설정하세요.'
        : '  harness: auto-setup skipped — run `sprag harness init --global` yourself.');
      }
    }

    // Korean writing guidance. Decided here rather than left to a command the
    // user has to find, because the people who need it are exactly the ones
    // who would not know to look for it. Enabled when the machine's locale
    // says Korean; left alone once the user has answered either way, so an
    // upgrade never re-enables something they turned off.
    try {
      const ks = await import('../korean-style.js');
      if (envVar('NO_KOREAN') === '1') {
        console.log('');
        console.log(lang === 'ko'
          ? '  korean: SPRAG_NO_KOREAN=1 이므로 건너뜁니다 (나중에 `korean on`).'
          : '  korean: skipped (SPRAG_NO_KOREAN=1) — run `korean on` later.');
      } else if (ks.koreanStyleDecided()) {
        console.log('');
        console.log(lang === 'ko'
          ? `  korean: 기존 설정 유지 — 한국어 문체 지침 ${ks.koreanStyleEnabled() ? '켜짐' : '꺼짐'}`
          : `  korean: keeping your setting — Korean writing guidance is ${ks.koreanStyleEnabled() ? 'on' : 'off'}`);
        // The answer is kept, but the hook registration behind it still has to
        // reach the current shape. A machine that enabled the guidance before
        // Bash joined the matcher would otherwise keep the narrow entry for
        // good, and upgrading would silently leave shell-written files
        // unchecked. installKoreanLintHook widens in place and is idempotent.
        if (ks.koreanStyleEnabled()) {
          const { installKoreanLintHook, installReplyLanguageHook } = await import('../installer.js');
          const migrated = installKoreanLintHook();
          // Older installs have the lint hook but no Stop hook; add it here so
          // an upgrade closes the English-reply gap without a manual `korean on`.
          installReplyLanguageHook();
          if (migrated.action === 'updated') {
            console.log(lang === 'ko'
              ? '          검사 범위 갱신: Bash 로 쓴 파일도 이제 확인합니다'
              : '          matcher widened: files written through Bash are checked now');
          }
        }
      } else {
        // The locale only decides what the question defaults to. It is a good
        // guess, not an answer, so a user at a terminal gets to overrule it
        // either way — including turning the guidance on where the locale is
        // English but the person writing is not.
        const detected = ks.koreanLocaleDetected();
        console.log('');
        console.log(lang === 'ko'
          ? '  korean: 한국어 문체 규칙을 세션 시작 시 주입할 수 있습니다.'
          : '  korean: Korean style rules can be injected at session start.');
        console.log(lang === 'ko'
          ? '           내용: 연결어미 뒤 쉼표와 가운뎃점 나열처럼 기계가 쓴 티가 나는 습관을 줄이고'
          : '           what it does: curbs the habits that mark Korean as machine-written (commas after');
        console.log(lang === 'ko'
          ? '                 문장을 끝까지 쓰며 번역투를 고치도록 지시합니다. 기본 범위는 코드 주석과 문자열까지 포함하고 `korean lint scope prose` 로 산문만 검사하도록 좁힐 수 있습니다.'
          : '                 connective endings, middle-dot lists), keeps sentences complete, and fixes translationese. The default scope includes code comments and strings; `korean lint scope prose` narrows it to prose.');
        console.log(lang === 'ko'
          ? '           비용: 세션당 약 1.8k 토큰(턴마다가 아니라 세션 시작 시 1회, 이후 프롬프트 캐시에 포함).'
          : '           cost: ~1.8k tokens per session (once at session start, cached from the second request on).');
        console.log(lang === 'ko'
          ? `           근거: ${ks.KOREAN_STYLE_SOURCE}`
          : `           evidence: ${ks.KOREAN_STYLE_SOURCE}`);
        console.log(lang === 'ko'
          ? `           감지된 환경: ${detected ? '한국어 (기본값 켬)' : '한국어 아님 (기본값 끔)'}`
          : `           detected locale: ${detected ? 'Korean (default on)' : 'not Korean (default off)'}`);
        let enable = detected;
        if (interactive) {
          enable = await confirm(lang === 'ko' ? '           켤까요?' : '           Enable it?', { defaultValue: detected });
        }
        // Record the choice only when it is really a choice. An unattended
        // install on a non-Korean machine leaves the setting undecided so that
        // a later run at a terminal still gets to ask, instead of silently
        // inheriting a default the user never saw.
        if (interactive || enable) ks.setKoreanStyleEnabled(enable);
        if (enable) {
          // The setting alone turns on the session-start injection only. The
          // write-time check and the reply-language check are hooks, and a first
          // install has to register them as well: until this, only the branch
          // above did, so they were missing until the next install.
          try {
            const { installKoreanLintHook, installReplyLanguageHook } = await import('../installer.js');
            installKoreanLintHook();
            installReplyLanguageHook();
          } catch (e) { debug('install:korean-hooks', e); }
          console.log(lang === 'ko'
            ? '  korean: 켰습니다 — 모든 프로젝트의 세션 시작 시 주입됩니다. 끄려면 `sprag korean off`.'
            : '  korean: enabled — injected at session start in every project. Turn off with `sprag korean off`.');
        } else {
          console.log(lang === 'ko'
            ? '  korean: 꺼 두었습니다 — 나중에 `sprag korean on` 으로 켤 수 있습니다.'
            : '  korean: left off — enable later with `sprag korean on`.');
        }
      }
    } catch (e) {
      debug('install:korean-style', e); // optional feature; never fail install
    }

    // doc2md. The hook itself is two entries in settings.json and costs
    // nothing until a document shows up, so it goes on with the rest of the
    // install instead of waiting for the user to discover `doc2md on` — the
    // people who would save the most tokens are the ones who never find it.
    // The converter is the expensive half (a venv plus a pip install), so it
    // is only built when a human is attached; an unattended postinstall just
    // prints the command.
    try {
      const { createRequire } = await import('node:module');
      const require = createRequire(import.meta.url);
      const doc2md = require('../doc2md.cjs');
      if (envVar('NO_DOC2MD') === '1') {
        console.log('');
        console.log(lang === 'ko'
          ? '  doc2md: SPRAG_NO_DOC2MD=1 이므로 건너뜁니다 (나중에 `doc2md on`).'
          : '  doc2md: skipped (SPRAG_NO_DOC2MD=1) — run `doc2md on` later.');
      } else {
        const { installDoc2mdHook } = await import('../installer.js');
        const res = installDoc2mdHook();
        console.log('');
        console.log(res.action === 'skipped'
          ? `  doc2md: ${res.reason}`
          : `  doc2md: Read/Write hook ${res.action} (${res.path})`);
        if (res.modReason) console.log(`  doc2md: mod not registered — ${res.modReason}`);
        console.log(lang === 'ko'
          ? `           대상 형식: ${doc2md.TARGET_EXTENSIONS.join(' ')} — 모델이 읽기 전에 Markdown으로 변환합니다.`
          : `           formats: ${doc2md.TARGET_EXTENSIONS.join(' ')} — converted to Markdown before the model reads them.`);
        let python = doc2md.findInterpreter();
        if (!python && interactive) {
          const build = await confirm(lang === 'ko'
            ? '           변환기(markitdown)를 지금 설치할까요? 몇 분 걸립니다.'
            : '           Install the converter (markitdown) now? Takes a few minutes.', { defaultValue: true });
          if (build) {
            const cres = doc2md.installConverter({ onProgress: (m) => console.log(`           ${m}`) });
            if (cres.ok) python = cres.python;
            else console.log(`           ${cres.reason}: ${cres.detail || ''}`);
          }
        }
        console.log(python
          ? (lang === 'ko' ? `           변환기: ${python}` : `           converter: ${python}`)
          : (lang === 'ko'
            ? `           변환기가 없습니다 — \`${doc2md.INSTALL_HINT}\` 를 실행해야 훅이 동작합니다.`
            : `           converter missing — run \`${doc2md.INSTALL_HINT}\` or the hook does nothing.`));
      }
    } catch (e) {
      debug('install:doc2md', e); // optional feature; never fail install
    }

    // Delegation guard, on by default since v3.104.0. It rewrites every
    // Task/Agent prompt, so the install says what it appends before the first
    // delegation it touches; that notice is what makes a default-on rewrite
    // acceptable. An explicit `delegate off` is kept across upgrades. The
    // Korean section inside it still follows `korean on|off` above.
    try {
      const dg = await import('../delegation-guard.js');
      if (envVar('NO_DELEGATE') === '1') {
        console.log('');
        console.log(lang === 'ko'
          ? '  delegate: SPRAG_NO_DELEGATE=1 이므로 건너뜁니다 (나중에 `delegate on`).'
          : '  delegate: skipped (SPRAG_NO_DELEGATE=1) — run `delegate on` later.');
      } else if (!dg.delegateEnabled()) {
        console.log('');
        console.log(lang === 'ko'
          ? '  delegate: 기존 설정 유지, 위임 가드 꺼짐 (켜려면 `sprag delegate on`)'
          : '  delegate: keeping your setting, delegation guard off (turn on with `sprag delegate on`)');
      } else {
        const { installDelegationGuardHook } = await import('../installer.js');
        const res = installDelegationGuardHook();
        // `delegate verify off` keeps the SubagentStop entry registered but idle,
        // so the lines about the check are only printed while it is on.
        const verifyOn = (await import('../delegation-verdict.js')).verdictEnabled();
        console.log('');
        console.log(res.action === 'skipped'
          ? `  delegate: ${res.reason}`
          : `  delegate: PreToolUse hook ${res.action} (${res.path})`);
        if (res.action !== 'skipped') {
          // The partner entries, so the user sees every hook the guard registers.
          console.log(lang === 'ko'
            ? '            SubagentStart 훅도 함께 등록합니다. auto 모드에서는 입력을 고치면 호출이 거부되므로 이 훅이 같은 덧붙임을 전달합니다.'
            : '            plus a SubagentStart hook: auto mode denies a call whose input was changed, so that hook delivers the same appendix instead.');
          if (verifyOn) {
            console.log(lang === 'ko'
              ? '            SubagentStop 훅도 함께 등록합니다. 위임 실행이 끝나면 멈춤 표지와 도구 오류를 확인하고 끝내지 못한 실행을 메인 세션에 한 번 알립니다.'
              : '            plus a SubagentStop hook: when a delegated run ends it reads the stop marker and the tool errors, and tells the main session once about a run that stopped early.');
          }
        }
        if (res.action !== 'skipped' && res.action !== 'exists') {
          console.log(lang === 'ko'
            ? '            서브에이전트 위임 프롬프트에 룰이 정한 상한과 이미 읽은 경로를 덧붙입니다.'
            : '            appends the rule\'s caps and already-read paths to every subagent delegation prompt.');
          if (verifyOn) {
            console.log(lang === 'ko'
              ? '            끝내지 못하고 멈출 때 보고 첫 줄에 표지를 적어 달라는 짧은 안내도 함께 덧붙입니다.'
              : '            also appends a short section asking the subagent to mark the first line of its report when it stops early.');
          }
          console.log(lang === 'ko'
            ? '            effort 없이 Sonnet에 보낸 위임은 high로 올립니다(실측: 여러 파일 조회 medium 0/3, high 2/3). 상태줄 맨 위 🔬🔥 Effort guard 줄이 그 횟수이고 조용한 오답을 막는 품질 장치라 금액은 주장하지 않습니다.'
            : '            a Sonnet delegation sent without an effort runs at high (measured: multi-file lookup 0/3 at medium, 2/3 at high). The statusline counts them on its top line as 🔬🔥 Effort guard; it is a quality measure against silently wrong results, so no amount is claimed.');
          console.log(lang === 'ko'
            ? '            근거: https://sprag.io/proof/  끄기: sprag delegate off'
            : '            evidence: https://sprag.io/proof/  turn off: sprag delegate off');
        }
      }
    } catch (e) {
      debug('install:delegate', e); // optional feature; never fail install
    }

    // Starter rules. The asking itself belongs to the first session — a
    // postinstall cannot hold a conversation, and a prompt here would be
    // answered by whoever happens to be at the terminal for a set of rules
    // they have not read. All the install does is say what is waiting.
    // Presets now live in ratchet-preset.md. Moving the ones older versions
    // appended to ratchet.md comes first, so they are not offered again below.
    try {
      const da = await import('../delegation-agents.js');
      const d = da.syncDelegationAgents();
      if (d.written.length) {
        console.log(lang === 'ko'
          ? `  agents: 위임 전용 에이전트 ${d.written.length}개를 ~/.claude/agents 에 설치했습니다 (MCP 도구 없음).`
          : `  agents: installed ${d.written.length} delegation-only agent(s) in ~/.claude/agents (no MCP tools).`);
        if (d.createdDir) console.log(da.firstInstallCliLine({ lang }));
      }
    } catch (e) {
      debug('install:delegation-agents', e);
    }

    try {
      const { preparePresetRatchet } = await import('../preset-ratchet.js');
      const p = preparePresetRatchet();
      if (p.moved) {
        console.log('');
        console.log(lang === 'ko'
          ? `  preset: ratchet.md 에 있던 추천 룰 ${p.moved}건을 ${p.file} 로 옮겼습니다 (원본은 ratchet.md.bak-preset-migration).`
          : `  preset: moved ${p.moved} bundled rule(s) from ratchet.md to ${p.file} (original kept as ratchet.md.bak-preset-migration).`);
      }
    } catch (e) {
      debug('install:preset-ratchet', e); // the next session start retries
    }

    try {
      const { pendingSeeds, acceptSeed } = await import('../seed-rules.js');
      const pending = pendingSeeds();
      if (pending.length > 0 && !manual) {
        // Automatic install registers every preset globally. Global because a
        // preset is a tool-wide rule, not a project's; `sprag seed` lists them
        // and `sprag harness rm` removes any one afterwards.
        let n = 0;
        for (const p of pending) {
          try { if (await acceptSeed(p.id, { scope: 'global' })) n += 1; } catch (e) { debug('install:seed-accept', e); }
        }
        console.log('');
        console.log(lang === 'ko'
          ? `  seed: 추천 룰 ${n}건을 전체 프로젝트에 등록했습니다 (모델 피팅 + 래칫 프리셋). 목록: sprag seed`
          : `  seed: registered ${n} recommended rule(s) for all projects (model-fitting + ratchet presets). List: sprag seed`);
      } else if (pending.length > 0) {
        console.log('');
        console.log(lang === 'ko'
          ? `  seed: 추천 룰 ${pending.length}건이 대기 중입니다 (모델 피팅 + 래칫 프리셋).`
          : `  seed: ${pending.length} recommended rule(s) are waiting (model-fitting + ratchet presets).`);
        console.log(lang === 'ko'
          ? '        다음 Claude Code 세션에서 한 건씩 등록할지 물어봅니다. 지금 보려면: sprag seed'
          : '        the next Claude Code session asks about them one at a time. See them now: sprag seed');
      }
    } catch (e) {
      debug('install:seed-offer', e); // optional feature; never fail install
    }

    // The menu bar app. The install does not build it: the SessionStart hook
    // does (src/commands/route-scan.js startBarApp), so without this line an app
    // the user never heard of appears at their next session. ensureBar() gives
    // up without the command line tools and under SPRAG_NO_BAR=1.
    try {
      const { barEnabled } = await import('../bar-app.js');
      if (process.platform === 'darwin' && barEnabled() && envVar('NO_BAR') !== '1') {
        console.log('');
        console.log(lang === 'ko'
          ? '  bar: macOS에서는 다음 Claude Code 세션에서 메뉴 막대 앱(Sprag Bar)을 빌드해 띄웁니다. Xcode 명령줄 도구가 있어야 빌드됩니다. 끄려면 `sprag bar off` 를 실행하십시오.'
          : '  bar: on macOS a menu bar app (Sprag Bar) is built and started at your next Claude Code session, if the Xcode command line tools are installed. Turn it off with `sprag bar off`.');
      }
    } catch (e) {
      debug('install:bar-notice', e);
    }

    // Codex, when it is installed on this machine. Without this a Codex user
    // had to know to run `sprag install --agent codex` after the package
    // install. Registration is all we can do: Codex still asks the user to
    // trust the hooks in /hooks before they run, and that step stays theirs.
    try {
      const { codexUserDir } = await import('../agent.js');
      const { existsSync } = await import('node:fs');
      if (envVar('NO_CODEX') !== '1' && existsSync(codexUserDir())) {
        let proceed = true;
        if (interactive) {
          console.log('');
          proceed = await confirm(lang === 'ko'
            ? '  codex: Codex 가 설치되어 있습니다. Codex 훅과 하네스도 함께 설정할까요?'
            : '  codex: Codex is installed here. Set up its hooks and harness too?', { defaultValue: true });
        }
        if (proceed) {
          const { configureCodexHooks } = await import('../codex/installer.js');
          const { initCodexHarness } = await import('../codex/harness.js');
          const { loadConfig } = await import('../config.js');
          const { setupCodexPanel, describePanelSetup } = await import('../codex/panel-setup.js');
          const config = loadConfig() || {};
          // A manual install asks before touching the system package manager.
          let env = process.env;
          if (interactive && process.platform === 'darwin') {
            const { tmuxAvailable } = await import('../codex/panel-setup.js');
            if (!tmuxAvailable() && !await confirm(lang === 'ko'
              ? '  codex: tmux 가 없습니다. Homebrew 로 설치해 같은 창에 패널을 붙일까요?'
              : '  codex: tmux is missing. Install it with Homebrew so the panel shares the Codex window?', { defaultValue: true })) {
              env = { ...process.env, SPRAG_NO_TMUX: '1' };
            }
          }
          let panel;
          try { panel = setupCodexPanel({ config, env }); }
          catch (e) {
            debug('install:codex-panel', e);
            const auto = process.platform === 'darwin' && config.codex?.panelAuto !== false;
            panel = { panelAuto: auto, mode: auto ? 'window' : 'off' };
          }
          const hook = configureCodexHooks({ panelAuto: panel.panelAuto });
          console.log('');
          console.log(`  codex: hooks ${hook.action} (${hook.file})`);
          for (const line of describePanelSetup(panel, lang)) console.log(`  codex: ${line}`);
          if (envVar('NO_HARNESS') !== '1') {
            const h = initCodexHarness({ scope: 'global' });
            console.log(`  codex: harness ${h.file}`);
            try {
              const { syncCodexKoreanBlock } = await import('../codex/harness.js');
              const k = syncCodexKoreanBlock({ cfg: config });
              console.log(`  codex: korean-style ${k.action} (${k.file})`);
            } catch (e) { debug('install:codex-korean', e); }
          }
          try { (await import('../preset-ratchet.js')).preparePresetRatchet({ agent: 'codex' }); } catch (e) { debug('install:codex-preset', e); }
          if (!manual) {
            const { pendingSeeds, acceptSeed } = await import('../seed-rules.js');
            let n = 0;
            for (const p of pendingSeeds({ agent: 'codex' })) {
              try { if (await acceptSeed(p.id, { scope: 'global', agent: 'codex' })) n += 1; } catch (e) { debug('install:codex-seed', e); }
            }
            if (n) console.log(lang === 'ko' ? `  codex: 추천 룰 ${n}건 등록` : `  codex: registered ${n} recommended rule(s)`);
          }
          console.log(lang === 'ko'
            ? '  codex: Codex 에서 /hooks 를 열어 Sprag 훅을 신뢰해야 실행됩니다 (Codex 보안 정책이라 자동화할 수 없습니다).'
            : "  codex: open /hooks in Codex and trust the Sprag hooks; Codex requires that step and it cannot be automated.");
        }
      }
    } catch (e) {
      debug('install:codex', e); // optional; `sprag install --agent codex` still works
    }

    console.log('');
    console.log('Open Claude Code in any directory and just mention:');
    console.log('  "cache hit rate" / "1M context" / "5H cap" — the skill auto-activates.');
    if (!force) {
      console.log('');
      console.log('Tip: re-run with --force to overwrite the existing skill file.');
    }
    console.log('');
    console.log(lang === 'ko'
      ? '버그 제보·기능 제안: https://github.com/rootstudioyaml/sprag/issues'
      : 'Bug reports & feature requests: https://github.com/rootstudioyaml/sprag/issues');
    // The install followed CLAUDE_CONFIG_DIR, so other profiles are not set up yet.
    const configDir = claudeConfigDir();
    if (configDir !== join(homedir(), '.claude')) {
      console.log('');
      console.log(lang === 'ko'
        ? `CLAUDE_CONFIG_DIR 폴더(${configDir})에 설치했습니다. 다른 프로필을 쓴다면 그 프로필에서도 sprag install 을 실행하십시오.`
        : `Installed into CLAUDE_CONFIG_DIR (${configDir}). Run sprag install again in each other profile you use.`);
    }
    return;
}
