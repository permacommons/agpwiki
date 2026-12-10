import './_use-database.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { initializePostgreSQL } from '../src/db.js';
import { createMcpServer } from '../src/mcp/core.js';
import { REMOVED_HISTORY_TOOLS } from '../src/mcp/history.js';
import {
  createBlogPost,
  diffBlogPostRevisions,
  listBlogPostRevisions,
  readBlogPostRevision,
  updateBlogPost,
} from '../src/services/blog-post-service.js';
import {
  createCitationClaim,
  diffCitationClaimRevisions,
  listCitationClaimRevisions,
  readCitationClaimRevision,
  updateCitationClaim,
} from '../src/services/citation-claim-service.js';
import {
  createCitation,
  diffCitationRevisions,
  listCitationRevisions,
  readCitationRevision,
  updateCitation,
} from '../src/services/citation-service.js';
import {
  createMedia,
  diffMediaRevisions,
  listMediaRevisions,
  readMediaRevision,
  updateMedia,
} from '../src/services/media-service.js';
import {
  createPageCheck,
  diffPageCheckRevisions,
  listPageCheckRevisions,
  readPageCheckRevision,
  updatePageCheck,
} from '../src/services/page-check-service.js';
import { BLOG_AUTHOR_ROLE, grantRoleUpsert } from '../src/services/roles.js';
import { createWikiPage, updateWikiPage } from '../src/services/wiki-page-service.js';
import { insertTestUser, uniqueSuffix } from './_test-users.js';

type Dal = Awaited<ReturnType<typeof initializePostgreSQL>>;
type ToolResult = { isError?: boolean; structuredContent: unknown };
type ToolHandler = (args: unknown, extra?: { authInfo?: { extra?: { userId?: string } } }) => Promise<ToolResult>;
type RevisionList = { revisions: Array<{ revId: string }> };

let sharedDal: Dal | null = null;
const getDal = async () => {
  sharedDal ??= await initializePostgreSQL();
  return sharedDal;
};
test.after(async () => {
  if (sharedDal) {
    await sharedDal.disconnect();
    sharedDal = null;
  }
});

const toolsFor = (userRoles: string[] = []) => {
  const { server } = createMcpServer({ userRoles, skipPolicyCheck: true });
  const tools = (server as unknown as { _registeredTools: Record<string, { handler: ToolHandler }> })._registeredTools;
  return async (name: string, args: unknown) => {
    const result = await tools[name].handler(args);
    return result;
  };
};

const ok = (result: ToolResult) => {
  assert.notEqual(result.isError, true, JSON.stringify(result.structuredContent));
  return result.structuredContent;
};

const errorOf = (result: ToolResult) => {
  assert.equal(result.isError, true);
  return (result.structuredContent as { error: { code: string; fieldErrors?: Array<{ field: string }> } }).error;
};

const stubCommonsFetcher = async () => ({
  mediaType: 'image' as const,
  data: {
    commonsPageUrl: 'https://commons.wikimedia.org/wiki/File:History_Tools.jpg',
    mime: 'image/jpeg',
    width: 800,
    height: 600,
    thumbnailUrlTemplate: 'https://example/thumb/History_Tools.jpg/960px-History_Tools.jpg',
    originalUrl: 'https://example/History_Tools.jpg',
    license: 'CC-BY-SA-4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    author: 'Jane Doe',
    fetchedAt: new Date().toISOString(),
  },
});

const createUser = () => insertTestUser({ prefix: 'history', displayName: 'History Test' });
const citationData = (title: string) => ({ type: 'webpage', title, URL: 'https://example.com/history' });

