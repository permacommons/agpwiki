import dal from 'rev-dal';
import { defineModel } from 'rev-dal/lib/create-model';

const { types } = dal;

export default defineModel({
  tableName: 'post_aliases',
  hasRevisions: false,
  schema: {
    id: types.string().uuid(4),
    postId: types.string().uuid(4).required(),
    slug: types.string().max(200).required(),
    createdAt: types.date(),
    createdBy: types.string().uuid(4),
  },
  camelToSnake: {
    postId: 'post_id',
    createdAt: 'created_at',
    createdBy: 'created_by',
  },
  relations: [],
});
