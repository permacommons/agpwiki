import dal from 'rev-dal';
import { defineModel } from 'rev-dal/lib/create-model';

const { types } = dal;

export default defineModel({
  tableName: 'wikidata_items',
  hasRevisions: false,
  schema: {
    qid: types.string().required(),
    snapshot: types.object().required(),
    fetchedAt: types.date().required(),
  },
  camelToSnake: {
    fetchedAt: 'fetched_at',
  },
  relations: [],
});
