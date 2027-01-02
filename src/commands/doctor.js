/**
 * Subcommand: doctor -- is sprag set up in Claude Code, and if not, what next?
 *
 *   sprag doctor          one line per check, exit 1 when something is broken
 *   sprag doctor --json   { ok, checks: [{ id, status, label, detail, fix }] }
 *
 * `npm i -g sprag-cli` registers nothing where npm blocks install scripts, and
 * until this command a Claude Code user had no way to find that out.
 * `--agent codex` is routed to src/codex/doctor.js before it gets here.
 *
 * Read-only on purpose: a diagnosis that writes a file, calls the network or
 * starts a process can change the very state it was asked to report.
 */

import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { barEnabled } from '../bar-app.js';
import { CLI_NAME } from '../cli-name.js';
import { knownProjectsRoots } from '../claude-config-dirs.js';
import { loadConfig, userLanguage } from '../config.js';
import { delegationAgentStatus } from '../delegation-agents.js';
import { delegateEnabled } from '../delegation-guard.js';
import { verdictEnabled } from '../delegation-verdict.js';
import { envVar } from '../env.js';
import { harnessStatus } from '../harness.js';
import {
  isDelegationGuardHookCommand,
  isOurCommand,
  isOurSubcommand,
  isPlainObject,
  isSubagentStartHookCommand,
  isSubagentStopHookCommand,
  readSettings,
} from '../installer.js';
import { koreanStyleEnabled } from '../korean-style.js';
import { dedupeSessionFiles, discoverSessionFiles } from '../parser.js';
import { claudeConfigDir, userDataDir } from '../paths.js';
import { isJoined, loadTeamState } from '../team-sync.js';
import { updateCheckDisabled, updateStatus } from '../update-check.js';

const pkg = createRequire(import.meta.url)('../../package.json');

const LOG_DAYS = 30;
const MARKS = { ok: '✓', fail: '✗', warn: '!', info: '·' };

/** An entry for `sprag <args>`, compared by whole tokens the way install does it. */
const sub = (event, ...args) => ({
  name: `${event} (${args.join(' ')})`,
  event,
  is: (command) => isOurSubcommand(command, ...args),
});

const guard = (event, is) => ({ name: `${event} (delegation guard)`, event, is });

/** What installAll() registers, whatever the preferences. */
const CORE_HOOKS = [
  sub('SessionStart', 'route-scan', '--hook'),
  sub('SessionStart', 'route-scan', '--hook-compact'),
  sub('PostToolUse', 'route-scan', '--hook-delegated'),
  sub('UserPromptSubmit', 'brief', '--hook'),
  sub('PostToolUse', 'brief', '--hook-tool'),
  sub('PreToolUse', 'brief', '--hook-tool'),
];

// The next two groups are expected only while their feature is on, so that
// turning one off does not read as a broken install.
const GUARD_HOOKS = [
  guard('PreToolUse', isDelegationGuardHookCommand),
  guard('SubagentStart', isSubagentStartHookCommand),
  guard('SubagentStop', isSubagentStopHookCommand),
];
const KOREAN_HOOKS = [
  sub('PostToolUse', 'korean', '--hook'),
  sub('Stop', 'korean', '--reply-hook'),
];

// `doc2md off` records nothing but the removal of these entries, so none at all
// has to be read as that choice. One without the other is a half install.
const DOC2MD_HOOKS = [
  sub('PreToolUse', 'doc2md', '--hook'),
  sub('UserPromptSubmit', 'doc2md', '--hook-prompt'),
];

function isRegistered(settings, hook) {
  const list = isPlainObject(settings.hooks) ? settings.hooks[hook.event] : null;
  return Array.isArray(list)
    && list.some((m) => Array.isArray(m?.hooks) && m.hooks.some((h) => hook.is(h?.command)));
}

/** `present` counts every hook of ours; `missing` names the ones the preferences call for. */
export function hookReport(settings, cfg = loadConfig()) {
  const expected = [
    ...CORE_HOOKS,
    ...(delegateEnabled(cfg) ? GUARD_HOOKS : []),
    ...(koreanStyleEnabled(cfg) ? KOREAN_HOOKS : []),
  ];
  const doc2md = DOC2MD_HOOKS.filter((h) => isRegistered(settings, h));
  if (doc2md.length > 0) expected.push(...DOC2MD_HOOKS);
  const all = [...CORE_HOOKS, ...GUARD_HOOKS, ...KOREAN_HOOKS, ...DOC2MD_HOOKS];
  return {
    present: all.filter((h) => isRegistered(settings, h)).length,
    expected: expected.length,
    missing: expected.filter((h) => !isRegistered(settings, h)).map((h) => h.name),
    doc2md: doc2md.length > 0,
  };
}

