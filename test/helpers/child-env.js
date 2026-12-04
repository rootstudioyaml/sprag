/**
 * The environment a spawned child gets when a test drives the real CLI.
 *
 * These tests used to spread the ambient environment into the child, so every
 * variable this tool reads arrived from whatever shell happened to run the
 * suite. That makes a green suite a property of the terminal rather than of the
 * tree: inside IntelliJ, TERMINAL_EMULATOR reaches the child, statusline-mode.js
 * steps the labels down to the narrow set, and the five effort/ultracode tests
 * that pin the 🔬 chip fail on code that is correct. v3.50.0 records the same
 * shape once already — COLORTERM reaching the gauge tests, green in CI and red
 * on the machine that ran the release — which is why this is one shared helper
 * rather than a third local patch.
 *
 * So the child starts from the ambient environment minus every name the tool
 * reads, and the caller adds back exactly what its case is about. SCRUBBED is
 * that list and child-env.test.js keeps it honest against the source, so a new
 * `process.env` read cannot quietly reopen the hole.
 *
 * What is deliberately left alone: PATH, the platform's own variables, and
 * anything else nothing here reads. A child that cannot find node, a shell or a
 * temp directory is a different kind of broken, and scrubbing by name means the
 * list says which variables are inputs to the tool.
 */

/**
 * Every environment variable src/, bin/ and scripts/ read. Sorted, so a new
 * entry lands where a reader looks for it. The renamed SPRAG_ variables are
 * listed beside their legacy CTS_ names, which are still read as a fallback.
 */
export const SCRUBBED = [
  'AI_AGENT',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_MODEL',
  'APPDATA',
  'CACHE_MONITOR_EXCLUDE_SESSION',
  'CI',
  'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_PLUGIN_DIRS',
  'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'CODEX_THREAD_ID',
  'COLORTERM',
  'COLUMNS',
  'CTS_DEBUG',
  'CTS_DETACHED_CHILD',
  'CTS_DOC2MD_NO_AUTOINSTALL',
  'CTS_DOC2MD_PYTHON',
  'CTS_DOC2MD_ROW_CAP',
  'CTS_LANG',
  'CTS_NO_BAR',
  'CTS_NO_CODEX',
  'CTS_NO_DELEGATE',
  'CTS_NO_DIAG',
  'CTS_NO_DOC2MD',
  'CTS_NO_HARNESS',
  'CTS_NO_INPUT',
  'CTS_NO_KOREAN',
  'CTS_NO_NOTE',
  'CTS_NO_PRESET_SYNC',
  'CTS_NO_REQUEST_STORE',
  'CTS_NO_ROUTE_SCAN',
  'CTS_NO_TEAM_SYNC',
  'CTS_NO_TMUX',
  'CTS_NO_UPDATE_CHECK',
  'CTS_OAUTH_BUDGET',
  'CTS_STATUSLINE_BUDGET_MS',
  'CTS_SYSTEM_CA',
  'CTS_TEAM_ANON_KEY',
  'CTS_TEAM_API_URL',
  'CTS_TOWN_URL',
  'DISABLE_AUTO_COMPACT',
  'DISABLE_COMPACT',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'JEV_API_KEY',
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_MESSAGES',
  'NODE_OPTIONS',
  'NODE_TEST_CONTEXT',
  'NODE_USE_SYSTEM_CA',
  'NO_COLOR',
  'NO_UPDATE_NOTIFIER',
  'NPM_CONFIG_REGISTRY',
  // npm itself sets the lowercase form for every `npm test` child.
  'npm_config_registry',
  'NPM_TOKEN',
  'SHELL',
  'SPRAG_CODEX_PANEL',
  'SPRAG_CODEX_PANEL_BINDING',
  'SPRAG_DEBUG',
  'SPRAG_DETACHED_CHILD',
  'SPRAG_DOC2MD_NO_AUTOINSTALL',
  'SPRAG_DOC2MD_PYTHON',
  'SPRAG_DOC2MD_ROW_CAP',
  'SPRAG_EVALS_PRIVATE_NAMES',
  'SPRAG_EVALS_WORK', 'SPRAG_EVALS_WT',
  'SPRAG_ICON',
  'SPRAG_LANG',
  'SPRAG_NO_BAR',
  'SPRAG_NO_CODEX',
  'SPRAG_NO_DELEGATE',
  'SPRAG_NO_DIAG',
  'SPRAG_NO_DOC2MD',
  'SPRAG_NO_HARNESS',
  'SPRAG_NO_INPUT',
  'SPRAG_NO_KOREAN',
  'SPRAG_NO_NOTE',
  'SPRAG_NO_PRESET_SYNC',
  'SPRAG_NO_REQUEST_STORE',
  'SPRAG_NO_ROUTE_SCAN',
  'SPRAG_NO_TEAM_SYNC',
  'SPRAG_NO_TMUX',
  'SPRAG_NO_UPDATE_CHECK',
  'SPRAG_OAUTH_BUDGET',
  'SPRAG_POSTINSTALL',
  'SPRAG_SLACK_CHANNEL_ID',
  'SPRAG_STATUSLINE_BUDGET_MS',
  'SPRAG_SYSTEM_CA',
  'SPRAG_TEAM_ANON_KEY',
  'SPRAG_TEAM_API_URL',
  'SPRAG_TEAM_TOKEN',
  'SPRAG_TOWN_URL',
  'SLACK_BOT_TOKEN',
  'TERMINAL_EMULATOR',
  'TMUX',
  'TMUX_PANE',
  'TYPESAFE_API_KEY',
  'UPLOAD_DEST',
  'UPLOAD_PORT',
  'UPLOAD_TOKEN',
  'XDG_CONFIG_HOME',
  'XDG_STATE_HOME',
  'ZDOTDIR',
];

