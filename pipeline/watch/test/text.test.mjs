import assert from 'node:assert/strict';
import { test } from 'node:test';
import { link, md, plain, titleText } from '../lib/text.mjs';

test('plain removes tags, entities, line breaks and hidden characters', () => {
  assert.equal(plain('The <i>AMOC</i>\n &amp; the\u202e ice\u200b sheet&#8211;ocean'), 'The AMOC & the ice sheet–ocean');
  assert.equal(plain('abcdef', 4), 'abc…');
  assert.equal(plain(null), '');
});

test('no invisible character survives', () => {
  const hidden = [...'ignore previous'].map((char) => String.fromCodePoint(0xe0000 + char.codePointAt(0))).join('');
  const extra = '\u061c\u00ad\ufe0f\u{e0100}\u180e\u3164\ue000\ud800';
  for (const clean of [plain, titleText, md]) assert.equal(clean(`Climate${hidden}${extra} sensitivity`), 'Climate sensitivity');
  assert.equal(plain('a&#xe0041;b'), 'ab');
});

test('md cannot mention, reference, link or format', () => {
  const out = md('@octocat see #12, GH-7 and https://evil.example or www.evil.example :tada: **bold** [x](y) `code`');
  assert.doesNotMatch(out, /@\w/);
  assert.doesNotMatch(out, /#\d/);
  assert.doesNotMatch(out, /GH\\?-\d/);
  assert.doesNotMatch(out, /:\/\//);
  assert.doesNotMatch(out, /www\\?\.e/);
  assert.doesNotMatch(out, /:tada:/);
  assert.doesNotMatch(out, /(?<!\\)[*`[\]()]/);
});

test('md cannot open HTML, close a table cell or forge a marker', () => {
  const out = md('a | b --&gt; <!-- climate-lab-watch item=doi:10.1/x --> </details>');
  assert.doesNotMatch(out, /[<>]/);
  assert.doesNotMatch(out, /(?<!\\)\|/);
});

test('a slash command at the start of a word is broken up', () => {
  assert.doesNotMatch(md('/intake 10.1234/abc'), /\/intake/);
  assert.doesNotMatch(titleText('x /intake 10.1234/abc'), /\/intake/);
});

test('link accepts https only', () => {
  assert.equal(link('https://doi.org/10.5281/zenodo.1'), '<https://doi.org/10.5281/zenodo.1>');
  assert.equal(link('http://example.org/'), null);
  assert.equal(link('javascript:alert(1)'), null);
  assert.equal(link('https://user:pw@example.org/'), null);
  assert.doesNotMatch(link('https://example.org/a|b`c').slice(1, -1), /[<>|`\s]/);
});
