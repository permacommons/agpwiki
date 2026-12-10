import type { DataAccessLayer } from 'rev-dal/lib/data-access-layer';
import { ForbiddenError, NotFoundError, ValidationCollector } from '../lib/errors.js';
import { forumPageCategory } from '../lib/forum-paths.js';
import { profileSlug } from '../lib/profile-paths.js';
import ForumThread from '../models/forum-thread.js';
import PageSignoff from '../models/page-signoff.js';
import User from '../models/user.js';
import { listPageDiscussionSlugs, listThreadComments } from './discussion-service.js';
import {
  type CommentAgent,
  createForumComment,
  createForumThread,
  FORUM_CATEGORIES,
  readForumThread,
} from './forum-service.js';
import { canSignOffPages, isSignoffPageSlug } from './page-signoff-service.js';
import { POSITION_ATTACHMENT } from './position-reply-service.js';
import { findProfileOwnerBySlug } from './profile-service.js';
import { loadUserAuthors } from './user-lookup-service.js';
import { normalizeSlugInput } from './validation.js';
import { readWikiPage } from './wiki-page-service.js';

export const DISCUSSION_LIST_LIMIT = 20;

// Contributor talk threads are reached through the profile slug, not a section.
export const DISCUSSION_SECTIONS = FORUM_CATEGORIES.filter(category => category !== 'users');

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

const parseCursor = (cursor: string | undefined) => {
  if (cursor === undefined) return 0;
  const offset = /^\d{1,9}$/.test(cursor) ? Number(cursor) : Number.NaN;
  if (!Number.isFinite(offset)) {
    const errors = new ValidationCollector('Invalid discussion list input.');
    errors.add('cursor', 'must be a cursor returned by discussion_list.', 'invalid');
    errors.throwIfAny();
  }
  return offset;
};

const resolvePageSlugs = async (dalInstance: DataAccessLayer, slug: string) => {
  const normalized = normalizeSlugInput(slug, 'slug');
  if (!forumPageCategory(normalized)) {
    throw new NotFoundError('Only wiki pages, meta pages and contributor profiles have discussions.', { slug: normalized });
  }
  try {
    const page = await readWikiPage(dalInstance, normalized);
    return { page, slugs: await listPageDiscussionSlugs(dalInstance, page) };
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
    const owner = await findProfileOwnerBySlug(dalInstance, normalized);
    if (!owner) throw error;
    return { page: null, slugs: [profileSlug(owner.username)] };
  }
};

/**
 * The threads of a page's discussion (with the reply threads of positions on
 * a proposal) or of a forum section, the most recent activity first.
 */
