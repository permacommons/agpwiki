import dal from 'rev-dal';
import type { ManifestInstance, ManifestModel } from 'rev-dal/lib/create-model';
import { referenceModel } from 'rev-dal/lib/model-handle';
import type { ModelManifest } from 'rev-dal/lib/model-manifest';
import { referenceForumComment } from './forum-comment.js';

const { mlString, types } = dal;

const forumThreadManifest = {
  tableName: 'forum_threads',
  hasRevisions: true as const,
  schema: {
    id: types.string().uuid(4),
    category: types.string().max(32).required(),
    pageSlug: types.string().max(200),
    title: mlString.getSafeTextSchema({ maxLength: 200 }).notNull(),
    canonicalLanguage: types.string().max(8),
    pinned: types.number().default(() => 0).notNull(),
    attachedType: types.string().max(32),
    attachedId: types.string().uuid(4),
    createdAt: types.date().default(() => new Date()),
    updatedAt: types.date().default(() => new Date()),
  },
  camelToSnake: {
    pageSlug: 'page_slug',
    canonicalLanguage: 'canonical_language',
    attachedType: 'attached_type',
    attachedId: 'attached_id',
    createdAt: 'created_at',
    updatedAt: 'updated_at',
  },
  relations: [
    {
      name: 'comments',
      target: referenceForumComment,
      sourceKey: 'id',
      targetKey: 'threadId',
      cardinality: 'many',
    },
  ] as const,
  expressions: {
    commentCount: types.count('comments'),
    latestCommentAt: types.max('comments', 'createdAt'),
  },
} as const satisfies ModelManifest;

export type ForumThreadInstance = ManifestInstance<typeof forumThreadManifest>;
export type ForumThreadModel = ManifestModel<typeof forumThreadManifest>;

export function referenceForumThread(): ForumThreadModel {
  return referenceModel(forumThreadManifest) as ForumThreadModel;
}

export default forumThreadManifest;
