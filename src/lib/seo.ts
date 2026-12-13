import { firstParagraphPlainText } from './markdown-to-text.js';

export const META_DESCRIPTION_LENGTH = 155;

export const SITE_NAME = 'Agpedia';

// The link preview image for pages that have no image of their own.
export const SITE_CARD_PATH = '/static/images/site-card.png';

/** Text cut at a word boundary to at most `max` characters, with an ellipsis when cut. */
export const truncateAtWord = (text: string, max = META_DESCRIPTION_LENGTH): string => {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(' ');
  // Scripts written without spaces are cut where the limit falls.
  const atWord = lastSpace > max / 2 ? cut.slice(0, lastSpace) : cut;
  return `${atWord.replace(/[\s,;:.–—-]+$/u, '')}…`;
};

/** A search result summary from a page's text: its first paragraph, shortened. */
export const describeMarkdown = (markdown: string | null | undefined): string =>
  markdown ? truncateAtWord(firstParagraphPlainText(markdown)) : '';

const decodeAttribute = (value: string) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** The address of the first image in rendered HTML. */
export const firstImageSource = (html: string): string | null => {
  const match = /<img\b[^>]*?\ssrc="([^"]+)"/i.exec(html);
  return match ? decodeAttribute(match[1]) : null;
};

// Large enough for link previews, and a size both our thumbnail route and
// the infobox (its 2x rendition) already serve.
const PREVIEW_MEDIA_WIDTH = 960;
const PREVIEW_COMMONS_WIDTH = 500;

/** A larger rendition of an image shown in a page, for link previews. */
export const previewImageSource = (src: string): string => {
  const local = /^(\/media-files\/.+\/)\d+(?:\?.*)?$/.exec(src);
  if (local) return `${local[1]}${PREVIEW_MEDIA_WIDTH}`;
  if (/^https:\/\/upload\.wikimedia\.org\//.test(src)) {
    return src.replace(/\/\d+px-/, `/${PREVIEW_COMMONS_WIDTH}px-`);
  }
  return src;
};

export const absoluteUrl = (baseUrl: string, value: string) => {
  if (/^https?:\/\//i.test(value)) return value;
  const base = baseUrl.replace(/\/+$/, '');
  return value.startsWith('/') ? `${base}${value}` : `${base}/${value}`;
};

/**
 * JSON for a <script type="application/ld+json"> block. Escaping "<" keeps
 * text such as "</script>" in a title from ending the block early.
 */
export const serializeJsonLd = (data: unknown): string =>
  JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

/**
 * A page's title for the browser tab and search results: the title with the
 * site's name after it, unless the title already names the site.
 */
export const documentTitle = (title: string) => {
  const trimmed = title.trim();
  if (!trimmed) return SITE_NAME;
  if (trimmed === SITE_NAME || trimmed.endsWith(` – ${SITE_NAME}`) || trimmed.startsWith(`${SITE_NAME} – `)) {
    return trimmed;
  }
  return `${trimmed} – ${SITE_NAME}`;
};
