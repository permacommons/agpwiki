import './_use-database.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

import express from 'express';
import hbs from 'hbs';

import { initializePostgreSQL } from '../src/db.js';
import { createMcpServer } from '../src/mcp/core.js';
import { registerDiscussionRoutes } from '../src/routes/discussion.js';
import { registerPageRoutes } from '../src/routes/pages.js';
import { listPageDiscussionSlugs } from '../src/services/discussion-service.js';
import { findCurrentPageIdBySlug, resolvePageSlugOrId } from '../src/services/page-lookup-service.js';
import { grantRoleUpsert, WIKI_ADMIN_ROLE } from '../src/services/roles.js';
import { addWikiPageAlias, createWikiPage, deleteWikiPage, listWikiPageResources, updateWikiPage } from '../src/services/wiki-page-service.js';
import { insertTestUser } from './_test-users.js';


let sharedDal: Awaited<ReturnType<typeof initializePostgreSQL>> | null = null;

test.after(async () => {
  if (sharedDal) {
    await sharedDal.disconnect();
    sharedDal = null;
  }
});

const getDal = async () => {
  sharedDal ??= await initializePostgreSQL();
  return sharedDal;
};

const createTestUser = () => insertTestUser({ prefix: 'permalinktest', displayName: 'Permalink Test' });

const startServer = async () => {
  const app = express();
  app.use((req, res, next) => {
    req.t = ((key: string) => key) as typeof req.t;
    res.locals.locale = 'en';
    res.locals.languageOptions = [];
    res.locals.accountBannerHtml = '';
    res.render = ((_view: string, options?: Record<string, unknown>) => {
      res.json({ permanentLinkUrl: options?.permanentLinkUrl ?? null });
    }) as express.Response['render'];
    next();
  });
  registerDiscussionRoutes(app);
  registerPageRoutes(app);
  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
};

type ToolHandler = (args: unknown) => Promise<{ isError?: boolean; structuredContent: unknown }>;

const getToolHandlers = (server: object) =>
  (server as { _registeredTools: Record<string, { handler: ToolHandler }> })._registeredTools;

test('Resource and address lookups follow renames and ignore deleted pages', async t => {
  const dal = await getDal();
  const prefix = `test-read-projections-${randomUUID()}`;
  const user = await createTestUser();
  await grantRoleUpsert(dal, user.id, WIKI_ADMIN_ROLE);
  const page = await createWikiPage(dal, {
    slug: `${prefix}-old`, title: { en: 'Projected resource title' }, body: { en: 'Page text.' },
  }, user.id);
  const slug = `${prefix}-new`;
  await updateWikiPage(dal, { slug: page.slug, newSlug: slug, revSummary: { en: 'Rename.' } }, user.id);
  const originalQuery = dal.query.bind(dal);
  const columns: string[] = [];
  const spy = t.mock.method(dal, 'query', async (...args: Parameters<typeof dal.query>) => {
    const result = await originalQuery(...args);
    columns.push(...result.fields.map(field => field.name));
    return result;
  });
  const listing = await listWikiPageResources(dal);
  spy.mock.restore();
  assert.ok(columns.length > 0);
  assert.ok(!columns.includes('body'));
  assert.deepEqual(listing.pages.find(item => item.slug === slug), { slug, name: 'Projected resource title' });
  assert.ok(!listing.pages.some(item => item.slug === page.slug));
  assert.equal(await findCurrentPageIdBySlug(slug), page.id);
  assert.equal(await findCurrentPageIdBySlug(page.slug), page.id);
  assert.equal(await findCurrentPageIdBySlug(`${prefix}-missing`), null);
  assert.equal(await resolvePageSlugOrId(page.id.toUpperCase()), slug);
  assert.deepEqual(await listPageDiscussionSlugs(dal, { id: page.id, slug }), [slug, page.slug]);
  await deleteWikiPage(dal, { slug, revSummary: { en: 'Delete.' } }, user.id);
  assert.equal(await findCurrentPageIdBySlug(slug), null);
  assert.equal(await findCurrentPageIdBySlug(page.slug), null);
  assert.equal(await resolvePageSlugOrId(page.id), page.id);
  assert.ok(!(await listWikiPageResources(dal)).pages.some(item => item.slug === slug));
});

