import { encodeSlugPath } from './slug.js';

export const MEDIA_SLUG_MAX_LENGTH = 200;
export const MEDIA_TITLE_MAX_LENGTH = 300;
export const MEDIA_COMMONS_TITLE_MAX_LENGTH = 255;
export const MEDIA_CAPTION_MAX_LENGTH = 1000;
export const MEDIA_ALT_TEXT_MAX_LENGTH = 500;

// MediaType is left as a union for forward compatibility — the
// commons.ts metadata fetcher categorizes upstream files into these
// buckets — but at the service layer this rework only accepts
// 'image'. The DB CHECK constraint enforces the same. Audio/video
// land in a follow-up with their own validation pipeline.
export const MEDIA_TYPES = ['image', 'audio', 'video'] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

// Wikimedia thumbnail infrastructure only renders thumbnails at a fixed
// list of "thumbnail steps" (see $wgThumbnailSteps). Off-list widths
// are rejected with HTTP 400. Canonical list as of 2026-05:
//   20, 40, 60, 120, 250, 330, 500, 960, 1280, 1920, 3840
//   https://www.mediawiki.org/wiki/Common_thumbnail_sizes
//
// The set below is the useful subset for article media. Keep these
// inside the canonical list and in sync with config/default.json5.
export const MEDIA_WIKIMEDIA_THUMBNAIL_STEPS = [250, 500, 960, 1280, 1920] as const;

// Standard CSS display widths recommended for `{size=N}` embeds.
// These are *suggestions*, not an allowlist — agents and operators
// may choose other integer widths in [1, MEDIA_MAX_DISPLAY_WIDTH] if
// there's a reason to depart from the standard set. The validator
// only enforces the integer range; the standard set is surfaced via
// tool descriptions and inline error messages so users land on it
// most of the time without being boxed in.
//
// Two slots: a small thumbnail (Wikipedia-style; floats right with
// text wrapping around it) and a column-wide hero (centered block).
// The middle slot was removed because it was too wide to flow text
// alongside but too narrow to fill the column, leaving an awkward
// banded layout.
//
// 800 is the practical sweet spot for the hero slot at the current
// layout (article column is ~768 CSS px wide); sizes much beyond
// that get downscaled by the browser and don't render meaningfully
// larger.
export const MEDIA_RECOMMENDED_DISPLAY_WIDTHS = [250, 800] as const;

// Inclusive upper bound on display widths. Set to the largest
// canonical Wikimedia thumbnail step so every accepted width has a
// fetchable rendition.
export const MEDIA_MAX_DISPLAY_WIDTH = 1920;

// Approximate CSS pixel width of the article column at the current
// layout. Surfaced in operator-readable hints so people picking
// non-standard sizes know why bigger isn't always better.
export const MEDIA_ARTICLE_COLUMN_CSS_PX = 768;

// Boundary between "small floating thumbnail" and larger figures.
// Figures rendered at ≤ this width get the `media-image-flow` class
// (floats right, text wraps). Set above the small standard (250) and
// well below the hero standard (800), so non-standard sizes land in
// the obviously-right bucket.
export const MEDIA_HERO_THRESHOLD_PX = 400;

// Figures between the flow threshold and this width get
// `media-image-side`: on screens wide enough to keep a readable line
// beside them they float right into the space the capped text column
// leaves free; elsewhere they render like heroes. Wider figures get
// `media-image-hero` (a centered block).
export const MEDIA_SIDE_MAX_PX = 560;

export const mediaLayoutClass = (size: number): string => {
  if (size <= MEDIA_HERO_THRESHOLD_PX) return 'media-image-flow';
  if (size <= MEDIA_SIDE_MAX_PX) return 'media-image-side';
  return 'media-image-hero';
};

// Map a requested CSS display width to the smallest Wikimedia step
// that is ≥ it. Returns null if width is larger than all canonical
// steps (unreachable for the recommended set, but safe).
export const resolveWikimediaStepForWidth = (
  displayWidth: number,
  steps: readonly number[] = MEDIA_WIKIMEDIA_THUMBNAIL_STEPS
): number | null => {
  if (!Number.isFinite(displayWidth) || displayWidth <= 0) return null;
  const sorted = [...steps].sort((a, b) => a - b);
  for (const step of sorted) {
    if (step >= displayWidth) return step;
  }
  return null;
};

