/**
 * Subcommand: uninstall — take the integration back out of ~/.claude.
 *
 *   sprag uninstall           # hooks, statusline, skill, global harness
 *   sprag uninstall --purge   # the above plus recorded state and the settings backup
 *
 * Recorded savings are kept by default. Someone removing an integration is
 * usually not asking to throw away the ledger that says what it saved, and
 * that data cannot be reconstructed once the transcripts age out. Ratchet rules
 * the user wrote are kept for the same reason, with --purge too.
 */

import { existsSync, realpathSync, rmSync } from 'node:fs';
import { debug } from '../debug.js';

export async function run({ hasFlag, args = [] }) {
  const { uninstallAll } = await import('../installer.js');
  const { userLanguage } = await import('../config.js');
  const { CLI_NAME } = await import('../cli-name.js');
  const lang = userLanguage();
  const purge = hasFlag('--purge') || args.includes('--purge');

  const r = uninstallAll({ purge });

  if (r.action === 'skipped') {
    console.error(lang === 'ko'
      ? `✗ ${r.path} 를 읽지 못해 아무것도 지우지 않았습니다: ${r.reason}`
      : `✗ nothing removed — ${r.path} could not be read: ${r.reason}`);
    process.exitCode = 1;
    return;
  }

  // The Cowork copies and the settings.json exclude entry are ours too.
  try { (await import('../cowork-sync.js')).removeCoworkRatchets(); } catch { /* uninstall goes on */ }
  try { (await import('../delegation-agents.js')).removeDelegationAgents(); } catch { /* uninstall goes on */ }
  // The menu bar app and what it compiled into the data directory.
  try { (await import('../bar-app.js')).removeBarFiles(); } catch { /* uninstall goes on */ }
  // The global harness block and the rule files it imports. Those rules delegate
  // to the agents removed just above. `lang` is passed because --purge has
  // already deleted the config it is read from.
  let harness = { removed: [], kept: [], backedUp: [], blockRemoved: false };
  try {
    harness = (await import('../harness.js')).harnessUninstallGlobal({ purge, lang });
  } catch (e) { debug('uninstall:harness', e); }

  const removed = [...r.removed, ...harness.removed];
  const kept = [...r.kept, ...harness.kept];
  // writeSettings() leaves one copy of settings.json beside the real file,
  // which a symlinked settings.json points at. Last, because the steps above
  // can write settings once more.
  try {
    const bak = `${existsSync(r.path) ? realpathSync(r.path) : r.path}.sprag-bak`;
    if (existsSync(bak)) {
      if (purge) {
        rmSync(bak, { force: true });
        removed.push('settings.json.sprag-bak');
      } else {
        kept.push(lang === 'ko'
          ? `${bak} (sprag가 마지막으로 고치기 직전의 settings.json 사본)`
          : `${bak} (your settings.json as it was before sprag last changed it)`);
      }
    }
  } catch (e) { debug('uninstall:settings-backup', e); }

  if (removed.length === 0) {
    console.log(lang === 'ko' ? '설치된 항목이 없습니다.' : 'Nothing was installed.');
  } else {
    console.log(lang === 'ko' ? `✓ 제거했습니다 (${r.path}):` : `✓ removed (${r.path}):`);
    for (const item of removed) console.log(`  - ${item}`);
  }
  for (const item of kept) {
    console.log(lang === 'ko' ? `  유지: ${item}` : `  kept: ${item}`);
  }
  for (const path of harness.backedUp) {
    console.log(lang === 'ko' ? `  백업: ${path}` : `  backup: ${path}`);
  }
  if (harness.blockRemoved) {
    // Nothing records which projects ran `harness init`.
    console.log(lang === 'ko'
      ? `  프로젝트의 CLAUDE.md 에 넣은 하네스 블록은 남아 있습니다. 각 프로젝트에서 \`${CLI_NAME} harness uninit\` 을 실행하십시오.`
      : `  Project CLAUDE.md files keep their harness block; run \`${CLI_NAME} harness uninit\` in each project.`);
  }
  // The install now registers Codex too when it finds it, so removal has to
  // undo that as well; otherwise Codex keeps calling a command that may no
  // longer exist. Only our own entries go, exactly as `uninstall --agent codex`.
  try {
    const { codexHookStatus, configureCodexHooks } = await import('../codex/installer.js');
    const { codexHarnessStatus, uninitCodexHarness } = await import('../codex/harness.js');
    const hooked = codexHookStatus().some((h) => h.registered);
    let harness = false;
    try { harness = codexHarnessStatus({ scope: 'global' }).configured > 0; } catch { /* no AGENTS.md */ }
    if (hooked || harness) {
      const hook = configureCodexHooks({ remove: true });
      const h = uninitCodexHarness({ scope: 'global' });
      console.log(lang === 'ko'
        ? `  Codex: 훅 ${hook.action} (${hook.file}), 하네스 ${h.removed ? '제거' : '없음'}`
        : `  Codex: hooks ${hook.action} (${hook.file}), harness ${h.removed ? 'removed' : 'absent'}`);
      if (process.platform === 'darwin') {
        try {
          const { installPanelShell } = await import('../codex/panel-shell.js');
          installPanelShell({ remove: true });
        } catch (e) { /* a malformed or foreign block stays for the user to repair */ }
      }
    }
  } catch { /* Codex state is optional; the Claude removal above already succeeded */ }
  if (!purge) {
    console.log(lang === 'ko'
      ? `  기록된 절감액과 설정까지 지우려면 \`${CLI_NAME} uninstall --purge\` 를 실행하십시오.`
      : `  To remove recorded savings and settings too: \`${CLI_NAME} uninstall --purge\`.`);
  }
}