test('A permanent link leads to the page under its current address', async () => {
  const dal = await getDal();
  const prefix = `test-permalink-${randomUUID()}`;
  const server = await startServer();
  try {
    const user = await createTestUser();
    const page = await createWikiPage(
      dal,
      { slug: `${prefix}-old`, title: { en: `${prefix} Old` }, body: { en: 'Text.' } },
      user.id
    );

    const reservedSlug = `id/${randomUUID()}`;
    await assert.rejects(
      createWikiPage(dal, { slug: reservedSlug, title: { en: 'Reserved' }, body: { en: 'Text.' } }, user.id),
      /reserved/
    );
    await assert.rejects(
      updateWikiPage(dal, { slug: page.slug, newSlug: reservedSlug, revSummary: { en: 'Rename.' } }, user.id),
      /reserved/
    );
    await assert.rejects(
      addWikiPageAlias(dal, { slug: reservedSlug, pageSlug: page.slug }, user.id),
      /reserved/
    );

    const viewed = await fetch(`${server.url}/${prefix}-old`);
    assert.equal(viewed.status, 200);
    const { permanentLinkUrl } = (await viewed.json()) as { permanentLinkUrl: string };
    assert.match(permanentLinkUrl, new RegExp(`/id/${page.id}$`));

    const first = await fetch(`${server.url}/id/${page.id}`, { redirect: 'manual' });
    assert.equal(first.status, 302);
    assert.equal(first.headers.get('location'), `/${prefix}-old`);

    await updateWikiPage(
      dal,
      { slug: `${prefix}-old`, newSlug: `${prefix}-new`, revSummary: { en: 'Rename.' } },
      user.id
    );
    // The same link follows the rename, keeps the query and takes any case.
    const renamed = await fetch(`${server.url}/id/${page.id.toUpperCase()}?lang=en`, { redirect: 'manual' });
    assert.equal(renamed.status, 302);
    assert.equal(renamed.headers.get('location'), `/${prefix}-new?lang=en`);

    const unknown = await fetch(`${server.url}/id/${randomUUID()}`, { redirect: 'manual' });
    assert.equal(unknown.status, 404);
    // Anything else under /id/ is an ordinary address.
    const notAnId = await fetch(`${server.url}/id/${prefix}`, { redirect: 'manual' });
    assert.equal(notAnId.status, 404);
  } finally {
    await server.close();
  }
});

test('A deleted page answers its permanent link like its old address', async () => {
  const dal = await getDal();
  const prefix = `test-permalink-deleted-${randomUUID()}`;
  const server = await startServer();
  try {
    const user = await createTestUser();
    await grantRoleUpsert(dal, user.id, WIKI_ADMIN_ROLE);
    const page = await createWikiPage(
      dal,
      { slug: prefix, title: { en: `${prefix} Deleted` }, body: { en: 'Text.' } },
      user.id
    );
    await deleteWikiPage(dal, { slug: prefix, revSummary: { en: 'Delete test page.' } }, user.id);

    const viaAddress = await fetch(`${server.url}/${prefix}`, { redirect: 'manual' });
    const viaId = await fetch(`${server.url}/id/${page.id}`, { redirect: 'manual' });
    assert.equal(viaId.status, viaAddress.status);
    assert.equal(await viaId.text(), await viaAddress.text());
    assert.equal(await resolvePageSlugOrId(page.id), page.id);
  } finally {
    await server.close();
  }
});

test('MCP page tools accept a page ID in place of its slug', async () => {
  const dal = await getDal();
  const prefix = `test-permalink-mcp-${randomUUID()}`;
  const user = await createTestUser();
  const page = await createWikiPage(
    dal,
    { slug: `${prefix}-old`, title: { en: `${prefix} By ID` }, body: { en: 'Text.' } },
    user.id
  );
  await updateWikiPage(
    dal,
    { slug: `${prefix}-old`, newSlug: `${prefix}-new`, revSummary: { en: 'Rename.' } },
    user.id
  );

  assert.equal(await resolvePageSlugOrId(page.id), `${prefix}-new`);
  assert.equal(await resolvePageSlugOrId(`${prefix}-old`), `${prefix}-old`);

  const tools = getToolHandlers(createMcpServer().server);
  const read = await tools.wiki_readPage.handler({ slug: page.id });
  assert.equal(read.isError, undefined);
  const readPayload = read.structuredContent as { id: string; slug: string };
  assert.equal(readPayload.id, page.id);
  assert.equal(readPayload.slug, `${prefix}-new`);

  const revisions = await tools.history_list.handler({ kind: 'page', slug: page.id });
  assert.equal((revisions.structuredContent as { pageId: string }).pageId, page.id);

  const missing = await tools.wiki_readPage.handler({ slug: randomUUID() });
  assert.equal(missing.isError, true);
});

