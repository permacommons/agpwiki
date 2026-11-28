import './_use-database.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import express from 'express';

import { randomBytes } from 'node:crypto';

import { initializePostgreSQL } from '../src/db.js';
import User from '../src/models/user.js';
import { signOffPage, withdrawPageSignoff } from '../src/services/page-signoff-service.js';
import { setProposalLinks } from '../src/services/proposal-links-service.js';
import { setProposalStatus } from '../src/services/proposal-status-service.js';
import { createWikiPage, updateWikiPage } from '../src/services/wiki-page-service.js';
import { registerToolRoutes } from '../src/routes/tools.js';


let sharedDal: Awaited<ReturnType<typeof initializePostgreSQL>> | null = null;

test.after(async () => {
  if (sharedDal) {
    await sharedDal.disconnect();
    sharedDal = null;
  }
});

const makeTestServer = async () => {
  sharedDal ??= await initializePostgreSQL();
  const app = express();
  app.use((req, res, next) => {
    (req as express.Request & { t: (key: string, options?: Record<string, unknown>) => string }).t = (
      key,
      options
    ) => (options ? `${key}${JSON.stringify(options)}` : key);
    res.locals.locale = 'en';
    res.locals.languageOptions = [];
    res.locals.currentUserName = null;
    res.locals.currentPath = req.originalUrl || '/';
    res.locals.accountBannerHtml = '';
    res.render = ((view: string, options?: Record<string, unknown>) => {
      res.json({ view, bodyHtml: options?.bodyHtml });
    }) as express.Response['render'];
    next();
  });
  registerToolRoutes(app);

  const server = http.createServer(app);
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('No address'));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((res, rej) => server.close(error => (error ? rej(error) : res()))),
      });
    });
  });
};

const fetchPagesBody = async (baseUrl: string, query: string) => {
  const response = await fetch(`${baseUrl}/tool/pages${query}`);
  assert.equal(response.status, 200, `GET /tool/pages${query}`);
  const { bodyHtml } = (await response.json()) as { bodyHtml: string };
  return bodyHtml;
};

