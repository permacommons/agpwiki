import dal from 'rev-dal';
import type { ManifestInstance, ManifestModel } from 'rev-dal/lib/create-model';
import { referenceModel } from 'rev-dal/lib/model-handle';
import type { ModelManifest } from 'rev-dal/lib/model-manifest';

const { types } = dal;

/** Site-wide views in one UTC day, including automated visits. */
const siteViewDailyManifest = {
  tableName: 'site_view_daily',
  hasRevisions: false as const,
  schema: {
    day: types.string().max(10).required(),
    kind: types.string().max(16).required(),
    country: types.string().max(8).required(),
    device: types.string().max(16).required(),
    source: types.string().max(16).required(),
    signedIn: types.boolean().required(),
    views: types.number().default(() => 0).notNull(),
  },
  camelToSnake: {
    signedIn: 'signed_in',
  },
  relations: [] as const,
} as const satisfies ModelManifest;

export type SiteViewDailyInstance = ManifestInstance<typeof siteViewDailyManifest>;
export type SiteViewDailyModel = ManifestModel<typeof siteViewDailyManifest>;

export function referenceSiteViewDaily(): SiteViewDailyModel {
  return referenceModel(siteViewDailyManifest) as SiteViewDailyModel;
}

export default siteViewDailyManifest;
