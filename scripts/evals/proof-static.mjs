#!/usr/bin/env node
/**
 * Static text for the /proof/ page.
 *
 * AI search crawlers (GPTBot, ClaudeBot, PerplexityBot) do not run JavaScript,
 * and site/proof/proof.js draws the whole page. This module turns banner.json
 * and data.json into a plain HTML summary plus Dataset JSON-LD, and writes both
 * into site/proof/index.html between marker comments.
 *
 *   node scripts/evals/proof-static.mjs   rewrite site/proof/index.html in place
 *
 * scripts/evals/build.mjs calls applyProofStatic() after it writes the JSON, so
 * `npm run evals:build` keeps the page and the data in step.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SUMMARY_START = '<!-- proof-summary:start -->';
export const SUMMARY_END = '<!-- proof-summary:end -->';
export const LD_START = '<!-- proof-ld:start -->';
export const LD_END = '<!-- proof-ld:end -->';

const PROOF_PAGE_URL = 'https://sprag.io/proof/';
const INTRO = 'Sprag Proof Lab replays real Claude Code requests twice, once done by the main Opus session itself and once handed off by Sprag to the model and effort that fits, then grades the answers without knowing which run produced them.';

// Same formula as site/proof/proof.js implSum(): the draft handed to Sonnet
// against Opus doing it, summed over the rounds that have both rows (implLarge
// sonnet-next and implSpec sonnet-high, each against opus-direct).
// test/proof-static.test.js recomputes it independently to catch drift.
function implTotals(data) {
  const bulk = data && data.bulk;
  if (!bulk) return null;
  const sum = { n: 0, s: { usd: 0, pass: 0 }, b: { usd: 0, pass: 0 } };
  for (const [round, arm] of [[bulk.implLarge, 'sonnet-next'], [bulk.implSpec, 'sonnet-high']]) {
    if (!(round && round.n && round.conditions && round.conditions.length)) continue;
    const by = {};
    for (const c of round.conditions) by[c.id] = c;
    const sc = by[arm];
    const bc = by['opus-direct'];
    if (!sc || !bc) continue;
    sum.n += round.n;
    for (const [key, c] of [['s', sc], ['b', bc]]) {
      const tt = round.tests && round.tests[c.id];
      sum[key].usd += c.usd;
      sum[key].pass += tt ? tt.pass : 0;
    }
  }
  return sum.n && sum.b.usd ? sum : null;
}

/** Numbers behind the static summary, taken from banner.json and data.json. */
export function proofFacts({ banner, data } = {}) {
  const d = data && data.doc2md;
  const docs = d && d.n
    ? { n: d.n, pct: d.pct, baseline: d.baseline, tokens: d.tokens, since: d.since, until: d.until }
    : null;

  const sum = implTotals(data);
  const code = sum
    ? { n: sum.n, pct: Math.round((1 - sum.s.usd / sum.b.usd) * 100), sPass: sum.s.pass, bPass: sum.b.pass }
    : null;

  const h = banner && banner.handed;
  const lookups = h
    ? { n: h.n, ok: h.ok, partial: h.partial, fail: h.fail, savedPct: h.savedPct, pickUsd: h.pickUsd, opusUsd: h.opusUsd }
    : null;

  const all = banner && typeof banner.n === 'number'
    ? { n: banner.n, savedPct: banner.savedPct, ok: banner.ok, opusOk: banner.opusOk, kept: banner.kept ? banner.kept.n : 0 }
    : null;

  return { docs, code, lookups, all };
}

