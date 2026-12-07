import './_use-database.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';

import config from 'config';
import express from 'express';

import { initializePostgreSQL } from '../src/db.js';
import { addDays, utcDay } from '../src/lib/page-views.js';
import { createMcpServer } from '../src/mcp/core.js';
import PageViewClosedDay from '../src/models/page-view-closed-day.js';
import PageViewDailyCountry from '../src/models/page-view-daily-country.js';
import PageViewHourly from '../src/models/page-view-hourly.js';
import {
  countPageViews,
  pageStatisticsPath,
  registerPageViewDownloads,
  registerPageViewRoutes,
} from '../src/routes/page-views.js';
import {
  closeFinishedDays,
  dayFileName,
  monthFileName,
  renderPageViewCsv,
  startPageViewJobs,
  stopPageViewJobs,
  writeMissingDownloads,
} from '../src/services/page-view-day-service.js';
import {
  flushPageViews,
  hasPendingPageViews,
  recordAgentRead,
  recordAutomatedView,
  recordPageView,
} from '../src/services/page-view-service.js';
import {
  getPageAgentReads,
  getPageBreakdown,
  getPageCountryViews,
  getPageDailyViews,
  getSiteTotals,
  getTopPages,
  getTrendingArticles,
  readPageViewStats,
  resolveDayRange,
} from '../src/services/page-view-stats-service.js';
import { createWikiPage, updateWikiPage } from '../src/services/wiki-page-service.js';
import { insertTestUser, uniqueSuffix } from './_test-users.js';

let sharedDal: Awaited<ReturnType<typeof initializePostgreSQL>> | null = null;

test.after(async () => {
  if (sharedDal) {
    await sharedDal.disconnect();
    sharedDal = null;
  }
});

const getDal = async () => {
  sharedDal ??= await initializePostgreSQL();
  return sharedDal;
};

const today = utcDay(new Date());
const viewDay = addDays(today, -3);
const at = (day: string, hour = 12) => new Date(`${day}T${String(hour).padStart(2, '0')}:30:00Z`);

const view = (pageId: string | null, overrides: Partial<Parameters<typeof recordPageView>[0]> = {}) =>
  recordPageView({
    pageId,
    kind: 'article',
    lang: 'en',
    device: 'computer',
    source: 'search',
    signedIn: false,
    country: 'DE',
    at: at(viewDay),
    ...overrides,
  });

const repeat = (times: number, fn: () => void) => {
  for (let i = 0; i < times; i += 1) fn();
};

let fixtures: Promise<{ popular: { id: string; slug: string }; quiet: { id: string; slug: string }; draft: { id: string; slug: string } }> | null =
  null;

const getFixtures = () => {
  fixtures ??= (async () => {
    const dal = await getDal();
    const user = await insertTestUser({ prefix: 'pageviews' });
    const word = uniqueSuffix().replace(/[^a-z0-9]/g, '');
    const popular = await createWikiPage(
      dal,
      { slug: `zebrafinch-${word}`, title: { en: `Zebra finch ${word}` }, body: { en: 'Text.' } },
      user.id
    );
    const quiet = await createWikiPage(
      dal,
      { slug: `marsh-harrier-${word}`, title: { en: `Marsh harrier ${word}` }, body: { en: 'Text.' } },
      user.id
    );
    const draft = await createWikiPage(
      dal,
      { slug: `oxbow-lake-${word}`, title: { en: `Oxbow lake ${word}` }, body: { en: 'Text.' }, draft: true },
      user.id
    );
    return { popular, quiet, draft };
  })();
  return fixtures;
};

