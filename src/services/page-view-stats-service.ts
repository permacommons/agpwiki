import type { DataAccessLayer } from 'rev-dal/lib/model-types';
import { NotFoundError, ValidationCollector } from '../lib/errors.js';
import { resolvePageAddress } from '../lib/page-address.js';
import {
  AGENT_SOURCE,
  AUTOMATED_KIND,
  addDays,
  OTHER_COUNTRIES,
  PAGE_VIEW_KINDS,
  type PageViewKind,
  PUBLISH_THRESHOLD,
  UNPUBLISHED_NAMESPACES,
  utcDay,
} from '../lib/page-views.js';
import PageViewDaily from '../models/page-view-daily.js';
import PageViewDailyCountry from '../models/page-view-daily-country.js';
import SiteViewDaily from '../models/site-view-daily.js';
import WikiPage from '../models/wiki-page.js';
import { HOME_PAGE_SLUG } from './home-service.js';
import { findCurrentPageBySlugOrAlias } from './page-lookup-service.js';

export interface DayRange {
  from: string;
  to: string;
}

export type PageBreakdown = 'device' | 'source' | 'lang' | 'signedIn';

/** A count shown to the public: exact, or only known to be below the threshold. */
export type PublishedCount = { views: number } | { fewerThan: number };

export const publishCount = (views: number): PublishedCount =>
  views < PUBLISH_THRESHOLD ? { fewerThan: PUBLISH_THRESHOLD } : { views };

const listDays = ({ from, to }: DayRange) => {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
};

const toNumber = (value: unknown) => Number(value ?? 0);

/** Views of a page by people, for each day of the range (zero when none). */
export const getPageDailyViews = async (dal: DataAccessLayer, pageId: string, range: DayRange) => {
  const d = dal.sql.table(PageViewDaily, 'd');
  const rows = await dal.sql<{ day: string; views: string }>`
    SELECT to_char(${d.col('day')}, 'YYYY-MM-DD') AS day, SUM(${d.col('views')}) AS views
      FROM ${d}
     WHERE ${d.col('pageId')} = ${pageId} AND ${d.col('source')} <> ${AGENT_SOURCE}
       AND ${d.col('day')} BETWEEN ${range.from}::date AND ${range.to}::date
     GROUP BY 1`.label('pageViews.pageDaily');
  const byDay = new Map(rows.map(row => [row.day, toNumber(row.views)]));
  return listDays(range).map(day => ({ day, views: byDay.get(day) ?? 0 }));
};

/** Views of a page by people, by one dimension, largest first. */
export const getPageBreakdown = async (
  _dal: DataAccessLayer,
  pageId: string,
  range: DayRange,
  by: PageBreakdown
) => {
  const { between, neq } = PageViewDaily.ops;
  const sums = await PageViewDaily.filterWhere({
    pageId,
    day: between(range.from, range.to),
    source: neq(AGENT_SOURCE),
  })
    .groupBy(by)
    .aggregateGrouped('SUM', { aggregateField: 'views' });
  return [...sums]
    .map(([key, views]) => ({ key: String(key), views: toNumber(views) }))
    .filter(row => row.views > 0)
    .sort((a, b) => b.views - a.views || a.key.localeCompare(b.key));
};

/** Reads of a page through MCP in the range. */
export const getPageAgentReads = async (_dal: DataAccessLayer, pageId: string, range: DayRange) => {
  const { between } = PageViewDaily.ops;
  const sums = await PageViewDaily.filterWhere({ pageId, source: AGENT_SOURCE, day: between(range.from, range.to) })
    .groupBy('pageId')
    .aggregateGrouped('SUM', { aggregateField: 'views' });
  return toNumber(sums.get(pageId));
};

/** All views of a page by people since counting began. */
export const getPageAllTimeViews = async (_dal: DataAccessLayer, pageId: string) => {
  const { neq } = PageViewDaily.ops;
  const sums = await PageViewDaily.filterWhere({ pageId, source: neq(AGENT_SOURCE) })
    .groupBy('pageId')
    .aggregateGrouped('SUM', { aggregateField: 'views' });
  return toNumber(sums.get(pageId));
};

/**
 * Views of a page by country. Countries with fewer views than the publishing
 * threshold, and those merged when their day closed, are added up into one
 * figure, so that no small count is shown.
 */