test('history tools give the same results as the services for every kind', async () => {
  const dal = await getDal();
  const user = await createUser();
  await grantRoleUpsert(dal, user.id, BLOG_AUTHOR_ROLE);
  const call = toolsFor([BLOG_AUTHOR_ROLE]);
  const suffix = uniqueSuffix();

  const key = `history-cite-${suffix}`;
  await createCitation(dal, { key, data: citationData('Old title') }, user.id);
  await updateCitation(dal, { key, data: citationData('New title'), revSummary: { en: 'Retitle.' } }, user.id);

  const claimId = 'history-claim';
  await createCitationClaim(dal, { key, claimId, assertion: { en: 'Old assertion.' } }, user.id);
  await updateCitationClaim(
    dal,
    { key, claimId, assertion: { en: 'New assertion.' }, revSummary: { en: 'Reword.' } },
    user.id
  );

  const mediaSlug = `history-media-${suffix}`;
  await createMedia(
    dal,
    { slug: mediaSlug, commonsTitle: `File:History_Tools_${suffix}.jpg` },
    user.id,
    { commonsFetcher: stubCommonsFetcher }
  );
  await updateMedia(dal, { slug: mediaSlug, caption: { en: 'New caption' }, revSummary: { en: 'Caption.' } }, user.id);

  const pageSlug = `history-page-${suffix}`;
  const page = await createWikiPage(
    dal,
    { slug: pageSlug, title: { en: 'History page' }, body: { en: 'Text.' }, canonicalLanguage: 'en' },
    user.id
  );
  const check = await createPageCheck(
    dal,
    {
      slug: pageSlug,
      type: 'copy_edit',
      status: 'in_progress',
      checkResults: { en: 'Old results.' },
      metrics: { issues_found: { high: 0, medium: 0, low: 1 }, issues_fixed: { high: 0, medium: 0, low: 0 } },
      targetRevId: page.currentRevId,
    },
    user.id
  );
  await updatePageCheck(
    dal,
    { checkId: check.id, status: 'completed', checkResults: { en: 'New results.' }, revSummary: { en: 'Done.' } },
    user.id
  );

  const blogSlug = `history-blog-${suffix}`;
  await createBlogPost(dal, { slug: blogSlug, title: { en: 'Blog' }, body: { en: 'Old body.' } }, user.id);
  await updateBlogPost(dal, { slug: blogSlug, body: { en: 'New body.' }, revSummary: { en: 'Revise.' } }, user.id);

  const kinds = [
    {
      target: { kind: 'citation', key },
      list: () => listCitationRevisions(dal, key),
      read: (revId: string) => readCitationRevision(dal, key, revId),
      diff: (fromRevId: string) => diffCitationRevisions(dal, { key, fromRevId }),
    },
    {
      target: { kind: 'claim', key, claimId },
      list: () => listCitationClaimRevisions(dal, key, claimId),
      read: (revId: string) => readCitationClaimRevision(dal, key, claimId, revId),
      diff: (fromRevId: string) => diffCitationClaimRevisions(dal, { key, claimId, fromRevId }),
    },
    {
      target: { kind: 'media', slug: mediaSlug },
      list: () => listMediaRevisions(dal, mediaSlug),
      read: (revId: string) => readMediaRevision(dal, mediaSlug, revId),
      diff: (fromRevId: string) => diffMediaRevisions(dal, { slug: mediaSlug, fromRevId }),
    },
    {
      target: { kind: 'check', checkId: check.id },
      list: () => listPageCheckRevisions(dal, check.id),
      read: (revId: string) => readPageCheckRevision(dal, check.id, revId),
      diff: (fromRevId: string) => diffPageCheckRevisions(dal, { checkId: check.id, fromRevId }),
    },
    {
      target: { kind: 'blog_post', slug: blogSlug },
      list: () => listBlogPostRevisions(dal, blogSlug),
      read: (revId: string) => readBlogPostRevision(dal, blogSlug, revId),
      diff: (fromRevId: string) => diffBlogPostRevisions(dal, { slug: blogSlug, fromRevId }),
    },
  ];

  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  for (const kind of kinds) {
    const label = kind.target.kind;
    const listed = ok(await call('history_list', kind.target)) as RevisionList;
    assert.deepEqual(plain(listed), plain(await kind.list()), `${label} list`);
    assert.equal(listed.revisions.length, 2, `${label} has two revisions`);
    const oldest = listed.revisions[1].revId;

    assert.deepEqual(
      plain(ok(await call('history_read', { ...kind.target, revId: oldest }))),
      plain(await kind.read(oldest)),
      `${label} read`
    );
    assert.deepEqual(
      plain(ok(await call('history_diff', { ...kind.target, fromRevId: oldest }))),
      plain(await kind.diff(oldest)),
      `${label} diff`
    );
  }

  const byId = ok(await call('history_list', { kind: 'page', slug: page.id })) as RevisionList & { pageId: string };
  assert.equal(byId.pageId, page.id);
  assert.equal(byId.revisions[0].revId, page.currentRevId);

  const starDiff = await call('history_diff', {
    kind: 'claim',
    key,
    claimId,
    fromRevId: (ok(await call('history_list', { kind: 'claim', key, claimId })) as RevisionList).revisions[1].revId,
    lang: '*',
  });
  assert.deepEqual(errorOf(starDiff).fieldErrors?.map(entry => entry.field), ['lang']);
});

