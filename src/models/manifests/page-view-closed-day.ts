import dal from 'rev-dal';
import type { ManifestInstance, ManifestModel } from 'rev-dal/lib/create-model';
import { referenceModel } from 'rev-dal/lib/model-handle';
import type { ModelManifest } from 'rev-dal/lib/model-manifest';

const { types } = dal;

/** UTC days whose page view counts are final. */
const pageViewClosedDayManifest = {
  tableName: 'page_view_closed_days',
  hasRevisions: false as const,
  schema: {
    day: types.string().max(10).required(),
    closedAt: types.date().default(() => new Date()).notNull(),
  },
  camelToSnake: {
    closedAt: 'closed_at',
  },
  relations: [] as const,
} as const satisfies ModelManifest;

export type PageViewClosedDayInstance = ManifestInstance<typeof pageViewClosedDayManifest>;
export type PageViewClosedDayModel = ManifestModel<typeof pageViewClosedDayManifest>;

export function referencePageViewClosedDay(): PageViewClosedDayModel {
  return referenceModel(pageViewClosedDayManifest) as PageViewClosedDayModel;
}

export default pageViewClosedDayManifest;
