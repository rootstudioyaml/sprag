/**
 * subagent-records — read the transcripts of subagent runs a session spawned.
 *
 * Why this exists: rule-health used to be a PROXY. It measured the error rate
 * of episodes the expensive model handled DIRECTLY that merely *looked*
 * delegable by shape — never the outcome of an actual delegation. So a rule
 * could be quietly failing every time it fired and the signal would not move.
 * Claude Code writes each subagent run to its own transcript, which makes the
 * real outcome measurable:
 *
 *   ~/.claude/projects/<munged>/<sessionId>/subagents/agent-<id>.jsonl
 *   ~/.claude/projects/<munged>/<sessionId>/subagents/agent-<id>.meta.json
 *
 * The .jsonl is byte-identical in shape to a main transcript (`isSidechain:
 * true`, assistant entries carrying `message.model` + `message.usage`,
 * tool_result blocks carrying `is_error`), so collectSessionRecords parses it
 * unchanged — including the rejection / self-corrected error filters, which
 * must apply here for the same reason they apply to main sessions.
 *
 * The .meta.json carries `{ agentType, description, toolUseId, spawnDepth }`.
 * `toolUseId` is the join key back to the Task/Agent tool_use block in the
 * parent transcript, which is how a run is attributed to the episode (and
 * therefore the category) that caused it.
 *
 * Everything is best-effort: this layout is a Claude Code internal, so a
 * missing directory, an absent meta file, or an unparseable line degrades to
 * less data, never to a throw. route-scan keeps its proxy signal as fallback.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { join, dirname, basename } from 'node:path';
import { collectSessionRecords, normalizeModelId } from './session-records.js';
import { LONG_PROMPT_THRESHOLD } from './cost.js';
import { transcriptLines } from './transcript-lines.js';
import { EFFORT_RAISE_MARKER } from './delegation-guard.js';

/** Directory holding a session's subagent transcripts (may not exist). */
export function subagentDirFor(sessionPath) {
  return join(dirname(sessionPath), basename(sessionPath, '.jsonl'), 'subagents');
}

async function readMeta(metaPath) {
  try {
    return JSON.parse(await readFile(metaPath, 'utf8'));
  } catch {
    return null;
  }
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b && b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n');
}

/**
 * What the run was told about its effort: whether the delegation guard raised
 * it (the marker line it appends to the prompt), and the level the transcript
 * records on its entries.
 *
 * collectSessionRecords runs with content off for subagent transcripts, since
 * the text of every turn is never needed here, so the prompt is read on its own.
 * Only the head of the file is: the prompt is the first user entry and the first
 * assistant entry carries the effort, so the read stops after a few lines. A
 * transcript that records no effort at all is read to the end, and the
 * substring test keeps those lines from being parsed.
 */
async function readRunEffort(jsonlPath) {
  let raised = null;
  let effort = null;
  try {
    for await (const line of transcriptLines(jsonlPath)) {
      const wantsPrompt = raised === null && line.includes('"type":"user"');
      const wantsEffort = effort === null && line.includes('"effort"');
      if (!wantsPrompt && !wantsEffort) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (effort === null && typeof entry.effort === 'string' && entry.effort) effort = entry.effort;
      if (raised === null && entry.type === 'user' && entry.message) {
        // The guard appends the marker as the prompt's last line, so only a
        // prompt that ends with it was raised. A prompt that merely quotes the
        // line (a delegation about this very feature did) is not one.
        raised = messageText(entry.message.content).trimEnd().endsWith(EFFORT_RAISE_MARKER);
      }
      if (raised !== null && effort !== null) break;
    }
  } catch { /* unreadable here means unreadable above too; report no raise */ }
  return { effortRaised: raised === true, effort };
}

/**
 * A run's model when several appear in one transcript (a harness retry can
 * switch tiers mid-run): the one that produced the most output, since that is
 * what dominates both the bill and the counterfactual.
 */
function primaryModel(byModelOut) {
  let best = null;
  let bestOut = -1;
  for (const [model, out] of byModelOut) {
    if (out > bestOut) { best = model; bestOut = out; }
  }
  return best;
}

/**
 * Aggregate one subagent transcript into a single run record.
 * Returns null when the file carries no billable API call.
 */