export const getPageCountryViews = async (_dal: DataAccessLayer, pageId: string, range: DayRange) => {
  const { between } = PageViewDailyCountry.ops;
  const sums = await PageViewDailyCountry.filterWhere({ pageId, day: between(range.from, range.to) })
    .groupBy('country')
    .aggregateGrouped('SUM', { aggregateField: 'views' });
  const rows = [...sums].map(([country, views]) => ({ country: String(country), views: toNumber(views) }));
  // Countries merged when their day closed belong with the small ones.
  const isShown = (row: { country: string; views: number }) =>
    row.country !== OTHER_COUNTRIES && row.views >= PUBLISH_THRESHOLD;
  const shown = rows.filter(isShown).sort((a, b) => b.views - a.views);
  const otherViews = rows.filter(row => !isShown(row)).reduce((sum, row) => sum + row.views, 0);
  return { countries: shown, otherViews };
};

export interface TopPage {
  pageId: string;
  slug: string;
  title: Record<string, string> | null;
  kind: PageViewKind;
  views: number;
}

const kindOf = (slug: string, namespace: string | null): PageViewKind =>
  slug === HOME_PAGE_SLUG ? 'home' : namespace === 'article' ? 'article' : 'contributor';

/**
 * The most viewed published pages in a range, optionally of one kind or in
 * one country. Drafts are never listed.
 */
export const getTopPages = async (
  dal: DataAccessLayer,
  { range, kind, country, limit = 10 }: { range: DayRange; kind?: PageViewKind; country?: string; limit?: number }
): Promise<TopPage[]> => {
  const p = dal.sql.table(WikiPage, 'p');
  const d = dal.sql.table(PageViewDaily, 'd');
  const c = dal.sql.table(PageViewDailyCountry, 'c');
  const unpublished = [...UNPUBLISHED_NAMESPACES];
  const countryFilter = country ?? null;
  const kindFilter = kind ?? null;
  // Only one half of the union has rows: page totals without a country,
  // country counts with one.
  const rows = await dal.sql<{
    pageId: string;
    slug: string;
    namespace: string | null;
    title: Record<string, string> | null;
    views: string;
  }>`
    SELECT ${p.col('id')} AS "pageId", ${p.col('slug')} AS slug, ${p.col('namespace')} AS namespace,
           ${p.col('title')} AS title, counts.views AS views
      FROM (
        SELECT ${d.col('pageId')} AS page_id, SUM(${d.col('views')}) AS views FROM ${d}
         WHERE ${countryFilter}::text IS NULL AND ${d.col('source')} <> ${AGENT_SOURCE}
           AND ${d.col('day')} BETWEEN ${range.from}::date AND ${range.to}::date
         GROUP BY 1
        UNION ALL
        SELECT ${c.col('pageId')}, SUM(${c.col('views')}) FROM ${c}
         WHERE ${c.col('country')} = ${countryFilter}::text
           AND ${c.col('day')} BETWEEN ${range.from}::date AND ${range.to}::date
         GROUP BY 1
      ) counts JOIN ${p} ON ${p.col('id')} = counts.page_id AND ${p.current()}
     WHERE ${p.col('namespace')} IS NOT NULL AND NOT (${p.col('namespace')} = ANY(${unpublished}::text[]))
       AND (${kindFilter}::text IS NULL OR ${kindFilter}::text = CASE
             WHEN ${p.col('slug')} = ${HOME_PAGE_SLUG} THEN 'home'
             WHEN ${p.col('namespace')} = 'article' THEN 'article'
             ELSE 'contributor' END)
     ORDER BY counts.views DESC, ${p.col('slug')}
     LIMIT ${limit}`.label('pageViews.topPages');
  return rows.map(row => ({
    pageId: row.pageId,
    slug: row.slug,
    title: row.title,
    kind: kindOf(row.slug, row.namespace),
    views: toNumber(row.views),
  }));
};

/**
 * Articles whose views rose most in the last seven days compared with the
 * seven days before.
 */
