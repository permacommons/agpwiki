import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

test('header autocomplete encodes slug segments and preserves title text', async () => {
  const script = readFileSync(new URL('../public/scripts/search.js', import.meta.url), 'utf8');

  class Element {
    children: Element[] = [];
    href = '';
    textContent = '';
    append(child: Element) { this.children.push(child); }
  }

  const suggestions = {
    children: [] as Element[],
    style: { display: '' },
    replaceChildren(...children: Element[]) { this.children = children; },
  };
  let handleInput: (() => void) | undefined;
  const input = {
    value: '% catalog',
    addEventListener(event: string, listener: () => void) {
      if (event === 'input') handleInput = listener;
    },
  };
  const form = {
    querySelector: (selector: string) => selector === '.search-input' ? input : suggestions,
  };
  const title = 'Records & <catalogs>';
  let requestUrl = '';

  runInNewContext(script, {
    document: {
      querySelector: () => form,
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: () => new Element(),
    },
    setTimeout(callback: () => void) { callback(); return 1; },
    clearTimeout() {},
    URLSearchParams,
    fetch: async (url: string) => {
      requestUrl = url;
      return Response.json({ results: [{ slug: 'metrics/%-catalog-records', title }] });
    },
  });

  assert.ok(handleInput);
  handleInput();
  await setImmediate();

  assert.equal(requestUrl, '/api/search?q=%25+catalog');
  assert.equal(suggestions.style.display, 'block');
  const link = suggestions.children[0]?.children[0];
  assert.equal(link?.href, '/metrics/%25-catalog-records');
  assert.equal(link?.textContent, title);
});
