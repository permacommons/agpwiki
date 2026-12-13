import type { Express } from 'express';

import dal from 'rev-dal';
import { initializePostgreSQL } from '../db.js';
import { NotFoundError } from '../lib/errors.js';
import { resolveSafeText } from '../lib/safe-text.js';
import { toAddressForm } from '../lib/slug.js';
import {
  escapeHtml,
  formatDateUTC,
  prepareTitle,
  renderMarkdown,
  renderText,
} from '../render.js';
import {
  diffBlogPostRevisions,
  findCurrentPostBySlugOrAlias,
  listBlogPostRevisions,
  listBlogPosts,
  readBlogPost,
  readBlogPostRevision,
} from '../services/blog-post-service.js';
import { loadCitationEntriesForSources } from '../services/citation-render-service.js';
import { loadMediaEntriesForSources } from '../services/media-render-service.js';
import { blogFeedUrl, renderBlogFeed } from './blog-feed.js';
import { renderDiscussionUnderPost } from './discussion.js';
import { prependAccountBanner } from './lib/account-banner.js';
import { canonicalUrlFor, queryStringOf } from './lib/canonical.js';
import {
  extractQueryParams,
  getAvailableLanguages,
  normalizeOverrideLang,
  renderContentLanguageRow,
  resolveContentLanguage,
} from './lib/content-language.js';
import { getDiffLabels, renderEntityDiff } from './lib/diff.js';
import { fetchUserNames, renderRevisionHistory } from './lib/history.js';
import { hasInvalidRevisionQuery, renderNotFound } from './lib/not-found.js';

const { mlString } = dal;

const feedIcon =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true" focusable="false"><circle cx="5" cy="19" r="2" fill="currentColor" stroke="none"/><path d="M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16"/></svg>';

