import './_use-database.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { decodeHTML } from 'entities';
import express from 'express';

import { i18next, initializeI18n } from '../src/i18n.js';
import { ValidationError } from '../src/lib/errors.js';
import { registerBlogRoutes } from '../src/routes/blog.js';
import { createBlogPost, deleteBlogPost, updateBlogPost } from '../src/services/blog-post-service.js';
import { createCitation } from '../src/services/citation-service.js';
import { createMedia } from '../src/services/media-service.js';
import { BLOG_ADMIN_ROLE, grantRoleUpsert } from '../src/services/roles.js';
import { getSiteBaseUrl } from '../src/services/site-config.js';
import { createTestUser, getDal } from './_service-fixtures.js';

const parse = (xml: string) => new DOMParser({
  errorHandler: (_level, message) => assert.fail(message),
}).parseFromString(xml, 'application/xml').documentElement;

test('Blog discovery and Atom feed follow publications, translations and edits', async t => {
  const dal = await getDal();
  const user = await createTestUser();
  await grantRoleUpsert(dal, user.id, BLOG_ADMIN_ROLE);
  await initializeI18n();
  const app = express();
  app.set('view engine', 'hbs');
  app.use((req, res, next) => {
    req.t = i18next.getFixedT('de');
    res.locals.locale = 'de';
    res.locals.languageOptions = [];
    next();
  });
  registerBlogRoutes(app);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const blog = `http://127.0.0.1:${address.port}/blog`;
  const feed = blog + '/feed';
  const base = getSiteBaseUrl();
  const empty = parse(await (await fetch(feed)).text());
  assert.equal(empty.namespaceURI, 'http://www.w3.org/2005/Atom');
  assert.equal(empty.getElementsByTagName('entry').length, 0);

  await createCitation(dal, {
    key: 'feed-source', data: { type: 'webpage', title: 'Source title', URL: 'https://example.org/source' },
  }, user.id);
  await createMedia(dal, { slug: 'photo', commonsTitle: 'File:Photo.jpg' }, user.id, {
    commonsFetcher: async () => ({
      mediaType: 'image',
      data: {
        commonsPageUrl: 'https://commons.wikimedia.org/wiki/File:Photo.jpg',
        mime: 'image/jpeg', width: 1200, height: 900, thumbnailUrlTemplate: null,
        originalUrl: 'https://example.org/photo.jpg', fetchedAt: new Date().toISOString(),
      },
    }),
  });
  const slug = 'announcement';
  const revSummary = { en: 'Edit' };
  await assert.rejects(createBlogPost(dal, { slug: 'Feed' }, user.id), ValidationError);
  const post = await createBlogPost(dal, {
    slug, canonicalLanguage: 'fr',
    title: { en: 'Hello', fr: 'Une &amp; deux', de: 'Hallo' },
    summary: { en: 'English', fr: '**Résumé** [Lire](#details)' },
    body: {
      en: 'English', de: 'Guten Tag',
      fr: '[Lire](/meta/scope?a=1&b=2) [@feed-source]\n\n![Photo](/media/photo){size=500}',
    },
  }, user.id);
  await assert.rejects(updateBlogPost(dal, { slug, newSlug: 'feed', revSummary }, user.id), ValidationError);
  for (const path of ['', '/' + slug]) {
    const html = decodeHTML(await (await fetch(blog + path)).text());
    assert.ok(html.includes(`<link rel="alternate" type="application/atom+xml" href="${base}/blog/feed?lang=de"`));
    if (!path) {
      const link = html.match(/<a class="blog-subscribe"[^>]*>.*?<\/a>/)?.[0] ?? '';
      assert.ok(link.includes(`href="${base}/blog/feed?lang=de"`));
      assert.match(link, /<svg [^>]*aria-hidden="true"/);
      assert.ok(link.includes(i18next.t('blog.subscribe', { lng: 'de' })));
    }
  }
  const response = await fetch(feed);
  assert.match(response.headers.get('content-type') ?? '', /^application\/atom\+xml/);
  const etag = response.headers.get('etag');
  assert.ok(etag);
  const root = parse(await response.text());
  const entry = root.getElementsByTagName('entry')[0]!;
  assert.equal(entry.getElementsByTagName('id')[0]?.textContent, 'urn:uuid:' + post.id);
  assert.equal(entry.getElementsByTagName('title')[0]?.textContent, 'Une & deux');
  const content = entry.getElementsByTagName('content')[0]?.textContent ?? '';
  assert.ok(content.includes(`href="${base}/meta/scope?a=1&amp;b=2"`));
  assert.ok(content.includes(`src="${base}/media-files/photo/500?v=`));
  assert.ok(content.includes('Source title'));
  const frenchUrl = base + '/blog/announcement?lang=fr';
  assert.equal(entry.getElementsByTagName('link')[0]?.getAttribute('href'), frenchUrl);
  assert.ok(content.includes(`href="${frenchUrl}#`));
  const fallback = parse(await (await fetch(feed + '?lang=es')).text());
  const untranslated = fallback.getElementsByTagName('entry')[0]!;
  assert.equal(untranslated.getElementsByTagName('link')[0]?.getAttribute('href'), frenchUrl);
  assert.ok(untranslated.getElementsByTagName('content')[0]?.textContent?.includes(`href="${frenchUrl}#`));
  const conditional = () => fetch(feed, { headers: { 'If-None-Match': etag }, cache: 'force-cache' });
  assert.equal((await conditional()).status, 304);
  const german = parse(await (await fetch(feed + '?lang=de')).text());
  const translated = german.getElementsByTagName('entry')[0]!;
  assert.equal(translated.getElementsByTagName('link')[0]?.getAttribute('href'), base + '/blog/announcement?lang=de');
  assert.match(german.getElementsByTagName('content')[0]?.textContent ?? '', /Guten Tag/);
  assert.equal(german.getElementsByTagName('summary')[0]?.getAttribute('xml:lang'), 'fr');
  const summary = german.getElementsByTagName('summary')[0]?.textContent ?? '';
  assert.match(summary, /<strong>Résumé<\/strong>/);
  assert.ok(summary.includes(`href="${frenchUrl}#details"`));

  await createBlogPost(dal, { slug: 'newer', title: { en: 'Newer' } }, user.id);
  const edited = await updateBlogPost(dal, { slug, newSlug: 'renamed', revSummary }, user.id);
  const changed = await conditional();
  assert.equal(changed.status, 200);
  const updated = parse(await changed.text());
  assert.equal(updated.getElementsByTagName('updated')[0]?.textContent, edited.updatedAt?.toISOString());
  const renamed = updated.getElementsByTagName('entry')[1]!;
  assert.equal(renamed.getElementsByTagName('id')[0]?.textContent, 'urn:uuid:' + post.id);
  assert.equal(renamed.getElementsByTagName('link')[0]?.getAttribute('href'), base + '/blog/renamed?lang=fr');
  assert.equal(renamed.getElementsByTagName('published')[0]?.textContent, post.createdAt?.toISOString());
  assert.equal(renamed.getElementsByTagName('updated')[0]?.textContent, edited.updatedAt?.toISOString());
  await deleteBlogPost(dal, { slug: 'newer', revSummary }, user.id);
  const afterDeletion = parse(await (await fetch(feed)).text());
  assert.equal(afterDeletion.getElementsByTagName('entry').length, 1);
  const deletionTime = afterDeletion.getElementsByTagName('updated')[0]!.textContent!;
  assert.ok(deletionTime > edited.updatedAt!.toISOString());
  await deleteBlogPost(dal, { slug: 'renamed', revSummary }, user.id);
  const emptied = parse(await (await fetch(feed)).text());
  assert.equal(emptied.getElementsByTagName('entry').length, 0);
  const emptiedTime = emptied.getElementsByTagName('updated')[0]!.textContent!;
  assert.ok(emptiedTime > deletionTime);
  const polled = parse(await (await fetch(feed)).text());
  assert.equal(polled.getElementsByTagName('updated')[0]?.textContent, emptiedTime);

  await createBlogPost(dal, { slug: 'outside-window' }, user.id);
  for (let i = 0; i < 20; i++) await createBlogPost(dal, { slug: 'post-' + i }, user.id);
  const fullFeed = await (await fetch(feed)).text();
  await deleteBlogPost(dal, { slug: 'outside-window', revSummary }, user.id);
  assert.equal(await (await fetch(feed)).text(), fullFeed);
  const recent = parse(fullFeed).getElementsByTagName('entry');
  assert.equal(recent.length, 20);
  assert.equal(recent[0]?.getElementsByTagName('title')[0]?.textContent, 'post-19');
  assert.equal(recent[19]?.getElementsByTagName('title')[0]?.textContent, 'post-0');
});
