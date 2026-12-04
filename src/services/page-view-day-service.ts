import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import config from 'config';
import type { DataAccessLayer } from 'rev-dal/lib/model-types';

import debug from '../../util/debug.js';
import {
  addDays,
  COUNTRY_MERGE_BELOW,
  HOURLY_RETENTION_DAYS,
  kindForPageSlug,
  OTHER_COUNTRIES,
  publishedCountryViews,
  toCsvLine,
  UNPUBLISHED_NAMESPACES,
  utcDay,
} from '../lib/page-views.js';
import PageViewClosedDay from '../models/page-view-closed-day.js';
import PageViewDaily from '../models/page-view-daily.js';
import PageViewDailyCountry from '../models/page-view-daily-country.js';
import SiteViewDaily from '../models/site-view-daily.js';
import WikiPage from '../models/wiki-page.js';
import { HOME_PAGE_SLUG } from './home-service.js';
import { flushPageViews, hasPendingPageViews } from './page-view-service.js';

// Counts are flushed every minute, so a view from the last moments of a day
// can reach the database a little after midnight.
const CLOSE_GRACE_MS = 15 * 60 * 1000;
const CLOSE_LOCK_ID = 4_231_742;
// Download files are written for recently closed days that lack one, so a
// failed write is retried without rewriting the whole history.
const DOWNLOAD_BACKFILL_DAYS = 62;

export const getPageViewDownloadDir = () =>
  path.resolve(process.cwd(), config.get<string>('pageViews.downloadPath'));

/**
 * Close every finished day that is still open: merge each page's small
 * country counts into "other countries" and mark the day closed. Hourly
 * counts older than the retention period are deleted. Returns the days
 * closed now.
 */