export const getTrendingArticles = async (dal: DataAccessLayer, today: string, limit = 10) => {
  const thisWeek = { from: addDays(today, -6), to: today };
  const lastWeek = { from: addDays(today, -13), to: addDays(today, -7) };
  const p = dal.sql.table(WikiPage, 'p');
  const d = dal.sql.table(PageViewDaily, 'd');
  const rows = await dal.sql<{
    pageId: string;
    slug: string;
    title: Record<string, string> | null;
    current: string;
    previous: string;
  }>`
    SELECT ${p.col('id')} AS "pageId", ${p.col('slug')} AS slug, ${p.col('title')} AS title,
           weeks.current AS current, weeks.previous AS previous
      FROM (
        SELECT ${d.col('pageId')} AS page_id,
               SUM(${d.col('views')}) FILTER (WHERE ${d.col('day')} >= ${thisWeek.from}::date) AS current,
               SUM(${d.col('views')}) FILTER (WHERE ${d.col('day')} <= ${lastWeek.to}::date) AS previous
          FROM ${d}
         WHERE ${d.col('source')} <> ${AGENT_SOURCE}
           AND ${d.col('day')} BETWEEN ${lastWeek.from}::date AND ${thisWeek.to}::date
         GROUP BY 1
      ) weeks JOIN ${p} ON ${p.col('id')} = weeks.page_id AND ${p.current()}
     WHERE ${p.col('namespace')} = 'article'
       AND COALESCE(weeks.current, 0) - COALESCE(weeks.previous, 0) > 0
       AND COALESCE(weeks.current, 0) >= ${PUBLISH_THRESHOLD}
     ORDER BY COALESCE(weeks.current, 0) - COALESCE(weeks.previous, 0) DESC, ${p.col('slug')}
     LIMIT ${limit}`.label('pageViews.trending');
  return rows.map(row => ({
    pageId: row.pageId,
    slug: row.slug,
    title: row.title,
    current: toNumber(row.current),
    previous: toNumber(row.previous),
  }));
};

/** Site-wide views by people, by country, largest first. */
export const getSiteCountryViews = async (_dal: DataAccessLayer, range: DayRange) => {
  const { between, neq } = SiteViewDaily.ops;
  const sums = await SiteViewDaily.filterWhere({ day: between(range.from, range.to), kind: neq(AUTOMATED_KIND) })
    .groupBy('country')
    .aggregateGrouped('SUM', { aggregateField: 'views' });
  return [...sums]
    .map(([country, views]) => ({ country: String(country), views: toNumber(views) }))
    .sort((a, b) => b.views - a.views);
};

/** Site-wide views by people for each day and kind of page. */
export const getSiteKindSeries = async (dal: DataAccessLayer, range: DayRange) => {
  const s = dal.sql.table(SiteViewDaily, 's');
  const rows = await dal.sql<{ day: string; kind: string; views: string }>`
    SELECT to_char(${s.col('day')}, 'YYYY-MM-DD') AS day, ${s.col('kind')} AS kind, SUM(${s.col('views')}) AS views
      FROM ${s}
     WHERE ${s.col('kind')} <> ${AUTOMATED_KIND} AND ${s.col('day')} BETWEEN ${range.from}::date AND ${range.to}::date
     GROUP BY 1, 2`.label('pageViews.siteKinds');
  const byKey = new Map(rows.map(row => [`${row.day}/${row.kind}`, toNumber(row.views)]));
  return listDays(range).map(day => ({
    day,
    views: Object.fromEntries(PAGE_VIEW_KINDS.map(kind => [kind, byKey.get(`${day}/${kind}`) ?? 0])) as Record<
      PageViewKind,
      number
    >,
  }));
};

/** Site-wide totals for a range: views by people, automated visits and agent reads. */
export const getSiteTotals = async (_dal: DataAccessLayer, range: DayRange) => {
  const site = SiteViewDaily.ops;
  const byKind = await SiteViewDaily.filterWhere({ day: site.between(range.from, range.to) })
    .groupBy('kind')
    .aggregateGrouped('SUM', { aggregateField: 'views' });
  const agent = await PageViewDaily.filterWhere({
    source: AGENT_SOURCE,
    day: PageViewDaily.ops.between(range.from, range.to),
  })
    .groupBy('source')
    .aggregateGrouped('SUM', { aggregateField: 'views' });
  let people = 0;
  for (const [kind, views] of byKind) if (kind !== AUTOMATED_KIND) people += toNumber(views);
  return {
    people,
    automated: toNumber(byKind.get(AUTOMATED_KIND)),
    agentReads: toNumber(agent.get(AGENT_SOURCE)),
  };
};