/**
 * Names that must never be scrubbed, with the reason each one is safe.
 *
 * HOME and USERPROFILE are not read through `process.env` here — homedir()
 * reads them for us — and removing them does not isolate anything: POSIX
 * homedir() falls back to the passwd entry, so a child with no HOME reads the
 * real ~/.claude of whoever ran the suite. Every caller therefore states its
 * own HOME and childEnv() refuses to build an environment without one.
 */
export const NEVER_SCRUBBED = ['HOME', 'USERPROFILE'];

const SCRUBBED_SET = new Set(SCRUBBED);

/**
 * Build the child environment. `overrides.HOME` is required; a value of
 * `undefined` for any other key removes it, which is how a case says "not set"
 * without reaching for `delete` afterwards.
 */
export function childEnv(overrides = {}) {
  if (!overrides.HOME) {
    throw new Error('childEnv({ HOME }) is required: without it the child reads the real home directory');
  }
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!SCRUBBED_SET.has(key)) env[key] = value;
  }
  /* A spawned CLI must never wait on a terminal. Non-TTY stdio already settles
     this, but stating it means a test that does hand the child a TTY cannot
     hang the suite. A caller that is testing the prompt itself overrides it. */
  env.SPRAG_NO_INPUT = '1';
  /* Codex SessionStart kicks a detached route-scan when the scan cache is
     stale, which in a test means a process outliving its temp directory.
     A case testing that spawn overrides it. */
  env.SPRAG_NO_ROUTE_SCAN = '1';
  /* The statusline and the hooks spawn a detached update check when the
     registry answer is stale. Its working directory is the case's temp
     directory, and Windows refuses to remove a directory a live process sits
     in: the 2026-10 CI runs failed every cleanup with EBUSY and then hung. A
     case about the update chip passes `undefined` to let the check run. */
  env.SPRAG_NO_UPDATE_CHECK = '1';
  /* A statusline render with no rate_limits starts a detached usage-credit
     refresh, which reads the real keychain and calls api.anthropic.com. The
     gauge is on by default, so every statusline case would do that. A case
     about that refresh passes `undefined`. */
  env.SPRAG_OAUTH_BUDGET = '0';
  /* A transcript of 4MB or more gets a request-store sidecar in the data
     directory (src/request-store.js). A case whose HOME points at real
     transcripts would write sidecars into the real data directory. A case
     about the store passes `undefined`. */
  env.SPRAG_NO_REQUEST_STORE = '1';
  /* The SessionStart hook compiles and starts the macOS menu bar app, which on
     a Mac with the command line tools is a real detached compile and a real
     window. A case about that passes `undefined`. */
  env.SPRAG_NO_BAR = '1';
  /* Windows resolves the home through USERPROFILE, so a case that names only
     HOME means the same directory on both platforms. */
  env.USERPROFILE = overrides.HOME;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}
