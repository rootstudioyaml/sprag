import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  proofFacts, renderProofSummary, renderProofJsonLd, applyProofStatic,
} from '../scripts/evals/proof-static.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PROOF = join(ROOT, 'site', 'proof');
const read = (name) => readFileSync(join(PROOF, name), 'utf8');
const banner = JSON.parse(read('banner.json'));
const data = JSON.parse(read('data.json'));
const indexHtml = read('index.html');

const ldBlock = (html) => JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);

test('site/proof/index.html is in step with banner.json and data.json', () => {
  const facts = proofFacts({ banner, data });
  assert.equal(applyProofStatic(indexHtml, facts), indexHtml, 'run `npm run evals:build` to refresh the static summary');
});

test('the static HTML carries the headline numbers without running proof.js', () => {
  assert.match(indexHtml, /cut the tokens by 89%/);
  assert.match(indexHtml, /cost 56% less/);
  assert.match(indexHtml, /<p class="lede lede-h" id="h1n">The same work for less\. Measured by running real jobs again\.<\/p>/);
});

test('proofFacts code figures match an independent implSum calculation', () => {
  // Same arms and formula as site/proof/proof.js implSum() and renderBanner().
  let n = 0;
  const s = { usd: 0, pass: 0 };
  const b = { usd: 0, pass: 0 };
  for (const [key, arm] of [['implLarge', 'sonnet-next'], ['implSpec', 'sonnet-high']]) {
    const r = data.bulk[key];
    const sc = r.conditions.find((c) => c.id === arm);
    const bc = r.conditions.find((c) => c.id === 'opus-direct');
    n += r.n;
    s.usd += sc.usd; s.pass += r.tests[arm].pass;
    b.usd += bc.usd; b.pass += r.tests['opus-direct'].pass;
  }
  const { code } = proofFacts({ banner, data });
  assert.equal(code.n, n);
  assert.equal(code.pct, Math.round((1 - s.usd / b.usd) * 100));
  assert.equal(code.sPass, s.pass);
  assert.equal(code.bPass, b.pass);
});

test('proofFacts reads docs, lookups and totals from the two files', () => {
  const f = proofFacts({ banner, data });
  assert.deepEqual(f.docs, {
    n: data.doc2md.n, pct: data.doc2md.pct, baseline: data.doc2md.baseline,
    tokens: data.doc2md.tokens, since: data.doc2md.since, until: data.doc2md.until,
  });
  const h = banner.handed;
  assert.deepEqual(f.lookups, { n: h.n, ok: h.ok, partial: h.partial, fail: h.fail, savedPct: h.savedPct, pickUsd: h.pickUsd, opusUsd: h.opusUsd });
  assert.deepEqual(f.all, { n: banner.n, savedPct: banner.savedPct, ok: banner.ok, opusOk: banner.opusOk, kept: banner.kept.n });
});

test('missing sources are null and drop their list items and measured values', () => {
  const none = proofFacts({ banner: {}, data: {} });
  assert.deepEqual(none, { docs: null, code: null, lookups: null, all: null });
  const noDocs = proofFacts({ banner, data: { ...data, doc2md: undefined } });
  assert.equal(noDocs.docs, null);
  assert.equal(proofFacts({ banner, data: { doc2md: { n: 0 } } }).docs, null);

  const full = renderProofSummary(proofFacts({ banner, data }));
  assert.equal((full.match(/<li>/g) || []).length, 4);

  const facts = proofFacts({ banner, data });
  facts.docs = null;
  facts.code = null;
  const partial = renderProofSummary(facts);
  assert.doesNotMatch(partial, /Document reading/);
  assert.doesNotMatch(partial, /Code writing/);
  assert.match(partial, /Lookups and command runs/);
  assert.equal((partial.match(/<li>/g) || []).length, 2);
  const names = ldBlock(`<script type="application/ld+json">${renderProofJsonLd(facts)}</script>`).variableMeasured.map((v) => v.name);
  assert.deepEqual(names, [
    'Cost reduction on handed-off lookups and command runs',
    'Jobs replayed',
    'Handed-off answers used as returned',
  ]);

  facts.lookups = null;
  assert.doesNotMatch(renderProofSummary(facts), /Lookups and command runs/);
  const rest = JSON.parse(renderProofJsonLd(facts)).variableMeasured.map((v) => v.name);
  assert.deepEqual(rest, ['Jobs replayed']);
});

test('summary numbers use thousands separators and keep dollar amounts literal', () => {
  const html = renderProofSummary(proofFacts({ banner, data }));
  assert.match(html, /from 1,107,110 to 125,153/);
  assert.match(html, /\$10\.27 against \$23\.43 on Opus/);
});

test('the JSON-LD block parses and describes a Dataset', () => {
  const ld = ldBlock(indexHtml);
  assert.equal(ld['@context'], 'https://schema.org');
  assert.equal(ld['@type'], 'Dataset');
  assert.equal(ld.url, 'https://sprag.io/proof/');
  assert.equal(ld.variableMeasured.length, 5);
  for (const v of ld.variableMeasured) {
    assert.equal(v['@type'], 'PropertyValue');
    assert.equal(typeof v.value, 'number');
  }
  assert.doesNotThrow(() => JSON.parse(renderProofJsonLd(proofFacts({ banner, data }))));
});

test('applyProofStatic throws when a marker is missing and keeps dollar signs literal', () => {
  const facts = proofFacts({ banner, data });
  assert.throws(() => applyProofStatic('<html></html>', facts), /markers/);
  assert.throws(() => applyProofStatic(indexHtml.replace('<!-- proof-ld:end -->', ''), facts), /markers/);
  assert.match(applyProofStatic(indexHtml, facts), /\$10\.27 against \$23\.43/);
});

test('proof.js hides the static summary once the result tiles are drawn', () => {
  const js = read('proof.js');
  assert.match(js, /\$\('static-summary'\)/);
  assert.match(js, /ss\.hidden = st\.children\.length > 0/);
  assert.match(indexHtml, /proof\.js\?v=28/);
});
