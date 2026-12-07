import config from 'config';
import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import express from 'express';
import type { TFunction } from 'i18next';
import dal from 'rev-dal';

import { initializePostgreSQL } from '../db.js';
import { resolvePageAddress } from '../lib/page-address.js';
import {
  addDays,
  classifyDevice,
  classifySource,
  isAutomatedRequest,
  isPageNavigation,
  kindForPath,
  OTHER_COUNTRIES,
  PAGE_VIEW_DEVICES,
  PAGE_VIEW_SOURCES,
  type PageViewKind,
  UNKNOWN_COUNTRY,
  UNPUBLISHED_NAMESPACES,
  utcDay,
} from '../lib/page-views.js';
import { resolveSafeTextWithFallback } from '../lib/safe-text.js';
import { encodeSlugPath } from '../lib/slug.js';
import WikiPage from '../models/wiki-page.js';
import { escapeHtml, prepareTitle, renderText, toSafeText } from '../render.js';
import { lookupCountry } from '../services/country-lookup.js';
import { findCurrentPageIdBySlug } from '../services/page-lookup-service.js';
import { getPageViewDownloadDir } from '../services/page-view-day-service.js';
import { recordAutomatedView, recordPageView } from '../services/page-view-service.js';
import {
  type DayRange,
  getPageAgentReads,
  getPageAllTimeViews,
  getPageBreakdown,
  getPageCountryViews,
  getPageDailyViews,
  getSiteCountryViews,
  getSiteKindSeries,
  getSiteTotals,
  getTopPages,
  getTrendingArticles,
} from '../services/page-view-stats-service.js';
import { prependAccountBanner } from './lib/account-banner.js';
import { renderBarChart, renderLineChart } from './lib/stats-charts.js';

const { mlString } = dal;

export const STATISTICS_PATH = '/tool/statistics';
export const PAGE_VIEW_DOWNLOADS_PATH = '/static/downloads/pageviews/';

export const registerPageViewDownloads = (app: Express) => {
  app.use(PAGE_VIEW_DOWNLOADS_PATH, express.static(getPageViewDownloadDir()), (_req, res) => {
    res.status(404).end();
  });
};

/** The statistics page of a wiki page. */
export const pageStatisticsPath = (slug: string) => `${STATISTICS_PATH}/${encodeSlugPath(slug)}`;

/** What a route knows about the page it shows, for counting it. */
export interface PageViewTag {
  pageId: string | null;
  kind: PageViewKind;
  lang?: string;
}

const siteHost = (() => {
  try {
    return new URL(config.get<string>('site.baseUrl')).hostname.toLowerCase();
  } catch {
    return null;
  }
})();

const isCountableRequest = (req: Request) =>
  req.method === 'GET' &&
  !req.path.startsWith('/api/') &&
  !req.path.startsWith('/static/') &&
  // Partial HTML loaded into a page that was already counted.
  req.query.batch === undefined &&
  isPageNavigation(req.headers);

/**
 * Count each page served to a browser once the response has been sent: a GET
 * that answered 200 with HTML. Routes describe the page in
 * res.locals.pageView; other pages are counted site-wide by their address.
 */
export const countPageViews: RequestHandler = (req: Request, res: Response, next: NextFunction) => {
  if (!config.get<boolean>('pageViews.enabled') || !isCountableRequest(req)) {
    next();
    return;
  }
  res.on('finish', () => {
    if (res.statusCode !== 200) return;
    if (!String(res.getHeader('content-type') ?? '').startsWith('text/html')) return;
    const at = new Date();
    const automated = isAutomatedRequest(req.headers);
    const tag = res.locals.pageView as PageViewTag | undefined;
    const ownHosts = [req.hostname?.toLowerCase(), siteHost].filter((host): host is string => Boolean(host));
    const view = {
      pageId: tag?.pageId ?? null,
      kind: tag?.kind ?? kindForPath(req.path),
      lang: tag?.lang ?? (res.locals.locale as string | undefined) ?? 'en',
      device: classifyDevice(req.get('user-agent')),
      source: classifySource({ referer: req.get('referer'), ownHosts, query: req.query }),
      signedIn: Boolean(res.locals.signedIn),
    };
    void lookupCountry(req.ip)
      .then(country => {
        if (automated) recordAutomatedView({ country, at });
        else recordPageView({ ...view, country, at });
      })
      .catch(() => undefined);
  });
  next();
};

