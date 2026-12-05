import assert from 'node:assert/strict';
import test from 'node:test';

import { markdownToPlainText } from '../src/lib/markdown-to-text.js';
import { renderMarkdown } from '../src/render.js';

test('change marks render as ins and del, with inline markdown inside', async () => {
  const { html } = await renderMarkdown(
    'Anyone can {--create an account at /tool/create-account--}{++[create an account](/tool/create-account)++}.',
    []
  );
  assert.match(html, /<del class="change-removed">create an account at \/tool\/create-account<\/del>/);
  assert.match(html, /<ins class="change-added"><a href="\/tool\/create-account">create an account<\/a><\/ins>/);
});

test('a substitution mark shows the old text removed and the new text added', async () => {
  const { html } = await renderMarkdown('Use {~~four~>three~~} tools.', []);
  assert.match(html, /<del class="change-removed">four<\/del><ins class="change-added">three<\/ins>/);
});

test('a whole paragraph can be marked as added', async () => {
  const { html } = await renderMarkdown('> {++A new paragraph with **bold** text.++}', []);
  assert.match(html, /<blockquote>\s*<p><ins class="change-added">A new paragraph with <strong>bold<\/strong> text\.<\/ins><\/p>/);
});

test('text that only looks like a change mark is left alone', async () => {
  const { html } = await renderMarkdown('C++ and {++}, {----} and a ++} stay.', []);
  assert.doesNotMatch(html, /<ins|<del/);
  assert.match(html, /C\+\+ and \{\+\+\}, \{----\} and a \+\+\} stay/);
});

test('plain text keeps added text and drops removed text', () => {
  assert.equal(markdownToPlainText('Read {--all four pages--}{++Values++} first.'), 'Read Values first.');
  assert.equal(markdownToPlainText('Use {~~four~>three~~} tools.'), 'Use three tools.');
});

test('the block form wraps several paragraphs, a heading and a list', async () => {
  const { html } = await renderMarkdown(
    ['Before.', '', '{++', '## Start here', '', 'First paragraph.', '', '- One', '- Two', '++}', '', 'After.'].join('\n'),
    []
  );
  assert.match(
    html,
    /<ins class="change-added change-block">\s*<h2[^>]*>Start here<\/h2>\s*<p>First paragraph\.<\/p>\s*<ul>[\s\S]*<li>Two<\/li>\s*<\/ul>\s*<\/ins>\s*<p>After\.<\/p>/
  );
});

test('the block form works inside a quote and for removed text', async () => {
  const { html } = await renderMarkdown(['> {--', '> Old paragraph one.', '>', '> Old paragraph two.', '> --}'].join('\n'), []);
  assert.match(html, /<blockquote>\s*<del class="change-removed change-block">\s*<p>Old paragraph one\.<\/p>\s*<p>Old paragraph two\.<\/p>\s*<\/del>/);
});

test('an unclosed block opener stays text', async () => {
  const { html } = await renderMarkdown(['{++', '', 'No closing line.'].join('\n'), []);
  assert.doesNotMatch(html, /<ins|<del/);
});

test('plain text drops a removed block', () => {
  assert.equal(markdownToPlainText(['Kept.', '', '{--', 'Gone.', '', 'Also gone.', '--}', '', 'End.'].join('\n')), 'Kept. End.');
});
