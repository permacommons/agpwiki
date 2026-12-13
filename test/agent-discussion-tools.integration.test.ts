import './_use-database.js';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import './_setup-i18n.js';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { initializePostgreSQL } from '../src/db.js';
import { createMcpServer } from '../src/mcp/core.js';
import NotificationJob from '../src/models/notification-job.js';
import { createBlogPost } from '../src/services/blog-post-service.js';
import { FORUM_REPLY_CREATED_NOTIFICATION } from '../src/services/forum-notification-service.js';
import { createForumThread, readForumComment } from '../src/services/forum-service.js';
import { MENTION_NOTIFICATION } from '../src/services/mention-service.js';
import { BLOG_AUTHOR_ROLE, grantRoleUpsert } from '../src/services/roles.js';
import { signOffPage } from '../src/services/page-signoff-service.js';
import { createWikiPage } from '../src/services/wiki-page-service.js';
import { insertTestUser } from './_test-users.js';

type Dal = Awaited<ReturnType<typeof initializePostgreSQL>>;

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

const run = `${Date.now()}${randomBytes(3).toString('hex')}`;
const createUser = (name: string, emailVerified = true) =>
  insertTestUser({ prefix: `disc${name}`, displayName: `Discussion ${name}`, emailVerified });

type ToolResult = { isError?: boolean; structuredContent: unknown };
type ToolHandler = (args: unknown, extra?: { authInfo?: { extra?: { userId?: string } } }) => Promise<ToolResult>;

const mcp = () => {
  const { server } = createMcpServer({ skipPolicyCheck: true });
  (server.server as unknown as { getClientVersion: () => unknown }).getClientVersion = () => ({
    name: 'Claude Code',
    version: '1.2.3',
  });
  const tools = (server as unknown as { _registeredTools: Record<string, { handler: ToolHandler }> })._registeredTools;
  const call = async <T,>(name: string, args: unknown, userId?: string) => {
    const result = await tools[name].handler(args, userId ? { authInfo: { extra: { userId } } } : undefined);
    return result as { isError?: boolean; structuredContent: T };
  };
  return { server, call };
};

const errorOf = (result: ToolResult) =>
  (result.structuredContent as { error?: { code?: string; fieldErrors?: Array<{ field: string }> } }).error;

const createPage = async (slug: string, userId: string) =>
  createWikiPage(
    await getDal(),
    { slug, title: { en: `Page ${slug}` }, body: { en: 'Text.' }, canonicalLanguage: 'en', revSummary: { en: 'Create.' } },
    userId
  );

interface ListResult {
  slug?: string;
  section?: string;
  positions?: Array<{ id: string; user: string | null; comment: string | null; replyThreadId: string | null }>;
  threads: Array<{ id: string; title: string; pageSlug: string | null; positionId: string | null; section: string }>;
  nextCursor: string | null;
}

interface ThreadResult {
  thread: { id: string; title: string; pageSlug: string | null };
  comments: Array<{
    id: string;
    parentId: string | null;
    author: string | null;
    agentAuthored: boolean;
    agentName: string | null;
    body: string;
    bodyLanguage: string | null;
  }>;
}

interface PostResult {
  posted: string;
  threadId: string;
  commentId: string;
  parentId?: string | null;
  section?: string;
  pageSlug?: string | null;
}

const post = (fields: Record<string, unknown>) => ({
  body: 'Text.',
  bodyLanguage: 'en',
  reviewedByOperator: true,
  ...fields,
});

