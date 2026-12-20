# Route Claude Code subagents to cheaper models

[← README](../README.md) · [한국어](./GUIDE-SUBAGENT-ROUTING.ko.md)

Claude Code can run a lookup, a test run or a file search on Haiku or Sonnet while the main session stays on Opus. There are four ways to make that happen without choosing a model by hand each time: set a model on each subagent, put a proxy in front of Claude Code that picks a model per request, add a hook that classifies every subagent spawn, or let a tool write delegation rules from your own session history. They differ in who decides the model, whether the main session keeps its prompt cache, and how you find out that the cheaper answer was wrong.

## The short answer by setup

- **You have two or three repeat chores and want no new tool.** Give those subagents a fixed model in their definition file. See option 1.
- **You want models from other providers, or local models, behind Claude Code.** Use a proxy router such as claude-code-router. Sprag does not do this.
- **You want every subagent spawn sized from the first session, with nothing to configure.** Use a spawn classifier such as Nadir Route. See option 3.
- **You want rules you can read and remove, measured on your own history, with no per-request call to a service.** Use Sprag. See option 4.
- **You are on a Pro or Max subscription and keep hitting the 5-hour window.** Delegation keeps exploration tokens out of the main context, so the window fills more slowly. Sprag also delegates more as a window fills: as usual below 70%, when in doubt from 70%, and multi-step work too from 90%.
- **Your team shares a gateway budget.** Sprag reads a LiteLLM budget the same way it reads the subscription windows, and Pro and Enterprise give every machine the same approved rules.

## Option 1: set the model in the subagent definition

A subagent file in `.claude/agents/` takes a `model` field. A subagent defined with `model: haiku` always runs on Haiku, and the main session's model and cache are untouched.

The choice is made once per subagent, not per task. A search agent pinned to Haiku gets the hard searches too, and nothing reports when the cheap model returned a wrong answer.

## Option 2: a proxy that picks a model per request

[claude-code-router](https://github.com/musistudio/claude-code-router) sits between Claude Code and the model providers. Its README describes connecting Claude Code and other agents to the providers you choose, then routing, failing over and observing every request from one app. A proxy is the right tool when the goal is another provider or a local model.

The cost to watch is the prompt cache. Caches are kept per model, so when the model serving the main conversation changes from one turn to the next, the new model reads the whole history at full input price. Past roughly 20k tokens of history, one switch can cost more than the cheaper model saves. The arithmetic is in [why realtime routing can cost more](./NOT-A-ROUTER.md).

## Option 3: a hook that classifies each spawn

[Nadir Route](https://github.com/NadirRouter/nadir-route-plugin) is a Claude Code plugin. Its README describes a `PreToolUse` hook on the `Agent` tool that asks Nadir's hosted decision API which model the task needs and rewrites the `model` of the spawn. A second hook on the user's prompt asks Claude to delegate when a cheaper tier would do. The main thread keeps its model and its warm cache, and decisions are written to a local log.

This works from the first session with no rules to write. What you take on is a call to a hosted service for each decision, and a model choice that comes from that service's classifier.

## Option 4: rules written from your own session logs

Sprag reads the Claude Code sessions already on your machine and makes no LLM call to do it. `sprag route-scan` finds the request types you repeat, checks which of them a cheaper tier handled without errors, and proposes a delegation rule for each. Approved rules load at the start of every session, and the main model spawns a subagent on the named tier when a request matches.

- **The rules go up as well as down.** A lookup goes to Haiku. Work that ends in a judgement stays on the main model or moves to higher effort, because a cheaper run would miss quietly.
- **The main session is never switched.** Only subagents run on other models, so the main cache stays warm.
- **Every delegation is visible.** The statusline shows where each delegated job went, `sprag route-scan savings` lists what each one saved, and `sprag routing off` turns all of it off.
- **The evidence is public.** In the [Proof Lab](https://sprag.io/proof/) replays, Sprag handed off 34 of 68 real jobs. Those 34 cost 56% less than Opus doing them, 31 answers were used as they came back, 3 were incomplete and none was wrong.

The limits are these. Whether a request is delegated is decided by the main model reading the rules, so a matching rule can go unused on a given turn. Rules specific to your work need some session history before `route-scan` can propose them; the presets installed on day one cover lookups, status checks and command runs. Sprag does not route to other providers.

```bash
npm i -g sprag-cli
sprag route-scan          # find delegation candidates in your own history
sprag route-scan rules    # list the rules, rm <N> removes one
sprag route-scan savings  # what each delegated run saved
```

Sprag also installs as a Claude Code plugin. The plugin adds `/sprag:setup`, `/sprag:route-scan` and `/sprag:savings`, and `/sprag:setup` runs the npm install above after listing what it changes.

```bash
claude plugin marketplace add rootstudioyaml/sprag --sparse .claude-plugin plugins
claude plugin install sprag@sprag
```

## The four options side by side

| | Who decides the model | Main session cache | Where the decision runs | How you check it worked |
|---|---|---|---|---|
| Subagent `model` field | You, once per subagent | Kept | Local | Nothing built in |
| Proxy router (claude-code-router) | Router configuration, per request | Lost when the main conversation's model changes | Local proxy | Request logs |
| Spawn classifier (Nadir Route) | A hosted classifier, per spawn | Kept | Hook plus hosted API | Local route log |
| Sprag | Rules from your own logs, readable and removable | Kept | Local, no LLM call | Savings ledger and public replays |

## Questions people ask

### Does switching Claude Code to Haiku mid-session save money?

Often it does not. The prompt cache is kept per model, so the first Haiku turn re-reads the conversation uncached. Delegating the task to a Haiku subagent leaves the main session's cache in place and still runs the work at Haiku prices.

### Which work is safe to send to a cheaper model?

Work whose mistakes are loud. If a build, a test or an exit code would catch a wrong answer, a cheaper tier is safe. Diagnosis, security review and design fail quietly, so they stay on the strongest model.

### Is Sprag a model router?

Not in the proxy sense. Sprag never sits between Claude Code and the API and never changes the main session's model. It writes rules that tell the main model which subagent tier fits a request, and it reports what each delegated run cost.

Related: [route-scan in detail](./ROUTE_SCAN.md) · [Reduce Claude Code token usage](./GUIDE-REDUCE-TOKENS.md) · [Sprag vs usage trackers](./COMPARE.md)