export interface MediaData {
  commonsPageUrl: string;
  mime: string;
  // Original Commons file dimensions — used by the renderer to
  // derive height attribute from a chosen display width.
  width?: number;
  height?: number;
  // A Wikimedia thumbnail URL containing `/<step>px-`. The storage
  // layer / route handler uses `buildThumbnailUrlForWidth` from
  // commons.ts to substitute any canonical step before fetching.
  thumbnailUrlTemplate: string | null;
  originalUrl: string;
  license?: string;
  licenseUrl?: string;
  author?: string;
  attributionHtml?: string;
  credit?: string;
  description?: Record<string, string>;
  fetchedAt: string;
}

const normalizeString = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

export const formatMediaLabel = (slug: string, commonsTitle: string) => {
  const title = normalizeString(commonsTitle);
  return title ? `${slug} - ${title}` : slug;
};

export const formatMediaPageTitle = (slug: string, commonsTitle: string) => {
  const title = normalizeString(commonsTitle);
  return title || slug;
};

export const formatMediaJson = (data: MediaData | Record<string, unknown> | null) =>
  JSON.stringify(data ?? {}, null, 2);

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const escapeAttr = escapeHtml;

export interface MediaFigureOptions {
  // Plain-text caption. Used when the caller has not pre-rendered
  // markdown (for example when the formatter is invoked outside the
  // markdown-it plugin path). Escaped for HTML when emitted.
  caption?: string;
  // Pre-rendered inline HTML for the caption — takes precedence over
  // `caption` when set. The plugin renderer fills this in by sending
  // the raw caption through a clean inline markdown-it pass, so
  // `*Foo*` → `<em>Foo</em>` while `<script>` stays escaped (the
  // pass is configured with `html: false`).
  captionHtml?: string;
  alt?: string;
  size: number;
  revId?: string | null;
  // Localized strings for the link from the image to its Commons page.
  // When omitted the image is not a link — see `MediaCommonsLinkStrings`.
  commonsLink?: MediaCommonsLinkStrings;
}

export interface MediaFigureSource {
  slug: string;
  data: MediaData;
}

// Caller-supplied localized strings for the image link. Routes and
// renderers translate via i18next and pass these in; lib stays a pure
// HTML builder with no English baked in.
export interface MediaCommonsLinkStrings {
  // Accessible name of the link, e.g. "Open on Wikimedia Commons, new tab".
  label: string;
  // Short text of the corner badge that marks the link as external.
  badge: string;
}

const formatAttributionHtml = (data: MediaData): string => {
  const parts: string[] = [];
  if (data.attributionHtml) {
    parts.push(data.attributionHtml);
  } else if (data.author) {
    parts.push(escapeHtml(data.author));
  }
  if (data.license) {
    const licenseHtml = data.licenseUrl
      ? `<a href="${escapeAttr(data.licenseUrl)}" target="_blank" rel="noreferrer noopener">${escapeHtml(data.license)}</a>`
      : escapeHtml(data.license);
    parts.push(licenseHtml);
  }
  if (parts.length === 0) return '';
  return `<span class="media-attribution">${parts.join(' · ')}</span>`;
};

const formatFigcaptionContents = (
  captionInner: string | undefined,
  attributionHtml: string
): string => {
  const inner = captionInner ?? '';
  if (inner && attributionHtml) {
    return `<span class="media-caption-text">${inner}</span> ${attributionHtml}`;
  }
  if (inner) return `<span class="media-caption-text">${inner}</span>`;
  return attributionHtml;
};

const buildLocalMediaUrl = (slug: string, size: number, revId?: string | null): string => {
  const base = `/media-files/${encodeSlugPath(slug)}/${size}`;
  return revId ? `${base}?v=${encodeURIComponent(revId)}` : base;
};

const computeRenderedHeight = (
  size: number,
  data: MediaData
): number | null => {
  if (!data.width || !data.height) return null;
  return Math.round((size * data.height) / data.width);
};

