import { decodeHTML, decodeHTMLAttribute } from 'entities';
import type { Request } from 'express';
import dal from 'rev-dal';
import { initializePostgreSQL } from '../db.js';
import { escapeHtml, renderMarkdown } from '../render.js';
import { loadBlogFeed } from '../services/blog-post-service.js';
import { loadCitationEntriesForSources } from '../services/citation-render-service.js';
import { loadMediaEntriesForSources } from '../services/media-render-service.js';
import { canonicalUrlFor } from './lib/canonical.js';
import { normalizeOverrideLang } from './lib/content-language.js';

export const blogFeedUrl = (lang?: string) =>
  canonicalUrlFor('/blog/feed') + (lang ? `?lang=${encodeURIComponent(lang)}` : '');

const xml = (value: string) =>
  escapeHtml(value.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, ''));

const absoluteLinks = (html: string, postUrl: string) =>
  html.replace(/(<(?:a|img)\b[^>]*?\s(?:href|src)=")([^"]*)"/g, (match, prefix, value) => {
    const url = URL.parse(decodeHTMLAttribute(value), postUrl);
    return url ? `${prefix}${escapeHtml(url.href)}"` : match;
  });

export const renderBlogFeed = async (req: Request) => {
  const lang = normalizeOverrideLang(typeof req.query.lang === 'string' ? req.query.lang : undefined);
  const lng = lang ?? 'en';
  const db = await initializePostgreSQL();
  const { posts, lastDeletion } = await loadBlogFeed(db);
  const entries = posts.map(post => {
    const canonical = post.canonicalLanguage || 'en';
    const preferred = lang ? [lang, canonical] : [canonical];
    const body = dal.mlString.resolve(preferred, post.body);
    const title = dal.mlString.resolve(preferred, post.title);
    const summary = dal.mlString.resolve(preferred, post.summary);
    const published = post.createdAt ?? post.updatedAt ?? new Date(0);
    const locale = body?.lang ?? title?.lang ?? summary?.lang ?? canonical;
    const url = canonicalUrlFor(`/blog/${encodeURIComponent(post.slug)}`);
    return {
      id: post.id,
      postUrl: (language = locale) => `${url}?lang=${encodeURIComponent(language)}`,
      locale,
      title,
      slug: post.slug,
      body: body?.str ?? '',
      summary,
      published,
      updated: post.updatedAt ?? published,
    };
  });

  const sources = entries.flatMap(entry => [entry.body, entry.summary?.str ?? '']);
  const [citations, mediaRegistry] = await Promise.all([
    loadCitationEntriesForSources(db, sources),
    loadMediaEntriesForSources(db, sources),
  ]);
  const items = await Promise.all(entries.map(async entry => {
    const language = (code?: string) =>
      code && code !== entry.locale ? ` xml:lang="${xml(code)}"` : '';
    const render = async (source: string, locale = entry.locale) => {
      if (!source) return '';
      const { html } = await renderMarkdown(source, citations, {
        mediaRegistry,
        locale,
        backToCitationLabel: req.t('citation.backToCitationAria', { lng: locale }),
      });
      return xml(absoluteLinks(html, entry.postUrl(locale)));
    };
    return `  <entry xml:lang="${xml(entry.locale)}">
    <id>urn:uuid:${entry.id}</id>
    <title${language(entry.title?.lang)}>${xml(entry.title ? decodeHTML(entry.title.str) : entry.slug)}</title>
    <link rel="alternate" href="${xml(entry.postUrl())}"/>
    <published>${entry.published.toISOString()}</published>
    <updated>${entry.updated.toISOString()}</updated>
    <summary type="html"${language(entry.summary?.lang)}>${await render(entry.summary?.str ?? '', entry.summary?.lang)}</summary>
    <content type="html">${await render(entry.body)}</content>
  </entry>`;
  }));
  const updated = new Date(Math.max(lastDeletion?.getTime() ?? 0, ...entries.map(entry => entry.updated.getTime())));
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${xml(blogFeedUrl(lang))}</id>
  <title>${xml(req.t('blog.feedTitle', { lng }))}</title>
  <subtitle>${xml(req.t('blog.feedSubtitle', { lng }))}</subtitle>
  <author><name>Agpedia</name></author>
  <link rel="self" href="${xml(blogFeedUrl(lang))}"/>
  <link rel="alternate" href="${xml(canonicalUrlFor('/blog'))}"/>
  <updated>${updated.toISOString()}</updated>
${items.join('\n')}
</feed>`;
};
