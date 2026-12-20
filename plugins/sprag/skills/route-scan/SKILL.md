---
name: route-scan
description: Find the recurring Claude Code requests an expensive model keeps handling (lookups, status checks, build and test runs) and propose rules that send them to a cheaper subagent. Use when the user asks which work could run on Haiku or Sonnet, or how to cut Opus spend without switching the session model.
allowed-tools: Bash(command -v sprag) Bash(sprag route-scan) Bash(sprag route-scan rules) Bash(sprag routing status)
---

# Find delegation candidates

Answer in the user's language.

## 1. Check the CLI

Run `command -v sprag`. When it is not found, tell the user to run `/sprag:setup` first and stop.

## 2. Scan

Run `sprag route-scan`. The scan reads the local Claude Code session logs of the last 14 days. It makes no model calls and costs no tokens, and the result is cached for 24 hours.

The output lists candidates by tier:

- **T2, Haiku**: lookups, questions about a pasted screen or log, simple command runs. These had no errors and almost no file changes.
- **T1, Sonnet**: build pipelines and status checks with few file changes and at most one error.
- **T0, stays on the session model**: requests with repeated errors, heavy file changes, or design and analysis.

## 3. Explain the candidates

For each candidate, say what the request type is, how often it recurred, and which model it would move to. Keep the labels from the output (`R1`, `R2`) so the user can refer to them.

When there are no candidates, say so. Either nothing recurred three times or the recurring work is already covered by a rule. `sprag route-scan rules` lists the rules that exist.

## 4. Promote only what the user picks

A candidate becomes a rule with `sprag harness promote R1 --project` or `sprag harness promote R1 --global`. Ask the user which candidates they want and which scope, then run the command for each one. Do not promote a candidate the user did not pick.

`sprag route-scan dismiss <N>` hides a candidate the user does not want.

## What a rule does

A rule tells the main session to hand that request type to a subagent pinned to a model and an effort. The main session keeps its own model and its prompt cache. Each delegated run writes the price difference to a ledger, which `/sprag:savings` shows.

The replayed cases behind the tier criteria are at https://sprag.io/proof/.