const formatNumber = (value: number, locale: string) => new Intl.NumberFormat(locale).format(value);

const countryName = (code: string, locale: string, t: TFunction) => {
  if (code === OTHER_COUNTRIES) return t('stats.otherCountries');
  if (code === UNKNOWN_COUNTRY) return t('stats.unknownCountry');
  try {
    return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code;
  } catch {
    return code;
  }
};

const formatDay = (day: string, locale: string, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString(locale, { ...options, timeZone: 'UTC' });

const renderCountTable = ({
  caption,
  keyLabel,
  rows,
  locale,
  t,
}: {
  caption: string;
  keyLabel: string;
  rows: Array<{ label: string; views: number | string; href?: string }>;
  locale: string;
  t: TFunction;
}) => {
  if (!rows.length) return '';
  const body = rows
    .map(
      row => `<tr><td>${row.href ? `<a href="${escapeHtml(row.href)}">${row.label}</a>` : row.label}</td><td class="stats-number">${
        typeof row.views === 'number' ? escapeHtml(formatNumber(row.views, locale)) : escapeHtml(row.views)
      }</td></tr>`
    )
    .join('');
  return `<table class="stats-table">
  <caption>${escapeHtml(caption)}</caption>
  <thead><tr><th scope="col">${escapeHtml(keyLabel)}</th><th scope="col" class="stats-number">${escapeHtml(
    t('stats.viewsColumn')
  )}</th></tr></thead>
  <tbody>${body}</tbody>
</table>`;
};

const titleOf = (title: Record<string, string> | null, slug: string, lang: string) =>
  renderText(resolveSafeTextWithFallback(mlString.resolve, lang, title, slug));

const renderAbout = (t: TFunction) => `<p class="stats-about">${escapeHtml(t('stats.about'))}
  <a href="/meta/privacy">${escapeHtml(t('stats.privacyLink'))}</a> ·
  <a href="${PAGE_VIEW_DOWNLOADS_PATH}">${escapeHtml(t('stats.downloads'))}</a> ·
  ${escapeHtml(t('stats.countrySource'))} <a href="https://db-ip.com">IP Geolocation by DB-IP</a></p>`;

const TITLE_SLOT = '\u0000title\u0000';

const last30Days = (today: string): DayRange => ({ from: addDays(today, -29), to: today });
// Charts end on the last full day, so today's partial count does not read as a drop.
const completeDays = (today: string): DayRange => ({ from: addDays(today, -30), to: addDays(today, -1) });

const renderSiteStatistics = async (req: Request, res: Response) => {
  const dalInstance = await initializePostgreSQL();
  const locale = (res.locals.locale as string | undefined) ?? 'en';
  const t = req.t;
  const today = utcDay(new Date());
  const month = last30Days(today);
  const periods = [
    { key: 'stats.today', range: { from: today, to: today } },
    { key: 'stats.last7Days', range: { from: addDays(today, -6), to: today } },
    { key: 'stats.last30Days', range: month },
  ];
  const [tops, trending, countries, series, totals] = await Promise.all([
    Promise.all(periods.map(period => getTopPages(dalInstance, { range: period.range, kind: 'article' }))),
    getTrendingArticles(dalInstance, today),
    getSiteCountryViews(dalInstance, month),
    getSiteKindSeries(dalInstance, completeDays(today)),
    getSiteTotals(dalInstance, month),
  ]);

  const topHtml = periods
    .map((period, index) =>
      renderCountTable({
        caption: t(period.key),
        keyLabel: t('stats.articleColumn'),
        rows: tops[index].map(page => ({
          label: titleOf(page.title, page.slug, locale),
          href: `/${encodeSlugPath(page.slug)}`,
          views: page.views,
        })),
        locale,
        t,
      }) || `<p class="stats-empty"><strong>${escapeHtml(t(period.key))}</strong>: ${escapeHtml(t('stats.noData'))}</p>`
    )
    .join('');

  const trendingHtml = trending.length
    ? `<table class="stats-table">
  <thead><tr><th scope="col">${escapeHtml(t('stats.articleColumn'))}</th><th scope="col" class="stats-number">${escapeHtml(
    t('stats.last7Days')
  )}</th><th scope="col" class="stats-number">${escapeHtml(t('stats.weekBefore'))}</th></tr></thead>
  <tbody>${trending
    .map(
      page => `<tr><td><a href="/${escapeHtml(encodeSlugPath(page.slug))}">${titleOf(page.title, page.slug, locale)}</a></td><td class="stats-number">${escapeHtml(
        formatNumber(page.current, locale)
      )}</td><td class="stats-number">${escapeHtml(formatNumber(page.previous, locale))}</td></tr>`
    )
    .join('')}</tbody>
</table>`
    : `<p class="stats-empty">${escapeHtml(t('stats.noData'))}</p>`;

  const chartHtml = renderLineChart({
    label: t('stats.kindsOverTime'),
    days: series.map(point => point.day),
    series: (['article', 'contributor'] as const).map(kind => ({
      name: t(`stats.kind.${kind}`),
      className: `stats-series--${kind}`,
      values: series.map(point => point.views[kind]),
    })),
    formatDay: day => formatDay(day, locale),
    formatNumber: value => formatNumber(value, locale),
    tableLabel: t('stats.showTable'),
    dayLabel: t('stats.dayColumn'),
  });

  const countriesHtml =
    renderCountTable({
      caption: t('stats.last30Days'),
      keyLabel: t('stats.countryColumn'),
      rows: countries.slice(0, 25).map(row => ({ label: escapeHtml(countryName(row.country, locale, t)), views: row.views })),
      locale,
      t,
    }) || `<p class="stats-empty">${escapeHtml(t('stats.noData'))}</p>`;

  const bodyHtml = `<div class="tool-page stats-page">
  ${renderAbout(t)}
  <ul class="stats-totals">
    <li><span class="stats-total-number">${escapeHtml(formatNumber(totals.people, locale))}</span> ${escapeHtml(t('stats.peopleViews'))}</li>
    <li><span class="stats-total-number">${escapeHtml(formatNumber(totals.agentReads, locale))}</span> ${escapeHtml(t('stats.agentReads'))}</li>
    <li><span class="stats-total-number">${escapeHtml(formatNumber(totals.automated, locale))}</span> ${escapeHtml(t('stats.automatedVisits'))}</li>
  </ul>
  <h2>${escapeHtml(t('stats.mostRead'))}</h2>
  <div class="stats-columns">${topHtml}</div>
  <h2>${escapeHtml(t('stats.trending'))}</h2>
  <p class="stats-help">${escapeHtml(t('stats.trendingHelp'))}</p>
  ${trendingHtml}
  <h2>${escapeHtml(t('stats.kindsOverTime'))}</h2>
  ${chartHtml}
  <h2>${escapeHtml(t('stats.countries'))}</h2>
  ${countriesHtml}
</div>`;
  res.render('layout', {
    title: prepareTitle(t('stats.title')),
    labelHtml: `<div class="page-label">${t('label.tool')}</div>`,
    bodyHtml,
    topHtml: prependAccountBanner(res),
  });
};

const renderPageStatistics = async (req: Request, res: Response, rawSlug: string) => {
  const dalInstance = await initializePostgreSQL();
  const locale = (res.locals.locale as string | undefined) ?? 'en';
  const t = req.t;
  const address = resolvePageAddress(rawSlug);
  const pageId = address ? await findCurrentPageIdBySlug(address.slug) : null;
  const page = pageId ? await WikiPage.filterWhere({ id: pageId }).first() : null;
  if (!address || !page) {
    res.status(404).type('text').send(t('stats.pageNotFound'));
    return;
  }
  const namespace = resolvePageAddress(page.slug)?.namespace;
  if (namespace && (UNPUBLISHED_NAMESPACES as readonly string[]).includes(namespace)) {
    res.status(404).type('text').send(t('stats.unpublished'));
    return;
  }
  const today = utcDay(new Date());
  const month = last30Days(today);
  const [daily, countries, devices, sources, agentReads, allTime] = await Promise.all([
    getPageDailyViews(dalInstance, page.id, { from: completeDays(today).from, to: today }),
    getPageCountryViews(dalInstance, page.id, month),
    getPageBreakdown(dalInstance, page.id, month, 'device'),
    getPageBreakdown(dalInstance, page.id, month, 'source'),
    getPageAgentReads(dalInstance, page.id, month),
    getPageAllTimeViews(dalInstance, page.id),
  ]);
  const monthTotal = daily.slice(1).reduce((sum, point) => sum + point.views, 0);
  const chartDays = daily.slice(0, -1);
  const pageTitle = titleOf(page.title as Record<string, string> | null, page.slug, locale);
  const chartHtml = renderBarChart({
    label: t('stats.last30Days'),
    days: chartDays.map(point => point.day),
    values: chartDays.map(point => point.views),
    formatDay: day => formatDay(day, locale),
    formatNumber: value => formatNumber(value, locale),
    tableLabel: t('stats.showTable'),
    dayLabel: t('stats.dayColumn'),
    viewsLabel: t('stats.viewsColumn'),
  });
  const countryRows = [
    ...countries.countries.map(row => ({ label: escapeHtml(countryName(row.country, locale, t)), views: row.views as number | string })),
    ...(countries.otherViews > 0
      ? [{ label: escapeHtml(t('stats.otherCountries')), views: countries.otherViews }]
      : []),
  ];
  const ordered = <T extends string>(order: readonly T[], rows: Array<{ key: string; views: number }>) =>
    rows.sort((a, b) => order.indexOf(a.key as T) - order.indexOf(b.key as T));
  const bodyHtml = `<div class="tool-page stats-page">
  <p><a href="/${escapeHtml(encodeSlugPath(page.slug))}">${pageTitle}</a> · <a href="${STATISTICS_PATH}">${escapeHtml(
    t('stats.siteLink')
  )}</a></p>
  <ul class="stats-totals">
    <li><span class="stats-total-number">${escapeHtml(formatNumber(monthTotal, locale))}</span> ${escapeHtml(t('stats.peopleViews'))}</li>
    <li><span class="stats-total-number">${escapeHtml(formatNumber(allTime, locale))}</span> ${escapeHtml(t('stats.allTime'))}</li>
    <li><span class="stats-total-number">${escapeHtml(formatNumber(agentReads, locale))}</span> ${escapeHtml(t('stats.agentReads'))}</li>
  </ul>
  ${chartDays.some(point => point.views > 0) ? chartHtml : `<p class="stats-empty">${escapeHtml(t('stats.noData'))}</p>`}
  <div class="stats-columns">
  ${renderCountTable({
    caption: t('stats.countries'),
    keyLabel: t('stats.countryColumn'),
    rows: countryRows,
    locale,
    t,
  })}
  ${renderCountTable({
    caption: t('stats.devices'),
    keyLabel: t('stats.deviceColumn'),
    rows: ordered(PAGE_VIEW_DEVICES, devices).map(row => ({ label: escapeHtml(t(`stats.device.${row.key}`)), views: row.views })),
    locale,
    t,
  })}
  ${renderCountTable({
    caption: t('stats.sources'),
    keyLabel: t('stats.sourceColumn'),
    rows: ordered(PAGE_VIEW_SOURCES, sources).map(row => ({ label: escapeHtml(t(`stats.source.${row.key}`)), views: row.views })),
    locale,
    t,
  })}
  </div>
  ${renderAbout(t)}
</div>`;
  res.render('layout', {
    // The page title is already safe HTML; only the translated frame around it needs escaping.
    title: prepareTitle(
      toSafeText(escapeHtml(t('stats.pageTitle', { title: TITLE_SLOT })).replace(TITLE_SLOT, pageTitle))
    ),
    labelHtml: `<div class="page-label">${t('label.tool')}</div>`,
    bodyHtml,
    topHtml: prependAccountBanner(res),
  });
};

export const registerPageViewRoutes = (app: Express) => {
  app.get(STATISTICS_PATH, async (req, res) => {
    try {
      await renderSiteStatistics(req, res);
    } catch (error) {
      console.error('Failed to render site statistics:', error instanceof Error ? error.message : error);
      res.status(500).type('text').send(req.t('page.serverError'));
    }
  });
  app.get(/^\/tool\/statistics\/(.+)$/, async (req, res) => {
    try {
      const slug = (req.params as Record<string, string>)[0] ?? '';
      await renderPageStatistics(req, res, slug);
    } catch (error) {
      console.error('Failed to render page statistics:', error instanceof Error ? error.message : error);
      res.status(500).type('text').send(req.t('page.serverError'));
    }
  });
};
