import dal from 'rev-dal';
import type { ManifestInstance, ManifestModel } from 'rev-dal/lib/create-model';
import { referenceModel } from 'rev-dal/lib/model-handle';
import type { ModelManifest } from 'rev-dal/lib/model-manifest';

const { types } = dal;

/** Views of a page in one UTC day by country. */
const pageViewDailyCountryManifest = {
  tableName: 'page_view_daily_country',
  hasRevisions: false as const,
  schema: {
    pageId: types.string().uuid(4).required(),
    day: types.string().max(10).required(),
    country: types.string().max(8).required(),
    views: types.number().default(() => 0).notNull(),
  },
  camelToSnake: {
    pageId: 'page_id',
  },
  relations: [] as const,
} as const satisfies ModelManifest;

export type PageViewDailyCountryInstance = ManifestInstance<typeof pageViewDailyCountryManifest>;
export type PageViewDailyCountryModel = ManifestModel<typeof pageViewDailyCountryManifest>;

export function referencePageViewDailyCountry(): PageViewDailyCountryModel {
  return referenceModel(pageViewDailyCountryManifest) as PageViewDailyCountryModel;
}

export default pageViewDailyCountryManifest;
