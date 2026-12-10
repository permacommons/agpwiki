import type { DataAccessLayer } from 'rev-dal/lib/data-access-layer';
import { ForbiddenError, NotFoundError, ValidationCollector } from '../lib/errors.js';
import { forumPageCategory, PAGE_FORUM_CATEGORIES } from '../lib/forum-paths.js';
import { profileSlug } from '../lib/profile-paths.js';
import ForumThread from '../models/forum-thread.js';
import PageSignoff from '../models/page-signoff.js';
import User from '../models/user.js';
import { findCurrentPostBySlugOrAlias } from './blog-post-service.js';
import {
  listPageDiscussionSlugs,
  listPostDiscussionSlugs,
  listThreadComments,
} from './discussion-service.js';
import {
  type CommentAgent,
  createForumComment,
  createForumThread,
  FORUM_CATEGORIES,
  readForumThread,
} from './forum-service.js';
import { canSignOffPages, isSignoffPageSlug, listActivePageSignoffs } from './page-signoff-service.js';
import { listPositionReplies, POSITION_ATTACHMENT, replyToPosition } from './position-reply-service.js';
import { findProfileOwnerBySlug } from './profile-service.js';
import { loadUserAuthors } from './user-lookup-service.js';
import { normalizeSlugInput } from './validation.js';
import { readWikiPage } from './wiki-page-service.js';

export const DISCUSSION_LIST_LIMIT = 20;

// Contributor talk threads are reached through the profile slug, not a section.
export const DISCUSSION_SECTIONS = FORUM_CATEGORIES.filter(category => category !== 'users');

const BLOG_PREFIX = 'blog/';

export interface DiscussionThreadSummary {
  id: string;
  title: string;
  titleLanguage: string | null;
  section: string;
  pageSlug: string | null;
  positionId: string | null;
  pinned: boolean;
  commentCount: number;
  createdAt: Date | null;
  latestActivityAt: Date | null;
}

export interface DiscussionCommentView {
  id: string;
  parentId: string | null;
  author: string | null;
  agentAuthored: boolean;
  agentName: string | null;
  body: string;
  bodyLanguage: string | null;
  createdAt: Date | null;
  edited: boolean;
}

interface Poster {
  agent?: CommentAgent | null;
  tags?: string[];
}

const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
};

