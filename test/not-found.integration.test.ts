import './_use-database.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';

import { decodeHTML } from 'entities';
import express from 'express';

import { layoutAssets } from '../src/asset-urls.js';
import { initializePostgreSQL } from '../src/db.js';
import { getLanguageOptions, i18next, initializeI18n } from '../src/i18n.js';
import { verifyWikiLinkPreviewToken } from '../src/lib/wiki-link-preview-token.js';
import { registerBlogRoutes } from '../src/routes/blog.js';
import { languagePrefixMiddleware } from '../src/routes/lib/language-prefix.js';
import { notFoundFallback } from '../src/routes/lib/not-found.js';
import { registerPageRoutes } from '../src/routes/pages.js';
import { registerSearchRoutes } from '../src/routes/search.js';
import { publishDraft } from '../src/services/draft-service.js';
import { createPageCheck } from '../src/services/page-check-service.js';
import { grantRoleUpsert, WIKI_ADMIN_ROLE } from '../src/services/roles.js';
import { createWikiPage, deleteWikiPage, updateWikiPage } from '../src/services/wiki-page-service.js';
import { insertTestUser } from './_test-users.js';

test('404 pages help readers recover while text clients keep their text response', async t => {
  await initializeI18n();
  const dal = await initializePostgreSQL();
  t.after(() => dal.disconnect());
  const author = await insertTestUser({ prefix: 'notfound' });
  await grantRoleUpsert(dal, author.id, WIKI_ADMIN_ROLE);
  const createPage = (slug: string, title: string, draft = false) =>
    createWikiPage(dal, { slug, title: { en: title }, body: { en: 'Example content.' }, draft }, author.id);

  const app = express();
  app.set('view engine', 'hbs');
  app.use(languagePrefixMiddleware);
  app.use((req, res, next) => {
    const locale = req.get('accept-language') ?? 'en';
    req.t = i18next.getFixedT(locale);
    res.locals.locale = locale;
    res.locals.languageOptions = getLanguageOptions(locale as AgpWiki.LocaleCode);
    res.locals.assets = layoutAssets;
    next();
  });
  registerBlogRoutes(app);
  registerSearchRoutes(app);
  registerPageRoutes(app);
  app.use(notFoundFallback);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const request = (path: string, headers?: HeadersInit) => fetch(`${baseUrl}${path}`, { headers });
  const html404 = async (path: string, locale = 'en') => {
    const response = await request(path, { Accept: 'text/html', 'Accept-Language': locale });
    assert.equal(response.status, 404, path);
    assert.match(response.headers.get('content-type') ?? '', /^text\/html/);
    assert.match(response.headers.get('vary') ?? '', /Accept/);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex');
    const html = await response.text();
    assert.match(html, /<meta name="robots" content="noindex"/);
    assert.match(html, /<header class="site-header"/);
    assert.match(html, /<form class="not-found-search" method="get" action="\/search"/);
    return html;
  };

  await t.test('the 404 fallback lets Express answer OPTIONS for existing routes', async () => {
    for (const path of ['/health', '/search']) {
      const response = await fetch(`${baseUrl}${path}`, { method: 'OPTIONS' });
      assert.equal(response.status, 200, path);
      const allowedMethods = response.headers.get('allow')?.split(/,\s*/) ?? [];
      assert.ok(allowedMethods.includes('GET'), path);
      assert.ok(allowedMethods.includes('HEAD'), path);
    }
  });

  await t.test('missing articles have at most five results and a path-bound Wikipedia preview', async () => {
    const titles = ['Atlas', 'Bibliography', 'Collections', 'Documents', 'Exhibitions', 'Fieldwork'];
    for (const [index, title] of titles.entries()) {
      await createPage(`paper-planet-${index}`, `Paper Planet ${title}`);
    }
    const html = await html404('/Paper_Planet');
    assert.match(html, /<bdi>\/Paper_Planet<\/bdi>/);
    assert.match(html, /name="q" value="paper planet"/);
    assert.match(html, /href="\/tool\/signup"/);
    const suggestions = html.match(/href="\/paper-planet-\d"/g);
    assert.equal(suggestions?.length, 5);
    assert.match(html, /data-inline-wiki-preview="paper-planet"[^>]* hidden/);
    const token = html.match(/data-wiki-link-preview-token="([^"]+)"/)?.[1];
    assert.equal(verifyWikiLinkPreviewToken(token ?? '')?.pagePath, '/Paper_Planet');
    assert.doesNotMatch(await html404('/there-are-no-paper-space-whales'), /id="not-found-similar"/);
  });

  await t.test('drafts are linked and a deleted page exposes only the deletion date from its history', async () => {
    const draft = await createPage('glass-comet', 'The Glass Comet', true);
    assert.match(await html404('/glass-comet'), new RegExp(`href="/${draft.slug}"`));

    await createPage('archived-comet', 'Archived Comet');
    await createPage('comet-catalog', 'A catalog of the archived comet sightings');
    await updateWikiPage(dal, {
      slug: 'archived-comet',
      newSlug: 'retired-comet',
      revSummary: { en: 'Rename.' },
    }, author.id);
    await deleteWikiPage(dal, {
      slug: 'retired-comet',
      revSummary: { en: 'Private reason for removal' },
    }, author.id);

    for (const path of ['/archived-comet', '/retired-comet']) {
      const html = await html404(path);
      assert.match(html, /This page was deleted on [A-Z][a-z]+ \d+, \d{4}\./);
      assert.doesNotMatch(html, /Private reason|data-inline-wiki-preview|Sign up to create one/);
    }
    assert.match(await html404('/archived-comet'), /href="\/comet-catalog"/);
  });

  await t.test('an old draft address is offered only while its alias resolves to a draft', async () => {
    const draft = await createPage('draft-alias-comet', 'A comet observed in infrared', true);
    const renamed = await updateWikiPage(dal, {
      slug: draft.slug,
      newSlug: 'draft/infrared-comet',
      revSummary: { en: 'Rename draft.' },
    }, author.id);

    const html = await html404('/draft-alias-comet');
    assert.ok(html.includes(`href="/${renamed.slug}">Read the draft</a>`));
    assert.doesNotMatch(html, /<p class="not-found-message">[^\n]*Sign up to create one/);

    await publishDraft(dal, { slug: renamed.slug, revSummary: { en: 'Publish draft.' } }, author.id);
    const afterPublish = await html404('/draft-alias-comet');
    assert.doesNotMatch(afterPublish, /Read the draft/);
    assert.match(afterPublish, /<p class="not-found-message">[^\n]*Sign up to create one/);
  });

  await t.test('suggestions and recovery search both match addresses and titles', async () => {
    await createPage('spider-man-films', 'Spider-Man films');
    await createPage('wall-climbing-superhero', 'Spider Man in comics');
    await createPage('space--opera/chronology', 'A fictional timeline');
    for (const { path, query, links } of [
      { path: '/spider-man', query: 'spider man', links: ['/spider-man-films', '/wall-climbing-superhero'] },
      { path: '/space--opera/chrono', query: 'space opera chrono', links: ['/space--opera/chronology'] },
    ]) {
      const html = await html404(path);
      assert.ok(html.includes(`name="q" value="${query}"`));
      const search = await request(`/search?${new URLSearchParams({ q: query })}`);
      assert.equal(search.status, 200);
      const results = await search.text();
      for (const link of links) {
        assert.ok(html.includes(`href="${link}"`), link);
        assert.ok(results.includes(`href="${link}"`), link);
      }
    }
  });

  await t.test('similar pages treat percent signs as literal characters', async () => {
    assert.doesNotMatch(await html404('/%25'), /id="not-found-similar"/);
    await createPage('metrics/%-catalog-records', 'Records of ratio measurements');
    const html = decodeHTML(await html404('/%25-catalog'));
    assert.match(html, /name="q" value="% catalog"/);
    assert.match(html, /href="\/metrics\/%25-catalog-records"/);
    assert.doesNotMatch(html, /href="\/paper-planet-\d"/);

    const search = await request(`/search?${new URLSearchParams({ q: '% catalog' })}`);
    assert.equal(search.status, 200);
    const resultPath = (await search.text()).match(/href="([^"]+)">Records of ratio measurements<\/a>/)?.[1];
    assert.equal(resultPath, '/metrics/%25-catalog-records');
    const result = await request(resultPath, { Accept: 'text/html' });
    assert.equal(result.status, 200);
    assert.match(await result.text(), /<h1>Records of ratio measurements<\/h1>/);
  });

  await t.test('a suggestion failure preserves draft and deletion details and the search query', async t => {
    const draft = await createPage('slow-search-draft', 'Draft about ice cores', true);
    await createPage('slow-search-deletion', 'An obsolete ice-core inventory');
    await deleteWikiPage(dal, {
      slug: 'slow-search-deletion',
      revSummary: { en: 'Private deletion reason' },
    }, author.id);

    const failure = new Error('Injected suggestion query timeout');
    const query = dal.query.bind(dal);
    t.mock.method(dal, 'query', async (...args: Parameters<typeof dal.query>) => {
      if (args[0].includes("regexp_replace(slug,")) throw failure;
      return query(...args);
    });
    const log = t.mock.method(console, 'error', (..._args: unknown[]) => {});

    const draftHtml = await html404('/slow-search-draft');
    assert.ok(draftHtml.includes(`href="/${draft.slug}">Read the draft</a>`));
    assert.match(draftHtml, /name="q" value="slow search draft"/);

    const deletedHtml = await html404('/slow-search-deletion');
    assert.match(deletedHtml, /This page was deleted on [A-Z][a-z]+ \d+, \d{4}\./);
    assert.match(deletedHtml, /name="q" value="slow search deletion"/);
    assert.doesNotMatch(deletedHtml, /data-inline-wiki-preview|Private deletion reason/);

    for (const html of [draftHtml, deletedHtml]) {
      assert.doesNotMatch(html, /Injected suggestion query timeout|id="not-found-similar"/);
    }
    assert.deepEqual(log.mock.calls.map(call => call.arguments[1]), [failure, failure]);
  });

  await t.test('malformed or missing revisions link to the current page and its history', async () => {
    const page = await createPage('revision-comet', 'The Revision Comet');
    const loneSelection = await request(`/revision-comet?diffTo=${page.currentRevId}`);
    assert.equal(loneSelection.status, 200);
    for (const query of ['rev=deadbeef', 'rev=', `rev=${randomUUID()}`, `diffFrom=${randomUUID()}&diffTo=${page.currentRevId}`]) {
      const html = decodeHTML(await html404(`/en/revision-comet?${query}`));
      assert.match(html, /<h1>Revision not found<\/h1>/);
      assert.match(html, /href="\/en\/revision-comet"[^>]*>View the current page/);
      assert.match(html, /href="\/en\/revision-comet#wiki:revision-history"/);
      assert.doesNotMatch(html, /data-inline-wiki-preview/);
    }
  });

  await t.test('a missing page-check revision links to the history on the check detail page', async () => {
    const page = await createPage('checked-comet', 'The Checked Comet');
    const check = await createPageCheck(dal, {
      slug: page.slug,
      type: 'copy_edit',
      status: 'completed',
      checkResults: { en: 'Checked the spelling.' },
      metrics: {
        issues_found: { high: 0, medium: 0, low: 1 },
        issues_fixed: { high: 0, medium: 0, low: 0 },
      },
      targetRevId: page.currentRevId,
    }, author.id);
    const path = `/${page.slug}/checks/${check.id}`;
    const missing = await html404(`${path}?rev=deadbeef`);
    assert.ok(missing.includes(`href="${path}#wiki:revision-history"`));
    const current = await request(path, { Accept: 'text/html' });
    assert.equal(current.status, 200);
    assert.match(await current.text(), /<details class="page-history page-checks" id="wiki:revision-history">/);
    assert.equal((await request(`${path}?diffTo=${check.currentRevId}`)).status, 200);
  });

  await t.test('reserved addresses omit article suggestions and text clients get a plain 404', async () => {
    const blog = await html404('/blog/a-missing-post');
    assert.match(blog, /href="\/blog">Blog<\/a>/);
    for (const path of ['/meta/missing', '/user/missing', '/draft/missing', '/tool/missing']) {
      const html = await html404(path, 'de');
      assert.match(html, /Gesuchte Adresse/);
      assert.doesNotMatch(html, /data-inline-wiki-preview|id="not-found-similar"|Sign up to create one/);
    }

    for (const [path, accept] of [
      ['/paper-planet', '*/*'],
      ['/paper-planet', 'text/plain'],
      ['/api/missing', 'text/html'],
      ['/missing?format=raw', 'text/html'],
    ]) {
      const response = await request(path!, { Accept: accept! });
      assert.equal(response.status, 404);
      assert.match(response.headers.get('content-type') ?? '', /^text\/plain/);
      assert.equal(await response.text(), 'Not found');
    }
  });
});
