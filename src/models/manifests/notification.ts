import dal from 'rev-dal';
import type { ManifestInstance, ManifestModel } from 'rev-dal/lib/create-model';
import { referenceModel } from 'rev-dal/lib/model-handle';
import type { ModelManifest } from 'rev-dal/lib/model-manifest';
import { referenceUser } from './user.js';

const { types } = dal;

const notificationManifest = {
  tableName: 'notifications',
  hasRevisions: false as const,
  schema: {
    id: types.string().uuid(4),
    userId: types.string().uuid(4).required(),
    kind: types.string().max(64).required(),
    actorUserId: types.string().uuid(4),
    url: types.string().required(),
    subject: types.string().required(),
    excerpt: types.string(),
    jobId: types.string().uuid(4),
    createdAt: types.date().default(() => new Date()),
    readAt: types.date(),
  },
  camelToSnake: {
    userId: 'user_id',
    actorUserId: 'actor_user_id',
    jobId: 'job_id',
    createdAt: 'created_at',
    readAt: 'read_at',
  },
  relations: [
    {
      name: 'actor',
      targetTable: 'users',
      target: referenceUser,
      sourceKey: 'actorUserId',
      targetKey: 'id',
      cardinality: 'one',
    },
  ] as const,
} as const satisfies ModelManifest;

export type NotificationInstance = ManifestInstance<typeof notificationManifest>;
export type NotificationModel = ManifestModel<typeof notificationManifest>;

export function referenceNotification(): NotificationModel {
  return referenceModel(notificationManifest) as NotificationModel;
}

export default notificationManifest;