test('recorded views are written, added up and read back', async () => {
  const dal = await getDal();
  const { popular, quiet, draft } = await getFixtures();
  repeat(12, () => view(popular.id));
  repeat(2, () => view(popular.id, { country: 'FR', device: 'phone' }));
  view(popular.id, { country: 'US', device: 'tablet', source: 'internal', at: at(viewDay, 18) });
  repeat(3, () => view(quiet.id));
  repeat(40, () => view(draft.id));
  recordAgentRead({ pageId: popular.id, lang: 'en', at: at(viewDay) });
  recordAutomatedView({ country: 'DE', at: at(viewDay) });
  await flushPageViews(dal);
  // A second flush of the same page adds to its counts.
  view(popular.id);
  await flushPageViews(dal);
  assert.equal(hasPendingPageViews(), false);

  const range = { from: viewDay, to: viewDay };
  const daily = await getPageDailyViews(dal, popular.id, { from: addDays(viewDay, -1), to: viewDay });
  assert.deepEqual(daily, [
    { day: addDays(viewDay, -1), views: 0 },
    { day: viewDay, views: 16 },
  ]);
  assert.deepEqual(await getPageBreakdown(dal, popular.id, range, 'device'), [
    { key: 'computer', views: 13 },
    { key: 'phone', views: 2 },
    { key: 'tablet', views: 1 },
  ]);
  assert.equal(await getPageAgentReads(dal, popular.id, range), 1);

  const top = await getTopPages(dal, { range, kind: 'article' });
  assert.deepEqual(
    top.filter(page => [popular.id, quiet.id, draft.id].includes(page.pageId)).map(page => [page.slug, page.views]),
    [
      [popular.slug, 16],
      [quiet.slug, 3],
    ]
  );
  const inFrance = await getTopPages(dal, { range, country: 'FR' });
  assert.deepEqual(inFrance.filter(page => page.pageId === popular.id).map(page => page.views), [2]);

  const totals = await getSiteTotals(dal, range);
  assert.ok(totals.people >= 59);
  assert.ok(totals.automated >= 1);
  assert.ok(totals.agentReads >= 1);
});

