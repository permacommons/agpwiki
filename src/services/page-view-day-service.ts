import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, gunzipSync, gzipSync } from 'node:zlib';
import config from 'config';
import type { PoolClient } from 'pg';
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
import PageViewHourly from '../models/page-view-hourly.js';
import SiteViewDaily from '../models/site-view-daily.js';
import WikiPage from '../models/wiki-page.js';
import { HOME_PAGE_SLUG } from './home-service.js';
import { flushPageViews, hasPendingPageViews } from './page-view-service.js';

// Counts are flushed every minute, so a view from the last moments of a day
// can reach the database a little after midnight.
const CLOSE_GRACE_MS = 15 * 60 * 1000;
const PAGE_VIEW_EXPORT_LOCK_ID = 4_231_742;
const getFirstOpenDay = (now: Date) => utcDay(new Date(now.getTime() - CLOSE_GRACE_MS));

export const getPageViewDownloadDir = () =>
  path.resolve(process.cwd(), config.get<string>('pageViews.downloadPath'));

/**
 * Close every finished day that is still open: merge each page's small
 * country counts into "other countries" and mark the day closed. Hourly
 * counts older than the retention period are deleted. Returns the days
 * closed now.
 */
export const closeFinishedDays = async (dal: DataAccessLayer, now = new Date()): Promise<string[]> => {
  const firstOpenDay = getFirstOpenDay(now);
  const site = dal.sql.table(SiteViewDaily, 's');
  const daily = dal.sql.table(PageViewDaily, 'd');
  const closed = dal.sql.table(PageViewClosedDay, 'x');
  return dal.transaction(async client => {
    await dal.sql`SELECT pg_advisory_xact_lock(${PAGE_VIEW_EXPORT_LOCK_ID})`.withTransaction(client);
    const pending = await dal.sql<{ day: string }>`
      SELECT day FROM (
        SELECT to_char(${site.col('day')}, 'YYYY-MM-DD') AS day FROM ${site} WHERE ${site.col('day')} < ${firstOpenDay}::date
        UNION
        SELECT to_char(${daily.col('day')}, 'YYYY-MM-DD') FROM ${daily} WHERE ${daily.col('day')} < ${firstOpenDay}::date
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
    await PageViewHourly.filterWhere({ hour: PageViewHourly.ops.lt(cutoff) }).delete({ transaction: client });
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
const csvHeader = toCsvLine([...PAGE_VIEW_CSV_HEADER]);

/**
 * The published counts for a range of days as CSV: per page by language,
 * device, source and signed-in state; per page by country; and site-wide.
 * Drafts are left out, and a page's count in one country below the
 * publishing threshold is written as "<10".
 */
export const renderPageViewCsv = async (dal: DataAccessLayer, client: PoolClient, from: string, to: string) => {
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
     ORDER BY 1, 3, 5, 6, 7, 8`
    .withTransaction(client)
    .label('pageViews.csvPages');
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
     ORDER BY 1, 3, 5`
    .withTransaction(client)
    .label('pageViews.csvCountries');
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
     ORDER BY 1, 2, 3, 4, 5, 6`
    .withTransaction(client)
    .label('pageViews.csvSite');

  let csv = csvHeader;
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

function* monthlyCsvRows(dir: string, days: string[]) {
  const header = Buffer.from(csvHeader);
  yield header;
  for (const day of days) {
    const name = dayFileName(day);
    const csv = gunzipSync(fs.readFileSync(path.join(dir, name)));
    if (!csv.subarray(0, header.length).equals(header)) {
      throw new Error(`Unexpected CSV header in ${name}`);
    }
    yield csv.subarray(header.length);
  }
}

/**
 * Publish missing daily archives and combine them into monthly archives
 * once the month's last day has passed the closing cutoff.
 */
export const writeMissingDownloads = (dal: DataAccessLayer, dir = getPageViewDownloadDir(), now = new Date()) =>
  dal.transaction(async client => {
    // Keep the file checks, writes, and index update serialized across processes.
    await dal.sql`SELECT pg_advisory_xact_lock(${PAGE_VIEW_EXPORT_LOCK_ID})`.withTransaction(client);
    fs.mkdirSync(dir, { recursive: true });
    const closed = dal.sql.table(PageViewClosedDay, 'x');
    const days = (
      await dal.sql<{ day: string }>`
        SELECT to_char(${closed.col('day')}, 'YYYY-MM-DD') AS day FROM ${closed} ORDER BY 1`
        .withTransaction(client)
        .label('pageViews.closedDays')
    ).map(row => row.day);
    const written: string[] = [];
    const months = new Map<string, string[]>();
    for (const day of days) {
      const month = day.slice(0, 7);
      const monthDays = months.get(month) ?? [];
      monthDays.push(day);
      months.set(month, monthDays);
      const file = path.join(dir, dayFileName(day));
      if (fs.existsSync(file)) continue;
      writeAtomically(file, gzipSync(await renderPageViewCsv(dal, client, day, day)));
      written.push(path.basename(file));
    }
    const firstOpenDay = getFirstOpenDay(now);
    for (const [month, monthDays] of months) {
      if (lastDayOfMonth(month) >= firstOpenDay) continue;
      const file = path.join(dir, monthFileName(month));
      if (fs.existsSync(file)) continue;
      const temp = `${file}.tmp`;
      await pipeline(Readable.from(monthlyCsvRows(dir, monthDays)), createGzip(), fs.createWriteStream(temp));
      fs.renameSync(temp, file);
      written.push(path.basename(file));
    }
    writeDownloadIndex(dir);
    return written;
  });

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
<p>Exact small country counts can sometimes be inferred from other published totals.</p>
<ul>
${items}
</ul>
</body></html>
`;
  const indexFile = path.join(dir, 'index.html');
  if (fs.existsSync(indexFile) && fs.readFileSync(indexFile, 'utf8') === html) return;
  writeAtomically(indexFile, Buffer.from(html));
};

let flushTimer: NodeJS.Timeout | null = null;
let activeFlush: Promise<void> | undefined;
let flushOnExit: (() => void) | undefined;

const runFlush = (dal: DataAccessLayer) => {
  if (activeFlush || !hasPendingPageViews()) return activeFlush;
  activeFlush = flushPageViews(dal)
    .catch(error => {
      debug.error('Failed to write page view counts', { error: error instanceof Error ? error : new Error(String(error)) });
    })
    .finally(() => {
      activeFlush = undefined;
    });
  return activeFlush;
};

/**
 * Write counts every minute. Closing days and writing the download files
 * is left to `npm run export-pageviews`, run in its own process, so that
 * compressing and writing files never blocks the web or MCP server.
 */
export const startPageViewJobs = (dal: DataAccessLayer) => {
  if (!config.get<boolean>('pageViews.enabled') || flushTimer) return;
  flushTimer = setInterval(() => void runFlush(dal), config.get<number>('pageViews.flushIntervalMs'));
  flushTimer.unref();
  // Counts held in memory are written before the process stops, waiting at
  // most a few seconds so that a database outage cannot block a restart.
  flushOnExit = () => {
    setTimeout(() => process.exit(0), 5000);
    void stopPageViewJobs(dal).finally(() => process.exit(0));
  };
  process.once('SIGTERM', flushOnExit);
  process.once('SIGINT', flushOnExit);
};

export const stopPageViewJobs = async (dal: DataAccessLayer) => {
  if (flushTimer) clearInterval(flushTimer);
  flushTimer = null;
  if (flushOnExit) {
    process.off('SIGTERM', flushOnExit);
    process.off('SIGINT', flushOnExit);
    flushOnExit = undefined;
  }
  await activeFlush;
  await runFlush(dal);
};