export const formatMediaFigureHtml = (
  source: MediaFigureSource,
  options: MediaFigureOptions
): string => {
  const { slug, data } = source;
  // captionHtml (already-rendered inline HTML) wins over the
  // plain-text caption fallback. Plain-text path is preserved for
  // direct-call sites that don't run captions through markdown.
  const captionInner = options.captionHtml?.trim()
    || (options.caption ? escapeHtml(options.caption.trim()) : '')
    || undefined;
  const alt = options.alt?.trim() ?? '';
  const size = options.size;
  const attributionHtml = formatAttributionHtml(data);
  const figcaption = formatFigcaptionContents(captionInner, attributionHtml);
  const figcaptionTag = figcaption ? `<figcaption>${figcaption}</figcaption>` : '';

  const srcUrl = buildLocalMediaUrl(slug, size, options.revId);
  const widthAttr = ` width="${size}"`;
  const renderedHeight = computeRenderedHeight(size, data);
  const heightAttr = renderedHeight ? ` height="${renderedHeight}"` : '';
  const linkAttr = data.commonsPageUrl
    ? ` data-commons-page="${escapeAttr(data.commonsPageUrl)}"`
    : '';
  const layoutClass = mediaLayoutClass(size);
  const imgHtml = `<img src="${escapeAttr(srcUrl)}" alt="${escapeAttr(alt)}"${widthAttr}${heightAttr} loading="lazy">`;
  const linkedImgHtml =
    data.commonsPageUrl && options.commonsLink
      ? `<a class="media-commons-link" href="${escapeAttr(data.commonsPageUrl)}" target="_blank" rel="noreferrer noopener" aria-label="${escapeAttr(options.commonsLink.label)}">${imgHtml}<span class="media-commons-badge" aria-hidden="true">${escapeHtml(options.commonsLink.badge)} ↗</span></a>`
      : imgHtml;
  // The stylesheet needs the figure's width to size captions to the
  // image and to center heroes on the text column rather than the
  // wider article area.
  const widthStyle = ` style="--media-width: ${size}px"`;
  return `<figure class="media media-image ${layoutClass}"${widthStyle}${linkAttr}>${linkedImgHtml}${figcaptionTag}</figure>`;
};

export const formatMediaInlineHtml = (
  source: MediaFigureSource,
  options: MediaFigureOptions
): string => {
  const { slug, data } = source;
  const alt = options.alt?.trim() ?? '';
  const size = options.size;
  const srcUrl = buildLocalMediaUrl(slug, size, options.revId);
  const widthAttr = ` width="${size}"`;
  const renderedHeight = computeRenderedHeight(size, data);
  const heightAttr = renderedHeight ? ` height="${renderedHeight}"` : '';
  return `<img class="media-inline" src="${escapeAttr(srcUrl)}" alt="${escapeAttr(alt)}"${widthAttr}${heightAttr} loading="lazy">`;
};

// Render-time error placeholders. Each takes a pre-built (localized)
// message; the lib stays a pure HTML wrapper. The renderer (and any
// test that exercises a non-`en` locale) is responsible for assembling
// the message via i18next.
//
// `slug` is also accepted so the DOM gets a stable `data-slug` hook
// for CSS / scripting / debugging, even when the message text already
// embeds the slug.

const formatMediaErrorSpan = (className: string, slug: string, message: string): string =>
  `<span class="${className}" data-slug="${escapeAttr(slug)}">${escapeHtml(message)}</span>`;

export const formatMediaMissingHtml = (slug: string, message: string): string =>
  formatMediaErrorSpan('media-missing', slug, message);

export const formatMediaInvalidSizeHtml = (slug: string, message: string): string =>
  formatMediaErrorSpan('media-invalid-size', slug, message);

export const formatMediaInvalidSlugHtml = (slug: string, message: string): string =>
  formatMediaErrorSpan('media-invalid-slug', slug, message);

export const formatMediaInvalidAttrsHtml = (slug: string, message: string): string =>
  formatMediaErrorSpan('media-invalid-attrs', slug, message);