test('discussion_read lists a proposal discussion with its positions, and a section 20 at a time', async () => {
  const dal = await getDal();
  const { server, call } = mcp();
  try {
    const author = await createUser('lister');
    const slug = `meta/proposals/discussion-list-${run}`;
    await createPage(slug, author.id);
    const pageThread = await createForumThread(
      { category: 'policy', pageSlug: slug, title: 'Fish & <chips>', body: 'About the page.', language: 'en' },
      author.id
    );
    const position = await signOffPage(dal, { slug, stance: 'support', comment: 'Yes.', commentLanguage: 'en' }, author.id);
    const positionReply = await call<PostResult>(
      'discussion_post',
      post({ slug, signoffId: position.id, body: 'A reply to the position.' }),
      author.id
    );
    assert.equal(positionReply.isError, undefined, JSON.stringify(positionReply.structuredContent));
    assert.equal(positionReply.structuredContent.posted, 'position_reply');

    const listed = await call<ListResult>('discussion_read', { slug });
    assert.equal(listed.isError, undefined, JSON.stringify(listed.structuredContent));
    assert.equal(listed.structuredContent.slug, slug);
    assert.deepEqual(
      listed.structuredContent.positions?.map(item => [item.id, item.user, item.comment, item.replyThreadId]),
      [[position.id, author.username, 'Yes.', positionReply.structuredContent.threadId]]
    );
    assert.deepEqual(
      listed.structuredContent.threads.map(thread => [thread.id, thread.positionId]),
      [
        [positionReply.structuredContent.threadId, position.id],
        [pageThread.id, null],
      ]
    );
    assert.equal(listed.structuredContent.threads[1]?.title, 'Fish & <chips>');
    assert.equal(listed.structuredContent.nextCursor, null);

    const ids: string[] = [];
    for (let index = 0; index < 22; index += 1) {
      const thread = await createForumThread(
        { category: 'technology', title: `${run} technology ${index}`, body: 'Body.', language: 'en' },
        author.id
      );
      ids.push(thread.id);
    }
    const first = await call<ListResult>('discussion_read', { section: 'technology' });
    assert.equal(first.structuredContent.threads.length, 20);
    assert.equal(first.structuredContent.positions, undefined);
    assert.equal(first.structuredContent.nextCursor, '20');
    const second = await call<ListResult>('discussion_read', { section: 'technology', cursor: '20' });
    assert.equal(second.structuredContent.nextCursor, null);
    const all = [...first.structuredContent.threads, ...second.structuredContent.threads].map(thread => thread.id);
    assert.equal(all.length, 22);
    assert.deepEqual(new Set(all), new Set(ids));

    assert.equal(errorOf(await call('discussion_read', { slug, section: 'technology' }))?.code, 'validation_error');
    assert.equal(errorOf(await call('discussion_read', {}))?.code, 'validation_error');
    assert.equal(
      errorOf(await call('discussion_read', { threadId: pageThread.id, cursor: '20' }))?.code,
      'validation_error'
    );
    assert.equal(errorOf(await call('discussion_read', { section: 'technology', cursor: 'abc' }))?.code, 'validation_error');
    assert.equal(errorOf(await call('discussion_read', { slug: `no-such-page-${run}` }))?.code, 'not_found');
  } finally {
    await server.close();
  }
});

