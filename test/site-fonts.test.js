/**
 * The font stylesheets must not hold the first paint. assets/tokens.css used to @import them from two
 * other origins, and since it blocks rendering, no page painted until both files had arrived. Every page
 * now links assets/fonts.css, which imports the two, without blocking, on the lines right after its
 * tokens.css link. These tests pin that: no import rule comes back to tokens.css, fonts.css holds the two
 * imports and nothing else, every page carries the exact block from scripts/lib/site-fonts.mjs, and
 * neither address returns as a render-blocking link. The pages under site/docs/ are generated and ignored
 * by git, so they are not read from the checkout: the generator writes them into a temporary directory.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FONT_STYLESHEETS, TOKENS_LINK, fontBlock } from '../scripts/lib/site-fonts.mjs';
import { build } from '../scripts/build-site-docs.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SITE = join(ROOT, 'site');
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

/** Every .html file under dir, leaving out the directory `skip`. */
const htmlFiles = (dir, skip) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
  const p = join(dir, d.name);
  if (d.isDirectory()) return p === skip ? [] : htmlFiles(p, skip);
  return d.name.endsWith('.html') ? [p] : [];
});

const linksTokens = (html) => html.split('\n').some((line) => line.trim() === TOKENS_LINK);

const count = (text, part) => text.split(part).length - 1;

/** The block follows the tokens.css link, and the font files are referred to only from inside it. */
function assertFontBlock(html, name) {
  const block = fontBlock().split('\n');
  const lines = html.split('\n');
  const at = lines.findIndex((line) => line.trim() === TOKENS_LINK);
  assert.notEqual(at, -1, `${name}: no tokens.css link`);
  const next = lines.slice(at + 1, at + 1 + block.length).map((line) => line.trim());
  assert.deepEqual(next, block, `${name}: the font block does not follow the tokens.css link`);
  // once each, as a preload
  for (const href of FONT_STYLESHEETS) assert.equal(count(html, href), 1, `${name}: ${href}`);
  // the non-blocking link and the noscript one
  assert.equal(count(html, '/assets/fonts.css'), 2, `${name}: /assets/fonts.css`);
}

test('tokens.css has no import rule', () => {
  assert.doesNotMatch(read(join(SITE, 'assets', 'tokens.css')), /^\s*@import/m);
});

test('fonts.css imports the two font stylesheets, in order, and has no other rule', () => {
  const rules = read(join(SITE, 'assets', 'fonts.css'))
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  assert.deepEqual(rules, FONT_STYLESHEETS.map((href) => `@import url("${href}");`));
});

test('the font link turns to the screen when it has loaded, and also when an import could not be fetched', () => {
  const link = fontBlock().split('\n').find((line) => line.includes('media="print"'));
  assert.match(link, /onload="this\.media='all'"/);
  // fonts.css imports from two hosts; load never fires when one of them is unreachable
  assert.match(link, /onerror="this\.media='all'"/, 'without it one unreachable font host leaves every web font off');
});

test('every committed page that links tokens.css loads the fonts with the block', () => {
  const pages = htmlFiles(SITE, join(SITE, 'docs'))
    .map((path) => ({ name: relative(ROOT, path), html: read(path) }))
    .filter((page) => linksTokens(page.html));
  assert.ok(pages.length >= 10, `only ${pages.length} pages link tokens.css`);
  for (const { name, html } of pages) assertFontBlock(html, name);
});

test('the docs generator takes the block from site-fonts.mjs', () => {
  const source = read(join(ROOT, 'scripts', 'build-site-docs.mjs'));
  assert.match(source, /^import \{[^}]*\bfontBlock\b[^}]*\} from '\.\/lib\/site-fonts\.mjs';$/m);
});

test('every generated doc page loads the fonts with the block', () => {
  const outDir = mkdtempSync(join(tmpdir(), 'sprag-site-fonts-'));
  try {
    build({ outDir });
    const pages = htmlFiles(outDir);
    assert.ok(pages.length >= 20, `only ${pages.length} pages were generated`);
    for (const path of pages) assertFontBlock(read(path), relative(outDir, path));
  } finally {
    rmSync(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// These pages draw signs and name plates onto a canvas with a font that their old Google Fonts link brings
// (Noto Sans KR). A canvas is painted once with whatever has arrived, so deferring that link could leave
// the fallback font on the scene. Their link stays as it is.
const SCENE_PAGES = ['site/town/index.html', 'site/ops/index.html', 'site/team/index.html'];

test('no page outside the canvas scene pages waits for another host before its first paint', () => {
  const pages = htmlFiles(SITE, join(SITE, 'docs'))
    .map((path) => ({ name: relative(ROOT, path).replaceAll('\\', '/'), html: read(path) }))
    .filter((page) => !SCENE_PAGES.includes(page.name));
  for (const { name, html } of pages) {
    const links = html.replace(/<!--[\s\S]*?-->|<noscript>[\s\S]*?<\/noscript>/g, '').match(/<link\b[^>]*>/g) ?? [];
    for (const link of links) {
      if (!/\brel="stylesheet"/.test(link) || !/fonts\.googleapis\.com|cdn\.jsdelivr\.net/.test(link)) continue;
      assert.match(link, /\bmedia="print"/, `${name}: ${link}`);
      assert.match(link, /\bonload="this\.media='all'"/, `${name}: ${link}`);
      assert.match(link, /\bonerror="this\.media='all'"/, `${name}: ${link}`);
    }
  }
});
