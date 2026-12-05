import type { DataAccessLayer } from 'rev-dal/lib/data-access-layer';
import { languagesWithText, plainAddressLanguage } from '../lib/language-paths.js';
import { renderSitemapXml, type SitemapPage } from '../lib/sitemap.js';
import { encodeSlugPath } from '../lib/slug.js';
import BlogPost from '../models/blog-post.js';
import WikiPage from '../models/wiki-page.js';
import { HOME_PAGE_SLUG } from './home-service.js';
import { getSiteBaseUrl } from './site-config.js';

const SITEMAP_CACHE_MS = 60 * 60 * 1000;

let cached: { xml: string; expiresAt: number } | null = null;

const proposalStatusOf = (properties: unknown) =>
  (properties as { proposal?: { status?: string } } | null | undefined)?.proposal?.status;

/**
 * The pages search engines may list: the home page, published articles and
 * meta pages in each of their languages, and blog posts. Drafts, profiles and
 * draft proposals are left out, as their pages ask search engines not to
 * index them.
 */
export async function listSitemapPages(dalInstance: DataAccessLayer): Promise<SitemapPage[]> {
  const pageModel = dalInstance.getModel(WikiPage);
  const [pages, posts] = await Promise.all([
    pageModel
      .filterWhere({ namespace: pageModel.ops.in(['article', 'meta']) })
      .orderBy('slug')
      .select('slug', 'title', 'body', 'canonicalLanguage', 'properties', 'createdAt', 'updatedAt'),
    dalInstance
      .getModel(BlogPost)
      .filterWhere({})
      .orderBy('createdAt', 'DESC')
      .select('slug', 'createdAt', 'updatedAt'),
  ]);

  const pageEntries = pages
    .filter(page => proposalStatusOf(page.properties) !== 'draft')
    .map(page => {
      const isHome = page.slug === HOME_PAGE_SLUG;
      // The home page's title is not shown, so only its text decides its languages.
      const languages = languagesWithText(page.body, isHome ? undefined : page.title);
      return {
        isHome,
        entry: {
          plainPath: `/${encodeSlugPath(page.slug)}`,
          lastModified: page.updatedAt ?? page.createdAt,
          languages,
          plainLang: plainAddressLanguage(page.canonicalLanguage, languages),
        },
      };
    });
  const home = pageEntries.filter(page => page.isHome).map(page => page.entry);
  const rest = pageEntries.filter(page => !page.isHome).map(page => page.entry);
  const postEntries: SitemapPage[] = posts.map(post => ({
    plainPath: `/blog/${encodeURIComponent(post.slug)}`,
    lastModified: post.updatedAt ?? post.createdAt,
    languages: [],
  }));
  return [...home, ...rest, ...postEntries];
}

/** The sitemap, built at most once an hour. */
export async function getSitemapXml(dalInstance: DataAccessLayer, now = Date.now()): Promise<string> {
  if (cached && cached.expiresAt > now) return cached.xml;
  const xml = renderSitemapXml(getSiteBaseUrl(), await listSitemapPages(dalInstance));
  cached = { xml, expiresAt: now + SITEMAP_CACHE_MS };
  return xml;
}

export function clearSitemapCache() {
  cached = null;
}