const MAX_RANGE_DAYS = 366;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** A range of UTC days from optional bounds: the last 30 days by default. */
export const resolveDayRange = (
  { from, to }: { from?: string; to?: string },
  today = utcDay(new Date())
): DayRange => {
  const errors = new ValidationCollector('Invalid date range.');
  for (const [field, value] of [
    ['from', from],
    ['to', to],
  ] as const) {
    if (value === undefined) continue;
    const date = new Date(`${value}T00:00:00Z`);
    if (!DAY_PATTERN.test(value) || !Number.isFinite(date.getTime()) || utcDay(date) !== value) {
      errors.add(field, 'Use a date as YYYY-MM-DD.', 'invalid');
    }
  }
  errors.throwIfAny();
  const end = to ?? today;
  const start = from ?? addDays(end, -29);
  if (start > end) errors.add('from', 'from must not be after to.', 'invalid');
  else if (addDays(start, MAX_RANGE_DAYS - 1) < end) {
    errors.add('from', `A range covers at most ${MAX_RANGE_DAYS} days.`, 'too_long');
  }
  errors.throwIfAny();
  return { from: start, to: end };
};

export const PAGE_VIEW_GROUPINGS = ['day', 'country', 'device', 'source', 'language', 'signedIn'] as const;
export type PageViewGrouping = (typeof PAGE_VIEW_GROUPINGS)[number];

/**
 * The published statistics of one page, for the MCP tool: the same figures
 * and threshold as its statistics page.
 */
export const readPageViewStats = async (
  dal: DataAccessLayer,
  { slug, from, to, groupBy = 'day' }: { slug: string; from?: string; to?: string; groupBy?: PageViewGrouping }
) => {
  const range = resolveDayRange({ from, to });
  const address = resolvePageAddress(slug);
  const page = address ? await findCurrentPageBySlugOrAlias(address.slug) : null;
  if (!page) throw new NotFoundError(`Page not found: ${slug}`, { slug });
  const namespace = resolvePageAddress(page.slug)?.namespace;
  if (namespace && (UNPUBLISHED_NAMESPACES as readonly string[]).includes(namespace)) {
    throw new NotFoundError('Statistics for drafts are not published.', { slug: page.slug });
  }
  const [daily, agentReads] = await Promise.all([
    getPageDailyViews(dal, page.id, range),
    getPageAgentReads(dal, page.id, range),
  ]);
  const base = {
    slug: page.slug,
    pageId: page.id,
    from: range.from,
    to: range.to,
    groupBy,
    views: daily.reduce((sum, point) => sum + point.views, 0),
    agentReads,
  };
  if (groupBy === 'day') return { ...base, rows: daily };
  if (groupBy === 'country') {
    const { countries, otherViews } = await getPageCountryViews(dal, page.id, range);
    return {
      ...base,
      rows: countries,
      otherCountries: otherViews,
    };
  }
  const field: PageBreakdown = groupBy === 'language' ? 'lang' : groupBy;
  const rows = await getPageBreakdown(dal, page.id, range, field);
  return { ...base, rows: rows.map(row => ({ [groupBy]: groupBy === 'signedIn' ? row.key === 'true' : row.key, views: row.views })) };
};

/**
 * The most read published pages, for the MCP tool. A page's figure in one
 * country below the publishing threshold is given as fewerThan.
 */
export const listTopPages = async (
  dal: DataAccessLayer,
  {
    from,
    to,
    kind,
    country,
    limit = 20,
  }: { from?: string; to?: string; kind?: PageViewKind; country?: string; limit?: number }
) => {
  const range = resolveDayRange({ from, to });
  const pages = await getTopPages(dal, { range, kind, country, limit });
  return {
    from: range.from,
    to: range.to,
    kind: kind ?? null,
    country: country ?? null,
    pages: pages.map(page => ({
      slug: page.slug,
      title: page.title,
      kind: page.kind,
      ...(country ? publishCount(page.views) : { views: page.views }),
    })),
  };
};
