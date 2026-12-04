import dal from 'rev-dal';
import type { ManifestInstance, ManifestModel } from 'rev-dal/lib/create-model';
import { referenceModel } from 'rev-dal/lib/model-handle';
import type { ModelManifest } from 'rev-dal/lib/model-manifest';

const { types } = dal;

/** Total views of a page in one hour. Kept for 90 days. */
const pageViewHourlyManifest = {
  tableName: 'page_view_hourly',
  hasRevisions: false as const,
  schema: {
    pageId: types.string().uuid(4).required(),
    hour: types.date().required(),
    views: types.number().default(() => 0).notNull(),
  },
  camelToSnake: {
    pageId: 'page_id',
  },
  relations: [] as const,
} as const satisfies ModelManifest;

export type PageViewHourlyInstance = ManifestInstance<typeof pageViewHourlyManifest>;
export type PageViewHourlyModel = ManifestModel<typeof pageViewHourlyManifest>;

export function referencePageViewHourly(): PageViewHourlyModel {
  return referenceModel(pageViewHourlyManifest) as PageViewHourlyModel;
}

export default pageViewHourlyManifest;
