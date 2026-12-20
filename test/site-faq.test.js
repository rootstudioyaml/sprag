import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(ROOT, 'site', 'index.html'), 'utf8');

const strip = (s) => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

function ldNodes() {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  return blocks.flatMap((b) => (Array.isArray(b['@graph']) ? b['@graph'] : [b]));
}

test('home FAQ JSON-LD matches the visible English FAQ in text and order', () => {
  const questions = [...html.matchAll(/<summary data-k="fq\.q(\d+)">([\s\S]*?)<\/summary>/g)].map((m) => strip(m[2]));
  const answers = [...html.matchAll(/<p data-k="fq\.a(\d+)">([\s\S]*?)<\/p>/g)].map((m) => strip(m[2]));
  assert.equal(questions.length, 5);
  assert.equal(answers.length, 5);

  const faq = ldNodes().filter((n) => n['@type'] === 'FAQPage');
  assert.equal(faq.length, 1);
  const entity = faq[0].mainEntity;
  assert.equal(entity.length, 5);
  assert.deepEqual(entity.map((q) => q['@type']), Array(5).fill('Question'));
  assert.deepEqual(entity.map((q) => q.name), questions);
  assert.deepEqual(entity.map((q) => q.acceptedAnswer.text), answers);
  assert.deepEqual(entity.map((q) => q.acceptedAnswer['@type']), Array(5).fill('Answer'));
});
