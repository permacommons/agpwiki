import dal from 'rev-dal';
import type { ManifestInstance, ManifestModel } from 'rev-dal/lib/create-model';
import { referenceModel } from 'rev-dal/lib/model-handle';
import type { ModelManifest } from 'rev-dal/lib/model-manifest';
import { pageNamespaceSqlParts } from '../../lib/page-address.js';

const { mlString, types } = dal;

const wikiPageManifest = {
  tableName: 'pages',
  hasRevisions: true as const,
  schema: {
    id: types.string().uuid(4),
    slug: types.string().max(200).required(),
    title: mlString.getSafeTextSchema({ maxLength: 200 }),
    body: mlString.getHTMLSchema({ maxLength: 50000 }),
    canonicalLanguage: types.string().max(8),
    properties: types.object(),
    bodyEditCounts: types.object().notNull(),
    createdAt: types.date().default(() => new Date()),
    updatedAt: types.date().default(() => new Date()),
  },
  camelToSnake: {
    canonicalLanguage: 'canonical_language',
    bodyEditCounts: 'body_edit_counts',
    createdAt: 'created_at',
    updatedAt: 'updated_at',
  },
  expressions: {
    // The page's namespace (lib/page-address.ts), or null for reserved addresses.
    namespace: types.expression<string | null>(({ sql, col }) => {
      const parts = pageNamespaceSqlParts();
      return sql(Object.assign([...parts], { raw: parts }), ...parts.slice(1).map(() => col('slug')));
    }),
    wikidataId: types.expression<string | null>(({ sql, col }) => sql`${col('properties')}->>'wikidata'`),
    // The main proposal a proposal page belongs to (see lib/proposal-status.ts).
    proposalParentId: types.expression<string>(
      ({ sql, col }) => sql`${col('properties')}->'proposal'->>'parentId'`
    ),
  },
  relations: [] as const,
} as const satisfies ModelManifest;

export type WikiPageInstance = ManifestInstance<typeof wikiPageManifest>;
export type WikiPageModel = ManifestModel<typeof wikiPageManifest>;

export function referenceWikiPage(): WikiPageModel {
  return referenceModel(wikiPageManifest) as WikiPageModel;
}

export default wikiPageManifest;
