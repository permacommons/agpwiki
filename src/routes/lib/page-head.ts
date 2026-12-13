import { languageAddress, openGraphLocale } from '../../lib/language-paths.js';
import {
  absoluteUrl,
  describeMarkdown,
  firstImageSource,
  previewImageSource,
  SITE_NAME,
  serializeJsonLd,
} from '../../lib/seo.js';
import { getSiteBaseUrl } from '../../services/site-config.js';

export const CONTENT_LICENSE_URL = 'https://creativecommons.org/publicdomain/zero/1.0/';

export interface HreflangAlternate {
  lang: string;
  href: string;
}

export interface WikiPageHeadInput {
  // The page's address without a language, such as "/moonshot-ai".
  plainPath: string;
  shownLang: string;
  plainLang: string;
  // The language in the address, when the address has one.
  addressLang?: string;
  availableLangs: string[];
  // Search engines may index this view: the current version of a public page.
  indexable: boolean;
  isArticle: boolean;
  title: string;
  bodyMarkdown: string;
  // Rendered HTML to take a preview image from, the infobox first.
  imageSourcesHtml: string[];
  datePublished?: Date | null;
  dateModified?: Date | null;
}

export interface WikiPageHead {
  canonicalUrl: string;
  hreflangAlternates: HreflangAlternate[];
  metaDescription: string;
  ogType: 'article' | 'website';
  ogImage?: string;
  ogLocale: string;
  ogLocaleAlternates: string[];
  jsonLd?: string;
}

/**
 * The address search engines should list for a view: a translation's own
 * address when the address asks for a language the page has, otherwise the
 * plain address, which shows the canonical language.
 */
export const canonicalPathFor = ({
  plainPath,
  shownLang,
  plainLang,
  addressLang,
}: Pick<WikiPageHeadInput, 'plainPath' | 'shownLang' | 'plainLang' | 'addressLang'>) =>
  addressLang && addressLang === shownLang && shownLang !== plainLang ? `/${shownLang}${plainPath}` : plainPath;

export const buildWikiPageHead = (input: WikiPageHeadInput): WikiPageHead => {
  const baseUrl = getSiteBaseUrl();
  const canonicalUrl = absoluteUrl(baseUrl, canonicalPathFor(input));
  const hreflangAlternates =
    input.indexable && input.availableLangs.length > 1
    ? [
        ...input.availableLangs.map(lang => ({
          lang,
          href: absoluteUrl(baseUrl, languageAddress(input.plainPath, lang, input.plainLang)),
        })),
        { lang: 'x-default', href: absoluteUrl(baseUrl, input.plainPath) },
      ]
    : [];
  const metaDescription = describeMarkdown(input.bodyMarkdown);
  const imageSource = input.imageSourcesHtml.map(firstImageSource).find(Boolean);
  const ogImage = imageSource ? absoluteUrl(baseUrl, previewImageSource(imageSource)) : undefined;

  const jsonLd =
    input.isArticle && input.indexable
      ? serializeJsonLd({
          '@context': 'https://schema.org',
          '@type': 'Article',
          headline: input.title,
          ...(metaDescription ? { description: metaDescription } : {}),
          inLanguage: input.shownLang,
          ...(input.datePublished ? { datePublished: input.datePublished.toISOString() } : {}),
          ...(input.dateModified ? { dateModified: input.dateModified.toISOString() } : {}),
          ...(ogImage ? { image: ogImage } : {}),
          license: CONTENT_LICENSE_URL,
          publisher: { '@type': 'Organization', name: SITE_NAME, url: `${baseUrl}/` },
          url: canonicalUrl,
          mainEntityOfPage: canonicalUrl,
        })
      : undefined;

  return {
    canonicalUrl,
    hreflangAlternates,
    metaDescription,
    ogType: input.isArticle ? 'article' : 'website',
    ogImage,
    ogLocale: openGraphLocale(input.shownLang),
    ogLocaleAlternates: input.availableLangs.filter(lang => lang !== input.shownLang).map(openGraphLocale),
    jsonLd,
  };
};

/** The structured data of the home page: the site itself. */
export const websiteJsonLd = ({ description, inLanguage }: { description: string; inLanguage: string }) => {
  const baseUrl = getSiteBaseUrl();
  return serializeJsonLd({
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_NAME,
    url: `${baseUrl}/`,
    description,
    inLanguage,
    license: CONTENT_LICENSE_URL,
    publisher: { '@type': 'Organization', name: SITE_NAME, url: `${baseUrl}/` },
  });
};
