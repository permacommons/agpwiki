import dal from 'rev-dal';
import type { ManifestInstance, ManifestModel } from 'rev-dal/lib/create-model';
import { referenceModel } from 'rev-dal/lib/model-handle';
import type { ModelManifest } from 'rev-dal/lib/model-manifest';

const { types } = dal;

/** Views of a page in one UTC day by language, device, source and signed-in state. */
const pageViewDailyManifest = {
  tableName: 'page_view_daily',
  hasRevisions: false as const,
  schema: {
    pageId: types.string().uuid(4).required(),
    day: types.string().max(10).required(),
    lang: types.string().max(16).required(),
    device: types.string().max(16).required(),
    source: types.string().max(16).required(),
    signedIn: types.boolean().required(),
    views: types.number().default(() => 0).notNull(),
  },
  camelToSnake: {
    pageId: 'page_id',
    signedIn: 'signed_in',
  },
  relations: [] as const,
} as const satisfies ModelManifest;

export type PageViewDailyInstance = ManifestInstance<typeof pageViewDailyManifest>;
export type PageViewDailyModel = ManifestModel<typeof pageViewDailyManifest>;

export function referencePageViewDaily(): PageViewDailyModel {
  return referenceModel(pageViewDailyManifest) as PageViewDailyModel;
}

export default pageViewDailyManifest;