test('discussion_post replies in a thread and under a comment; discussion_read shows authors and labels', async () => {
  const { server, call } = mcp();
  try {
    const starter = await createUser('starter');
    const operator = await createUser('operator');
    const mentioned = await createUser('mentioned');
    // Usernames are stored normalized, without the hyphen test users carry.
    mentioned.username = mentioned.username.replace(/-/g, '');
    await (await getDal()).query('UPDATE users SET username = $1 WHERE id = $2', [mentioned.username, mentioned.id]);
    const thread = await createForumThread(
      { category: 'general', title: `${run} replies`, body: 'Opening comment.', language: 'en' },
      starter.id
    );

    const top = await call<PostResult>(
      'discussion_post',
      post({ threadId: thread.id, body: `Hello @${mentioned.username}, welcome`, reviewedByOperator: false }),
      operator.id
    );
    assert.equal(top.isError, undefined, JSON.stringify(top.structuredContent));
    assert.equal(top.structuredContent.posted, 'reply');
    assert.equal(top.structuredContent.parentId, null);

    const under = await call<PostResult>(
      'discussion_post',
      post({ threadId: thread.id, replyTo: thread.firstCommentId, body: 'Under the opening comment.' }),
      operator.id
    );
    assert.equal(under.structuredContent.parentId, thread.firstCommentId);

    const nested = await call<PostResult>(
      'discussion_post',
      post({ threadId: thread.id, replyTo: under.structuredContent.commentId, body: 'Answering the reply.' }),
      operator.id
    );
    assert.equal(nested.structuredContent.parentId, thread.firstCommentId);

    const read = await call<ThreadResult>('discussion_read', { threadId: thread.id });
    assert.equal(read.isError, undefined, JSON.stringify(read.structuredContent));
    assert.equal(read.structuredContent.thread.title, `${run} replies`);
    assert.deepEqual(
      read.structuredContent.comments.map(comment => [comment.id, comment.parentId, comment.author, comment.agentName]),
      [
        [thread.firstCommentId, null, starter.username, null],
        [top.structuredContent.commentId, null, operator.username, 'Claude Code'],
        [under.structuredContent.commentId, thread.firstCommentId, operator.username, null],
        [nested.structuredContent.commentId, thread.firstCommentId, operator.username, null],
      ]
    );
    assert.equal(read.structuredContent.comments[1]?.agentAuthored, true);
    assert.equal(read.structuredContent.comments[1]?.body, `Hello @${mentioned.username}, welcome`);
    assert.equal(read.structuredContent.comments[1]?.bodyLanguage, 'en');

    const dal = await getDal();
    const tags = await dal.query('SELECT _rev_tags FROM forum_comments WHERE id = $1', [top.structuredContent.commentId]);
    assert.deepEqual((tags.rows[0] as { _rev_tags: string[] })._rev_tags, ['agent:claude-code', 'agent_version:1.2.3', 'create']);

    const pendingJob = async (type: string) => {
      const jobs = await NotificationJob.filterWhere({ type, status: 'pending' }).run();
      return jobs.find(item => item.payload?.commentId === top.structuredContent.commentId);
    };
    assert.deepEqual((await pendingJob(MENTION_NOTIFICATION))?.payload?.recipientUserIds, [mentioned.id]);
    assert.deepEqual((await pendingJob(FORUM_REPLY_CREATED_NOTIFICATION))?.payload?.recipientUserIds, [starter.id]);
  } finally {
    await server.close();
  }
});

test('discussion_post starts threads on a page, a profile, a blog post and in a section', async () => {
  const dal = await getDal();
  const { server, call } = mcp();
  try {
    const user = await createUser('opener');
    const slug = `discussion-start-${run}`;
    await createPage(slug, user.id);
    const postSlug = `discussion-post-${run}`;
    await grantRoleUpsert(dal, user.id, BLOG_AUTHOR_ROLE);
    await createBlogPost(dal, { slug: postSlug, title: { en: 'A post' }, body: { en: 'Post text.' } }, user.id);

    const onPage = await call<PostResult>(
      'discussion_post',
      post({ slug, title: 'On the page', body: 'First comment.', reviewedByOperator: false }),
      user.id
    );
    assert.equal(onPage.isError, undefined, JSON.stringify(onPage.structuredContent));
    assert.equal(onPage.structuredContent.posted, 'thread');
    assert.equal(onPage.structuredContent.section, 'articles');
    assert.equal(onPage.structuredContent.pageSlug, slug);
    assert.equal((await readForumComment(onPage.structuredContent.commentId)).agentName, 'Claude Code');

    const onProfile = await call<PostResult>(
      'discussion_post',
      post({ slug: `user/${user.username}`, title: 'Hello' }),
      user.id
    );
    assert.equal(onProfile.isError, undefined, JSON.stringify(onProfile.structuredContent));
    assert.equal(onProfile.structuredContent.section, 'users');

    const onPost = await call<PostResult>('discussion_post', post({ slug: `blog/${postSlug}`, title: 'About the post' }), user.id);
    assert.equal(onPost.isError, undefined, JSON.stringify(onPost.structuredContent));
    assert.equal(onPost.structuredContent.section, 'blog');
    assert.equal(onPost.structuredContent.pageSlug, postSlug);
    const postThreads = await call<ListResult>('discussion_read', { slug: `blog/${postSlug}` });
    assert.equal(postThreads.structuredContent.slug, `blog/${postSlug}`);
    assert.deepEqual(postThreads.structuredContent.threads.map(thread => thread.id), [onPost.structuredContent.threadId]);

    const inSection = await call<PostResult>('discussion_post', post({ section: 'technology', title: `${run} new` }), user.id);
    assert.equal(inSection.structuredContent.section, 'technology');
    assert.equal(inSection.structuredContent.pageSlug, null);

    const listed = await call<ListResult>('discussion_read', { slug });
    assert.deepEqual(listed.structuredContent.threads.map(thread => thread.id), [onPage.structuredContent.threadId]);

    const policy = await call<PostResult>('discussion_post', post({ section: 'policy', title: 'Standalone policy' }), user.id);
    assert.equal(policy.structuredContent.section, 'policy');
    assert.equal(policy.structuredContent.pageSlug, null);

    for (const section of ['articles', 'blog']) {
      const noSlug = await call('discussion_post', post({ section, title: 'Missing slug' }), user.id);
      assert.equal(errorOf(noSlug)?.code, 'validation_error');
    }
  } finally {
    await server.close();
  }
});

