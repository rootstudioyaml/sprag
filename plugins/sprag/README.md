# Sprag plugin for Claude Code

[Sprag](https://sprag.io) sends Claude Code lookups, status checks and test runs to cheaper subagents. The rules come from your own session logs, you approve each one, and every delegated run writes what it saved to a ledger.

This plugin carries three commands for the `sprag-cli` npm package. It installs nothing by itself: `/sprag:setup` shows what the install changes and asks before it runs.

## Install

```bash
claude plugin marketplace add rootstudioyaml/sprag --sparse .claude-plugin plugins
claude plugin install sprag@sprag
```

`--sparse` fetches the two plugin directories only, about 1 MB on disk. Without it the command clones the whole repository, which also holds the website and its videos, and leaves about 190 MB on disk.

Then, in a Claude Code session:

```
/sprag:setup
```

## Commands

| Command | What it does |
| :- | :- |
| `/sprag:setup` | Installs `sprag-cli` with npm and wires up the hooks, the statusline and the starter rules. Lists every change first and waits for your answer. |
| `/sprag:route-scan` | Reads your local session logs and lists the recurring requests that could run on Haiku or Sonnet. No model calls. A candidate becomes a rule only when you pick it. |
| `/sprag:savings` | Shows what the delegated runs saved: totals per model change and one line per run. |

Claude can also start `route-scan` and `savings` by itself when you ask about delegation or savings. `setup` runs only when you type it.

## What the plugin does not do

- It has no hooks and no MCP server. A session carries the short skill descriptions, about 170 tokens by `claude plugin details sprag`, and nothing else until a command runs.
- It does not switch the model of your main session. Delegated work runs in subagents, so the main session keeps its prompt cache.
- It sends nothing anywhere. The CLI's analysis reads local logs only. [What Sprag sends](https://github.com/rootstudioyaml/sprag/blob/main/docs/DATA.md) lists what the paid team plans upload.

## Without the plugin

The plugin is a front door to the CLI. `npm i -g sprag-cli` gives you the same setup, and every command above is a `sprag` subcommand.

## Remove

```bash
claude plugin uninstall sprag@sprag
sprag uninstall                 # hooks, statusline, skill, subagent definitions
sprag harness uninit --global   # the harness principles in ~/.claude/CLAUDE.md
npm rm -g sprag-cli
```

Requires Node.js 20 or later. Apache-2.0.
