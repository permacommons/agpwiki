import dal from 'rev-dal';
import { defineModel } from 'rev-dal/lib/create-model';

const { types } = dal;

export default defineModel({
  tableName: 'notifications',
  hasRevisions: false,
  schema: {
    id: types.string().uuid(4),
    userId: types.string().uuid(4).required(),
    kind: types.string().max(64).required(),
    actorUserId: types.string().uuid(4),
    url: types.string().required(),
    subject: types.string().required(),
    excerpt: types.string(),
    jobId: types.string().uuid(4),
    createdAt: types.date(),
    readAt: types.date(),
  },
  camelToSnake: {
    userId: 'user_id',
    actorUserId: 'actor_user_id',
    jobId: 'job_id',
    createdAt: 'created_at',
    readAt: 'read_at',
  },
  relations: [],
});