export async function collectSubagentRun(jsonlPath) {
  let records;
  try {
    records = await collectSessionRecords(jsonlPath, { includeContent: false });
  } catch {
    return null;
  }
  if (records.length === 0) return null;

  const run = {
    path: jsonlPath,
    agentId: basename(jsonlPath, '.jsonl').replace(/^agent-/, ''),
    agentType: null,
    toolUseId: null,
    spawnDepth: null,
    description: null,
    model: null,
    calls: records.length,
    out: 0,
    input: 0,
    cacheCreation: 0,
    cacheRead: 0,
    ephemeral5m: 0,
    ephemeral1h: 0,
    toolErrors: 0,
    startedAt: null,
    endedAt: null,
    bytes: 0,
    // One entry per API call, in order: the context it carried (ctx), the part
    // of it that was not a cache read (newIn) and what it wrote (out). The
    // net-saving counterfactual re-prices the run call by call from these.
    perCall: records.map((r) => ({
      ctx: r.prompt_tokens || 0,
      newIn: (r.input_tokens || 0) + (r.cache_creation_tokens || 0),
      out: r.completion_tokens || 0,
    })),
    // Size of the last text the run produced, i.e. the report it hands back.
    finalChars: [...records].reverse().find((r) => (r.textChars || 0) > 0)?.textChars ?? 0,
  };
  const byModelOut = new Map();
  for (const r of records) {
    run.out += r.completion_tokens || 0;
    run.input += r.input_tokens || 0;
    run.cacheCreation += r.cache_creation_tokens || 0;
    run.cacheRead += r.cache_read_tokens || 0;
    run.ephemeral5m += r.ephemeral5m || 0;
    run.ephemeral1h += r.ephemeral1h || 0;
    // Haiku 5.5 long-prompt split (see cost.js LONG_PROMPT_THRESHOLD); only
    // present once a request this large exists.
    if ((r.prompt_tokens || 0) > LONG_PROMPT_THRESHOLD) {
      const l = (run.long ||= { input: 0, cacheCreation: 0, cacheRead: 0, ephemeral5m: 0, ephemeral1h: 0, output: 0 });
      l.input += r.input_tokens || 0;
      l.cacheCreation += r.cache_creation_tokens || 0;
      l.cacheRead += r.cache_read_tokens || 0;
      l.ephemeral5m += r.ephemeral5m || 0;
      l.ephemeral1h += r.ephemeral1h || 0;
      l.output += r.completion_tokens || 0;
    }
    run.toolErrors += r.toolErrors || 0;
    const model = normalizeModelId(r.model);
    byModelOut.set(model, (byModelOut.get(model) || 0) + (r.completion_tokens || 0));
    if (r.timestamp) {
      const t = Date.parse(r.timestamp);
      if (Number.isFinite(t)) {
        if (run.startedAt === null || t < run.startedAt) run.startedAt = t;
        if (run.endedAt === null || t > run.endedAt) run.endedAt = t;
      }
    }
  }
  run.model = primaryModel(byModelOut);

  const meta = await readMeta(jsonlPath.replace(/\.jsonl$/, '.meta.json'));
  if (meta) {
    run.agentType = meta.agentType ?? null;
    run.toolUseId = meta.toolUseId ?? null;
    run.spawnDepth = meta.spawnDepth ?? null;
    run.description = meta.description ?? null;
  }
  // A raise is sprag's own doing, so route-scan counts these runs and their
  // cost apart from any rule (see effortRaises there).
  Object.assign(run, await readRunEffort(jsonlPath));
  try {
    run.bytes = (await stat(jsonlPath)).size;
  } catch { /* size only feeds the rescan gate — 0 is a safe under-estimate */ }

  return run;
}

/**
 * All subagent runs a session spawned. Empty array when the session never
 * delegated (the common case) or the directory is unreadable.
 */
export async function collectSubagentRuns(sessionPath) {
  const dir = subagentDirFor(sessionPath);
  let entries;
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const runs = [];
  for (const e of entries) {
    if (!e.endsWith('.jsonl')) continue;
    const run = await collectSubagentRun(join(dir, e));
    if (run) runs.push(run);
  }
  return runs;
}

/**
 * Index a session's runs for attribution: exact join by tool_use id first,
 * with the un-joinable ones kept aside for the timestamp fallback (a run
 * whose .meta.json is missing or predates toolUseId still happened, and
 * dropping it would silently under-count a rule's real error rate).
 *
 * `unjoined` is kept for callers that want only the no-id runs; the fallback
 * itself works off `all` minus whatever the exact pass claimed, because a run
 * CAN carry an id that no parent episode holds (see fallbackRunsForEpisode).
 */
export function indexRuns(runs) {
  const byToolUse = new Map();
  const unjoined = [];
  for (const r of runs) {
    if (r.toolUseId) byToolUse.set(r.toolUseId, r);
    else unjoined.push(r);
  }
  return { byToolUse, unjoined, all: runs };
}

/**
 * Runs attributable to one episode. Exact tool_use ids win; anything left
 * unjoined is matched by start time falling inside the episode's span. `used`
 * is a shared Set of run paths across the session so no run is counted twice
 * (an episode's span can overlap a neighbouring episode's runs).
 */
export function runsForEpisode(index, ep, used) {
  return [...exactRunsForEpisode(index, ep, used), ...fallbackRunsForEpisode(index, ep, used)];
}

/** Runs this episode's own Task calls spawned. No guessing. */
export function exactRunsForEpisode(index, ep, used) {
  const out = [];
  for (const id of ep.delegationToolUseIds || []) {
    const r = index.byToolUse.get(id);
    if (r && !used.has(r.path)) { used.add(r.path); out.push(r); }
  }
  return out;
}

/**
 * Runs that no episode's tool_use ids claimed, matched by start time falling
 * inside this episode's span.
 *
 * The pool is every unclaimed run, not just the ones without a toolUseId. A
 * nested delegation — a subagent spawning its own subagent — records the
 * SIBLING's tool_use id, which appears in no parent transcript and therefore
 * matches nothing. Gating the fallback on "has no toolUseId" made having one
 * disqualify the run from the only path that could still attribute it, so
 * every spawnDepth >= 2 run was dropped forever (measured: 3 of 3 over 14
 * days, ~$3.42 of savings and three runs of rule-health evidence).
 *
 * Run session-wide AFTER every episode's exact join, so a timestamp guess
 * cannot take a run that another episode can prove is its own.
 */
export function fallbackRunsForEpisode(index, ep, used) {
  const out = [];
  if (ep.startedAt === null || ep.endedAt === null) return out;
  for (const r of index.all) {
    if (used.has(r.path) || r.startedAt === null) continue;
    if (r.startedAt >= ep.startedAt && r.startedAt <= ep.endedAt) {
      used.add(r.path);
      out.push(r);
    }
  }
  return out;
}
