import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

test('the inline Wikipedia preview preserves the percent-encoded article URL', async () => {
  const script = readFileSync(new URL('../public/scripts/wiki-link-previews.js', import.meta.url), 'utf8');
  const body = { innerHTML: '' };
  const inline = {
    dataset: { inlineWikiPreview: 'café' },
    hidden: true,
    querySelector: () => body,
  };

  runInNewContext(script, {
    document: {
      querySelectorAll: () => [],
      querySelector: () => inline,
      body: {
        dataset: {
          wikiLinkPreviewEndpoint: '/api/wiki-link-preview',
          wikiLinkPreviewToken: 'token',
          wikiLinkPreviewWikipediaLinkLabel: 'Read the full article on Wikipedia',
        },
      },
    },
    window: { location: { pathname: '/caf%C3%A9' } },
    fetch: async () => Response.json({
      kind: 'missing',
      wikipedia: { html: '<p>Example.</p>', url: 'https://en.wikipedia.org/wiki/Caf%C3%A9' },
    }),
  });
  await setImmediate();

  assert.equal(inline.hidden, false);
  assert.match(body.innerHTML, /href="https:\/\/en\.wikipedia\.org\/wiki\/Caf%C3%A9"/);
});
