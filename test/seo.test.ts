import assert from 'node:assert/strict';
import test from 'node:test';
import hbs from 'hbs';
import {
  canonicalLocaleCode,
  explicitLanguageAddress,
  languageAddress,
  languagesWithText,
  offeredLanguage,
  openGraphLocale,
  pageDisplayLanguage,
  parseLanguagePrefix,
  plainAddressLanguage,
} from '../src/lib/language-paths.js';
import { firstParagraphPlainText } from '../src/lib/markdown-to-text.js';
import {
  absoluteUrl,
  describeMarkdown,
  documentTitle,
  firstImageSource,
  previewImageSource,
  serializeJsonLd,
  truncateAtWord,
} from '../src/lib/seo.js';
import { renderSitemapXml } from '../src/lib/sitemap.js';
import '../src/render.js';
import { languageName, nativeLanguageName, renderTranslationOffer } from '../src/routes/lib/language-notice.js';
import { canonicalPathFor } from '../src/routes/lib/page-head.js';
import { localeReturnPath } from '../src/routes/locale.js';

test('firstParagraphPlainText skips headings and leaves out citations and images', () => {
  const markdown = [
    '# Title',
    '',
    '![A map](/media/map){size=250}',
    '',
    'Rooibos is a **herbal** tea [@smith2020; @lee2021] from [South Africa](/south-africa).',
    '',
    'Second paragraph.',
  ].join('\n');
  assert.equal(firstParagraphPlainText(markdown), 'Rooibos is a herbal tea from South Africa.');
  assert.equal(firstParagraphPlainText('## Only a heading'), '');
});

test('truncateAtWord cuts at a word boundary and marks the cut', () => {
  assert.equal(truncateAtWord('Short text.'), 'Short text.');
  const long = `${'word '.repeat(40)}end`;
  const cut = truncateAtWord(long);
  assert.ok(cut.length <= 155, String(cut.length));
  assert.match(cut, /word…$/);
  assert.equal(truncateAtWord('One, two, three, four', 12), 'One, two…');
  // Scripts without spaces are cut where the limit falls.
  assert.equal(truncateAtWord('一'.repeat(200), 10), `${'一'.repeat(9)}…`);
});

test('describeMarkdown summarizes the first paragraph of a page', () => {
  assert.equal(describeMarkdown('Tea is a drink [@key].\n\nMore.'), 'Tea is a drink.');
  assert.equal(describeMarkdown(''), '');
  assert.equal(describeMarkdown(null), '');
  assert.ok(describeMarkdown(`${'Long sentence here. '.repeat(20)}`).endsWith('…'));
});

test('Preview images come from the first image, at a larger size', () => {
  assert.equal(
    firstImageSource('<p>x</p><img alt="a" src="/media-files/map/250" srcset="/media-files/map/500 2x">'),
    '/media-files/map/250'
  );
  assert.equal(firstImageSource('<img src="https://example.org/a.png?x=1&amp;y=2">'), 'https://example.org/a.png?x=1&y=2');
  assert.equal(firstImageSource('<p>No image</p>'), null);
  assert.equal(previewImageSource('/media-files/map/250'), '/media-files/map/960');
  assert.equal(
    previewImageSource('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Tea.jpg/250px-Tea.jpg'),
    'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Tea.jpg/500px-Tea.jpg'
  );
  assert.equal(previewImageSource('https://example.org/a.png'), 'https://example.org/a.png');
  assert.equal(absoluteUrl('https://agpedia.org/', '/media-files/map/960'), 'https://agpedia.org/media-files/map/960');
  assert.equal(absoluteUrl('https://agpedia.org', 'https://example.org/a'), 'https://example.org/a');
});

test('serializeJsonLd cannot end its script block early', () => {
  const json = serializeJsonLd({ headline: '</script><script>alert(1)</script>', note: `a${String.fromCharCode(0x2028)}b` });
  assert.doesNotMatch(json, /</);
  assert.ok(!json.includes(String.fromCharCode(0x2028)));
  assert.deepEqual(JSON.parse(json), { headline: '</script><script>alert(1)</script>', note: `a${String.fromCharCode(0x2028)}b` });
});

