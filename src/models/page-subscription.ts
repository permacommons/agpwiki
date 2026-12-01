import dal from 'rev-dal';
import { defineModel } from 'rev-dal/lib/create-model';
import { referenceWikiPage } from './manifests/wiki-page.js';

const { types } = dal;

export default defineModel({
  tableName: 'page_subscriptions',
  hasRevisions: false,
  schema: {
    pageId: types.string().uuid(4).required(),
    userId: types.string().uuid(4).required(),
    subscribedAt: types.date().notNull(),
  },
  camelToSnake: {
    pageId: 'page_id',
    userId: 'user_id',
    subscribedAt: 'subscribed_at',
  },
  relations: [
    {
      name: 'page',
      target: referenceWikiPage,
      sourceKey: 'pageId',
      cardinality: 'one',
    },
  ] as const,
});