test('history tools require the fields of their kind', async () => {
  const dal = await getDal();
  const user = await createUser();
  const call = toolsFor();
  const slug = `history-fields-${uniqueSuffix()}`;
  const page = await createWikiPage(
    dal,
    { slug, title: { en: 'History fields' }, body: { en: 'One.' }, canonicalLanguage: 'en' },
    user.id
  );
  await updateWikiPage(dal, { slug, body: { en: 'Two.' }, revSummary: { en: 'Edit.' } }, user.id);

  const missingClaim = errorOf(await call('history_list', { kind: 'claim', key: 'some-key' }));
  assert.equal(missingClaim.code, 'validation_error');
  assert.deepEqual(missingClaim.fieldErrors?.map(entry => entry.field), ['claimId']);

  const missingSlug = errorOf(await call('history_read', { kind: 'page', revId: page.currentRevId }));
  assert.deepEqual(missingSlug.fieldErrors?.map(entry => entry.field), ['slug']);

  const unknownKind = errorOf(await call('history_list', { kind: 'wiki', slug }));
  assert.equal(unknownKind.code, 'validation_error');

  // Blog post history is only offered to blog authors and admins.
  const blogKind = errorOf(await call('history_list', { kind: 'blog_post', slug }));
  assert.equal(blogKind.code, 'validation_error');

  const listed = ok(await call('history_list', { kind: 'page', slug, limit: 1 })) as RevisionList & {
    total: number;
    nextOffset: number | null;
  };
  assert.equal(listed.total, 2);
  assert.equal(listed.nextOffset, 1);
});

test('old history tool names point to their replacement, and results are compact JSON', async () => {
  const dal = await getDal();
  const user = await createUser();
  const slug = `history-client-${uniqueSuffix()}`;
  await createWikiPage(
    dal,
    { slug, title: { en: 'History client' }, body: { en: 'Text.' }, canonicalLanguage: 'en' },
    user.id
  );

  const { server } = createMcpServer({ skipPolicyCheck: true });
  const client = new Client({ name: 'history-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  try {
    assert.equal(Object.keys(REMOVED_HISTORY_TOOLS).length, 18);
    for (const [name, removed] of Object.entries(REMOVED_HISTORY_TOOLS)) {
      const result = await client.request(
        { method: 'tools/call', params: { name, arguments: {} } },
        CallToolResultSchema
      );
      assert.equal(result.isError, true, name);
      const error = (result.structuredContent as { error: { code: string; message: string } }).error;
      assert.equal(error.code, 'unsupported', name);
      assert.match(error.message, new RegExp(`Use ${removed.replacement}\\.`), name);
      assert.ok(error.message.includes('kind "'), `${name} names the kind to pass`);
    }

    const result = await client.request(
      { method: 'tools/call', params: { name: 'history_list', arguments: { kind: 'page', slug } } },
      CallToolResultSchema
    );
    const text = (result.content[0] as { text: string }).text;
    assert.equal(text, JSON.stringify(result.structuredContent));
    assert.ok(!text.includes('\n'));
  } finally {
    await client.close();
  }
});
