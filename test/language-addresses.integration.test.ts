import './_use-database.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import cookieParser from 'cookie-parser';
import { decodeHTML } from 'entities';
import express from 'express';
import { layoutAssets } from '../src/asset-urls.js';
import { initializePostgreSQL } from '../src/db.js';
import { getLanguageOptions, i18next, middleware as i18nMiddleware, initializeI18n } from '../src/i18n.js';
import { openGraphLocale } from '../src/lib/language-paths.js';
import { createMcpServer } from '../src/mcp/core.js';
import { registerBlogRoutes } from '../src/routes/blog.js';
import { languagePrefixMiddleware } from '../src/routes/lib/language-prefix.js';
import { notFoundFallback } from '../src/routes/lib/not-found.js';
import { registerPageRoutes } from '../src/routes/pages.js';
import { createBlogPost } from '../src/services/blog-post-service.js';
import { HOME_PAGE_SLUG } from '../src/services/home-service.js';
import { BLOG_AUTHOR_ROLE, grantRoleUpsert, WIKI_ADMIN_ROLE } from '../src/services/roles.js';
import { getSiteBaseUrl } from '../src/services/site-config.js';
import { clearSitemapCache } from '../src/services/sitemap-service.js';
import { createWikiPage, updateWikiPage } from '../src/services/wiki-page-service.js';
import { insertTestUser } from './_test-users.js';

type Dal = Awaited<ReturnType<typeof initializePostgreSQL>>;

let dal: Dal;
let baseUrl: string;
let userId: string;
let closeServer: () => Promise<void>;
const site = getSiteBaseUrl();

const TEA = 'language-tea';
const COFFEE = 'language-coffee';

test.before(async () => {
  await initializeI18n();
  dal = await initializePostgreSQL();
  const user = await insertTestUser({ prefix: 'langaddr' });
  userId = user.id;
  await grantRoleUpsert(dal, userId, WIKI_ADMIN_ROLE);
  await grantRoleUpsert(dal, userId, BLOG_AUTHOR_ROLE);

  await createWikiPage(
    dal,
    {
      slug: COFFEE,
      title: { en: 'Language coffee' },
      body: { en: 'Coffee is brewed from roasted beans.' },
      canonicalLanguage: 'en',
    },
    userId
  );
  await createWikiPage(
    dal,
    {
      slug: TEA,
      title: { en: 'Language tea', de: 'Sprachtee' },
      body: {
        en: `## About\n\nTea is a drink made by steeping leaves. It is often compared with [coffee](/${COFFEE}).`,
        de: `Tee ist ein Getränk aus aufgegossenen Blättern. Man vergleicht ihn oft mit [Kaffee](/${COFFEE}).`,
      },
      canonicalLanguage: 'en',
    },
    userId
  );

  const app = express();
  app.set('view engine', 'hbs');
  app.use(cookieParser());
  app.use(languagePrefixMiddleware);
  app.use(i18nMiddleware.handle(i18next));
  app.use((req, res, next) => {
    const locale = (req.language ?? 'en') as AgpWiki.LocaleCode;
    res.locals.locale = locale;
    res.locals.languageOptions = getLanguageOptions(locale);
    res.locals.siteDescription = req.t('site.description');
    res.locals.siteCardUrl = `${site}/static/images/site-card.png`;
    res.locals.ogLocale = openGraphLocale(locale);
    res.locals.assets = layoutAssets;
    res.locals.accountBannerHtml = '';
    next();
  });
  registerBlogRoutes(app);
  registerPageRoutes(app);
  app.use(notFoundFallback);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  baseUrl = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise<void>(resolve => server.close(() => resolve()));
});

test.after(async () => {
  await closeServer?.();
  await dal?.disconnect();
});

const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(`${baseUrl}${path}`, { headers: { Accept: 'text/html', 'Accept-Language': 'en', ...headers }, redirect: 'manual' });

const html = async (path: string, headers: Record<string, string> = {}) => {
  const response = await get(path, headers);
  assert.equal(response.status, 200, path);
  return { response, text: await response.text() };
};

const alternates = (text: string) =>
  [...text.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)" \/>/g)].map(match => [match[1], match[2]]);
