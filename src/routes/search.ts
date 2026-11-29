import type { Express } from 'express';

import { initializePostgreSQL } from '../db.js';
import { formatCitationLabel } from '../lib/citation.js';
import { escapeHtml, prepareTitle } from '../render.js';
import { queryCitations } from '../services/citation-service.js';
import { searchWikiPages } from '../services/wiki-page-service.js';
import { prependAccountBanner } from './lib/account-banner.js';
import { slugPath } from './lib/canonical.js';

export const registerSearchRoutes = (app: Express) => {
  app.get('/search', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const dalInstance = await initializePostgreSQL();
    let results: Array<{ slug: string; title: string }> = [];

    if (query) {
      results = await searchWikiPages(dalInstance, {
        query,
        limit: 20,
        lang: res.locals.locale as string | undefined,
      });
    }

    const resultsHtml = results
      .map(
        item => `<li><a href="${escapeHtml(slugPath(item.slug))}">${escapeHtml(item.title)}</a></li>`
      )
      .join('');

    const bodyHtml = `<div class="tool-page">
  <p>${req.t('search.description')}</p>
  <form method="get" action="/search">
    <input class="search-input" type="search" name="q" value="${escapeHtml(
      query
    )}" placeholder="${req.t('search.placeholder')}" />
  </form>
  <ul class="change-list">${resultsHtml}</ul>
</div>`;

    res.render('layout', {
      title: prepareTitle(req.t('search.title')),
      bodyHtml,
      topHtml: prependAccountBanner(res),
    });
  });

  app.get('/api/search', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const scope =
      req.query.scope === 'content_only' || req.query.scope === 'meta_only'
        ? req.query.scope
        : 'all';
    if (!query) {
      res.json({ results: [] });
      return;
    }

    const dalInstance = await initializePostgreSQL();
    const results = await searchWikiPages(dalInstance, {
      query,
      limit: 10,
      scope,
      lang: res.locals.locale as string | undefined,
    });

    res.json({ results });
  });

  // The editor toolbar's citation picker: citations whose title or author matches.
  app.get('/api/citation-search', async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    if (query.length < 2) {
      res.json({ results: [] });
      return;
    }
    const dalInstance = await initializePostgreSQL();
    const [byTitle, byAuthor] = await Promise.all([
      queryCitations(dalInstance, { title: query, limit: 10 }),
      queryCitations(dalInstance, { author: query, limit: 10 }),
    ]);
    const seen = new Set<string>();
    const results = [...byTitle.citations, ...byAuthor.citations]
      .filter(citation => !seen.has(citation.key) && seen.add(citation.key))
      .slice(0, 10)
      .map(citation => ({ key: citation.key, label: formatCitationLabel(citation.key, citation.data ?? {}) }));
    res.json({ results });
  });
};
