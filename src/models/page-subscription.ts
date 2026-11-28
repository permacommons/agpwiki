import dal from 'rev-dal';
import { defineModel } from 'rev-dal/lib/create-model';

const { types } = dal;

export default defineModel({
  tableName: 'page_subscriptions',
  hasRevisions: false,
  schema: {
    pageId: types.string().uuid(4).required(),
    userId: types.string().uuid(4).required(),
    subscribedAt: types.date(),
  },
  camelToSnake: {
    pageId: 'page_id',
    userId: 'user_id',
    subscribedAt: 'subscribed_at',
  },
  relations: [],
});
