/**
 * The home page's first screen must not wait for a script. Its headline used to stay hidden until
 * assets/scroll-story.js (deferred, behind a CDN script) split it into words, and the lines under it
 * until the same script added a class. Now the words are split in the markup and in the Korean
 * dictionary, and the entrance is CSS animation. These tests pin the pieces that have to agree:
 * the split markup with what scroll-story.js would produce (the headline is two lines, each in a
 * .h-ln, with the words numbered across both), the language chosen in the head with the one chosen
 * at the end of the document, and the entrance with no script-added class. The paragraph under the
 * headline only rises and is never transparent: it is the largest text on the first screen, and
 * Chrome does not count transparent text as painted until the web font swaps in.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(ROOT + p, 'utf8').replace(/\r\n/g, '\n');
const home = read('site/index.html');
const story = read('site/assets/scroll-story.js');

/** A headline broken into lines: each line in a .h-ln, words numbered across the whole heading. */
function splitLines(lines) {
  let i = 0;
  return lines.map((line) => '<span class="h-ln">' + line.split(' ').map((w) => `<span class="w"><span style="--i:${i++}">${w}</span></span>`).join(' ') + '</span>').join(' ');
}
const plain = (markup) => markup.replace(/<[^>]*>/g, '');
/** The text of each .h-ln in a headline's markup. */
const linesOf = (markup) => markup.split('<span class="h-ln">').slice(1).map((part) => plain(part).trim());

const h1 = home.match(/<h1 id="intro-h"([^>]*)>([\s\S]*?)<\/h1>/);
const koH1 = home.match(/^\s*'hero\.h1':'(.*)',$/m);

test('the headline is split in the markup, in the shape scroll-story.js writes', () => {
  assert.ok(h1, 'the intro headline is there');
  assert.match(h1[1], /\bdata-split\b/);
  assert.match(h1[1], /class="is-split"/, 'is-split keeps tokens.css from hiding it until a script runs');
  assert.doesNotMatch(h1[1], /data-h=/);
  assert.equal(h1[2], splitLines(linesOf(h1[2])), 'every word is wrapped and numbered from 0 across both lines, with real spaces between');
  assert.equal(linesOf(h1[2]).length, 2);
  assert.match(home, /\.intro h1 \.h-ln\{display:block;text-wrap:balance\}/, 'each sentence takes its own line');
  // split() leaves a heading alone once it holds a .w, so the script never rewrites this one
  assert.match(story, /if \(el\.querySelector\('\.w'\)\) return;/);
  assert.match(story, /w\.className = 'w'; s\.textContent = p; s\.style\.setProperty\('--i', i\+\+\);/);
});

test('the Korean headline in the dictionary is split the same way', () => {
  assert.ok(koH1, "the dictionary has 'hero.h1' on its own line");
  assert.equal(koH1[1], splitLines(linesOf(koH1[1])));
  assert.equal(linesOf(koH1[1]).length, 2);
  assert.match(plain(koH1[1]), /[가-힣]/);
});

test('the words rise as a CSS animation, and a language switch swaps them in place', () => {
  assert.match(home, /\.story \.intro h1\[data-split\]:not\(\[data-fill\]\) \.w>span\{transform:none;transition:none;\s*animation:intro-word /);
  assert.match(home, /@keyframes intro-word\{from\{transform:translateY\(108%\)\}to\{transform:none\}\}/);
  assert.match(home, /\.story\.lang-switched \.intro h1\[data-split\]:not\(\[data-fill\]\) \.w>span\{animation:none\}/);
  assert.match(home, /if \(remember\) document\.documentElement\.classList\.add\('lang-switched'\);/);
});

test('the lines under the headline appear without a class from a script', () => {
  const fade = home.match(/\.story \.intro :is\(([^()]*)\)\{\s*animation:intro-fade /);
  assert.ok(fade, 'the entrance list is there');
  const faded = fade[1].split(',').map((sel) => sel.trim());
  for (const sel of ['.support-line', '.actions', '.hero-facts', '.hero-proof', '.hc-in']) {
    assert.ok(faded.includes(sel), `${sel} is in the entrance list`);
  }
  assert.ok(!faded.includes('.sub'), 'the paragraph must not start transparent, or LCP waits for the web font');
  assert.match(home, /\.story \.intro \.sub\{animation:intro-rise [^}]* both\}/, 'the paragraph still rises');
  // .booted is added by scroll-story.js; nothing on the first screen but the unused cue may depend on it
  const booted = [...home.matchAll(/^.*\.intro\.booted.*$/gm)].map((m) => m[0]);
  assert.ok(booted.length > 0);
  for (const line of booted) assert.match(line, /\.intro-cue/, `only the cue waits for .booted: ${line.trim().slice(0, 80)}`);
});

test('nothing written only for the headline preview is left in the page', () => {
  for (const mark of ['preview only', '__heroKo', 'data-h=', '[data-h']) {
    assert.ok(!home.includes(mark), `${mark} belongs to the preview copy, remove it from site/index.html`);
  }
});

test('the head chooses the language with the rule used at the end of the document', () => {
  const rule = "(/\\bko\\b|ko-/i.test(nav) ? 'ko' : 'en')";
  const headScript = home.slice(0, home.indexOf('<body'));
  assert.ok(headScript.includes(`window.__lang0 = q || stored || ${rule};`), 'the head script decides first');
  assert.ok(home.includes(`const guess = /\\bko\\b|ko-/i.test(nav) ? 'ko' : 'en';`), 'initLang keeps the same test');
  assert.ok(home.includes('setLang(window.__lang0 || q || stored || guess, false);'));
  // a visitor who gets Korean: the first screen holds, and is always released
  assert.match(headScript, /classList\.add\('lang-pending'\)/);
  assert.match(headScript, /setTimeout\(function \(\) \{ document\.documentElement\.classList\.remove\('lang-pending'\); \}, 3000\);/);
  const init = home.slice(home.indexOf('(function initLang(){'));
  assert.match(init.slice(0, 600), /setLang\([^\n]*\n\s*document\.documentElement\.classList\.remove\('lang-pending'\);/);
});

test('applying a language leaves unchanged text alone, so nothing on the first screen replays', () => {
  assert.ok(home.includes('if(v !== undefined && el.innerHTML !== v) el.innerHTML = v;'));
});
