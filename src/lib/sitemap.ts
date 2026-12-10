import { escapeHtml } from './html.js';
import { languageAddress } from './language-paths.js';
import { absoluteUrl } from './seo.js';

export interface SitemapPage {
  // The address without a language, such as "/moonshot-ai".
  plainPath: string;
  lastModified?: Date | null;
  // The languages the page has text in. Empty for addresses with one language only.
  languages: string[];
  // The language the plain address shows.
  plainLang?: string;
}

const lastmodOf = (date: Date | null | undefined) =>
  date && !Number.isNaN(date.getTime()) ? `<lastmod>${date.toISOString()}</lastmod>` : '';

/**
 * A sitemap (sitemaps.org) listing every language address of each page.
 * Each entry names all of the page's language addresses, itself included,
 * as search engines expect of hreflang alternates.
 */
export const renderSitemapXml = (baseUrl: string, pages: SitemapPage[]): string => {
  const urls: string[] = [];
  for (const page of pages) {
    const lastmod = lastmodOf(page.lastModified);
    const plainUrl = absoluteUrl(baseUrl, page.plainPath);
    if (page.languages.length < 2 || !page.plainLang) {
      urls.push(`<url><loc>${escapeHtml(plainUrl)}</loc>${lastmod}</url>`);
      continue;
    }
    const plainLang = page.plainLang;
    const addresses = page.languages.map(lang => ({
      lang,
      url: absoluteUrl(baseUrl, languageAddress(page.plainPath, lang, plainLang)),
    }));
    const alternates = [...addresses, { lang: 'x-default', url: plainUrl }]
      .map(
        address =>
          `<xhtml:link rel="alternate" hreflang="${escapeHtml(address.lang)}" href="${escapeHtml(address.url)}"/>`
      )
      .join('');
    for (const address of addresses) {
      urls.push(`<url><loc>${escapeHtml(address.url)}</loc>${lastmod}${alternates}</url>`);
    }
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...urls,
    '</urlset>',
    '',
  ].join('\n');
};