/**
 * The state of settings.json and what of ours is in it. `registered` is the one
 * answer to "is sprag set up at all", shared with the no-data report in
 * bin/cli.js so the two screens cannot contradict each other.
 */
export function installRegistration({ env = process.env, home = homedir(), cfg = loadConfig() } = {}) {
  const file = join(claudeConfigDir({ env, home }), 'settings.json');
  const read = readSettings(file);
  const settings = read.state === 'ok' ? read.settings : {};
  const line = settings.statusLine;
  const statusline = !line ? 'none' : isOurCommand(line.command) ? 'ours' : 'other';
  const hooks = hookReport(settings, cfg);
  return { file, read, settings, statusline, hooks, registered: hooks.present > 0 || statusline === 'ours' };
}

/**
 * Where `name` is found on PATH, or null. Written out here because asking
 * `which` or `where` would start a process. `node_modules/.bin` folders are
 * skipped: npm and npx add them for their own children only, and the shell that
 * runs a hook does not have them.
 */
export function findOnPath(name, { env = process.env, platform = process.platform } = {}) {
  const windows = platform === 'win32';
  // Windows variable names are case-insensitive; a copied env object is not.
  const read = (key) => (windows
    ? env[Object.keys(env).find((k) => k.toUpperCase() === key)]
    : env[key]) || '';
  const extensions = windows ? (read('PATHEXT') || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const raw of read('PATH').split(windows ? ';' : ':')) {
    const dir = raw.replace(/^"|"$/g, '');
    if (!dir || /(^|[\\/])node_modules[\\/]\.bin[\\/]?$/.test(dir)) continue;
    for (const ext of extensions) {
      const file = join(dir, name + ext);
      try {
        if (!statSync(file).isFile()) continue;
        if (!windows) accessSync(file, constants.X_OK);
        return file;
      } catch { /* not here, or not runnable */ }
    }
  }
  return null;
}

/** Whether `version` meets a `>=X[.Y[.Z]]` range. Any other shape passes: it cannot be judged here. */
export function meetsEngine(version, range) {
  const want = /^\s*>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*$/.exec(String(range || ''));
  if (!want) return true;
  const have = String(version).replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const need = Number(want[i + 1] || 0);
    if ((have[i] || 0) !== need) return (have[i] || 0) > need;
  }
  return true;
}

async function countRecentSessions(roots, now) {
  const files = [];
  for (const root of roots) files.push(...await discoverSessionFiles({ root, days: LOG_DAYS, now }));
  return dedupeSessionFiles(files).length;
}

const oneLine = (text) => String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');

/**
 * Run every check. The paths, the environment and the config can be handed in;
 * the harness, agent-file and update readers follow the process environment,
 * so a caller that needs those isolated passes their results too.
 *
 * @returns {Promise<{ ok: boolean, setUp: boolean, checks: object[] }>}
 */