test('closing a day merges small country buckets and the download labels counts below 10', async () => {
  const dal = await getDal();
  const { popular, draft } = await getFixtures();
  const closed = await closeFinishedDays(dal);
  assert.ok(closed.includes(viewDay));
  assert.deepEqual(await closeFinishedDays(dal), []);

  const rows = await PageViewDailyCountry.filterWhere({ pageId: popular.id }).run();
  assert.deepEqual(
    rows.map(row => [row.country, row.views]).sort(),
    [
      ['DE', 13],
      ['other', 3],
    ]
  );
  const countries = await getPageCountryViews(dal, popular.id, { from: viewDay, to: viewDay });
  assert.deepEqual(countries, { countries: [{ country: 'DE', views: 13 }], otherViews: 3 });

  const csv = await dal.transaction(client => renderPageViewCsv(dal, client, viewDay, viewDay));
  assert.match(csv, /^date,page_id,page,kind,language,device,source,signed_in,country,views\n/);
  assert.ok(csv.includes(`${viewDay},${popular.id},${popular.slug},article,,,,,DE,13\n`));
  assert.ok(csv.includes(`${viewDay},${popular.id},${popular.slug},article,,,,,other,<10\n`));
  assert.ok(csv.includes(`${viewDay},${popular.id},${popular.slug},article,en,agent,agent,true,,1\n`));
  assert.ok(csv.includes(`${viewDay},,,automated,,other,none,false,DE,`));
  assert.equal(csv.includes(draft.id), false);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pageviews-'));
  try {
    const written = await writeMissingDownloads(dal, dir);
    assert.ok(written.includes(dayFileName(viewDay)));
    const file = gunzipSync(fs.readFileSync(path.join(dir, dayFileName(viewDay)))).toString('utf8');
    assert.equal(file, csv);
    const index = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    assert.ok(index.includes(dayFileName(viewDay)));
    assert.match(index, /small country counts can sometimes be inferred/);
    assert.deepEqual(await writeMissingDownloads(dal, dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('overlapping exports write missing historical files once', async () => {
  const dal = await getDal();
  const lastDay = addDays(`${addDays(today, -200).slice(0, 7)}-01`, -1);
  const month = lastDay.slice(0, 7);
  const day = addDays(lastDay, -1);
  await PageViewClosedDay.insertIfAbsent({ day }, { conflictFields: ['day'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pageviews-'));
  try {
    const [first, second] = await Promise.all([writeMissingDownloads(dal, dir), writeMissingDownloads(dal, dir)]);
    assert.equal([first, second].filter(files => files.length > 0).length, 1);
    const written = [...first, ...second];
    assert.ok(written.includes(dayFileName(day)));
    assert.ok(!written.includes(dayFileName(lastDay)));
    assert.ok(written.includes(monthFileName(month)));
    assert.deepEqual(await writeMissingDownloads(dal, dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('monthly exports use the finalized daily CSV after a page is renamed', async () => {
  const dal = await getDal();
  const user = await insertTestUser({ prefix: 'pageviews' });
  const slug = `snapshot-${uniqueSuffix()}`;
  const page = await createWikiPage(dal, { slug, title: { en: slug }, body: { en: 'Text.' } }, user.id);
  const month = addDays(today, -400).slice(0, 7);
  const days = [`${month}-01`, `${month}-02`];
  for (const day of days) view(page.id, { at: at(day) });
  await flushPageViews(dal);
  const nextMonth = addDays(`${month}-28`, 4).slice(0, 7);
  const beforeCutoff = new Date(`${nextMonth}-01T00:14:59Z`);
  const afterCutoff = new Date(`${nextMonth}-01T00:15:00Z`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pageviews-'));
  try {
    await closeFinishedDays(dal, beforeCutoff);
    await writeMissingDownloads(dal, dir, beforeCutoff);
    const monthlyFile = path.join(dir, monthFileName(month));
    assert.equal(fs.existsSync(monthlyFile), false);
    const [first, second] = days.map(day => gunzipSync(fs.readFileSync(path.join(dir, dayFileName(day)))).toString());
    assert.ok(first.includes(page.slug));
    assert.ok(second.includes(page.slug));
    const renamed = await updateWikiPage(
      dal,
      { slug: page.slug, newSlug: `${slug}-renamed`, revSummary: { en: 'Rename.' } },
      user.id
    );
    assert.equal((await readPageViewStats(dal, { slug: page.slug, from: days[0], to: days[1] })).slug, renamed.slug);
    await closeFinishedDays(dal, afterCutoff);
    const written = await writeMissingDownloads(dal, dir, afterCutoff);
    assert.deepEqual(written, [monthFileName(month)]);
    assert.equal(gunzipSync(fs.readFileSync(monthlyFile)).toString(), first + second.slice(second.indexOf('\n') + 1));

    assert.ok(await PageViewHourly.filterWhere({ pageId: page.id }).first());
    await closeFinishedDays(dal);
    assert.equal(await PageViewHourly.filterWhere({ pageId: page.id }).first(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('retrying after an index write fails lists the existing exports', async () => {
  const dal = await getDal();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pageviews-'));
  try {
    const index = path.join(dir, 'index.html');
    const indexTemp = `${index}.tmp`;
    fs.writeFileSync(index, '<ul></ul>');
    fs.mkdirSync(indexTemp);

    await assert.rejects(writeMissingDownloads(dal, dir), { code: 'EISDIR' });
    assert.ok(fs.existsSync(path.join(dir, dayFileName(viewDay))));
    assert.equal(fs.readFileSync(index, 'utf8'), '<ul></ul>');

    fs.rmdirSync(indexTemp);
    assert.deepEqual(await writeMissingDownloads(dal, dir), []);
    assert.ok(fs.readFileSync(index, 'utf8').includes(dayFileName(viewDay)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('trending articles rose most on the week before', async () => {
  const dal = await getDal();
  const { popular, quiet } = await getFixtures();
  repeat(30, () => view(quiet.id, { at: at(addDays(today, -1)) }));
  repeat(5, () => view(quiet.id, { at: at(addDays(today, -9)) }));
  repeat(20, () => view(popular.id, { at: at(addDays(today, -10)) }));
  await flushPageViews(dal);
  const trending = await getTrendingArticles(dal, today);
  const ours = trending.filter(page => [popular.id, quiet.id].includes(page.pageId));
  assert.deepEqual(
    ours.map(page => [page.slug, page.current, page.previous]),
    [[quiet.slug, 33, 5]]
  );
});

test('date ranges are validated', () => {
  assert.deepEqual(resolveDayRange({}, '2026-03-31'), { from: '2026-03-02', to: '2026-03-31' });
  assert.deepEqual(resolveDayRange({ from: '2026-01-01', to: '2026-01-02' }), { from: '2026-01-01', to: '2026-01-02' });
  assert.throws(() => resolveDayRange({ from: '2026-02-30' }), { code: 'validation_error' });
  assert.throws(() => resolveDayRange({ to: '2026-13-01' }), { code: 'validation_error' });
  assert.throws(() => resolveDayRange({ from: '2026-02-03', to: '2026-02-01' }), { code: 'validation_error' });
  assert.throws(() => resolveDayRange({ from: '2024-01-01', to: '2026-01-01' }), { code: 'validation_error' });
});

const startServer = async () => {
  const app = express();
  registerPageViewDownloads(app);
  app.use((req, res, next) => {
    req.t = ((key: string, options?: Record<string, unknown>) =>
      options ? `${key}${JSON.stringify(options)}` : key) as typeof req.t;
    res.locals.locale = 'en';
    res.locals.signedIn = false;
    res.locals.accountBannerHtml = '';
    res.render = ((_view: string, options?: Record<string, unknown>) => {
      res.type('html').send(String(options?.bodyHtml ?? ''));
    }) as express.Response['render'];
    next();
  });
  app.use(countPageViews);
  registerPageViewRoutes(app);
  app.get('/counted', (_req, res) => {
    res.locals.pageView = { pageId: null, kind: 'tool' };
    res.type('html').send('<p>ok</p>');
  });
  app.get('/data', (_req, res) => {
    res.json({ ok: true });
  });
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
};

const BROWSER = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0' };

const waitForPending = async () => {
  for (let i = 0; i < 50 && !hasPendingPageViews(); i += 1) await new Promise(resolve => setTimeout(resolve, 10));
};

test('the middleware counts pages served to browsers, and bots apart', async () => {
  const dal = await getDal();
  await flushPageViews(dal);
  const range = { from: today, to: today };
  const before = await getSiteTotals(dal, range);
  const server = await startServer();
  try {
    await fetch(`${server.url}/counted`, { headers: BROWSER });
    await fetch(`${server.url}/counted`, { headers: { ...BROWSER, 'sec-fetch-dest': 'iframe' } });
    await fetch(`${server.url}/counted?batch=1`, { headers: BROWSER });
    await fetch(`${server.url}/counted`, { method: 'POST', headers: BROWSER });
    await fetch(`${server.url}/data`, { headers: BROWSER });
    await fetch(`${server.url}/missing`, { headers: BROWSER });
    await fetch(`${server.url}/counted`, { headers: { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' } });
    await waitForPending();
    await new Promise(resolve => setTimeout(resolve, 50));
    await flushPageViews(dal);
  } finally {
    await server.close();
  }
  const after = await getSiteTotals(dal, range);
  assert.equal(after.people - before.people, 1);
  assert.equal(after.automated - before.automated, 1);
});

test('statistics pages show published pages and refuse drafts', async () => {
  const dal = await getDal();
  const { popular, draft } = await getFixtures();
  const user = await insertTestUser({ prefix: 'pageviews' });
  const percentPage = await createWikiPage(
    dal,
    {
      slug: `percent-${uniqueSuffix()}%`,
      title: { en: 'Literal percent in statistics links' },
      body: { en: 'Text.' },
    },
    user.id
  );
  const server = await startServer();
  try {
    const site = await fetch(`${server.url}/tool/statistics`);
    assert.equal(site.status, 200);
    const siteHtml = await site.text();
    assert.match(siteHtml, /stats\.mostRead/);
    assert.match(siteHtml, /db-ip\.com/);

    const page = await fetch(`${server.url}/tool/statistics/${popular.slug}`);
    assert.equal(page.status, 200);
    const pageHtml = await page.text();
    assert.ok(pageHtml.includes(`href="/${popular.slug}"`));
    assert.match(pageHtml, /stats\.peopleViews/);

    const percent = await fetch(`${server.url}${pageStatisticsPath(percentPage.slug)}`);
    assert.equal(percent.status, 200);
    assert.match(await percent.text(), /Literal percent in statistics links/);

    assert.equal((await fetch(`${server.url}/tool/statistics/${draft.slug}`)).status, 404);
    assert.equal((await fetch(`${server.url}/tool/statistics/no-such-page-${uniqueSuffix()}`)).status, 404);
  } finally {
    await server.close();
  }
});

test('downloads are served from the configured directory', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pageviews-'));
  const getConfig = config.get.bind(config);
  t.mock.method(config, 'get', (key: string) => key === 'pageViews.downloadPath' ? dir : getConfig(key));
  fs.writeFileSync(path.join(dir, 'index.html'), 'Configured downloads index');
  const server = await startServer();
  try {
    const index = await fetch(`${server.url}/static/downloads/pageviews/`);
    assert.equal(index.status, 200);
    assert.equal(await index.text(), 'Configured downloads index');
    assert.equal((await fetch(`${server.url}/static/downloads/pageviews/missing.csv.gz`)).status, 404);
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

type ToolHandler = (args: unknown) => Promise<{ isError?: boolean; structuredContent: unknown }>;

test('MCP reads are counted apart and the statistics tools apply the threshold', async () => {
  const dal = await getDal();
  const { popular, draft } = await getFixtures();
  const { server } = createMcpServer();
  const tools = (server as unknown as { _registeredTools: Record<string, { handler: ToolHandler }> })._registeredTools;
  try {
    await flushPageViews(dal);
    const read = await tools.wiki_readPage.handler({ slug: popular.slug });
    assert.notEqual(read.isError, true);
    assert.equal(hasPendingPageViews(), true);
    await flushPageViews(dal);

    const stats = await tools.stats_pageViews.handler({ slug: popular.slug, from: addDays(today, -13), groupBy: 'day' });
    assert.notEqual(stats.isError, true);
    const content = stats.structuredContent as { views: number; agentReads: number; rows: Array<{ day: string }> };
    assert.equal(content.views, 36);
    assert.equal(content.agentReads, 2);
    assert.equal(content.rows.length, 14);

    const byCountry = await tools.stats_pageViews.handler({ slug: popular.slug, from: viewDay, to: viewDay, groupBy: 'country' });
    assert.deepEqual((byCountry.structuredContent as { rows: unknown }).rows, [{ country: 'DE', views: 13 }]);

    const drafted = await tools.stats_pageViews.handler({ slug: draft.slug });
    assert.equal(drafted.isError, true);

    type Top = { pages: Array<{ slug: string; views?: number; fewerThan?: number }> };
    const inGermany = await tools.stats_topPages.handler({ from: viewDay, to: viewDay, country: 'DE' });
    assert.deepEqual(
      (inGermany.structuredContent as Top).pages.filter(page => page.slug === popular.slug).map(page => page.views),
      [13]
    );
    // Today is still open, so its small country counts are not merged yet.
    repeat(2, () => view(popular.id, { country: 'NL', at: new Date() }));
    await flushPageViews(dal);
    const inNetherlands = await tools.stats_topPages.handler({ country: 'NL' });
    assert.deepEqual(
      (inNetherlands.structuredContent as Top).pages
        .filter(page => page.slug === popular.slug)
        .map(({ views, fewerThan }) => ({ views, fewerThan })),
      [{ views: undefined, fewerThan: 10 }]
    );
  } finally {
    await server.close();
  }
});

test('MCP reads do not accumulate counts when counting is disabled', async t => {
  const dal = await getDal();
  const { popular } = await getFixtures();
  await flushPageViews(dal);
  const getConfig = config.get.bind(config);
  t.mock.method(config, 'get', (key: string) => key === 'pageViews.enabled' ? false : getConfig(key));
  const { server } = createMcpServer();
  const tools = (server as unknown as { _registeredTools: Record<string, { handler: ToolHandler }> })._registeredTools;
  try {
    const read = await tools.wiki_readPage.handler({ slug: popular.slug });
    assert.notEqual(read.isError, true);
    assert.equal(hasPendingPageViews(), false);
  } finally {
    await server.close();
  }
});

test('stopping page view jobs waits for the active flush and drains later counts', { timeout: 5000 }, async t => {
  const dal = await getDal();
  const { quiet } = await getFixtures();
  const getConfig = config.get.bind(config);
  t.mock.method(config, 'get', (key: string) => key === 'pageViews.flushIntervalMs' ? 5 : getConfig(key));
  const firstFlush = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const transaction = dal.transaction.bind(dal);
  let flushes = 0;
  t.mock.method(dal, 'transaction', async callback => {
    flushes += 1;
    if (flushes === 1) {
      firstFlush.resolve();
      await release.promise;
    }
    return transaction(callback);
  });
  recordAgentRead({ pageId: quiet.id, lang: 'en', at: at(today) });
  startPageViewJobs(dal);
  await firstFlush.promise;
  let stopped = false;
  const stopping = stopPageViewJobs(dal).then(() => {
    stopped = true;
  });
  try {
    recordAgentRead({ pageId: quiet.id, lang: 'en', at: at(today) });
    await setImmediate();
    assert.equal(stopped, false);
    assert.equal(flushes, 1);
  } finally {
    release.resolve();
    await stopping;
  }
  assert.equal(flushes, 2);
  assert.equal(hasPendingPageViews(), false);
  assert.equal(await getPageAgentReads(dal, quiet.id, { from: today, to: today }), 2);
});