export const closeFinishedDays = async (dal: DataAccessLayer, now = new Date()): Promise<string[]> => {
  const lastOpenDay = utcDay(new Date(now.getTime() - CLOSE_GRACE_MS));
  const site = dal.sql.table(SiteViewDaily, 's');
  const daily = dal.sql.table(PageViewDaily, 'd');
  const closed = dal.sql.table(PageViewClosedDay, 'x');
  return dal.transaction(async client => {
    const lock = await dal.sql<{ locked: boolean }>`SELECT pg_try_advisory_xact_lock(${CLOSE_LOCK_ID}) AS locked`
      .withTransaction(client)
      .first();
    if (!lock?.locked) return [];
    const pending = await dal.sql<{ day: string }>`
      SELECT day FROM (
        SELECT to_char(${site.col('day')}, 'YYYY-MM-DD') AS day FROM ${site} WHERE ${site.col('day')} < ${lastOpenDay}::date
        UNION
        SELECT to_char(${daily.col('day')}, 'YYYY-MM-DD') FROM ${daily} WHERE ${daily.col('day')} < ${lastOpenDay}::date
      ) days
      WHERE NOT EXISTS (SELECT 1 FROM ${closed} WHERE ${closed.col('day')} = days.day::date)
      ORDER BY day`
      .withTransaction(client)
      .label('pageViews.pendingDays');
    for (const { day } of pending) {
      await dal.sql`
        WITH small AS (
          DELETE FROM page_view_daily_country
           WHERE day = ${day}::date AND country <> ${OTHER_COUNTRIES} AND views < ${COUNTRY_MERGE_BELOW}
          RETURNING page_id, views
        )
        INSERT INTO page_view_daily_country AS c (page_id, day, country, views)
        SELECT page_id, ${day}::date, ${OTHER_COUNTRIES}, SUM(views)::int FROM small GROUP BY page_id
        ON CONFLICT (page_id, day, country) DO UPDATE SET views = c.views + EXCLUDED.views`
        .withTransaction(client)
        .label('pageViews.mergeCountries');
      await PageViewClosedDay.insertIfAbsent({ day }, { conflictFields: ['day'], transaction: client });
    }
    const cutoff = new Date(now.getTime() - HOURLY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    await dal.sql`DELETE FROM page_view_hourly WHERE hour < ${cutoff}`
      .withTransaction(client)
      .label('pageViews.pruneHourly');
    return pending.map(row => row.day);
  });
};

export const PAGE_VIEW_CSV_HEADER = [
  'date',
  'page_id',
  'page',
  'kind',
  'language',
  'device',
  'source',
  'signed_in',
  'country',
  'views',
] as const;

/**
 * The published counts for a range of days as CSV: per page by language,
 * device, source and signed-in state; per page by country; and site-wide.
 * Drafts are left out, and a page's count in one country below the
 * publishing threshold is written as "<10".
 */
export const renderPageViewCsv = async (dal: DataAccessLayer, from: string, to: string) => {
  const p = dal.sql.table(WikiPage, 'p');
  const d = dal.sql.table(PageViewDaily, 'd');
  const c = dal.sql.table(PageViewDailyCountry, 'c');
  const s = dal.sql.table(SiteViewDaily, 's');
  const unpublished = [...UNPUBLISHED_NAMESPACES];
  const pageRows = await dal.sql<{
    day: string;
    pageId: string;
    slug: string;
    namespace: string | null;
    lang: string;
    device: string;
    source: string;
    signedIn: boolean;
    views: number;
  }>`
    SELECT to_char(${d.col('day')}, 'YYYY-MM-DD') AS day, ${d.col('pageId')} AS "pageId", ${p.col('slug')} AS slug,
           ${p.col('namespace')} AS namespace, ${d.col('lang')} AS lang, ${d.col('device')} AS device,
           ${d.col('source')} AS source, ${d.col('signedIn')} AS "signedIn", ${d.col('views')} AS views
      FROM ${d} JOIN ${p} ON ${p.col('id')} = ${d.col('pageId')} AND ${p.current()}
     WHERE ${d.col('day')} BETWEEN ${from}::date AND ${to}::date
       AND NOT (${p.col('namespace')} IS NOT NULL AND ${p.col('namespace')} = ANY(${unpublished}::text[]))
     ORDER BY 1, 3, 5, 6, 7, 8`.label('pageViews.csvPages');
  const countryRows = await dal.sql<{
    day: string;
    pageId: string;
    slug: string;
    namespace: string | null;
    country: string;
    views: number;
  }>`
    SELECT to_char(${c.col('day')}, 'YYYY-MM-DD') AS day, ${c.col('pageId')} AS "pageId", ${p.col('slug')} AS slug,
           ${p.col('namespace')} AS namespace, ${c.col('country')} AS country, ${c.col('views')} AS views
      FROM ${c} JOIN ${p} ON ${p.col('id')} = ${c.col('pageId')} AND ${p.current()}
     WHERE ${c.col('day')} BETWEEN ${from}::date AND ${to}::date
       AND NOT (${p.col('namespace')} IS NOT NULL AND ${p.col('namespace')} = ANY(${unpublished}::text[]))
     ORDER BY 1, 3, 5`.label('pageViews.csvCountries');
  const siteRows = await dal.sql<{
    day: string;
    kind: string;
    country: string;
    device: string;
    source: string;
    signedIn: boolean;
    views: number;
  }>`
    SELECT to_char(${s.col('day')}, 'YYYY-MM-DD') AS day, ${s.col('kind')} AS kind, ${s.col('country')} AS country,
           ${s.col('device')} AS device, ${s.col('source')} AS source, ${s.col('signedIn')} AS "signedIn",
           ${s.col('views')} AS views
      FROM ${s}
     WHERE ${s.col('day')} BETWEEN ${from}::date AND ${to}::date
     ORDER BY 1, 2, 3, 4, 5, 6`.label('pageViews.csvSite');

  let csv = toCsvLine([...PAGE_VIEW_CSV_HEADER]);
  for (const row of pageRows) {
    csv += toCsvLine([
      row.day,
      row.pageId,
      row.slug,
      kindForPageSlug(row.slug, row.namespace, HOME_PAGE_SLUG),
      row.lang,
      row.device,
      row.source,
      row.signedIn,
      '',
      row.views,
    ]);
  }
  for (const row of countryRows) {
    csv += toCsvLine([
      row.day,
      row.pageId,
      row.slug,
      kindForPageSlug(row.slug, row.namespace, HOME_PAGE_SLUG),
      '',
      '',
      '',
      '',
      row.country,
      publishedCountryViews(row.views),
    ]);
  }
  for (const row of siteRows) {
    csv += toCsvLine([row.day, '', '', row.kind, '', row.device, row.source, row.signedIn, row.country, row.views]);
  }
  return csv;
};

const writeAtomically = (file: string, data: Buffer) => {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, data);
  fs.renameSync(temp, file);
};

export const dayFileName = (day: string) => `pageviews-${day}.csv.gz`;
export const monthFileName = (month: string) => `pageviews-${month}.csv.gz`;

const lastDayOfMonth = (month: string) => addDays(`${addDays(`${month}-28`, 4).slice(0, 7)}-01`, -1);

/**
 * Write the download file of each recently closed day that has none, and of
 * each month whose days are all closed.
 */