const canonical = (text: string) => /<link rel="canonical" href="([^"]+)"/.exec(text)?.[1];
const meta = (text: string, attribute: string, name: string) =>
  decodeHTML(new RegExp(`<meta ${attribute}="${name}" content="([^"]*)"`).exec(text)?.[1] ?? '');

test('A translation has its own address, interface language and canonical link', async () => {
  const { text } = await html(`/de/${TEA}`);
  assert.match(text, /<html lang="de">/);
  assert.match(text, /<h1>Sprachtee<\/h1>/);
  assert.match(text, /<title>Sprachtee – Agpedia<\/title>/);
  assert.equal(canonical(text), `${site}/de/${TEA}`);
  assert.deepEqual(alternates(text), [
    ['en', `${site}/${TEA}`],
    ['de', `${site}/de/${TEA}`],
    ['x-default', `${site}/${TEA}`],
  ]);
  assert.equal(meta(text, 'property', 'og:url'), `${site}/de/${TEA}`);
  assert.equal(meta(text, 'property', 'og:locale'), 'de_DE');
  assert.equal(meta(text, 'property', 'og:locale:alternate'), 'en_US');
  assert.equal(meta(text, 'property', 'og:type'), 'article');
  assert.equal(meta(text, 'name', 'description'), 'Tee ist ein Getränk aus aufgegossenen Blättern. Man vergleicht ihn oft mit Kaffee.');
  // Wiki links keep the reader in the language they chose.
  assert.match(text, new RegExp(`<a href="/de/${COFFEE}"[^>]*data-wiki-link="true"`));
  // Every language chip names its language, the canonical one too.
  assert.match(text, new RegExp(`class="content-language-chip" href="/en/${TEA}"`));
  assert.match(text, new RegExp(`class="content-language-chip content-language-chip--active" href="/de/${TEA}"`));
  const jsonLd = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(text)?.[1] ?? '{}');
  assert.equal(jsonLd['@type'], 'Article');
  assert.equal(jsonLd.headline, 'Sprachtee');
  assert.equal(jsonLd.inLanguage, 'de');
  assert.equal(jsonLd.url, `${site}/de/${TEA}`);
  assert.equal(jsonLd.license, 'https://creativecommons.org/publicdomain/zero/1.0/');
  assert.equal(jsonLd.publisher.name, 'Agpedia');
  assert.ok(jsonLd.datePublished && jsonLd.dateModified);
});

test('The plain address shows the canonical language and varies by browser language and cookie', async () => {
  const { response, text } = await html(`/${TEA}`);
  const vary = response.headers.get('vary') ?? '';
  assert.match(vary, /Accept-Language/);
  assert.match(vary, /Cookie/);
  assert.match(text, /<html lang="en">/);
  assert.match(text, /<h1>Language tea<\/h1>/);
  assert.equal(canonical(text), `${site}/${TEA}`);
  assert.equal(meta(text, 'name', 'description'), 'Tea is a drink made by steeping leaves. It is often compared with coffee.');
  assert.match(text, new RegExp(`<a href="/${COFFEE}"[^>]*data-wiki-link="true"`));
  assert.doesNotMatch(text, /class="language-notice"/);
});

test('A browser that prefers an available translation gets an offer, not a redirect', async () => {
  const { text } = await html(`/${TEA}`, { 'Accept-Language': 'de-AT,de;q=0.9,en;q=0.5' });
  // The interface follows the browser while there is no explicit choice.
  assert.match(text, /<html lang="de">/);
  assert.match(text, /<h1>Language tea<\/h1>/);
  assert.match(
    text,
    new RegExp(
      `<p class="language-notice" role="note" lang="de" dir="auto">Diese Seite gibt es auch auf <a href="/de/${TEA}" hreflang="de">Deutsch</a>\\.</p>`
    )
  );
  const english = await html(`/${TEA}`, { 'Accept-Language': 'en,de;q=0.5' });
  assert.doesNotMatch(english.text, /class="language-notice"/);
  const coffee = await html(`/${COFFEE}`, { 'Accept-Language': 'de' });
  assert.doesNotMatch(coffee.text, /class="language-notice"/);
});