test('GET /tool/pages truncates fractional page and per values to integers', async () => {
  const server = await makeTestServer();
  try {
    const bodyHtml = await fetchPagesBody(server.url, '?page=2.9&per=1.5');
    assert.match(bodyHtml, /tool\.pagination\{"page":2,/);
    assert.match(bodyHtml, /href="\/tool\/pages\?page=1&per=1"/);
  } finally {
    await server.close();
  }
});

test('GET /tool/pages falls back to defaults and clamps out-of-range values', async () => {
  const server = await makeTestServer();
  try {
    const garbage = await fetchPagesBody(server.url, '?page=abc&per=xyz');
    assert.match(garbage, /tool\.pagination\{"page":1,/);
    assert.doesNotMatch(garbage, /href="\/tool\/pages\?page=0/);

    const negative = await fetchPagesBody(server.url, '?page=-4.2&per=-3.7');
    assert.match(negative, /tool\.pagination\{"page":1,/);

    const huge = await fetchPagesBody(server.url, '?page=99999999999999999999&per=500');
    assert.match(huge, /per=200"/);
  } finally {
    await server.close();
  }
});

test('GET /api/recent-changes accepts fractional and garbage limits', async () => {
  const server = await makeTestServer();
  try {
    for (const limit of ['1.5', 'abc', '-2', '1e3']) {
      const response = await fetch(`${server.url}/api/recent-changes?limit=${limit}`);
      assert.equal(response.status, 200, `limit=${limit}`);
    }
  } finally {
    await server.close();
  }
});

test('GET /api/recent-changes includes archived revisions and excludes deleted revisions', async () => {
  const server = await makeTestServer();
  const dal = sharedDal ?? (await initializePostgreSQL());
  const stamp = Date.now();
  const slug = `recent-changes-visibility-${stamp}`;
  try {
    const user = await User.create({
      username: `recentchanges${stamp}`,
      displayName: 'Recent Changes Test',
      email: `${slug}@example.com`,
      passwordHash: randomBytes(32).toString('hex'),
    });
    const created = await createWikiPage(
      dal,
      { slug, title: { en: 'Recent Changes Visibility' }, body: { en: 'Original text.' } },
      user.id
    );
    const updated = await updateWikiPage(
      dal,
      { slug, body: { en: 'Revised text.' }, revSummary: { en: 'Revise text.' } },
      user.id
    );
    await dal.query('UPDATE pages SET _rev_deleted = true WHERE _rev_id = $1', [updated.currentRevId]);

    const response = await fetch(`${server.url}/api/recent-changes?limit=100`);
    assert.equal(response.status, 200);
    const { changes } = (await response.json()) as { changes: Array<{ slug: string; revId: string }> };
    assert.deepEqual(changes.filter(change => change.slug === slug).map(change => change.revId), [created.currentRevId]);
  } finally {
    await server.close();
  }
});

test('GET /tool/proposals groups proposals by status, open ones first', async () => {
  const server = await makeTestServer();
  const dal = sharedDal ?? (await initializePostgreSQL());
  const stamp = Date.now();
  const prefix = `meta/proposals/test-list-${stamp}`;
  const user = await User.create({
    username: `proposallist${stamp}`,
    displayName: 'Proposal List Test',
    email: `proposal-list-${stamp}@example.com`,
    passwordHash: randomBytes(32).toString('hex'),
    createdAt: new Date(),
  });
  try {
    await createWikiPage(dal, { slug: `${prefix}-draftless`, title: { en: 'Without status' }, body: { en: 'Text.' } }, user.id);
    // Proposals created before new ones started as Draft have no status.
    await dal.query(
      `UPDATE pages SET properties = properties - 'proposal' WHERE slug = $1 AND _old_rev_of IS NULL`,
      [`${prefix}-draftless`]
    );
    await createWikiPage(dal, { slug: `${prefix}-open`, title: { en: 'Open one' }, body: { en: 'Text.' } }, user.id);
    await setProposalStatus(dal, { slug: `${prefix}-open`, status: 'open' }, user.id);

    const response = await fetch(`${server.url}/tool/proposals`);
    assert.equal(response.status, 200);
    const { bodyHtml } = (await response.json()) as { bodyHtml: string };
    const openAt = bodyHtml.indexOf(`/${prefix}-open"`);
    const noneAt = bodyHtml.indexOf(`/${prefix}-draftless"`);
    assert.ok(openAt > -1 && noneAt > -1, 'both proposals are listed');
    assert.ok(openAt < noneAt, 'open proposals come before those without a status');
    assert.match(bodyHtml, /proposal-status--open">proposalStatus\.status\.open</);
    assert.match(bodyHtml, /proposal-status--none">proposalStatus\.noStatus</);
    assert.match(bodyHtml, /tool\.proposalsDescription\{&quot;count&quot;:\d+\}/);
  } finally {
    await server.close();
  }
});

test('GET /tool/proposals shows who started each proposal, its positions and its last change', async () => {
  const server = await makeTestServer();
  const dal = sharedDal ?? (await initializePostgreSQL());
  const stamp = Date.now();
  const prefix = `meta/proposals/test-table-${stamp}`;
  const makeUser = (role: string) =>
    User.create({
      username: `proposaltable${role}${stamp}`,
      displayName: `Proposal Table ${role}`,
      email: `proposal-table-${role}-${stamp}@example.com`,
      passwordHash: randomBytes(32).toString('hex'),
      createdAt: new Date(),
    });
  const [author, first, second, third] = [
    await makeUser('author'),
    await makeUser('first'),
    await makeUser('second'),
    await makeUser('third'),
  ];
  try {
    await createWikiPage(dal, { slug: `${prefix}-main`, title: { en: 'Table main' }, body: { en: 'Text.' } }, author.id);
    await createWikiPage(dal, { slug: `${prefix}-part`, title: { en: 'Table part' }, body: { en: 'Text.' } }, author.id);
    await setProposalLinks(dal, { slug: `${prefix}-part`, parent: `${prefix}-main` }, author.id);
    await setProposalStatus(dal, { slug: `${prefix}-part`, status: 'open' }, author.id);
    await setProposalStatus(dal, { slug: `${prefix}-main`, status: 'open' }, author.id);

    await signOffPage(dal, { slug: `${prefix}-main`, stance: 'support' }, first.id);
    await signOffPage(dal, { slug: `${prefix}-main`, stance: 'support' }, second.id);
    await signOffPage(dal, { slug: `${prefix}-main`, stance: 'oppose' }, third.id);
    await withdrawPageSignoff(dal, { slug: `${prefix}-main` }, third.id);

    const response = await fetch(`${server.url}/tool/proposals`);
    const { bodyHtml } = (await response.json()) as { bodyHtml: string };
    const row = (slug: string) => {
      const match = bodyHtml.match(new RegExp(`<tr>\\s*<td class="proposal-table-title"><a href="/${slug}">[\\s\\S]*?</tr>`));
      assert.ok(match, `row for ${slug}`);
      return match[0];
    };

    assert.match(bodyHtml, /<table class="proposal-table">/);
    assert.match(bodyHtml, /<th scope="col">tool\.proposalsColumnAuthor<\/th>/);

    const main = row(`${prefix}-main`);
    assert.match(main, new RegExp(`href="/user/proposaltableauthor${stamp}">Proposal Table author</a>`));
    assert.match(main, /page-signoff-stance--support">signoff\.count\.support\{&quot;count&quot;:2\}/);
    assert.doesNotMatch(main, /page-signoff-stance--oppose|page-signoff-stance--neutral/);
    assert.match(main, /<time datetime="\d{4}-\d\d-\d\dT/);

    const part = row(`${prefix}-part`);
    assert.match(part, new RegExp(`proposal-table-parent">proposalLinks\\.partOf <a href="/${prefix}-main">Table main</a>`));
    assert.match(part, /proposal-table-none">tool\.proposalsNoPositions</);
    assert.ok(
      bodyHtml.indexOf(`href="/${prefix}-main"`) < bodyHtml.indexOf(`<td class="proposal-table-title"><a href="/${prefix}-part"`),
      'the main proposal, changed last, comes first'
    );
  } finally {
    await server.close();
  }
});

test('GET /tool/issues shows one kind at a time, and the old Wikidata list redirects to it', async () => {
  const server = await makeTestServer();
  try {
    const response = await fetch(`${server.url}/tool/issues?kind=no-wikidata`);
    assert.equal(response.status, 200);
    const { bodyHtml } = (await response.json()) as { bodyHtml: string };
    assert.match(bodyHtml, /class="issue-kind issue-kind--current" href="\/tool\/issues\?kind=no-wikidata" aria-current="page">issues\.kind\.no-wikidata/);
    assert.match(bodyHtml, /href="\/tool\/issues\?kind=unchecked">issues\.kind\.unchecked/);
    assert.doesNotMatch(bodyHtml, /issue-check-filter/);

    const checks = (await (await fetch(`${server.url}/tool/issues?kind=check-issues&check=copy_edit`)).json()) as { bodyHtml: string };
    assert.match(checks.bodyHtml, /issue-check-filter/);
    assert.match(checks.bodyHtml, /check=copy_edit" aria-current="page"/);

    // Unknown kinds fall back to the first one.
    const fallback = (await (await fetch(`${server.url}/tool/issues?kind=nope`)).json()) as { bodyHtml: string };
    assert.match(fallback.bodyHtml, /kind=unchecked" aria-current="page"/);

    const redirect = await fetch(`${server.url}/tool/missing-wikidata`, { redirect: 'manual' });
    assert.equal(redirect.status, 301);
    assert.equal(redirect.headers.get('location'), '/tool/issues?kind=no-wikidata');
  } finally {
    await server.close();
  }
});

test('The recent-changes pages are tabs of one Recent changes page', async () => {
  const server = await makeTestServer();
  try {
    for (const [path, key] of [
      ['/tool/recent-changes', 'recentTabs.pages'],
      ['/tool/recent-citations', 'recentTabs.citations'],
    ]) {
      const response = await fetch(`${server.url}${path}`);
      assert.equal(response.status, 200);
      const { bodyHtml } = (await response.json()) as { bodyHtml: string };
      assert.match(bodyHtml, /<nav class="tool-tabs" aria-label="recentTabs\.label">/);
      assert.ok(bodyHtml.includes(`class="tool-tab tool-tab--current" href="${path}" aria-current="page">${key}<`));
      for (const href of ['/tool/recent-changes', '/tool/recent-checks', '/tool/recent-citations', '/tool/recent-claims', '/tool/recent-media']) {
        assert.ok(bodyHtml.includes(`href="${href}"`), href);
      }
    }
  } finally {
    await server.close();
  }
});

test('Recent changes show one compact line per change, with its links first', async () => {
  const server = await makeTestServer();
  const dal = sharedDal ?? (await initializePostgreSQL());
  const stamp = Date.now();
  const slug = `test-compact-${stamp}`;
  const user = await User.create({
    username: `compactlist${stamp}`,
    displayName: 'Compact List Test',
    email: `compact-list-${stamp}@example.com`,
    passwordHash: randomBytes(32).toString('hex'),
    createdAt: new Date(),
  });
  try {
    await createWikiPage(dal, { slug, title: { en: 'Compact' }, body: { en: 'Text.' } }, user.id);
    const response = await fetch(`${server.url}/tool/recent-changes`);
    assert.equal(response.status, 200);
    const { bodyHtml } = (await response.json()) as { bodyHtml: string };
    assert.match(bodyHtml, /<ul class="change-list change-list--compact">/);
    const item = bodyHtml.slice(bodyHtml.lastIndexOf('<li>', bodyHtml.indexOf(`/${slug}`)));
    assert.ok(item.indexOf('change-actions') < item.indexOf('change-meta'), 'links come first');
  } finally {
    await server.close();
  }
});

test('GET /tool/proposals lists draft proposals only on request', async () => {
  const server = await makeTestServer();
  const dal = sharedDal ?? (await initializePostgreSQL());
  const stamp = Date.now();
  const prefix = `meta/proposals/test-drafts-${stamp}`;
  const user = await User.create({
    username: `proposaldrafts${stamp}`,
    displayName: 'Proposal Drafts Test',
    email: `proposal-drafts-${stamp}@example.com`,
    passwordHash: randomBytes(32).toString('hex'),
    createdAt: new Date(),
  });
  try {
    await createWikiPage(dal, { slug: `${prefix}-draft`, title: { en: 'Draft one' }, body: { en: 'Text.' } }, user.id);
    await setProposalStatus(dal, { slug: `${prefix}-draft`, status: 'draft' }, user.id);
    await createWikiPage(dal, { slug: `${prefix}-open`, title: { en: 'Open two' }, body: { en: 'Text.' } }, user.id);
    await setProposalStatus(dal, { slug: `${prefix}-open`, status: 'open' }, user.id);

    const list = async (query: string) => {
      const response = await fetch(`${server.url}/tool/proposals${query}`);
      assert.equal(response.status, 200);
      return ((await response.json()) as { bodyHtml: string }).bodyHtml;
    };
    const hidden = await list('');
    assert.ok(hidden.includes(`/${prefix}-open"`));
    assert.equal(hidden.includes(`/${prefix}-draft"`), false);
    assert.match(hidden, /href="\/tool\/proposals\?drafts=1">tool\.proposalsShowDrafts/);
    const shown = await list('?drafts=1');
    assert.ok(shown.includes(`/${prefix}-draft"`));
    assert.match(shown, /href="\/tool\/proposals">tool\.proposalsHideDrafts/);
  } finally {
    await server.close();
  }
});

test('Recent changes label drafts, but not articles named after drafts', async () => {
  const server = await makeTestServer();
  const dal = sharedDal ?? (await initializePostgreSQL());
  const stamp = Date.now();
  const slug = `test-recent-draft-${stamp}`;
  const user = await User.create({
    username: `recentdraft${stamp}`,
    displayName: 'Recent Draft Test',
    email: `recent-draft-${stamp}@example.com`,
    passwordHash: randomBytes(32).toString('hex'),
    createdAt: new Date(),
  });
  try {
    await createWikiPage(dal, { slug, title: { en: 'A draft' }, body: { en: 'Text.' }, draft: true }, user.id);
    await createWikiPage(dal, { slug: `${slug}-draft-horse`, title: { en: 'Draft horse' } }, user.id);
    const response = await fetch(`${server.url}/tool/recent-changes`);
    const { bodyHtml } = (await response.json()) as { bodyHtml: string };
    const itemOf = (path: string) => {
      const at = bodyHtml.indexOf(`href="${path}"`);
      assert.ok(at > -1, path);
      return bodyHtml.slice(bodyHtml.lastIndexOf('<li>', at), bodyHtml.indexOf('</li>', at));
    };
    assert.match(itemOf(`/draft/${slug}`), /<span class="change-badge">draft\.recentLabel<\/span>/);
    assert.doesNotMatch(itemOf(`/${slug}-draft-horse`), /change-badge/);
  } finally {
    await server.close();
  }
});
