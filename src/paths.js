/**
 * Cross-platform user-data path resolution.
 *
 * Order of precedence:
 *   1. $XDG_CONFIG_HOME (explicit override, honored on every platform)
 *   2. %APPDATA% on Windows (e.g. C:\Users\foo\AppData\Roaming)
 *   3. ~/Library/Application Support on macOS
 *   4. ~/.config on Linux / fallback
 *
 * All paths are joined via node:path so the OS-correct separator is used
 * automatically. Callers are responsible for `mkdirSync(..., { recursive: true })`
 * before writing — every helper here returns a path string only.
 */

import { join, isAbsolute } from 'node:path';
import { homedir } from 'node:os';

/**
 * Returns the base directory for this tool's user-level data
 * (config, history, last-chip state).
 */
export function userDataDir() {
  if (process.env.XDG_CONFIG_HOME) {
    return join(process.env.XDG_CONFIG_HOME, 'claude-token-saver');
  }
  if (process.platform === 'win32' && process.env.APPDATA) {
    return join(process.env.APPDATA, 'claude-token-saver');
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'claude-token-saver');
  }
  return join(homedir(), '.config', 'claude-token-saver');
}

/** Path segment the Claude desktop app's Cowork tab puts in every per-session config folder. */
const COWORK_SEGMENT = 'local-agent-mode-sessions';

/**
 * True when `p` lies under a Cowork session folder. Cowork gives each session a
 * throwaway CLAUDE_CONFIG_DIR, which must never be mistaken for the user's own
 * profile. Handles both `/` and `\` separators. Mirrored in hook.cjs.
 */
export function isCoworkConfigDir(p) {
  return String(p).split(/[\\/]+/).includes(COWORK_SEGMENT);
}

/**
 * The folder Claude Code reads settings.json, agents, skills, commands,
 * projects and CLAUDE.md from: $CLAUDE_CONFIG_DIR when it is set to a usable
 * absolute path, else ~/.claude. A leading `~/` is expanded. Blank values,
 * relative paths and Cowork session folders fall back to ~/.claude.
 * Mirrored in hook.cjs (it cannot import ESM); test/claude-config-dir.test.js
 * keeps the two in step.
 */
export function claudeConfigDir({ env = process.env, home = homedir() } = {}) {
  let custom = env && typeof env.CLAUDE_CONFIG_DIR === 'string' ? env.CLAUDE_CONFIG_DIR.trim() : '';
  if (custom === '~') custom = home;
  else if (custom.startsWith('~/') || custom.startsWith('~\\')) custom = join(home, custom.slice(2));
  if (custom && isAbsolute(custom) && !isCoworkConfigDir(custom)) return custom;
  return join(home, '.claude');
}

/**
 * Where Claude Code keeps its global state file: `<config dir>/.claude.json`
 * when a custom config folder is in use, else ~/.claude.json.
 */
export function claudeJsonPath({ env = process.env, home = homedir() } = {}) {
  const dir = claudeConfigDir({ env, home });
  return dir === join(home, '.claude') ? join(home, '.claude.json') : join(dir, '.claude.json');
}

/**
 * Returns the user's Claude Code config root: $CLAUDE_CONFIG_DIR when set to a
 * usable absolute path, else ~/.claude (the CLI itself uses that path on
 * Windows and macOS too).
 */
export function claudeUserDir() {
  return claudeConfigDir();
}