test('A language chosen in the menu sends plain addresses to that translation', async () => {
  const redirect = await get(`/${TEA}?from=menu`, { Cookie: 'locale=de' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), `/de/${TEA}?from=menu`);
  assert.match(redirect.headers.get('vary') ?? '', /Cookie/);

  const untranslated = await html(`/${COFFEE}`, { Cookie: 'locale=de' });
  assert.match(untranslated.text, /<html lang="de">/);
  assert.match(untranslated.text, /<h1>Language coffee<\/h1>/);
  assert.doesNotMatch(untranslated.text, /class="language-notice"/);

  // The canonical language's own address stays reachable with any choice.
  const english = await html(`/en/${TEA}`, { Cookie: 'locale=de' });
  assert.match(english.text, /<html lang="en">/);
  assert.match(english.text, /<h1>Language tea<\/h1>/);
  assert.equal(canonical(english.text), `${site}/${TEA}`);
});

test('A language address without that translation shows the canonical text with a note', async () => {
  const { text } = await html(`/de/${COFFEE}`);
  assert.match(text, /<html lang="de">/);
  assert.match(text, /<h1>Language coffee<\/h1>/);
  assert.equal(
    /<p class="language-notice" role="note">[^<]*<\/p>/.exec(text)?.[0],
    '<p class="language-notice" role="note">Diese Seite gibt es noch nicht auf Deutsch. Sie wird auf Englisch angezeigt.</p>'
  );
  assert.equal(canonical(text), `${site}/${COFFEE}`);
  assert.deepEqual(alternates(text), []);
  assert.equal(meta(text, 'property', 'og:image'), `${site}/static/images/site-card.png`);
});

test('Language addresses and ?lang= redirect to their canonical form', async () => {
  for (const [path, location] of [
    [`/DE/${TEA}`, `/de/${TEA}`],
    [`/pt-pt/${TEA}?from=x`, `/pt-PT/${TEA}?from=x`],
    [`/${TEA}?lang=de`, `/de/${TEA}`],
    [`/${TEA}?lang=en&from=x`, `/${TEA}?from=x`],
    [`/de/${TEA}?lang=en`, `/${TEA}`],
    [`/${TEA}?lang=fr`, `/fr/${TEA}`],
    ['/de', `/de/${HOME_PAGE_SLUG}`],
    ['/zh-hant/', `/zh-Hant/${HOME_PAGE_SLUG}`],
  ]) {
    const response = await get(path);
    assert.equal(response.status, 301, path);
    assert.equal(response.headers.get('location'), location, path);
  }
});

test('Only page addresses take a language', async () => {
  for (const path of ['/de/tool/pages', '/de/search', `/de/${TEA}/discussion`, `/de/en/${TEA}`]) {
    const response = await get(path);
    assert.equal(response.status, 404, path);
  }
});

test('Pages cannot be created or renamed at addresses that start with a language', async () => {
  for (const slug of ['de/tea', 'pt-PT/tea', 'zh-hant/tea', 'fr']) {
    await assert.rejects(
      createWikiPage(dal, { slug, title: { en: `Reserved ${slug}` }, body: { en: 'Text.' } }, userId),
      /Wiki page slug is reserved/,
      slug
    );
  }
  await assert.rejects(
    updateWikiPage(dal, { slug: COFFEE, newSlug: 'es/cafe', revSummary: { en: 'Rename.' } }, userId),
    /Wiki page slug is reserved: es\/cafe/
  );

  const { server } = createMcpServer({ skipPolicyCheck: true });
  const client = new Client({ name: 'language-address-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const send = clientTransport.send.bind(clientTransport);
  clientTransport.send = (message, options) =>
    send(message, { ...options, authInfo: { token: 'test', clientId: 'test', scopes: [], extra: { userId } } });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const result = await client.callTool({
      name: 'wiki_createPage',
      arguments: { slug: 'ja/tea', title: { en: 'Reserved Japanese tea' }, body: { en: 'Text.' }, policyHash: 'test' },
    });
    assert.equal(result.isError, true);
    const payload = result.structuredContent as { error: { code: string; message: string } };
    assert.equal(payload.error.code, 'invalid_request');
    assert.equal(payload.error.message, 'Wiki page slug is reserved: ja/tea');
  } finally {
    await client.close();
    await server.close();
  }
});

test('The home page is titled with the site name and describes the site', async () => {
  await createWikiPage(
    dal,
    {
      slug: HOME_PAGE_SLUG,
      title: { en: 'Welcome', de: 'Willkommen' },
      body: { en: 'Welcome text.', de: 'Willkommenstext.' },
      canonicalLanguage: 'en',
    },
    userId
  );
  const { text } = await html(`/${HOME_PAGE_SLUG}`);
  assert.match(text, /<title>Agpedia – An encyclopedia to think with\.<\/title>/);
  assert.equal(meta(text, 'property', 'og:title'), 'Agpedia – An encyclopedia to think with.');
  assert.equal(meta(text, 'property', 'og:type'), 'website');
  assert.equal(meta(text, 'property', 'og:image'), `${site}/static/images/site-card.png`);
  const jsonLd = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(text)?.[1] ?? '{}');
  assert.equal(jsonLd['@type'], 'WebSite');
  assert.equal(jsonLd.name, 'Agpedia');

  const german = await html(`/de/${HOME_PAGE_SLUG}`);
  assert.match(german.text, /<title>Agpedia – Eine Enzyklopädie zum Mitdenken\.<\/title>/);
  assert.match(german.text, /Willkommenstext\./);
});