// Thread titles are stored escaped for HTML; agents get the text as typed.
const unescapeTitle = (value: string) => value.replace(/&(?:amp|lt|gt|quot|#39);/g, entity => HTML_ENTITIES[entity] ?? entity);

const pickLanguage = (map: Record<string, string> | null | undefined, language: string | null | undefined) => {
  const values = map ?? {};
  const chosen = (language && values[language] !== undefined ? language : Object.keys(values)[0]) ?? null;
  return { text: chosen ? (values[chosen] ?? '') : '', language: chosen };
};

const isSection = (value: string) => DISCUSSION_SECTIONS.includes(value as (typeof DISCUSSION_SECTIONS)[number]);

const parseCursor = (cursor: string | undefined) => {
  if (cursor === undefined) return 0;
  const offset = /^\d{1,9}$/.test(cursor) ? Number(cursor) : Number.NaN;
  if (!Number.isFinite(offset)) {
    const errors = new ValidationCollector('Invalid discussion input.');
    errors.add('cursor', 'must be a nextCursor returned by discussion_read.', 'invalid');
    errors.throwIfAny();
  }
  return offset;
};

type DiscussionTarget =
  | { kind: 'page'; slug: string; slugs: string[]; page: Awaited<ReturnType<typeof readWikiPage>> | null }
  | { kind: 'post'; slug: string; postSlug: string; slugs: string[] };

/**
 * What a discussion address names: a blog post (blog/<slug>), a wiki or meta
 * page, or a contributor profile, with every slug its threads may be stored
 * under after renames.
 */
const resolveDiscussionTarget = async (dalInstance: DataAccessLayer, slug: string): Promise<DiscussionTarget> => {
  const normalized = normalizeSlugInput(slug, 'slug');
  if (normalized.startsWith(BLOG_PREFIX)) {
    const post = await findCurrentPostBySlugOrAlias(dalInstance, normalized.slice(BLOG_PREFIX.length));
    if (!post) throw new NotFoundError('Blog post not found.', { slug: normalized });
    return {
      kind: 'post',
      slug: `${BLOG_PREFIX}${post.slug}`,
      postSlug: post.slug,
      slugs: await listPostDiscussionSlugs(dalInstance, post),
    };
  }
  if (!forumPageCategory(normalized)) {
    throw new NotFoundError('Only pages, contributor profiles and blog posts (blog/<slug>) have discussions.', {
      slug: normalized,
    });
  }
  try {
    const page = await readWikiPage(dalInstance, normalized);
    return { kind: 'page', slug: page.slug, page, slugs: await listPageDiscussionSlugs(dalInstance, page) };
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
    const owner = await findProfileOwnerBySlug(dalInstance, normalized);
    if (!owner) throw error;
    const ownerSlug = profileSlug(owner.username);
    return { kind: 'page', slug: ownerSlug, page: null, slugs: [ownerSlug] };
  }
};

const nonEmpty = (values: string[]) => {
  const [first, ...rest] = values;
  return first === undefined ? null : ([first, ...rest] as [string, ...string[]]);
};

const listThreadsIn = async (
  dalInstance: DataAccessLayer,
  scope: { section: string } | { target: DiscussionTarget }
) => {
  const Threads = dalInstance.getModel(ForumThread);
  const fields = [
    'id', 'category', 'pageSlug', 'title', 'canonicalLanguage', 'pinned', 'attachedType', 'attachedId',
    'createdAt', 'commentCount', 'latestCommentAt',
  ] as const;
  if ('section' in scope) {
    return Threads.filterWhere({ category: scope.section, attachedType: null }).select(...fields);
  }
  const { target } = scope;
  const slugs = nonEmpty(target.slugs);
  if (!slugs) return [];
  const categories = nonEmpty(target.kind === 'post' ? ['blog'] : [...PAGE_FORUM_CATEGORIES]) as [string, ...string[]];
  let rows = await Threads.filterWhere({
    pageSlug: Threads.ops.in(slugs),
    category: Threads.ops.in(categories),
    attachedType: null,
  }).select(...fields);
  if (target.kind === 'page' && target.page && isSignoffPageSlug(target.page.slug)) {
    const signoffs = await PageSignoff.filterWhere({ pageId: target.page.id }).select('id');
    const signoffIds = nonEmpty(signoffs.map(signoff => signoff.id));
    if (signoffIds) {
      rows = rows.concat(
        await Threads.filterWhere({
          attachedType: POSITION_ATTACHMENT,
          attachedId: Threads.ops.in(signoffIds),
        }).select(...fields)
      );
    }
  }
  return rows;
};

const listPositions = async (dalInstance: DataAccessLayer, pageId: string) => {
  const signoffs = await listActivePageSignoffs(dalInstance, pageId);
  const replies = await listPositionReplies(dalInstance, signoffs.map(signoff => signoff.id));
  const userIds = new Set<string>(signoffs.map(signoff => signoff.userId));
  for (const thread of replies.values()) {
    for (const reply of thread.replies) if (reply.authorId) userIds.add(reply.authorId);
  }
  const authors = await loadUserAuthors(dalInstance, userIds);
  const username = (id: string | null) => (id ? (authors.get(id)?.username ?? null) : null);
  return signoffs.map(signoff => ({
    id: signoff.id,
    user: username(signoff.userId),
    stance: signoff.stance,
    comment: signoff.comment,
    commentLanguage: signoff.commentLanguage,
    revId: signoff.revId,
    signedAt: signoff.signedAt,
    replyThreadId: replies.get(signoff.id)?.threadId ?? null,
    replies: (replies.get(signoff.id)?.replies ?? []).map(reply => ({
      id: reply.id,
      user: username(reply.authorId),
      body: reply.body,
      bodyLanguage: reply.bodyLanguage,
      agentAuthored: reply.agentAuthored,
      agentName: reply.agentName,
      createdAt: reply.createdAt,
      edited: reply.edited,
    })),
  }));
};

/**
 * The threads of a page's, profile's or blog post's discussion, or of a forum
 * section, the most recent activity first. On a proposal, also its current
 * positions with their replies, and the threads holding those replies.
 */
export const listDiscussion = async (
  dalInstance: DataAccessLayer,
  { slug, section, cursor }: { slug?: string; section?: string; cursor?: string }
) => {
  const offset = parseCursor(cursor);
  const target = slug ? await resolveDiscussionTarget(dalInstance, slug) : null;
  const rows = await listThreadsIn(dalInstance, target ? { target } : { section: section as string });

  const summaries: DiscussionThreadSummary[] = rows.map(row => {
    const createdAt = row.createdAt ?? null;
    const latest = row.latestCommentAt ?? null;
    const title = pickLanguage(row.title, row.canonicalLanguage);
    return {
      id: row.id,
      title: unescapeTitle(title.text),
      titleLanguage: title.language,
      section: row.category,
      pageSlug: row.pageSlug ?? null,
      positionId: row.attachedType === POSITION_ATTACHMENT ? (row.attachedId ?? null) : null,
      pinned: Boolean(row.pinned),
      commentCount: row.commentCount,
      createdAt,
      latestActivityAt: latest && createdAt && latest > createdAt ? latest : (createdAt ?? latest),
    };
  });
  const time = (date: Date | null) => date?.getTime() ?? Number.NEGATIVE_INFINITY;
  summaries.sort(
    (a, b) => time(b.latestActivityAt) - time(a.latestActivityAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
  const next = offset + DISCUSSION_LIST_LIMIT;
  const page = target?.kind === 'page' ? target.page : null;
  const positions = page && isSignoffPageSlug(page.slug) ? await listPositions(dalInstance, page.id) : undefined;
  return {
    ...(target ? { slug: target.slug } : { section }),
    ...(page ? { currentRevId: page.currentRevId } : {}),
    ...(positions ? { positions } : {}),
    threads: summaries.slice(offset, next),
    nextCursor: next < summaries.length ? String(next) : null,
  };
};

/** One thread with all its comments, oldest first, and who wrote each one. */
export const readDiscussionThread = async (dalInstance: DataAccessLayer, threadId: string) => {
  const { thread } = await readForumThread(dalInstance, threadId);
  const comments = await listThreadComments(dalInstance, [thread.id]);
  const authors = await loadUserAuthors(
    dalInstance,
    comments.flatMap(comment => (comment.authorId ? [comment.authorId] : []))
  );
  const title = pickLanguage(thread.title, thread.canonicalLanguage);
  return {
    thread: {
      id: thread.id,
      title: unescapeTitle(title.text),
      titleLanguage: title.language,
      section: thread.category,
      pageSlug: thread.pageSlug ?? null,
      positionId: thread.attachedType === POSITION_ATTACHMENT ? thread.attachedId : null,
      pinned: thread.pinned,
      createdAt: thread.createdAt,
    },
    comments: comments.map((comment): DiscussionCommentView => {
      const body = pickLanguage(comment.body, comment.canonicalLanguage);
      return {
        id: comment.id,
        parentId: comment.parentId,
        author: comment.authorId ? (authors.get(comment.authorId)?.username ?? null) : null,
        agentAuthored: comment.agentAuthored,
        agentName: comment.agentName,
        body: body.text,
        bodyLanguage: body.language,
        createdAt: comment.createdAt,
        edited: comment.edited,
      };
    }),
  };
};

export interface DiscussionReadInput {
  slug?: string;
  section?: string;
  cursor?: string;
  threadId?: string;
}

/** Either a thread with its comments, or the threads of a discussion. */
export const readDiscussion = async (dalInstance: DataAccessLayer, input: DiscussionReadInput) => {
  const { slug, section, cursor, threadId } = input;
  const errors = new ValidationCollector('Invalid discussion input.');
  const targets = [slug, section, threadId].filter(Boolean).length;
  if (targets !== 1) errors.add('threadId', 'give exactly one of slug, section or threadId.', 'invalid');
  if (section && !isSection(section)) errors.add('section', `must be one of: ${DISCUSSION_SECTIONS.join(', ')}.`, 'invalid');
  if (threadId && cursor !== undefined) errors.add('cursor', 'is only used with slug or section.', 'invalid');
  errors.throwIfAny();
  return threadId ? readDiscussionThread(dalInstance, threadId) : listDiscussion(dalInstance, { slug, section, cursor });
};

// The same rules as on the website: posting needs an account that is not
// blocked and a confirmed email address.
const requireDiscussionPoster = async (dalInstance: DataAccessLayer, userId: string) => {
  if (!(await canSignOffPages(dalInstance, userId))) {
    throw new ForbiddenError('Blocked or unknown users cannot post in discussions.');
  }
  const author = await User.filterWhere({ id: userId }).select('emailVerifiedAt').first();
  if (!author?.emailVerifiedAt) {
    throw new ForbiddenError('Confirm your email address before posting in discussions.');
  }
};

export interface DiscussionPostInput extends Poster {
  threadId?: string;
  replyTo?: string;
  signoffId?: string;
  slug?: string;
  section?: string;
  title?: string;
  body: string;
  language: string;
}

/**
 * Post in a discussion: a reply in a thread (optionally under one of its
 * comments; replies nest one level deep), a reply to a position on a
 * proposal, or the first comment of a new thread on a page, profile, blog
 * post or forum section.
 */
export const postInDiscussion = async (dalInstance: DataAccessLayer, input: DiscussionPostInput, userId: string) => {
  const { threadId, replyTo, signoffId, slug, section, title, body, language, agent, tags } = input;
  const errors = new ValidationCollector('Invalid discussion post input.');
  const startsThread = !threadId && !signoffId;
  if (threadId && (signoffId || slug || section)) {
    errors.add('threadId', 'give exactly one target: threadId, signoffId with slug, or slug or section with title.', 'invalid');
  } else if (signoffId && (section || !slug)) {
    errors.add('signoffId', 'needs the proposal slug, and no section.', 'invalid');
  } else if (startsThread && Boolean(slug) === Boolean(section)) {
    errors.add('slug', 'give exactly one target: threadId, signoffId with slug, or slug or section with title.', 'invalid');
  }
  if (replyTo && !threadId) errors.add('replyTo', 'is only used with threadId.', 'invalid');
  if (startsThread && !title?.trim()) errors.add('title', 'is needed to start a thread.', 'required');
  if (!startsThread && title !== undefined) errors.add('title', 'is only used to start a thread.', 'invalid');
  if (section && !isSection(section)) errors.add('section', `must be one of: ${DISCUSSION_SECTIONS.join(', ')}.`, 'invalid');
  if (typeof body !== 'string' || !body.trim()) errors.add('body', 'must not be empty.', 'required');
  errors.throwIfAny();
  await requireDiscussionPoster(dalInstance, userId);
  const text = body.trim();

  if (threadId) {
    const comment = await createForumComment(
      { threadId, parentId: replyTo ?? null, body: text, language, agent, tags },
      userId
    );
    return { posted: 'reply' as const, threadId: comment.threadId, commentId: comment.id, parentId: comment.parentId };
  }
  if (signoffId) {
    const reply = await replyToPosition(
      dalInstance,
      { slug: slug as string, signoffId, body: text, language, agent, tags },
      userId
    );
    return { posted: 'position_reply' as const, threadId: reply.threadId, commentId: reply.commentId, signoffId };
  }

  let category = section as string;
  let pageSlug: string | undefined;
  if (slug) {
    const target = await resolveDiscussionTarget(dalInstance, slug);
    if (target.kind === 'post') {
      category = 'blog';
      pageSlug = target.postSlug;
    } else {
      pageSlug = target.slug;
      category = forumPageCategory(target.slug) ?? 'articles';
    }
  }
  const thread = await createForumThread(
    { category, pageSlug, title: title as string, body: text, language, agent, tags },
    userId
  );
  return {
    posted: 'thread' as const,
    threadId: thread.id,
    commentId: thread.firstCommentId,
    section: thread.category,
    pageSlug: thread.pageSlug ?? null,
  };
};