test('documentTitle adds the site name once', () => {
  assert.equal(documentTitle('Rooibos'), 'Rooibos – Agpedia');
  assert.equal(documentTitle('Agpedia'), 'Agpedia');
  assert.equal(documentTitle('Rooibos – Agpedia'), 'Rooibos – Agpedia');
  assert.equal(documentTitle('Agpedia – An encyclopedia to think with.'), 'Agpedia – An encyclopedia to think with.');
  assert.equal(documentTitle(''), 'Agpedia');
  const render = hbs.handlebars.compile('{{documentTitle title}}');
  assert.equal(render({ title: 'Fish & chips' }), 'Fish &amp; chips – Agpedia');
  assert.equal(render({ title: new hbs.handlebars.SafeString('Fish &amp; chips') }), 'Fish &amp; chips – Agpedia');
});

test('Language prefixes are read in any letter case, except the permanent link route', () => {
  assert.equal(canonicalLocaleCode('PT-pt'), 'pt-PT');
  assert.equal(canonicalLocaleCode('zh-hant'), 'zh-Hant');
  assert.equal(canonicalLocaleCode('xx'), null);
  assert.deepEqual(parseLanguagePrefix('/DE/moonshot-ai'), { lang: 'de', rest: '/moonshot-ai', written: 'DE' });
  assert.deepEqual(parseLanguagePrefix('/de/meta/values'), { lang: 'de', rest: '/meta/values', written: 'de' });
  assert.equal(parseLanguagePrefix('/de'), null);
  assert.equal(parseLanguagePrefix('/deutsch/tea'), null);
  assert.equal(parseLanguagePrefix('/id/82796d63-a4e1-47d1-9f29-11a703d7dcc9'), null);
  assert.deepEqual(parseLanguagePrefix('/id/guide'), { lang: 'id', rest: '/guide', written: 'id' });
});

test('Each language has an address, the canonical one the plain address', () => {
  assert.equal(languageAddress('/tea', 'de', 'en'), '/de/tea');
  assert.equal(languageAddress('/tea', 'en', 'en'), '/tea');
  assert.equal(explicitLanguageAddress('/tea', 'en'), '/en/tea');
  assert.equal(plainAddressLanguage('de', ['de', 'en']), 'de');
  assert.equal(plainAddressLanguage('fr', ['de', 'en']), 'en');
  assert.equal(plainAddressLanguage(null, ['de', 'fr']), 'de');
  assert.equal(plainAddressLanguage('fr', []), 'fr');
  assert.equal(pageDisplayLanguage({ addressLang: 'de', plainLang: 'en', availableLangs: ['de', 'en'] }), 'de');
  assert.equal(pageDisplayLanguage({ addressLang: 'fr', plainLang: 'en', availableLangs: ['de', 'en'] }), 'en');
  assert.equal(pageDisplayLanguage({ addressLang: undefined, plainLang: 'en', availableLangs: ['de', 'en'] }), 'en');
  assert.deepEqual(languagesWithText({ fr: 'Texte', en: ' ', de: 'Text', xx: 'No' }, { ja: 'タイトル' }), ['de', 'fr', 'ja']);
});

test('A translation is offered only when the browser prefers it to the shown language', () => {
  const availableLangs = ['de', 'en', 'pt-PT'];
  assert.equal(offeredLanguage({ preferred: ['de-AT', 'en'], shownLang: 'en', availableLangs }), 'de');
  assert.equal(offeredLanguage({ preferred: ['en', 'de'], shownLang: 'en', availableLangs }), null);
  assert.equal(offeredLanguage({ preferred: ['fr', 'de'], shownLang: 'en', availableLangs }), 'de');
  assert.equal(offeredLanguage({ preferred: ['pt-pt'], shownLang: 'en', availableLangs }), 'pt-PT');
  assert.equal(offeredLanguage({ preferred: ['fr'], shownLang: 'en', availableLangs }), null);
  assert.equal(offeredLanguage({ preferred: ['*'], shownLang: 'en', availableLangs }), null);
});

