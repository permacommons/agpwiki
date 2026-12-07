import config from 'config';
import type { DataAccessLayer } from 'rev-dal/lib/model-types';

import {
  AGENT_DEVICE,
  AGENT_SOURCE,
  AUTOMATED_KIND,
  type PageViewDevice,
  type PageViewKind,
  type PageViewSource,
  utcDay,
  utcHour,
} from '../lib/page-views.js';

export interface PageViewRecord {
  /** The wiki page shown, or null for pages counted only site-wide. */
  pageId: string | null;
  kind: PageViewKind;
  lang: string;
  device: PageViewDevice;
  source: PageViewSource;
  signedIn: boolean;
  country: string;
  at: Date;
}

const SEP = '\u001f';

// Counts wait here until the next flush. Keys hold only the dimensions that
// are stored, so nothing about a single request outlives the request.
let hourly = new Map<string, number>();
let daily = new Map<string, number>();
let dailyCountry = new Map<string, number>();
let siteDaily = new Map<string, number>();

const bump = (map: Map<string, number>, key: string, by = 1) => map.set(key, (map.get(key) ?? 0) + by);

export const recordPageView = (view: PageViewRecord) => {
  const day = utcDay(view.at);
  bump(siteDaily, [day, view.kind, view.country, view.device, view.source, view.signedIn].join(SEP));
  if (!view.pageId) return;
  bump(hourly, [view.pageId, utcHour(view.at).toISOString()].join(SEP));
  bump(daily, [view.pageId, day, view.lang, view.device, view.source, view.signedIn].join(SEP));
  bump(dailyCountry, [view.pageId, day, view.country].join(SEP));
};

/** A bot, crawler, link preview or prefetch: one site-wide total per day and country. */
export const recordAutomatedView = ({ country, at }: { country: string; at: Date }) => {
  bump(siteDaily, [utcDay(at), AUTOMATED_KIND, country, 'other', 'none', false].join(SEP));
};

/** A page read through MCP: counted per page, apart from the views of people. */
export const recordAgentRead = ({ pageId, lang, at }: { pageId: string; lang: string; at: Date }) => {
  if (!config.get<boolean>('pageViews.enabled')) return;
  bump(daily, [pageId, utcDay(at), lang, AGENT_DEVICE, AGENT_SOURCE, true].join(SEP));
};

export const hasPendingPageViews = () => hourly.size + daily.size + dailyCountry.size + siteDaily.size > 0;

const split = (map: Map<string, number>) => [...map].map(([key, views]) => ({ parts: key.split(SEP), views }));

const merge = (target: Map<string, number>, source: Map<string, number>) => {
  for (const [key, views] of source) bump(target, key, views);
};

/**
 * Write the counts held in memory, adding them to the stored counts. Counts
 * that fail to be written are kept for the next attempt.
 */
export const flushPageViews = async (dal: DataAccessLayer) => {
  const batch = { hourly, daily, dailyCountry, siteDaily };
  hourly = new Map();
  daily = new Map();
  dailyCountry = new Map();
  siteDaily = new Map();
  try {
    await dal.transaction(async client => {
      if (batch.hourly.size) {
        const rows = split(batch.hourly);
        await dal.sql`
          INSERT INTO page_view_hourly AS h (page_id, hour, views)
          SELECT * FROM unnest(${rows.map(r => r.parts[0])}::uuid[], ${rows.map(r => r.parts[1])}::timestamptz[],
                               ${rows.map(r => r.views)}::int[])
          ON CONFLICT (page_id, hour) DO UPDATE SET views = h.views + EXCLUDED.views`
          .withTransaction(client)
          .label('pageViews.flushHourly');
      }
      if (batch.daily.size) {
        const rows = split(batch.daily);
        await dal.sql`
          INSERT INTO page_view_daily AS d (page_id, day, lang, device, source, signed_in, views)
          SELECT * FROM unnest(${rows.map(r => r.parts[0])}::uuid[], ${rows.map(r => r.parts[1])}::date[],
                               ${rows.map(r => r.parts[2])}::text[], ${rows.map(r => r.parts[3])}::text[],
                               ${rows.map(r => r.parts[4])}::text[], ${rows.map(r => r.parts[5] === 'true')}::boolean[],
                               ${rows.map(r => r.views)}::int[])
          ON CONFLICT (page_id, day, lang, device, source, signed_in) DO UPDATE SET views = d.views + EXCLUDED.views`
          .withTransaction(client)
          .label('pageViews.flushDaily');
      }
      if (batch.dailyCountry.size) {
        const rows = split(batch.dailyCountry);
        await dal.sql`
          INSERT INTO page_view_daily_country AS c (page_id, day, country, views)
          SELECT * FROM unnest(${rows.map(r => r.parts[0])}::uuid[], ${rows.map(r => r.parts[1])}::date[],
                               ${rows.map(r => r.parts[2])}::text[], ${rows.map(r => r.views)}::int[])
          ON CONFLICT (page_id, day, country) DO UPDATE SET views = c.views + EXCLUDED.views`
          .withTransaction(client)
          .label('pageViews.flushCountry');
      }
      if (batch.siteDaily.size) {
        const rows = split(batch.siteDaily);
        await dal.sql`
          INSERT INTO site_view_daily AS s (day, kind, country, device, source, signed_in, views)
          SELECT * FROM unnest(${rows.map(r => r.parts[0])}::date[], ${rows.map(r => r.parts[1])}::text[],
                               ${rows.map(r => r.parts[2])}::text[], ${rows.map(r => r.parts[3])}::text[],
                               ${rows.map(r => r.parts[4])}::text[], ${rows.map(r => r.parts[5] === 'true')}::boolean[],
                               ${rows.map(r => r.views)}::int[])
          ON CONFLICT (day, kind, country, device, source, signed_in) DO UPDATE SET views = s.views + EXCLUDED.views`
          .withTransaction(client)
          .label('pageViews.flushSite');
      }
    });
  } catch (error) {
    merge(hourly, batch.hourly);
    merge(daily, batch.daily);
    merge(dailyCountry, batch.dailyCountry);
    merge(siteDaily, batch.siteDaily);
    throw error;
  }
};
