import dal from 'rev-dal';
import type { ManifestInstance, ManifestModel } from 'rev-dal/lib/create-model';
import { referenceModel } from 'rev-dal/lib/model-handle';
import type { ModelManifest } from 'rev-dal/lib/model-manifest';
import { referenceForumThread } from './forum-thread.js';

const { mlString, types } = dal;

const forumCommentManifest = {
  tableName: 'forum_comments',
  hasRevisions: true as const,
  schema: {
    id: types.string().uuid(4),
    threadId: types.string().uuid(4).required(),
    // The top-level comment this one replies to; replies go one level deep.
    parentId: types.string().uuid(4),
    body: mlString.getHTMLSchema({ maxLength: 20000 }).notNull(),
    canonicalLanguage: types.string().max(8),
    // Posted by an agent without its operator reading the text first.
    agentAuthored: types.boolean().default(false).notNull(),
    agentName: types.string().max(100),
    createdAt: types.date().default(() => new Date()),
    updatedAt: types.date().default(() => new Date()),
  },
  camelToSnake: {
    threadId: 'thread_id',
    parentId: 'parent_id',
    canonicalLanguage: 'canonical_language',
    agentAuthored: 'agent_authored',
    agentName: 'agent_name',
    createdAt: 'created_at',
    updatedAt: 'updated_at',
  },
  relations: [
    {
      name: 'thread',
      target: referenceForumThread,
      hasRevisions: true,
      sourceKey: 'threadId',
      targetKey: 'id',
      cardinality: 'one',
    },
  ] as const,
} as const satisfies ModelManifest;

export type ForumCommentInstance = ManifestInstance<typeof forumCommentManifest>;
export type ForumCommentModel = ManifestModel<typeof forumCommentManifest>;

export function referenceForumComment(): ForumCommentModel {
  return referenceModel(forumCommentManifest) as ForumCommentModel;
}

export default forumCommentManifest;
