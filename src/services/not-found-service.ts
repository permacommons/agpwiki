import type { DataAccessLayer } from 'rev-dal';
import { isDraftSlug, toDraftSlug } from '../lib/page-address.js';
import PageAlias from '../models/page-alias.js';
import WikiPage from '../models/wiki-page.js';
import { findCurrentPageBySlugOrAlias } from './page-lookup-service.js';
import { searchWikiPages } from './wiki-page-service.js';

async function findPageDeletion(slug: string) {
  const alias = await PageAlias.filterWhere({ slug }).select('pageId').first();

  const matches = alias ? WikiPage.filterWhere({}).or({ slug, id: alias.pageId }) : WikiPage.filterWhere({ slug });
  const deletedPages = matches
    .includeDeleted()
    .revisionData({ _revDeleted: true })
    .orderBy('_revDate', 'DESC')
    .select('_revDate');

  return (await deletedPages.first())?._revDate ?? null;
}

export async function loadMissingArticle(dal: DataAccessLayer, slug: string, lang: string) {
  const query = slug.replace(/[-/]+/g, ' ').trim();
  const [draft, deletedAt, suggestions] = await Promise.all([
    findCurrentPageBySlugOrAlias(toDraftSlug(slug)),
    findPageDeletion(slug),
    query ? searchWikiPages(dal, { query, limit: 5, lang }).catch(error => {
      console.error('Failed to load similar pages for missing article:', error);
      return [];
    }) : [],
  ]);
  const draftSlug = draft && isDraftSlug(draft.slug) ? draft.slug : undefined;
  return { query, draftSlug, deletedAt, suggestions };
}
