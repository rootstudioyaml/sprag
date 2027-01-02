/**
 * The replay lab's figures on the home page's first screen are copies of site/proof/banner.json and
 * evals/summary.json, so that a reader without scripts sees real numbers. The same values sit in three
 * places: the static markup, the script's default object and the sentences the script writes over the
 * markup. These tests fail when any copy drifts from the source data or from the others.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const home = read('site/index.html');
const banner = JSON.parse(read('site/proof/banner.json'));
const evals = new Map(JSON.parse(read('evals/summary.json')).items.map((item) => [String(item.id), item]));

const FIGURES = 'the first screen\'s static figures must match site/proof/banner.json; update the markup and the script default together';

/** The text right inside the one element carrying this id. */
function textOf(id) {
  const found = [...home.matchAll(new RegExp(` id="${id}"[^>]*>([^<]*)<`, 'g'))];
  assert.equal(found.length, 1, `site/index.html needs exactly one element with id="${id}"`);
  return found[0][1];
}

const { n, handed, kept, fail, partial, savedPct } = banner;
const STATIC = {
  'hp-n': `${n} real delegations, replayed`,
  'hp-hp': `${handed.savedPct}%`,
  'hp-main': `less spent on the ${handed.n} jobs Sprag handed off`,
  'hp-f-l': `wrong answers (${partial} partial)`,
  'hp-f': `${fail}`,
  'hp-sp-l': `across all ${n}, kept work included`,
  'hp-sp': `${savedPct}% less`,
  'hc-h': `Four of the ${handed.n} jobs Sprag handed off`,
  'hc-kept': `The other ${kept.n} of the ${n} stayed on the model you chose.`,
};

test('the static figures on the first screen are the ones in banner.json', () => {
  for (const [id, expected] of Object.entries(STATIC)) {
    assert.equal(textOf(id), expected, `#${id}: ${FIGURES}`);
  }
});

test('the script starts from the same figures and takes the fetched ones', () => {
  const found = home.match(/var D = \{([^}]*)\};/);
  assert.ok(found, 'the script keeps its default figures in var D');
  const defaults = Object.fromEntries(found[1].split(',').map((pair) => {
    const [key, value] = pair.split(':').map((part) => part.trim());
    return [key, Number(value)];
  }));
  assert.deepEqual(defaults, { n, hn: handed.n, hp: handed.savedPct, sp: savedPct, f: fail, p: partial, k: kept.n }, FIGURES);
  assert.ok(home.includes('D = { n: d.n, hn: d.handed.n, hp: d.handed.savedPct, sp: d.savedPct, f: d.fail, p: d.partial, k: d.kept.n }'),
    'the fetched banner.json must fill the same seven fields');
});

test('the sentences the script writes match the static markup, and switch to Korean', () => {
  const bodies = [...home.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).filter((b) => b.includes('window.__fillLab = '));
  assert.equal(bodies.length, 1, 'one script defines window.__fillLab');

  const nodes = new Map();
  const document = {
    documentElement: { lang: 'en' },
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, { textContent: '' });
      return nodes.get(id);
    },
  };
  // the fetch fails, so the script writes its own defaults
  const window = {};
  vm.runInNewContext(bodies[0], { document, window, fetch: () => Promise.reject(new Error('offline')) });
  const written = (id) => String(document.getElementById(id).textContent);

  window.__fillLab();
  for (const id of [...Object.keys(STATIC), 'hp-go']) {
    assert.equal(written(id), textOf(id), `#${id}: the sentence in the script must equal the static markup`);
  }

  document.documentElement.lang = 'ko';
  window.__fillLab();
  for (const id of Object.keys(STATIC)) {
    // two of them are bare figures, the same in either language
    if (id === 'hp-hp' || id === 'hp-f') assert.equal(written(id), STATIC[id], `#${id} is a figure`);
    else assert.match(written(id), /[가-힣]/, `#${id} needs a Korean sentence in the script`);
  }
});

test('the four replayed cases match evals/summary.json', () => {
  const rows = [...home.matchAll(/<li class="hc-in"[\s\S]*?<\/li>/g)].map((m) => m[0]);
  assert.equal(rows.length, 4, 'the first screen shows four cases');
  const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  ['404', '0', '4', '119'].forEach((id, index) => {
    const i = index + 1;
    const row = rows[index];
    const item = evals.get(id);
    assert.ok(item, `evals/summary.json has item ${id}`);
    const fix = `case ${i} must match item ${id} of evals/summary.json; update the row in site/index.html`;

    assert.ok(row.includes(`data-k="hc.k.${item.kind}"`), `${fix} (kind)`);
    assert.ok(row.includes(`data-k="hc.t${i}">${escape(item.title.en)}<`), `${fix} (English title)`);
    assert.ok(row.includes(item.recommendedLabel), `${fix} (model label)`);
    assert.ok(row.includes(`&minus;${Math.round(item.savingsPct)}%`), `${fix} (percentage)`);
    for (const [pattern, source] of [[/Opus <\/span>\$(\d+\.\d{2,3})</, item.baselineUsd], [/class="hc-c">\$(\d+\.\d{2,3})</, item.recommendedUsd]]) {
      const shown = row.match(pattern);
      assert.ok(shown, `${fix} (a price is missing)`);
      const half = 0.5 * 10 ** -shown[1].split('.')[1].length;
      assert.ok(Math.abs(Number(shown[1]) - source) <= half + 1e-12, `${fix} ($${shown[1]} is not ${source} rounded)`);
    }
    assert.ok(home.includes(`'hc.t${i}':${JSON.stringify(escape(item.title.ko))}`), `${fix} (Korean title in the KO dictionary)`);
  });
});

test('the statusline sample sits inside the install section, between its markers', () => {
  // scripts/site-statusline.mjs finds these markers and rewrites what is between them
  const start = '<!-- statusline-sample:hero:start -->';
  const end = '<!-- statusline-sample:hero:end -->';
  assert.equal(home.split(start).length, 2, `exactly one ${start}`);
  assert.equal(home.split(end).length, 2, `exactly one ${end}`);
  const figure = home.indexOf('<figure class="sl-panel in-setup"');
  assert.ok(figure >= 0, 'the sample figure has the in-setup class');
  const close = home.indexOf('</figure>', figure);
  assert.ok(figure < home.indexOf(start) && home.indexOf(start) < home.indexOf(end) && home.indexOf(end) < close,
    'both markers stay inside the statusline figure, start before end');
});