test('robots.txt points to the sitemap, which lists the public pages in each language', async () => {
  const robots = await (await get('/robots.txt')).text();
  assert.match(robots, /^Allow: \/tool\/pages$/m);
  assert.match(robots, new RegExp(`^Sitemap: ${site}/sitemap\\.xml$`, 'm'));

  await createWikiPage(dal, { slug: 'language-unpublished', title: { en: 'Unpublished language draft' }, body: { en: 'Draft.' }, draft: true }, userId);
  await createWikiPage(dal, { slug: 'meta/proposals/language-idea', title: { en: 'Language idea' }, body: { en: 'Idea.' } }, userId);
  await createWikiPage(dal, { slug: 'meta/language-guide', title: { en: 'Language guide' }, body: { en: 'Guide.' } }, userId);
  await createBlogPost(dal, { slug: 'language-news', title: { en: 'Language news' }, body: { en: 'News.' } }, userId);
  clearSitemapCache();

  const response = await get('/sitemap.xml');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /^application\/xml/);
  const xml = await response.text();
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset /);
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  assert.ok(locs.includes(`${site}/${TEA}`));
  assert.ok(locs.includes(`${site}/de/${TEA}`));
  assert.ok(locs.includes(`${site}/${COFFEE}`));
  assert.ok(locs.includes(`${site}/meta/language-guide`));
  assert.ok(locs.includes(`${site}/blog/language-news`));
  assert.ok(!locs.some(loc => loc.includes('language-unpublished')), 'drafts are left out');
  assert.ok(!locs.some(loc => loc.includes('language-idea')), 'draft proposals are left out');
  assert.equal(locs[0], `${site}/${HOME_PAGE_SLUG}`);
  const teaEntry = new RegExp(
    `<url><loc>${site}/de/${TEA}</loc><lastmod>[^<]+</lastmod>` +
      `<xhtml:link rel="alternate" hreflang="en" href="${site}/${TEA}"/>` +
      `<xhtml:link rel="alternate" hreflang="de" href="${site}/de/${TEA}"/>` +
      `<xhtml:link rel="alternate" hreflang="x-default" href="${site}/${TEA}"/></url>`
  );
  assert.match(xml, teaEntry);
  assert.match(xml, new RegExp(`<url><loc>${site}/${COFFEE}</loc><lastmod>[^<]+</lastmod></url>`));
});

test('A blog post is described by its summary', async () => {
  await createBlogPost(
    dal,
    {
      slug: 'language-summary-post',
      title: { en: 'Summary post' },
      body: { en: 'The body comes second.' },
      summary: { en: 'What this post is about, in brief.' },
    },
    userId
  );
  const { text } = await html('/blog/language-summary-post');
  assert.equal(meta(text, 'name', 'description'), 'What this post is about, in brief.');
  assert.equal(meta(text, 'property', 'og:type'), 'article');
  assert.match(text, /<title>Summary post – Agpedia<\/title>/);
});