export const listDiscussionThreads = async (
  dalInstance: DataAccessLayer,
  { slug, section, cursor }: { slug?: string; section?: string; cursor?: string }
): Promise<{ slug?: string; section?: string; threads: DiscussionThreadSummary[]; nextCursor: string | null }> => {
  const errors = new ValidationCollector('Invalid discussion list input.');
  if (Boolean(slug) === Boolean(section)) errors.add('slug', 'give either slug or section, not both.', 'invalid');
  if (section && !DISCUSSION_SECTIONS.includes(section as (typeof DISCUSSION_SECTIONS)[number])) {
    errors.add('section', `must be one of: ${DISCUSSION_SECTIONS.join(', ')}.`, 'invalid');
  }
  errors.throwIfAny();
  const offset = parseCursor(cursor);

  const Threads = dalInstance.getModel(ForumThread);
  const fields = [
    'id', 'category', 'pageSlug', 'title', 'canonicalLanguage', 'pinned', 'attachedType', 'attachedId',
    'createdAt', 'commentCount', 'latestCommentAt',
  ] as const;
  let rows: Awaited<ReturnType<ReturnType<typeof Threads.filterWhere>['select']>>;
  let resolvedSlug: string | undefined;
  if (section) {
    rows = await Threads.filterWhere({ category: section, attachedType: null }).select(...fields);
  } else {
    const { page, slugs } = await resolvePageSlugs(dalInstance, slug as string);
    resolvedSlug = page?.slug ?? slugs[0];
    const [first, ...rest] = slugs;
    rows = await Threads.filterWhere({
      pageSlug: Threads.ops.in([first as string, ...rest]),
      attachedType: null,
    }).select(...fields);
    if (page && isSignoffPageSlug(page.slug)) {
      const signoffs = await PageSignoff.filterWhere({ pageId: page.id }).select('id');
      const [firstSignoff, ...otherSignoffs] = signoffs.map(signoff => signoff.id);
      if (firstSignoff) {
        rows = rows.concat(
          await Threads.filterWhere({
            attachedType: POSITION_ATTACHMENT,
            attachedId: Threads.ops.in([firstSignoff, ...otherSignoffs]),
          }).select(...fields)
        );
      }
    }
  }

  const summaries = rows.map(row => {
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
  const threads = summaries.slice(offset, offset + DISCUSSION_LIST_LIMIT);
  const next = offset + DISCUSSION_LIST_LIMIT;
  return {
    ...(section ? { section } : { slug: resolvedSlug }),
    threads,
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

// The same rules as replies to positions: posting needs an account that is
// not blocked and a confirmed email address.
const requireDiscussionPoster = async (dalInstance: DataAccessLayer, userId: string) => {
  if (!(await canSignOffPages(dalInstance, userId))) {
    throw new ForbiddenError('Blocked or unknown users cannot post in discussions.');
  }
  const author = await User.filterWhere({ id: userId }).select('emailVerifiedAt').first();
  if (!author?.emailVerifiedAt) {
    throw new ForbiddenError('Confirm your email address before posting in discussions.');
  }
};

const requireBody = (body: string, errors: ValidationCollector) => {
  if (typeof body !== 'string' || !body.trim()) errors.add('body', 'must not be empty.', 'required');
};

/**
 * Reply in a thread, to the thread or under one of its comments. Replies
 * nest one level deep: answering a reply files the answer under the same
 * top comment.
 */
export const replyInDiscussion = async (
  dalInstance: DataAccessLayer,
  {
    threadId, parentId, body, language, agent, tags,
  }: { threadId: string; parentId?: string | null; body: string; language: string } & Poster,
  userId: string
) => {
  const errors = new ValidationCollector('Invalid discussion reply input.');
  requireBody(body, errors);
  errors.throwIfAny();
  await requireDiscussionPoster(dalInstance, userId);
  const comment = await createForumComment(
    { threadId, parentId: parentId ?? null, body: body.trim(), language, agent, tags },
    userId
  );
  return { threadId: comment.threadId, commentId: comment.id, parentId: comment.parentId };
};

/** Start a thread in a page's discussion or in a forum section. */
export const startDiscussionThread = async (
  dalInstance: DataAccessLayer,
  {
    slug, section, title, body, language, agent, tags,
  }: { slug?: string; section?: string; title: string; body: string; language: string } & Poster,
  userId: string
) => {
  const errors = new ValidationCollector('Invalid discussion thread input.');
  if (Boolean(slug) === Boolean(section)) errors.add('slug', 'give either slug or section, not both.', 'invalid');
  if (section && !DISCUSSION_SECTIONS.includes(section as (typeof DISCUSSION_SECTIONS)[number])) {
    errors.add('section', `must be one of: ${DISCUSSION_SECTIONS.join(', ')}.`, 'invalid');
  }
  requireBody(body, errors);
  errors.throwIfAny();
  await requireDiscussionPoster(dalInstance, userId);

  let category = section as string;
  let pageSlug: string | undefined;
  if (slug) {
    const { page, slugs } = await resolvePageSlugs(dalInstance, slug);
    pageSlug = page?.slug ?? (slugs[0] as string);
    category = forumPageCategory(pageSlug) ?? 'articles';
  }
  const thread = await createForumThread(
    { category, pageSlug, title, body: body.trim(), language, agent, tags },
    userId
  );
  return { threadId: thread.id, commentId: thread.firstCommentId, section: thread.category, pageSlug: thread.pageSlug ?? null };
};
