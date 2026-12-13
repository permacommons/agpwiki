import type { Request, RequestHandler, Response } from 'express';
import type { DataAccessLayer } from 'rev-dal';
import { isArticleSlug } from '../../lib/page-address.js';
import { isBlockedSlug, toAddressForm } from '../../lib/slug.js';
import { isUuid } from '../../lib/uuid.js';
import { loadMissingArticle } from '../../services/not-found-service.js';
import { prependAccountBanner } from './account-banner.js';
import { slugPath } from './canonical.js';
import { normalizeOverrideLang } from './content-language.js';
import { HISTORY_ANCHOR } from './history.js';
import { WELCOME_TOOLS_ANCHOR } from './home-sections.js';
import { buildWikiLinkPreviewConfig } from './wiki-link-preview.js';

type Options =
  | { kind: 'article'; slug: string; dal: DataAccessLayer }
  | { kind: 'revision'; currentPath: string }
  | { kind: 'other'; section?: { path: string; label: string } };

const sections = [
  ['/tool/forum', '/tool/forum', 'nav.forum'],
  ['/tool/notifications', '/tool/notifications', 'notifications.title'],
  ['/tool', `/meta/welcome#${WELCOME_TOOLS_ANCHOR}`, 'nav.tools'],
  ['/blog', '/blog', 'nav.blog'],
  ['/cite', '/tool/recent-citations', 'page.recentCitations'],
  ['/media', '/tool/recent-media', 'page.recentMedia'],
  ['/media-files', '/tool/recent-media', 'page.recentMedia'],
  ['/meta/proposals', '/tool/proposals', 'page.proposals'],
  ['/meta', '/meta/help', 'nav.help'],
] as const;

const within = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

const isMissingArticleAddress = (slug: string) => {
  const address = toAddressForm(slug);
  return !isBlockedSlug(address)
    && isArticleSlug(address)
    && !['meta', 'draft', 'user', 'static', 'set-locale', 'robots.txt'].some(segment => within(address, segment));
};

export const hasInvalidRevisionQuery = ({ query }: Request) =>
  [query.rev, query.diffFrom, query.diffTo].some(value => value !== undefined && !isUuid(value));

export const notFoundFallback: RequestHandler = (req, res, next) => {
  if (req.method === 'OPTIONS') return next();
  return renderNotFound(req, res);
};

export function renderNotFound(req: Request, res: Response, options: Options = { kind: 'other' }) {
  res.status(404).vary('Accept').set('X-Robots-Tag', 'noindex').set('Cache-Control', 'no-store');
  const title = req.t(options.kind === 'revision' ? 'page.revisionNotFound' : 'page.notFound');
  const path = req.path.toLowerCase();
  if (req.accepts(['text', 'html']) !== 'html' || req.query.format === 'raw'
    || ['/api', '/mcp', '/.well-known', '/health', '/static'].some(prefix => within(path, prefix))) {
    res.type('text').send(title);
    return;
  }

  const render = (notFound: Record<string, unknown>, wikiLinkPreviewConfig?: ReturnType<typeof buildWikiLinkPreviewConfig>) => {
    res.render('layout', {
      title,
      noindex: true,
      notFound: { address: req.originalUrl, ...notFound },
      wikiLinkPreviewConfig,
      topHtml: prependAccountBanner(res),
    });
  };

  const renderGeneric = () => {
    const section = sections.find(([prefix]) => within(path, prefix));
    const link = (options.kind === 'other' && options.section) || (section
      ? { path: section[1], label: section[2] }
      : { path: '/tool/pages', label: 'footer.allArticles' });
    render({ sectionHref: link.path, sectionLabel: req.t(link.label) });
  };

  if (options.kind === 'article' && isMissingArticleAddress(options.slug)) {
    const slug = toAddressForm(options.slug);
    const locale = (res.locals.locale as string | undefined) ?? 'en';
    return loadMissingArticle(options.dal, slug, locale).then(({ query, draftSlug, deletedAt, suggestions }) => {
      const preview = deletedAt ? undefined : buildWikiLinkPreviewConfig(req, locale, Boolean(res.locals.signedIn));
      render({
        query,
        suggestions: suggestions.map(item => ({ href: slugPath(item.slug), title: item.title })),
        deletedMessage: deletedAt && req.t('notFound.deleted', {
          date: new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(deletedAt)),
        }),
        draftHref: !deletedAt && draftSlug && slugPath(draftSlug),
        introHtml: preview?.introHtml,
        wikipediaSlug: preview && slug,
      }, preview);
    }, error => {
      console.error('Failed to load missing article details:', error);
      renderGeneric();
    });
  }

  if (options.kind === 'revision') {
    const addressLang = res.locals.languagePrefix as string | undefined;
    const lang = normalizeOverrideLang(typeof req.query.lang === 'string' ? req.query.lang : undefined);
    const currentHref = addressLang
      ? `/${addressLang}${options.currentPath}`
      : lang
        ? `${options.currentPath}?lang=${encodeURIComponent(lang)}`
        : options.currentPath;
    render({ currentHref, historyHref: `${currentHref}#${HISTORY_ANCHOR}` });
    return;
  }

  renderGeneric();
}
