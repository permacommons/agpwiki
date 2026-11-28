import dal from 'rev-dal';
import { defineModel } from 'rev-dal/lib/create-model';

const { types } = dal;

export default defineModel({
  tableName: 'user_roles',
  hasRevisions: false,
  schema: {
    userId: types.string().uuid(4).required(),
    role: types.string().max(64).required(),
    createdAt: types.date(),
  },
  camelToSnake: {
    userId: 'user_id',
    createdAt: 'created_at',
  },
  relations: [],
});