export const writeMissingDownloads = async (dal: DataAccessLayer, dir = getPageViewDownloadDir()) => {
  fs.mkdirSync(dir, { recursive: true });
  const since = addDays(utcDay(new Date()), -DOWNLOAD_BACKFILL_DAYS);
  const closed = dal.sql.table(PageViewClosedDay, 'x');
  const days = (
    await dal.sql<{ day: string }>`
      SELECT to_char(${closed.col('day')}, 'YYYY-MM-DD') AS day FROM ${closed}
       WHERE ${closed.col('day')} >= ${since}::date ORDER BY 1`.label('pageViews.closedDays')
  ).map(row => row.day);
  const written: string[] = [];
  for (const day of days) {
    const file = path.join(dir, dayFileName(day));
    if (fs.existsSync(file)) continue;
    writeAtomically(file, gzipSync(await renderPageViewCsv(dal, day, day)));
    written.push(path.basename(file));
  }
  const closedSet = new Set(days);
  for (const month of new Set(days.map(day => day.slice(0, 7)))) {
    const last = lastDayOfMonth(month);
    if (!closedSet.has(last)) continue;
    const file = path.join(dir, monthFileName(month));
    if (fs.existsSync(file)) continue;
    writeAtomically(file, gzipSync(await renderPageViewCsv(dal, `${month}-01`, last)));
    written.push(path.basename(file));
  }
  if (written.length) writeDownloadIndex(dir);
  return written;
};

const writeDownloadIndex = (dir: string) => {
  const files = fs
    .readdirSync(dir)
    .filter(name => name.endsWith('.csv.gz'))
    .sort()
    .reverse();
  const items = files.map(name => `<li><a href="${name}">${name}</a></li>`).join('\n');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Agpedia page views</title></head>
<body>
<h1>Agpedia page views</h1>
<p>Daily and monthly page view counts, as compressed CSV, in the public domain (CC0).
Columns: ${PAGE_VIEW_CSV_HEADER.join(', ')}.
Rows with a language are per page by language, device, source and signed-in state;
rows with a country are per page by country, where counts below 10 are written as "&lt;10" and
countries with fewer than 3 views of a page on a day are merged into "other"; rows without a page are
site-wide, with automated visits as the kind "automated". Reads through MCP have the source "agent".
Country "ZZ" is unknown. Countries come from the free DB-IP country database
(<a href="https://db-ip.com">IP Geolocation by DB-IP</a>, CC BY 4.0).</p>
<ul>
${items}
</ul>
</body></html>
`;
  writeAtomically(path.join(dir, 'index.html'), Buffer.from(html));
};

let flushTimer: NodeJS.Timeout | null = null;
let closeTimer: NodeJS.Timeout | null = null;

const CLOSE_CHECK_MS = 10 * 60 * 1000;

const runFlush = async (dal: DataAccessLayer) => {
  if (!hasPendingPageViews()) return;
  try {
    await flushPageViews(dal);
  } catch (error) {
    debug.error('Failed to write page view counts', { error: error instanceof Error ? error : new Error(String(error)) });
  }
};

const runClose = async (dal: DataAccessLayer) => {
  try {
    await closeFinishedDays(dal);
    await writeMissingDownloads(dal);
  } catch (error) {
    debug.error('Failed to close page view days', { error: error instanceof Error ? error : new Error(String(error)) });
  }
};

/**
 * Write counts every minute and, when closeDays is set, close finished days.
 * Only the web process closes days; the MCP process writes its agent reads.
 */
export const startPageViewJobs = (dal: DataAccessLayer, { closeDays }: { closeDays: boolean }) => {
  if (!config.get<boolean>('pageViews.enabled') || flushTimer) return;
  flushTimer = setInterval(() => void runFlush(dal), config.get<number>('pageViews.flushIntervalMs'));
  flushTimer.unref();
  if (closeDays) {
    void runClose(dal);
    closeTimer = setInterval(() => void runClose(dal), CLOSE_CHECK_MS);
    closeTimer.unref();
  }
  // Counts held in memory are written before the process stops, waiting at
  // most a few seconds so that a database outage cannot block a restart.
  const flushOnExit = () => {
    setTimeout(() => process.exit(0), 5000);
    void runFlush(dal).finally(() => process.exit(0));
  };
  process.once('SIGTERM', flushOnExit);
  process.once('SIGINT', flushOnExit);
};

export const stopPageViewJobs = async (dal: DataAccessLayer) => {
  if (flushTimer) clearInterval(flushTimer);
  if (closeTimer) clearInterval(closeTimer);
  flushTimer = null;
  closeTimer = null;
  await runFlush(dal);
};
