---
name: savings
description: Show what Sprag's delegated runs saved, as totals per model change and a per-run ledger. Use when the user asks how much model delegation has saved, or where the "Routing saved" figure on the statusline comes from.
allowed-tools: Bash(command -v sprag) Bash(sprag route-scan savings) Bash(sprag saved)
---

# Show the savings ledger

Answer in the user's language.

## 1. Check the CLI

Run `command -v sprag`. When it is not found, tell the user to run `/sprag:setup` first and stop.

## 2. Read the ledger

Run `sprag route-scan savings`. It prints the lifetime total with the last 7 and 30 days, the totals per model change (for example Opus to Haiku), and one line per delegated run.

Run `sprag saved` for the period the statusline counts from, the cost of the delegated runs themselves, and the share of spend by model.

## 3. Report

Give the total first, then the two or three model changes that saved the most, then anything that stands out in the per-run lines. Quote the figures as printed and do not round them into a different number.

When the ledger is empty, say that no run has been delegated yet and point to `/sprag:route-scan`.

## How the figure is calculated

A saving is the difference between what the delegated run cost and what the same work would have cost on the session model, including the cache reads and the context that would have piled up in the main session. It is an estimate from the run's own token counts. Do not describe it as the difference between two bills.

`sprag saved reset` and `sprag saved undo` change the counters. Run them only when the user asks.
