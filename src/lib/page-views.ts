import { isbot } from 'isbot';

export const PAGE_VIEW_KINDS = ['home', 'article', 'contributor', 'tool'] as const;
export type PageViewKind = (typeof PAGE_VIEW_KINDS)[number];
/** Site-wide kind for bots, crawlers, link previews and prefetches. */
export const AUTOMATED_KIND = 'automated';

export const PAGE_VIEW_DEVICES = ['phone', 'tablet', 'computer'] as const;
export type PageViewDevice = (typeof PAGE_VIEW_DEVICES)[number];

export const PAGE_VIEW_SOURCES = ['search', 'website', 'ad', 'internal', 'none'] as const;
export type PageViewSource = (typeof PAGE_VIEW_SOURCES)[number];

/**
 * Reads through MCP are stored with this source and device, so that they
 * stay a separate figure and never add to the views of people.
 */
export const AGENT_SOURCE = 'agent';
export const AGENT_DEVICE = 'agent';

/** CLDR's "Unknown Region", which Intl.DisplayNames can name. */
export const UNKNOWN_COUNTRY = 'ZZ';
/** Countries merged when a day closes because they had too few views of a page. */
export const OTHER_COUNTRIES = 'other';
/** A page's country count below this is merged into OTHER_COUNTRIES when its day closes. */
export const COUNTRY_MERGE_BELOW = 3;
/** A published figure for one page in one country below this shows as "fewer than". */
export const PUBLISH_THRESHOLD = 10;
export const HOURLY_RETENTION_DAYS = 90;

/** Click identifiers that ad networks append to the landing page address. */
export const AD_CLICK_PARAMS = ['gclid', 'gbraid', 'wbraid', 'msclkid'] as const;

const SEARCH_ENGINE_HOSTS = [
  'google',
  'bing.com',
  'duckduckgo.com',
  'yahoo',
  'yandex',
  'baidu.com',
  'ecosia.org',
  'qwant.com',
  'search.brave.com',
  'startpage.com',
  'kagi.com',
  'naver.com',
  'seznam.cz',
  'sogou.com',
  'so.com',
  'mojeek.com',
  'yep.com',
  'search.aol.com',
];

const hostMatches = (host: string, pattern: string) => {
  // A bare name such as "google" matches every country domain (google.de,
  // google.co.uk) but not a host that merely contains the word.
  if (!pattern.includes('.')) {
    return new RegExp(`(^|\\.)${pattern}\\.[a-z.]+$`).test(host);
  }
  return host === pattern || host.endsWith(`.${pattern}`);
};

export const isSearchEngineHost = (host: string) =>
  SEARCH_ENGINE_HOSTS.some(pattern => hostMatches(host.toLowerCase(), pattern));

const hostOf = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'android-app:') return parsed.hostname || parsed.pathname.replace(/^\/\//, '');
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
};

export const classifySource = ({
  referer,
  ownHosts,
  query,
}: {
  referer: string | undefined;
  ownHosts: readonly string[];
  query: Record<string, unknown>;
}): PageViewSource => {
  if (AD_CLICK_PARAMS.some(param => typeof query[param] === 'string' && query[param] !== '')) return 'ad';
  if (!referer) return 'none';
  const host = hostOf(referer);
  if (!host) return 'none';
  if (ownHosts.includes(host)) return 'internal';
  // Android's Google app reports itself as the referrer of search results.
  if (host === 'com.google.android.googlequicksearchbox' || isSearchEngineHost(host)) return 'search';
  return 'website';
};

export const classifyDevice = (userAgent: string | undefined): PageViewDevice => {
  const ua = userAgent ?? '';
  if (/iPad|Tablet|PlayBook|Silk|Kindle|Android(?!.*Mobile)/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android|Windows Phone|Opera Mini/i.test(ua)) return 'phone';
  return 'computer';
};

type HeaderValue = string | string[] | undefined;
type Headers = Record<string, HeaderValue>;

const header = (headers: Headers, name: string) => {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/**
 * A request a browser made to show a page, as opposed to one for a frame,
 * an image or a script. Browsers that do not send Sec-Fetch-Dest qualify.
 */
export const isPageNavigation = (headers: Headers) => {
  const dest = header(headers, 'sec-fetch-dest');
  return !dest || dest === 'document';
};

const PREFETCH_HEADERS = ['sec-purpose', 'purpose', 'x-purpose', 'x-moz'];

/** Bots, crawlers, link previews and prefetches. */
export const isAutomatedRequest = (headers: Headers) => {
  const userAgent = header(headers, 'user-agent');
  if (!userAgent || isbot(userAgent)) return true;
  return PREFETCH_HEADERS.some(name => /prefetch|preview|prerender/i.test(header(headers, name) ?? ''));
};

/** The kind of a page that no route has described, from its address. */
export const kindForPath = (path: string): PageViewKind => {
  if (path === '/') return 'home';
  if (/^\/(blog|tool\/forum)(\/|$)/.test(path) || /\/discussion\/?$/.test(path)) return 'contributor';
  return 'tool';
};

/** A UTC day as YYYY-MM-DD. */
export const utcDay = (date: Date) => date.toISOString().slice(0, 10);

/** The start of a date's UTC hour. */
export const utcHour = (date: Date) => {
  const hour = new Date(date.getTime());
  hour.setUTCMinutes(0, 0, 0);
  return hour;
};

/** Add whole days to a YYYY-MM-DD day. */
export const addDays = (day: string, days: number) => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return utcDay(date);
};

/** The kind of a wiki page, from its address. Drafts are read mostly by contributors. */
export const kindForPageSlug = (slug: string, namespace: string | null, homeSlug: string): PageViewKind => {
  if (slug === homeSlug) return 'home';
  return namespace === 'article' ? 'article' : 'contributor';
};

/** Namespaces whose counts are kept but not published. */
export const UNPUBLISHED_NAMESPACES = ['draft'] as const;

const csvField = (value: string | number | boolean | null | undefined) => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export const toCsvLine = (fields: Array<string | number | boolean | null | undefined>) =>
  `${fields.map(csvField).join(',')}\n`;

/** A published figure for one page in one country. */
export const publishedCountryViews = (views: number) =>
  views < PUBLISH_THRESHOLD ? `<${PUBLISH_THRESHOLD}` : views;