test('Open Graph locales name a territory', () => {
  assert.equal(openGraphLocale('en'), 'en_US');
  assert.equal(openGraphLocale('pt-PT'), 'pt_PT');
  assert.equal(openGraphLocale('zh-Hant'), 'zh_TW');
});

test('The canonical address is the translation’s own only when it shows that translation', () => {
  const base = { plainPath: '/tea', plainLang: 'en' };
  assert.equal(canonicalPathFor({ ...base, shownLang: 'de', addressLang: 'de' }), '/de/tea');
  assert.equal(canonicalPathFor({ ...base, shownLang: 'en', addressLang: 'en' }), '/tea');
  assert.equal(canonicalPathFor({ ...base, shownLang: 'en', addressLang: 'fr' }), '/tea');
  assert.equal(canonicalPathFor({ ...base, shownLang: 'en' }), '/tea');
});

test('The translation offer links the language name wherever the sentence puts it', () => {
  assert.equal(nativeLanguageName('de'), 'Deutsch');
  assert.equal(languageName('en', 'de'), 'Englisch');
  assert.equal(
    renderTranslationOffer({ lang: 'ja', href: '/ja/tea', text: 'このページは\u0000language\u0000でも読めます。' }),
    '<p class="language-notice" role="note" lang="ja" dir="auto">このページは<a href="/ja/tea" hreflang="ja">日本語</a>でも読めます。</p>'
  );
});

test('Choosing a language returns to the page’s plain address', () => {
  assert.equal(localeReturnPath('https://agpedia.org/de/tea?lang=de&rev=1'), '/tea?rev=1');
  assert.equal(localeReturnPath('https://agpedia.org/tool/pages'), '/tool/pages');
  assert.equal(localeReturnPath('https://agpedia.org/de/tool/pages'), '/de/tool/pages');
  assert.equal(localeReturnPath('https://evil.example/elsewhere'), '/elsewhere');
  assert.equal(localeReturnPath(undefined), '/');
});

test('The sitemap lists each language address with all its alternates', () => {
  const xml = renderSitemapXml('https://agpedia.org', [
    { plainPath: '/meta/welcome', lastModified: new Date('2026-01-02T03:04:05Z'), languages: ['en'], plainLang: 'en' },
    { plainPath: '/tea', lastModified: new Date('2026-02-01T00:00:00Z'), languages: ['de', 'en'], plainLang: 'en' },
    { plainPath: '/blog/news&notes', languages: [] },
  ]);
  assert.equal(
    xml,
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
      '<url><loc>https://agpedia.org/meta/welcome</loc><lastmod>2026-01-02T03:04:05.000Z</lastmod></url>',
      '<url><loc>https://agpedia.org/de/tea</loc><lastmod>2026-02-01T00:00:00.000Z</lastmod>' +
        '<xhtml:link rel="alternate" hreflang="de" href="https://agpedia.org/de/tea"/>' +
        '<xhtml:link rel="alternate" hreflang="en" href="https://agpedia.org/tea"/>' +
        '<xhtml:link rel="alternate" hreflang="x-default" href="https://agpedia.org/tea"/></url>',
      '<url><loc>https://agpedia.org/tea</loc><lastmod>2026-02-01T00:00:00.000Z</lastmod>' +
        '<xhtml:link rel="alternate" hreflang="de" href="https://agpedia.org/de/tea"/>' +
        '<xhtml:link rel="alternate" hreflang="en" href="https://agpedia.org/tea"/>' +
        '<xhtml:link rel="alternate" hreflang="x-default" href="https://agpedia.org/tea"/></url>',
      '<url><loc>https://agpedia.org/blog/news&amp;notes</loc></url>',
      '</urlset>',
      '',
    ].join('\n')
  );
});
