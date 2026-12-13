import { isLanguagePrefixSegment } from './language-paths.js';
import { isUuid } from './uuid.js';

const RESERVED_SLUGS = new Set([
  '.well-known',
  'health',
  'api',
  'mcp',
  'search',
  'tool',
  'blog',
  'cite',
  'media',
  'media-files',
]);

const RESERVED_SUFFIXES = [
  'checks',
  'discussion',
  'operator-edit',
  'operator-edit/dismiss-banner',
  'publish-draft',
  'proposal-links',
  'proposal-status',
  'position-reply',
  'sign-off',
];

// Slugs can contain slashes (meta/proposals/x). Encode each segment, so the
// slashes stay readable in addresses instead of becoming %2F.
export const encodeSlugPath = (slug: string) => slug.split('/').map(encodeURIComponent).join('/');

export const normalizeSlug = (slug: string) =>
  slug.trim().replace(/^\/+/, '').replace(/\/+$/, '');

/**
 * The form every address is stored in: lowercase, with hyphens for spaces
 * and underscores. Typed variants such as "Belt_Buckle" map to it.
 */
export const toAddressForm = (slug: string) =>
  normalizeSlug(slug).toLowerCase().replace(/[\s_]+/g, '-');

export const isApplicationSlug = (slug: string) => RESERVED_SLUGS.has(slug.split('/')[0] ?? '');

export const isBlockedSlug = (slug: string) => {
  if (!slug) return true;
  const segments = slug.split('/');
  if (segments.length === 2 && segments[0]?.toLowerCase() === 'id' && isUuid(segments[1])) return true;
  if (segments.some(segment => segment === '.' || segment === '..')) return true;
  if (isApplicationSlug(slug)) return true;
  // Addresses that start with a language code are the translations of pages.
  if (isLanguagePrefixSegment(segments[0])) return true;
  if (/^.+\/checks\/[^/]+$/.test(slug)) return true;

  for (const suffix of RESERVED_SUFFIXES) {
    if (slug.endsWith(`/${suffix}`)) return true;
  }

  return false;
};

export const reservedSlugs = RESERVED_SLUGS;
export const reservedSuffixes = RESERVED_SUFFIXES;