export async function collectDoctor({
  env = process.env,
  home = homedir(),
  platform = process.platform,
  nodeVersion = process.versions.node,
  cfg = loadConfig(),
  lang = userLanguage(),
  dataDir = userDataDir(),
  root,
  now = Date.now(),
  harness,
  agents,
  update,
} = {}) {
  const ko = lang === 'ko';
  const t = (en, kr) => (ko ? kr : en);
  const run = (command) => t(`Run \`${command}\``, `\`${command}\` 명령을 실행하십시오.`);
  const checks = [];
  const add = (id, status, label, detail, fix = null) => checks.push({ id, status, label, detail, fix });

  const nodeOk = meetsEngine(nodeVersion, pkg.engines?.node);
  add('cli', nodeOk ? 'ok' : 'fail', t('Version', '버전'),
    `sprag ${pkg.version}, Node ${nodeVersion}${nodeOk ? '' : t(` (needs ${pkg.engines.node})`, ` (${pkg.engines.node} 이 필요합니다)`)}`,
    nodeOk ? null : t(`Install Node ${pkg.engines.node}`, `Node ${pkg.engines.node} 버전을 설치하십시오.`));

  const found = findOnPath(CLI_NAME, { env, platform });
  add('path', found ? 'ok' : 'fail', t('Command on PATH', 'PATH의 명령'),
    found || t(`\`${CLI_NAME}\` is not on PATH, so the hooks cannot run it`, `PATH에 \`${CLI_NAME}\` 명령이 없어서 훅이 실행되지 않습니다.`),
    found ? null : run(`npm i -g ${pkg.name}`));

  const reg = installRegistration({ env, home, cfg });
  const unusable = reg.read.state === 'unusable';
  const notChecked = t('not checked, settings.json cannot be read', 'settings.json을 읽지 못해 확인하지 않았습니다.');
  if (reg.read.state === 'ok') {
    add('settings', 'ok', t('Settings', '설정 파일'), reg.file);
  } else if (unusable) {
    add('settings', 'fail', t('Settings', '설정 파일'), `${reg.file}: ${reg.read.reason}`,
      t('Fix the file, then run `sprag install`', '파일을 고친 다음 `sprag install` 을 실행하십시오.'));
  } else {
    add('settings', 'fail', t('Settings', '설정 파일'), `${reg.file}: ${t('not found', '파일이 없습니다.')}`, run('sprag install'));
  }

  const statuslineLabel = t('Statusline', '상태줄');
  if (unusable) {
    add('statusline', 'warn', statuslineLabel, notChecked);
  } else if (reg.statusline === 'ours') {
    add('statusline', 'ok', statuslineLabel, t('registered', '등록돼 있습니다.'));
  } else if (reg.statusline === 'other') {
    add('statusline', 'warn', statuslineLabel,
      `${t('another command is registered', '다른 명령이 등록돼 있습니다')}: ${oneLine(reg.settings.statusLine.command)}`,
      t('`sprag install` in a terminal asks whether to show both', '터미널에서 `sprag install` 을 실행하면 함께 표시할지 묻습니다.'));
  } else {
    add('statusline', 'warn', statuslineLabel, t('not registered', '등록돼 있지 않습니다.'), run('sprag install'));
  }

  const hooksLabel = t('Hooks', '훅');
  const { hooks } = reg;
  const doc2mdNote = hooks.doc2md ? '' : t(', doc2md off', ', doc2md는 꺼져 있습니다');
  if (unusable) {
    add('hooks', 'warn', hooksLabel, notChecked);
  } else if (hooks.present === 0) {
    add('hooks', 'fail', hooksLabel, t('none registered', '등록된 훅이 없습니다.'), run('sprag install'));
  } else if (hooks.missing.length > 0) {
    add('hooks', 'warn', hooksLabel,
      `${t('missing', '빠진 훅')}: ${hooks.missing.join(', ')}`, run('sprag install'));
  } else {
    add('hooks', 'ok', hooksLabel,
      `${t(`${hooks.expected} registered`, `${hooks.expected}개가 등록돼 있습니다`)}${doc2mdNote}`);
  }

  const score = harness ?? harnessStatus(root, { scope: 'global' });
  const harnessLabel = t('Harness (global)', '전역 하네스');
  const ratio = `${score.configured}/${score.total}`;
  if (score.configured === 0) {
    add('harness', 'info', harnessLabel, ratio, run('sprag harness init --global'));
  } else if (score.configured < score.total) {
    add('harness', 'warn', harnessLabel, ratio, run('sprag harness check'));
  } else {
    add('harness', 'ok', harnessLabel, ratio);
  }

  const delegationLabel = t('Delegation', '위임');
  const files = (agents ?? delegationAgentStatus()).agents.filter((a) => a.state !== 'absent').length;
  // A switch with no hook behind it does nothing, so it does not count as on.
  const [guardHook, , stopHook] = GUARD_HOOKS.map((h) => isRegistered(reg.settings, h));
  const guardOn = delegateEnabled(cfg) && guardHook;
  const verifyOn = guardOn && verdictEnabled(cfg) && stopHook;
  let delegationFix = null;
  if (!delegateEnabled(cfg)) delegationFix = run('sprag delegate on');
  else if (!guardHook || (verdictEnabled(cfg) && !stopHook)) delegationFix = run('sprag install');
  else if (!verdictEnabled(cfg)) delegationFix = run('sprag delegate verify on');
  const onOff = (on) => (on ? t('on', '켜짐') : t('off', '꺼짐'));
  add('delegation', guardOn && verifyOn ? 'ok' : 'info', delegationLabel,
    t(`guard ${onOff(guardOn)}, result check ${onOff(verifyOn)}, agent files ${files}`,
      `위임 가드 ${onOff(guardOn)}, 결과 검증 ${onOff(verifyOn)}, 에이전트 파일 ${files}개`),
    delegationFix);

  const logsLabel = t('Session logs', '세션 기록');
  const roots = knownProjectsRoots({ env, home }).filter((dir) => existsSync(dir));
  const sessions = await countRecentSessions(roots, now);
  if (sessions > 0) {
    add('logs', 'ok', logsLabel,
      t(`${sessions} session file(s) changed in the last ${LOG_DAYS} days`, `최근 ${LOG_DAYS}일 안에 바뀐 세션 파일이 ${sessions}개입니다.`));
  } else {
    add('logs', 'info', logsLabel,
      t(`no session in the last ${LOG_DAYS} days. Use Claude Code once and the statusline and reports fill in.`,
        `최근 ${LOG_DAYS}일 안의 세션이 없습니다. Claude Code를 한 번 쓰면 상태줄과 보고가 채워집니다.`));
  }

  const updateLabel = t('Update', '업데이트');
  const known = update ?? updateStatus(pkg.version);
  if (known.available) {
    add('update', 'info', updateLabel, t(`${known.latest} is available`, `새 버전 ${known.latest} 이 나왔습니다.`), run('sprag upgrade'));
  } else if (update === undefined && updateCheckDisabled()) {
    add('update', 'ok', updateLabel, t('the update check is off', '업데이트 확인이 꺼져 있습니다.'));
  } else {
    add('update', 'ok', updateLabel, t('no newer version is known', '알려진 새 버전이 없습니다.'));
  }

  // No team or member name: this output gets pasted into bug reports.
  const joined = isJoined(loadTeamState(dataDir));
  add('team', 'info', t('Team', '팀'), joined ? t('joined', '가입돼 있습니다.') : t('not joined', '가입하지 않았습니다.'));

  if (platform === 'darwin') {
    const on = envVar('NO_BAR', env) !== '1' && barEnabled(cfg);
    add('bar', 'info', t('Menu bar app', '메뉴 막대 앱'), on ? t('on', '켜져 있습니다.') : t('off', '꺼져 있습니다.'),
      on ? null : run('sprag bar on'));
  }

  return { ok: checks.every((c) => c.status !== 'fail'), setUp: unusable || reg.registered, checks };
}