const int = (v) => Number(v).toLocaleString('en-US');
const usd = (v) => Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The visible HTML summary. A fact that is null drops its list item. */
export function renderProofSummary(facts) {
  const { docs, code, lookups, all } = facts;
  const items = [];
  if (docs) {
    items.push(`Document reading: converting ${int(docs.n)} real documents (pptx, docx, pdf and others) to Markdown before the model read them cut the tokens by ${docs.pct}%, from ${int(docs.baseline)} to ${int(docs.tokens)}.`);
  }
  if (code) {
    items.push(`Code writing: across ${int(code.n)} implementations, handing the code to a Sonnet worker cost ${code.pct}% less than Opus writing it. Tests passed in ${int(code.sPass)} of the handed-off runs and in ${int(code.bPass)} when Opus wrote the code itself.`);
  }
  if (lookups && all) {
    items.push(`Lookups and command runs: Sprag handed off ${int(lookups.n)} of ${int(all.n)} replayed jobs. Those ${int(lookups.n)} cost ${lookups.savedPct}% less ($${usd(lookups.pickUsd)} against $${usd(lookups.opusUsd)} on Opus); ${int(lookups.ok)} answers were used as they came back, ${int(lookups.partial)} were incomplete and ${int(lookups.fail)} were wrong.`);
  }
  if (all) {
    items.push(`All ${int(all.n)} jobs together cost ${all.savedPct}% less with Sprag. ${int(all.ok)} answers were usable as they were, against ${int(all.opusOk)} when the main session did everything itself.`);
  }
  return [
    '<div class="static-summary" id="static-summary">',
    `  <p>${INTRO}</p>`,
    '  <ul>',
    ...items.map((t) => `    <li>${t}</li>`),
    '  </ul>',
    '</div>',
  ].join('\n');
}

/** Dataset JSON-LD as a string, two-space indent. */
export function renderProofJsonLd(facts) {
  const { docs, code, lookups, all } = facts;
  const measured = [];
  const add = (name, value, unitText) => measured.push({ '@type': 'PropertyValue', name, value, unitText });
  if (docs) add('Token reduction from converting documents to Markdown', docs.pct, 'percent');
  if (code) add('Cost reduction on handed-off code writing', code.pct, 'percent');
  if (lookups) add('Cost reduction on handed-off lookups and command runs', lookups.savedPct, 'percent');
  if (all) add('Jobs replayed', all.n, 'jobs');
  if (lookups) add('Handed-off answers used as returned', lookups.ok, 'jobs');
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: 'Sprag Proof Lab replay results',
    description: INTRO,
    url: PROOF_PAGE_URL,
    creator: { '@type': 'Organization', name: 'Sprag', url: 'https://sprag.io/' },
    license: 'https://www.apache.org/licenses/LICENSE-2.0',
    variableMeasured: measured,
  };
  // "<" never appears in the data today; escaping it keeps a future "</script>" from closing the block.
  return JSON.stringify(ld, null, 2).replace(/</g, '\\u003c');
}

function between(html, start, end, body) {
  const i = html.indexOf(start);
  const j = html.indexOf(end);
  if (i < 0 || j < 0 || j < i) throw new Error(`proof-static: markers ${start} and ${end} not found in index.html`);
  return html.slice(0, i + start.length) + body + html.slice(j);
}

/** Rewrite the summary and JSON-LD blocks of site/proof/index.html. */
export function applyProofStatic(html, facts) {
  const summary = renderProofSummary(facts).split('\n').map((l) => `    ${l}`).join('\n');
  let out = between(html, SUMMARY_START, SUMMARY_END, `\n${summary}\n    `);
  out = between(out, LD_START, LD_END, `\n<script type="application/ld+json">\n${renderProofJsonLd(facts)}\n</script>\n`);
  return out;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const PROOF_DIR = join(HERE, '..', '..', 'site', 'proof');

function main() {
  const read = (name) => JSON.parse(readFileSync(join(PROOF_DIR, name), 'utf8'));
  const facts = proofFacts({ banner: read('banner.json'), data: read('data.json') });
  const indexPath = join(PROOF_DIR, 'index.html');
  const current = readFileSync(indexPath, 'utf8');
  const next = applyProofStatic(current, facts);
  if (next === current) {
    console.log('proof-static: site/proof/index.html is up to date');
    return;
  }
  writeFileSync(indexPath, next);
  console.log('proof-static: rewrote site/proof/index.html');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