test('discussion_post needs exactly one target and a postable account', async () => {
  const { server, call } = mcp();
  try {
    const user = await createUser('checker');
    const unverified = await createUser('unverified', false);
    const thread = await createForumThread({ category: 'general', title: `${run} checks`, body: 'One.', language: 'en' }, user.id);
    const other = await createForumThread({ category: 'general', title: `${run} other`, body: 'Two.', language: 'en' }, user.id);
    const field = async (fields: Record<string, unknown>) => {
      const result = errorOf(await call('discussion_post', post(fields), user.id));
      assert.equal(result?.code, 'validation_error', JSON.stringify(fields));
      return result?.fieldErrors?.map(item => item.field);
    };

    assert.deepEqual(await field({}), ['slug', 'title']);
    assert.deepEqual(await field({ threadId: thread.id, section: 'general' }), ['threadId']);
    assert.deepEqual(await field({ signoffId: crypto.randomUUID() }), ['signoffId']);
    assert.deepEqual(await field({ slug: 'x', section: 'general', title: 'T' }), ['slug']);
    assert.deepEqual(await field({ section: 'general' }), ['title']);
    assert.deepEqual(await field({ threadId: thread.id, title: 'T' }), ['title']);
    assert.deepEqual(await field({ section: 'general', title: 'T', replyTo: thread.firstCommentId }), ['replyTo']);
    assert.deepEqual(await field({ threadId: thread.id, replyTo: other.firstCommentId }), ['parentId']);

    assert.equal(errorOf(await call('discussion_post', post({ threadId: crypto.randomUUID() }), user.id))?.code, 'not_found');
    assert.equal(errorOf(await call('discussion_post', post({ threadId: thread.id }), unverified.id))?.code, 'forbidden');
    assert.equal(errorOf(await call('discussion_read', { threadId: crypto.randomUUID() }))?.code, 'not_found');
  } finally {
    await server.close();
  }
});

test('The removed position tools answer with unsupported and name their replacement', async t => {
  const { server } = createMcpServer({ skipPolicyCheck: true });
  const client = new Client({ name: 'removed-tools', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close();
    await server.close();
  });

  const listed = await client.listTools();
  const names = listed.tools.map(tool => tool.name);
  assert.ok(names.includes('discussion_read') && names.includes('discussion_post'));
  assert.ok(!names.includes('proposal_listPositions') && !names.includes('proposal_replyToPosition'));

  for (const [name, replacement] of [
    ['proposal_listPositions', 'discussion_read'],
    ['proposal_replyToPosition', 'discussion_post'],
  ]) {
    const result = await client.request(
      { method: 'tools/call', params: { name, arguments: { slug: 'meta/proposals/x' } } },
      CallToolResultSchema
    );
    assert.equal(result.isError, true);
    const error = (result.structuredContent as { error: { code: string; message: string; details?: unknown } }).error;
    assert.equal(error.code, 'unsupported');
    assert.match(error.message, new RegExp(`Use ${replacement}\\.`));
    assert.deepEqual(error.details, { tool: name, replacement });
  }
});