/** The human-readable report, as lines. */
export function formatDoctor({ setUp, checks }, lang = userLanguage()) {
  const ko = lang === 'ko';
  const failed = checks.filter((c) => c.status === 'fail').length;
  let summary;
  if (!setUp) {
    summary = ko
      ? 'Claude Code에 아직 설치되지 않았습니다. `sprag install` 을 실행하십시오.'
      : 'sprag is not set up in Claude Code yet. Run `sprag install`.';
  } else if (failed > 0) {
    summary = ko ? `설치가 완전하지 않습니다. 문제 ${failed}건.` : `sprag is not fully set up: ${failed} problem(s).`;
  } else {
    summary = ko ? 'Claude Code에 sprag가 설치돼 있습니다.' : 'sprag is set up for Claude Code.';
  }
  const lines = [summary, ''];
  for (const c of checks) {
    lines.push(`${MARKS[c.status]} ${c.label}: ${c.detail}`);
    if (c.fix) lines.push(`    ${c.fix}`);
  }
  lines.push('', 'Codex: sprag doctor --agent codex');
  return lines;
}

export async function run({ hasFlag }) {
  const lang = userLanguage();
  const report = await collectDoctor({ lang });
  if (hasFlag('--json')) console.log(JSON.stringify({ ok: report.ok, checks: report.checks }, null, 2));
  else for (const line of formatDoctor(report, lang)) console.log(line);
  if (!report.ok) process.exitCode = 1;
}
