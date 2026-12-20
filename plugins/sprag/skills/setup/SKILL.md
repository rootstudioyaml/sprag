---
name: setup
description: Install the sprag CLI and wire it into Claude Code (hooks, statusline, starter delegation rules). Run once after installing the plugin.
disable-model-invocation: true
allowed-tools: Bash(command -v sprag) Bash(sprag --version) Bash(node --version) Bash(sprag routing status)
---

# Set up Sprag

Sprag is an npm CLI named `sprag-cli`. This plugin carries the commands that drive it and installs nothing by itself. Follow the steps in order and answer in the user's language.

## 1. Check what is already there

Run `command -v sprag`, then `sprag --version` when it is found. Run `node --version`.

- Node.js is missing or older than 20: stop and tell the user that Sprag needs Node.js 20 or later.
- `sprag` is already installed: say which version it is and go to step 4.

## 2. Say what the install changes, then ask

List these for the user before installing anything:

- a global npm package named `sprag-cli`
- hooks and a statusline entry in `~/.claude/settings.json`
- starter delegation rules, subagent definitions and one skill under `~/.claude/`
- five harness principles added to `~/.claude/CLAUDE.md`, with a backup of the file written first
- the same setup for Codex when Codex is installed

Say how to undo it: `sprag uninstall` removes the hooks, the statusline entry, the skill and the subagent definitions, and `sprag harness uninit --global` takes the harness principles out of `CLAUDE.md`. A user who does not want the principles at all can say so now, and the install then runs as `SPRAG_NO_HARNESS=1 npm i -g sprag-cli`.

Say what it reads: the analysis runs on the local session logs only, with no extra model calls and no API key, and the free CLI needs no account.

Do not install until the user says yes.

## 3. Install

Run `npm i -g sprag-cli`. The package's install script runs the setup and prints one line per item.

- The output says `setup skipped`, or it has no setup lines (pnpm and bun skip install scripts): run `sprag install`.
- The statusline line says `skipped` because another statusline is already configured: with no terminal attached the install keeps the user's own statusline. Tell the user the two ways forward and let them choose. They can run `sprag install` in their own terminal to pick merge, replace or keep, or you can run `sprag install --force` to replace theirs. Run `--force` only when they ask for it.
- npm fails with a permission error: show the error and suggest a Node version manager or a user-level npm prefix. Do not retry with `sudo`.

## 4. Verify and hand over

Run `sprag routing status` and show the result. Then tell the user:

- a new Claude Code session loads the hooks and the statusline
- `/sprag:route-scan` lists the recurring requests that could go to a cheaper subagent
- `/sprag:savings` shows what the delegated runs have saved so far
- the documentation is at https://sprag.io/docs/
