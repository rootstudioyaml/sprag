/**
 * claude-config-dirs: remember every Claude Code config folder sprag was
 * installed into.
 *
 * Claude Code keeps its settings, agents and transcripts in $CLAUDE_CONFIG_DIR
 * when that is set, else ~/.claude. A user with several profiles (a personal
 * ~/.claude and a work ~/.claude-work, say) runs sprag against one of them at a
 * time, but spend and delegation numbers should count the transcripts of all of
 * them. `sprag install` records the folder it installed into here, and the
 * parser reads the projects/ folder of every folder that is still on disk.
 *
 * The list lives in the tool's own data directory, so a profile switch never
 * hides it. Nothing here throws: a missing or damaged list is an empty list.
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { userDataDir, claudeConfigDir, isCoworkConfigDir } from './paths.js';
import { writeStateFile } from './state-file.js';
import { debug } from './debug.js';

/** Folders kept; the oldest ones go first. */
export const MAX_REMEMBERED_DIRS = 10;

const FILE_NAME = 'claude-config-dirs.json';

const listPath = () => join(userDataDir(), FILE_NAME);

/** The saved list; absent, unreadable or malformed files read as empty. */
function readRemembered() {
  try {
    const parsed = JSON.parse(readFileSync(listPath(), 'utf8'));
    const dirs = parsed && Array.isArray(parsed.dirs) ? parsed.dirs : [];
    return dirs.filter((d) => typeof d === 'string' && d && isAbsolute(d));
  } catch (e) {
    if (e && e.code !== 'ENOENT') debug('claude-config-dirs:read', e);
    return [];
  }
}

/**
 * Record `dir` as a folder to read transcripts from. The default ~/.claude,
 * relative paths, Cowork session folders and folders already on the list are
 * not recorded.
 *
 * @returns {boolean} true when the list changed on disk
 */
export function rememberClaudeConfigDir(dir) {
  try {
    if (typeof dir !== 'string' || !dir || !isAbsolute(dir)) return false;
    if (isCoworkConfigDir(dir)) return false;
    if (dir === join(homedir(), '.claude')) return false;
    const known = readRemembered();
    if (known.includes(dir)) return false;
    const next = [...known, dir].slice(-MAX_REMEMBERED_DIRS);
    writeStateFile(listPath(), JSON.stringify({ dirs: next }, null, 2) + '\n');
    return true;
  } catch (e) {
    debug('claude-config-dirs:remember', e);
    return false;
  }
}

function realOf(dir) {
  try { return realpathSync(dir); } catch { return null; }
}

/**
 * Config folders to read: ~/.claude, the folder $CLAUDE_CONFIG_DIR names now,
 * then the remembered ones. Folders that do not exist are dropped, and two
 * names for one folder (a symlink) count once. The first spelling is returned.
 *
 * @returns {string[]}
 */
export function knownClaudeConfigDirs({ env = process.env, home = homedir() } = {}) {
  const candidates = [join(home, '.claude'), claudeConfigDir({ env, home }), ...readRemembered()];
  const seen = new Set();
  const out = [];
  for (const dir of candidates) {
    if (!existsSync(dir)) continue;
    const real = realOf(dir);
    if (real === null || seen.has(real)) continue;
    seen.add(real);
    out.push(dir);
  }
  return out;
}

/** The projects/ folder of every known config folder. */
export function knownProjectsRoots(opts) {
  return knownClaudeConfigDirs(opts).map((d) => join(d, 'projects'));
}
