import assert from 'node:assert/strict';
import test from 'node:test';

import {
  addDays,
  classifyDevice,
  classifySource,
  isAutomatedRequest,
  isPageNavigation,
  isSearchEngineHost,
  kindForPageSlug,
  kindForPath,
  publishedCountryViews,
  toCsvLine,
  utcDay,
  utcHour,
} from '../src/lib/page-views.js';
import { niceScale, renderBarChart } from '../src/routes/lib/stats-charts.js';

const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ANDROID_PHONE =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const ANDROID_TABLET =
  'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const IPAD =
  'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

test('classifyDevice tells phones, tablets and computers apart', () => {
  assert.equal(classifyDevice(FIREFOX), 'computer');
  assert.equal(classifyDevice(IPHONE), 'phone');
  assert.equal(classifyDevice(ANDROID_PHONE), 'phone');
  assert.equal(classifyDevice(ANDROID_TABLET), 'tablet');
  assert.equal(classifyDevice(IPAD), 'tablet');
  assert.equal(classifyDevice(undefined), 'computer');
});

test('classifySource reads ad parameters first, then the referrer', () => {
  const ownHosts = ['agpedia.org'];
  assert.equal(classifySource({ referer: 'https://www.google.com/', ownHosts, query: { gclid: 'abc' } }), 'ad');
  assert.equal(classifySource({ referer: undefined, ownHosts, query: { msclkid: 'x' } }), 'ad');
  assert.equal(classifySource({ referer: undefined, ownHosts, query: { gclid: '' } }), 'none');
  assert.equal(classifySource({ referer: undefined, ownHosts, query: {} }), 'none');
  assert.equal(classifySource({ referer: 'not a url', ownHosts, query: {} }), 'none');
  assert.equal(classifySource({ referer: 'https://agpedia.org/meta/welcome', ownHosts, query: {} }), 'internal');
  assert.equal(classifySource({ referer: 'https://www.google.co.uk/', ownHosts, query: {} }), 'search');
  assert.equal(classifySource({ referer: 'https://duckduckgo.com/', ownHosts, query: {} }), 'search');
  assert.equal(
    classifySource({ referer: 'android-app://com.google.android.googlequicksearchbox/', ownHosts, query: {} }),
    'search'
  );
  assert.equal(classifySource({ referer: 'https://news.ycombinator.com/item?id=1', ownHosts, query: {} }), 'website');
});

test('isSearchEngineHost matches country domains but not lookalikes', () => {
  assert.equal(isSearchEngineHost('www.google.de'), true);
  assert.equal(isSearchEngineHost('search.yahoo.co.jp'), true);
  assert.equal(isSearchEngineHost('www.bing.com'), true);
  assert.equal(isSearchEngineHost('googleblog.example.com'), false);
  assert.equal(isSearchEngineHost('notbing.com'), false);
});

test('isAutomatedRequest flags bots, missing user agents and prefetches', () => {
  assert.equal(isAutomatedRequest({ 'user-agent': FIREFOX }), false);
  assert.equal(isAutomatedRequest({}), true);
  assert.equal(
    isAutomatedRequest({ 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' }),
    true
  );
  assert.equal(isAutomatedRequest({ 'user-agent': 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)' }), true);
  assert.equal(isAutomatedRequest({ 'user-agent': FIREFOX, 'sec-purpose': 'prefetch;prerender' }), true);
  assert.equal(isAutomatedRequest({ 'user-agent': FIREFOX, purpose: 'prefetch' }), true);
});

test('isPageNavigation keeps documents and browsers that do not say', () => {
  assert.equal(isPageNavigation({}), true);
  assert.equal(isPageNavigation({ 'sec-fetch-dest': 'document' }), true);
  assert.equal(isPageNavigation({ 'sec-fetch-dest': 'iframe' }), false);
  assert.equal(isPageNavigation({ 'sec-fetch-dest': 'empty' }), false);
});

test('kinds of page come from the route or the address', () => {
  assert.equal(kindForPath('/'), 'home');
  assert.equal(kindForPath('/blog/some-post'), 'contributor');
  assert.equal(kindForPath('/tool/forum'), 'contributor');
  assert.equal(kindForPath('/some-article/discussion'), 'contributor');
  assert.equal(kindForPath('/tool/recent-changes'), 'tool');
  assert.equal(kindForPath('/search'), 'tool');
  assert.equal(kindForPageSlug('meta/welcome', 'meta', 'meta/welcome'), 'home');
  assert.equal(kindForPageSlug('horse', 'article', 'meta/welcome'), 'article');
  assert.equal(kindForPageSlug('meta/help', 'meta', 'meta/welcome'), 'contributor');
  assert.equal(kindForPageSlug('user/someone', 'user', 'meta/welcome'), 'contributor');
  assert.equal(kindForPageSlug('draft/horse', 'draft', 'meta/welcome'), 'contributor');
});

test('days and hours are UTC', () => {
  const date = new Date('2026-03-01T23:45:12.345Z');
  assert.equal(utcDay(date), '2026-03-01');
  assert.equal(utcHour(date).toISOString(), '2026-03-01T23:00:00.000Z');
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(addDays('2024-12-31', 1), '2025-01-01');
});

test('CSV lines quote fields that need it, and small country counts are hidden', () => {
  assert.equal(toCsvLine(['a', 1, true, null, 'b,"c"']), 'a,1,true,,"b,""c"""\n');
  assert.equal(publishedCountryViews(9), '<10');
  assert.equal(publishedCountryViews(10), 10);
});

test('charts use a round scale and list the numbers', () => {
  assert.deepEqual(niceScale(0), { top: 4, step: 1 });
  assert.deepEqual(niceScale(7), { top: 8, step: 2 });
  assert.deepEqual(niceScale(1234), { top: 1500, step: 500 });
  const html = renderBarChart({
    label: 'Views <30 days>',
    days: ['2026-01-01', '2026-01-02'],
    values: [3, 12],
    viewsLabel: 'Views',
    formatDay: day => day.slice(5),
    formatNumber: value => String(value),
    tableLabel: 'Show the numbers',
    dayLabel: 'Day',
  });
  assert.match(html, /aria-label="Views &lt;30 days&gt;"/);
  assert.equal((html.match(/<rect /g) ?? []).length, 2);
  assert.match(html, /<td>01-02<\/td><td class="stats-number">12<\/td>/);
});