test('The Tools menu offers the permanent link on pages only, without showing the ID', () => {
  const handlebars = hbs.create().handlebars;
  handlebars.registerHelper('__', (key: string) => key);
  handlebars.registerHelper('urlencode', (value: string) => encodeURIComponent(value));
  handlebars.registerHelper('eq', (a: unknown, b: unknown) => a === b);
  handlebars.registerHelper('findLanguageLabel', () => '');
  const source = fs.readFileSync(path.resolve(process.cwd(), 'views/partials/header.hbs'), 'utf8');
  const render = handlebars.compile(source);

  const url = 'https://agpedia.org/id/82796d63-a4e1-47d1-9f29-11a703d7dcc9';
  const onPage = render({ permanentLinkUrl: url });
  assert.match(
    onPage,
    /<a\s+class="tools-menu-link tools-menu-link--page"\s+href="https:\/\/agpedia\.org\/id\/82796d63-a4e1-47d1-9f29-11a703d7dcc9"[^>]*data-permanent-link[^>]*data-copied-label="nav\.permanentLinkCopied"\s*>nav\.permanentLink<\/a>/
  );
  // The ID is only in the link's address, never in its text.
  assert.equal(onPage.split('82796d63').length - 1, 1);

  assert.doesNotMatch(render({}), /data-permanent-link/);
});

test('MCP creates bare action names and comments pages that remain readable on the web', async () => {
  const dal = await getDal();
  const user = await createTestUser();
  const web = await startServer();
  const { server } = createMcpServer({ skipPolicyCheck: true });
  const client = new Client({ name: 'slug-routing-test', version: '1' });
  try {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const send = clientTransport.send.bind(clientTransport);
    clientTransport.send = (message, options) => send(message, {
      ...options, authInfo: { token: 'test', clientId: 'test', scopes: [], extra: { userId: user.id } },
    });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    for (const slug of [
      'comments', 'meta/comments', 'foo/comments', 'checks', 'discussion',
      'operator-edit', 'operator-edit/dismiss-banner', 'publish-draft',
      'proposal-links', 'proposal-status', 'position-reply', 'sign-off',
    ]) {
      const result = await client.callTool({
        name: 'wiki_createPage',
        arguments: {
          slug, title: { en: randomUUID() }, body: { en: 'Routing fixture.' },
          canonicalLanguage: 'en', policyHash: 'test',
        },
      });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      const page = result.structuredContent as { id: string };
      const response = await fetch(`${web.url}/${slug}`);
      assert.equal(response.status, 200, slug);
      const rendered = await response.json() as { permanentLinkUrl: string };
      assert.ok(rendered.permanentLinkUrl.endsWith(`/id/${page.id}`), slug);
    }

    for (const slug of [
      'foo/discussion', 'foo/checks', 'foo/checks/bar', 'foo/operator-edit',
      'foo/operator-edit/dismiss-banner', 'foo/publish-draft', 'foo/proposal-links',
      'foo/proposal-status', 'foo/position-reply', 'foo/sign-off',
    ]) {
      const result = await client.callTool({
        name: 'wiki_createPage',
        arguments: { slug, title: { en: randomUUID() }, policyHash: 'test' },
      });
      assert.equal(result.isError, true, slug);
      const payload = result.structuredContent as { error: { code: string; message: string } };
      assert.equal(payload.error.code, 'invalid_request', slug);
      assert.match(payload.error.message, /reserved/, slug);
      await assert.rejects(
        addWikiPageAlias(dal, { slug, pageSlug: 'discussion' }, user.id),
        /reserved/
      );
    }
  } finally {
    await client.close();
    await server.close();
    await web.close();
  }
});