export const registerBlogRoutes = (app: Express) => {
  app.get('/blog', async (req, res) => {
    try {
      const dalInstance = await initializePostgreSQL();
      const markdownOptions = {
        backToCitationLabel: req.t('citation.backToCitationAria', {
          defaultValue: 'Back to citation',
        }),
      };
      // Use service-level list query so web and MCP read paths share filtering rules.
      const posts = await listBlogPosts(dalInstance);
      const summaries = posts.map(post => {
        const availableLangs = getAvailableLanguages(post.title, post.summary);
        const contentLang = resolveContentLanguage({
          uiLocale: res.locals.locale,
          override: undefined,
          availableLangs,
        });
        return mlString.resolve(contentLang, post.summary)?.str ?? '';
      });
      const [citationEntries, mediaRegistry] = await Promise.all([
        loadCitationEntriesForSources(dalInstance, summaries),
        loadMediaEntriesForSources(dalInstance, summaries),
      ]);
      const listMarkdownOptions = {
        ...markdownOptions,
        mediaRegistry,
        locale: res.locals.locale as string | undefined,
      };
      const items = (
        await Promise.all(
          posts.map(async post => {
            const availableLangs = getAvailableLanguages(post.title, post.summary);
            const contentLang = resolveContentLanguage({
              uiLocale: res.locals.locale,
              override: undefined,
              availableLangs,
            });
            const title = resolveSafeText(mlString.resolve, contentLang, post.title, post.slug);
            const summary = mlString.resolve(contentLang, post.summary)?.str ?? '';
            const createdLabel = formatDateUTC(post.createdAt);
            const updatedLabel = formatDateUTC(post.updatedAt);
            const updatedHtml =
              updatedLabel && updatedLabel !== createdLabel
                ? `<span class="post-updated">${req.t('blog.updated', {
                    date: escapeHtml(updatedLabel),
                  })}</span>`
                : '';
            const summaryHtml = summary
              ? `<div class="post-summary">${(await renderMarkdown(
                  summary,
                  citationEntries,
                  listMarkdownOptions
                )).html}</div>`
              : '';
            return `<li>
  <h2><a href="/blog/${escapeHtml(post.slug)}">${renderText(title)}</a></h2>
  <div class="post-meta">
    <span class="post-created">${req.t('blog.created', {
      date: escapeHtml(createdLabel),
    })}</span>
    ${updatedHtml}
  </div>
  ${summaryHtml}
</li>`;
          })
        )
      ).join('');

      const feedUrl = blogFeedUrl(res.locals.locale);
      const bodyHtml = `<div class="blog-list">
  <div class="blog-intro">
    <p>${req.t('blog.description')}</p>
    <a class="blog-subscribe" href="${escapeHtml(feedUrl)}">${feedIcon}${req.t('blog.subscribe')}</a>
  </div>
  <ol class="post-list">${items}</ol>
</div>`;

      const labelHtml = `<div class="page-label">${req.t('label.blogPost')}</div>`;
      res.render('layout', {
        title: prepareTitle(req.t('page.blog')),
        feedUrl,
        labelHtml,
        bodyHtml,
        topHtml: prependAccountBanner(res),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      res.status(500).type('text').send(req.t('page.serverError'));
      console.error('Failed to render blog list:', message);
    }
  });

  app.get('/blog/feed', async (req, res) => {
    try {
      res.type('application/atom+xml').send(await renderBlogFeed(req));
    } catch (error) {
      res.status(500).type('text').send(req.t('page.serverError'));
      console.error('Failed to render blog feed:', error);
    }
  });

  app.get('/blog/:slug', async (req, res) => {
    const slug = req.params.slug;
    const revIdParam = typeof req.query.rev === 'string' ? req.query.rev : undefined;
    const diffFrom = typeof req.query.diffFrom === 'string' ? req.query.diffFrom : undefined;
    const diffTo = typeof req.query.diffTo === 'string' ? req.query.diffTo : undefined;
    const langParam = typeof req.query.lang === 'string' ? req.query.lang : undefined;
    const langOverride = normalizeOverrideLang(langParam);

    try {
      const dalInstance = await initializePostgreSQL();
      const post = await (async () => {
        try {
          return await readBlogPost(dalInstance, slug);
        } catch (error) {
          if (error instanceof NotFoundError) {
            const addressForm = toAddressForm(slug);
            const match =
              addressForm !== slug ? await findCurrentPostBySlugOrAlias(dalInstance, addressForm) : null;
            if (match) {
              res.redirect(301, `/blog/${encodeURIComponent(match.slug)}${queryStringOf(req.originalUrl)}`);
              return null;
            }
            renderNotFound(req, res);
            return null;
          }
          throw error;
        }
      })();
      if (!post) return;
      if (post.slug !== slug) {
        res.redirect(301, `/blog/${encodeURIComponent(post.slug)}${queryStringOf(req.originalUrl)}`);
        return;
      }

      const revisionsResult = await listBlogPostRevisions(dalInstance, slug);
      const revisions = revisionsResult.revisions;
      if (revisions.length === 0) {
        renderNotFound(req, res);
        return;
      }

      const userIds = revisions
        .map(rev => rev.revUser)
        .filter((id): id is string => Boolean(id));
      const { userMap, usernames } = await fetchUserNames(dalInstance, userIds);

      const missingRevision = () => renderNotFound(req, res, { kind: 'revision', currentPath: `/blog/${encodeURIComponent(post.slug)}` });
      if (hasInvalidRevisionQuery(req)) return missingRevision();
      const selectedRevision = revIdParam
        ? await (async () => {
            try {
              return (await readBlogPostRevision(dalInstance, slug, revIdParam)).revision;
            } catch (error) {
              if (error instanceof NotFoundError) {
                missingRevision();
                return null;
              }
              throw error;
            }
          })()
        : revisions[0];
      if (!selectedRevision) return;

      const availableLangs = getAvailableLanguages(
        selectedRevision.body,
        selectedRevision.title,
        selectedRevision.summary
      );
      const contentLang = resolveContentLanguage({
        uiLocale: res.locals.locale,
        override: langOverride,
        availableLangs,
      });
      const markdownOptions = {
        backToCitationLabel: req.t('citation.backToCitationAria', {
          defaultValue: 'Back to citation',
        }),
      };
      const resolvedBody = mlString.resolve(contentLang, selectedRevision.body ?? null);

      const title = resolveSafeText(
        mlString.resolve,
        contentLang,
        selectedRevision.title,
        post.slug
      );
      const summary = mlString.resolve(contentLang, selectedRevision.summary)?.str ?? '';
      const createdLabel = formatDateUTC(post.createdAt);
      const updatedLabel = formatDateUTC(selectedRevision.updatedAt ?? selectedRevision.revDate);
      const updatedHtml =
        updatedLabel && updatedLabel !== createdLabel
          ? `<span class="post-updated">${req.t('blog.updated', {
              date: escapeHtml(updatedLabel),
            })}</span>`
          : '';
      const bodySource = resolvedBody?.str ?? '';
      const [citationEntries, mediaRegistry] = await Promise.all([
        loadCitationEntriesForSources(dalInstance, [bodySource, summary]),
        loadMediaEntriesForSources(dalInstance, [bodySource, summary]),
      ]);
      const postMarkdownOptions = {
        ...markdownOptions,
        mediaRegistry,
        locale: res.locals.locale as string | undefined,
      };

      const { html: bodyHtml } = await renderMarkdown(
        bodySource,
        citationEntries,
        postMarkdownOptions
      );

      let diffHtml = '';
      if (diffFrom && diffTo) {
        try {
          const diff = await diffBlogPostRevisions(dalInstance, {
            slug,
            fromRevId: diffFrom,
            toRevId: diffTo,
            lang: contentLang,
          });
          const fromLabel = formatDateUTC(diff.from.revDate)
            ? `${diff.fromRevId} (${formatDateUTC(diff.from.revDate)})`
            : diff.fromRevId;
          const toLabel = formatDateUTC(diff.to.revDate)
            ? `${diff.toRevId} (${formatDateUTC(diff.to.revDate)})`
            : diff.toRevId;
          const diffLabels = getDiffLabels(req.t);
          const baseHref = `/blog/${encodeURIComponent(slug)}`;
          const fromHref = langOverride
            ? `${baseHref}?rev=${diffFrom}&lang=${encodeURIComponent(langOverride)}`
            : `${baseHref}?rev=${diffFrom}`;
          const toHref = langOverride
            ? `${baseHref}?rev=${diffTo}&lang=${encodeURIComponent(langOverride)}`
            : `${baseHref}?rev=${diffTo}`;
          const fields = Object.entries(diff.fields).map(([key, fieldDiff]) => ({
            key,
            diff: fieldDiff,
          }));
          diffHtml = renderEntityDiff({
            fromLabel,
            toLabel,
            fromHref,
            toHref,
            fields,
            labels: diffLabels,
          });
        } catch (error) {
          if (error instanceof NotFoundError) return missingRevision();
          throw error;
        }
      }

      const historyRevisions = revisions.map(rev => ({
        revId: rev.revId,
        dateLabel: formatDateUTC(rev.revDate),
        title: resolveSafeText(mlString.resolve, contentLang, rev.title, slug),
        summary: resolveSafeText(mlString.resolve, contentLang, rev.revSummary, ''),
        revUser: rev.revUser ?? null,
        revTags: rev.revTags ?? null,
      }));
      const queryParams = extractQueryParams(req.query);
      const historyAction = langOverride
        ? `/blog/${slug}?lang=${encodeURIComponent(langOverride)}`
        : `/blog/${slug}`;
      const historyHtml = renderRevisionHistory({
        revisions: historyRevisions,
        diffFrom,
        diffTo,
        action: historyAction,
        viewHref: revId =>
          langOverride
            ? `/blog/${slug}?rev=${revId}&lang=${encodeURIComponent(langOverride)}`
            : `/blog/${slug}?rev=${revId}`,
        userMap,
        usernames,
        t: req.t,
      });

      const topHtml = diffHtml ? `<section class="diff-top">${diffHtml}</section>` : '';
      const summaryHtml = summary
        ? `<div class="post-summary">${(await renderMarkdown(
            summary,
            citationEntries,
            postMarkdownOptions
          )).html}</div>`
        : '';
      const metaHtml = `<div class="post-meta post-meta--primary post-meta--bottom">
  <span class="post-created">${req.t('blog.created', {
    date: escapeHtml(createdLabel),
  })}</span>
  ${updatedHtml}
</div>`;
      const languageRow = renderContentLanguageRow({
        label: req.t('language.available'),
        currentLang: contentLang,
        availableLangs,
        languageOptions: res.locals.languageOptions,
        path: req.path,
        queryParams,
      });
      const labelHtml = `<div class="page-label">${req.t('label.blogPost')}</div>`;
      // The discussion follows the current version of the post.
      const discussionHtml =
        !revIdParam && !diffFrom && !diffTo ? await renderDiscussionUnderPost(dalInstance, req, res, post) : '';
      res.render('layout', {
        title: prepareTitle(title),
        feedUrl: blogFeedUrl(langOverride ?? res.locals.locale),
        canonicalUrl: canonicalUrlFor(`/blog/${encodeURIComponent(post.slug)}`),
        labelHtml,
        bodyHtml: `${summaryHtml}${bodyHtml}${metaHtml}${languageRow}${discussionHtml}`,
        topHtml: prependAccountBanner(res, topHtml),
        sidebarHtml: historyHtml,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      res.status(500).type('text').send(req.t('page.serverError'));
      console.error('Failed to render blog post:', message);
    }
  });
};
