import './_use-database.js';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import './_setup-i18n.js';

import { initializePostgreSQL } from '../src/db.js';
import { createMcpServer } from '../src/mcp/core.js';
import NotificationJob from '../src/models/notification-job.js';
import { FORUM_REPLY_CREATED_NOTIFICATION } from '../src/services/forum-notification-service.js';
import { createForumThread, readForumComment } from '../src/services/forum-service.js';
import { MENTION_NOTIFICATION } from '../src/services/mention-service.js';
import { signOffPage } from '../src/services/page-signoff-service.js';
import { replyToPosition } from '../src/services/position-reply-service.js';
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

const errorCode = (result: ToolResult) =>
  (result.structuredContent as { error?: { code?: string } }).error?.code;

const createPage = async (slug: string, userId: string) =>
  createWikiPage(
    await getDal(),
    { slug, title: { en: `Page ${slug}` }, body: { en: 'Text.' }, canonicalLanguage: 'en', revSummary: { en: 'Create.' } },
    userId
  );

interface ListResult {
  slug?: string;
  section?: string;
  threads: Array<{ id: string; title: string; pageSlug: string | null; positionId: string | null; commentCount: number }>;
  nextCursor: string | null;
}

interface ReadResult {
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

test('discussion_list lists a page discussion with position threads, and a section, 20 at a time', async () => {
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
    const positionReply = await replyToPosition(
      dal,
      { slug, signoffId: position.id, body: 'A reply.', language: 'en' },
      author.id
    );

    const listed = await call<ListResult>('discussion_list', { slug });
    assert.equal(listed.isError, undefined, JSON.stringify(listed.structuredContent));
    assert.equal(listed.structuredContent.slug, slug);
    assert.deepEqual(
      listed.structuredContent.threads.map(thread => [thread.id, thread.positionId]),
      [
        [positionReply.threadId, position.id],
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
    const first = await call<ListResult>('discussion_list', { section: 'technology' });
    assert.equal(first.structuredContent.threads.length, 20);
    assert.equal(first.structuredContent.nextCursor, '20');
    const second = await call<ListResult>('discussion_list', { section: 'technology', cursor: '20' });
    assert.equal(second.structuredContent.nextCursor, null);
    const all = [...first.structuredContent.threads, ...second.structuredContent.threads].map(thread => thread.id);
    assert.deepEqual(new Set(all), new Set(ids));
    assert.equal(all.length, 22);

    const both = await call('discussion_list', { slug, section: 'technology' });
    assert.equal(errorCode(both), 'validation_error');
    const badCursor = await call('discussion_list', { section: 'technology', cursor: 'abc' });
    assert.equal(errorCode(badCursor), 'validation_error');
    const missing = await call('discussion_list', { slug: `no-such-page-${run}` });
    assert.equal(errorCode(missing), 'not_found');
  } finally {
    await server.close();
  }
});

test('discussion_reply and discussion_read: replies, nesting, labels and authors', async () => {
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

    const top = await call<{ commentId: string; threadId: string; parentId: string | null }>(
      'discussion_reply',
      { threadId: thread.id, body: `Hello @${mentioned.username}, welcome`, bodyLanguage: 'en', reviewedByOperator: false },
      operator.id
    );
    assert.equal(top.isError, undefined, JSON.stringify(top.structuredContent));
    assert.equal(top.structuredContent.parentId, null);

    const under = await call<{ commentId: string; parentId: string | null }>(
      'discussion_reply',
      {
        threadId: thread.id,
        parentId: thread.firstCommentId,
        body: 'Under the opening comment.',
        bodyLanguage: 'en',
        reviewedByOperator: true,
      },
      operator.id
    );
    assert.equal(under.structuredContent.parentId, thread.firstCommentId);

    const nested = await call<{ commentId: string; parentId: string | null }>(
      'discussion_reply',
      {
        threadId: thread.id,
        parentId: under.structuredContent.commentId,
        body: 'Answering the reply.',
        bodyLanguage: 'en',
        reviewedByOperator: true,
      },
      operator.id
    );
    assert.equal(nested.structuredContent.parentId, thread.firstCommentId);

    const read = await call<ReadResult>('discussion_read', { threadId: thread.id });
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

test('discussion_reply refuses a comment from another thread, unknown threads and unconfirmed accounts', async () => {
  const { server, call } = mcp();
  try {
    const user = await createUser('checker');
    const unverified = await createUser('unverified', false);
    const thread = await createForumThread(
      { category: 'general', title: `${run} checks`, body: 'One.', language: 'en' },
      user.id
    );
    const other = await createForumThread(
      { category: 'general', title: `${run} other`, body: 'Two.', language: 'en' },
      user.id
    );
    const reply = (args: Record<string, unknown>, userId = user.id) =>
      call('discussion_reply', { body: 'Text.', bodyLanguage: 'en', reviewedByOperator: true, ...args }, userId);

    assert.equal(errorCode(await reply({ threadId: thread.id, parentId: other.firstCommentId })), 'validation_error');
    assert.equal(errorCode(await reply({ threadId: crypto.randomUUID() })), 'not_found');
    assert.equal(errorCode(await reply({ threadId: thread.id }, unverified.id)), 'forbidden');
    assert.equal(errorCode(await call('discussion_read', { threadId: crypto.randomUUID() })), 'not_found');
  } finally {
    await server.close();
  }
});

test('discussion_startThread starts threads on a page, a profile and in a section', async () => {
  const { server, call } = mcp();
  try {
    const user = await createUser('opener');
    const slug = `discussion-start-${run}`;
    await createPage(slug, user.id);

    const onPage = await call<{ threadId: string; commentId: string; section: string; pageSlug: string | null }>(
      'discussion_startThread',
      { slug, title: 'On the page', body: 'First comment.', bodyLanguage: 'en', reviewedByOperator: false },
      user.id
    );
    assert.equal(onPage.isError, undefined, JSON.stringify(onPage.structuredContent));
    assert.equal(onPage.structuredContent.section, 'articles');
    assert.equal(onPage.structuredContent.pageSlug, slug);
    const first = await readForumComment(onPage.structuredContent.commentId);
    assert.equal(first.agentName, 'Claude Code');

    const onProfile = await call<{ section: string; pageSlug: string | null }>(
      'discussion_startThread',
      { slug: `user/${user.username}`, title: 'Hello', body: 'Hi.', bodyLanguage: 'en', reviewedByOperator: true },
      user.id
    );
    assert.equal(onProfile.isError, undefined, JSON.stringify(onProfile.structuredContent));
    assert.equal(onProfile.structuredContent.section, 'users');

    const inSection = await call<{ threadId: string; section: string; pageSlug: string | null }>(
      'discussion_startThread',
      { section: 'technology', title: `${run} new`, body: 'Idea.', bodyLanguage: 'en', reviewedByOperator: true },
      user.id
    );
    assert.equal(inSection.structuredContent.section, 'technology');
    assert.equal(inSection.structuredContent.pageSlug, null);

    const listed = await call<ListResult>('discussion_list', { slug });
    assert.deepEqual(listed.structuredContent.threads.map(thread => thread.id), [onPage.structuredContent.threadId]);

    const noPage = await call(
      'discussion_startThread',
      { section: 'articles', title: 'No page', body: 'Text.', bodyLanguage: 'en', reviewedByOperator: true },
      user.id
    );
    assert.equal(errorCode(noPage), 'validation_error');
  } finally {
    await server.close();
  }
});
