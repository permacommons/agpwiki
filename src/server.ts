import path from 'node:path';
import config from 'config';
import cookieParser from 'cookie-parser';
import express from 'express';
import debug from '../util/debug.js';
import { layoutAssets } from './asset-urls.js';
import { resolveSessionUser } from './auth/session.js';
import { initializePostgreSQL } from './db.js';
import { getLanguageOptions, i18next, middleware as i18nMiddleware, initializeI18n } from './i18n.js';
import { openGraphLocale } from './lib/language-paths.js';
import { navSectionFor } from './lib/nav-section.js';
import { profilePath } from './lib/profile-paths.js';
import { runInRequestScope } from './lib/request-scope.js';
import { absoluteUrl, SITE_CARD_PATH } from './lib/seo.js';
import User from './models/user.js';
import { registerAccountRequestRoutes } from './routes/account-requests.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerBlogRoutes } from './routes/blog.js';
import { registerCitationRoutes } from './routes/citations.js';
import { registerDiscussionRoutes } from './routes/discussion.js';
import { registerFollowRoutes } from './routes/follow.js';
import { registerForumRoutes } from './routes/forum.js';
import { renderAccountBanner } from './routes/lib/account-banner.js';
import { languagePrefixMiddleware } from './routes/lib/language-prefix.js';
import { notFoundFallback } from './routes/lib/not-found.js';
import { registerLocaleRoutes } from './routes/locale.js';
import { registerMediaRoutes } from './routes/media.js';
import { registerMentionRoutes } from './routes/mentions.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { registerOAuthRoutes } from './routes/oauth.js';
import { countPageViews, registerPageViewDownloads, registerPageViewRoutes } from './routes/page-views.js';
import { registerPageRoutes } from './routes/pages.js';
import { registerSearchRoutes } from './routes/search.js';
import { securityHeaders } from './routes/security-headers.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerToolRoutes } from './routes/tools.js';
import { getAccountLifecycleState } from './services/account-lifecycle.js';
import { initializeCountryLookup } from './services/country-lookup.js';
import { startInfoboxRefresh } from './services/infobox-service.js';
import { startPageViewJobs } from './services/page-view-day-service.js';
import { getUserRoles, hasRole, SITE_ADMIN_ROLE } from './services/roles.js';
import { getSiteBaseUrl } from './services/site-config.js';
import {
  countUnreadNotifications,
} from './services/site-notification-service.js';
import { getStaticCacheControl } from './static-cache.js';

const app = express();
app.set('trust proxy', config.get<boolean | string | number | string[]>('server.trustProxy'));
app.disable('x-powered-by');
app.set('view engine', 'hbs');
app.set('views', path.resolve(process.cwd(), 'views'));

app.use((_req, _res, next) => runInRequestScope(next));
app.use(securityHeaders);
app.use(cookieParser());
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use('/static', (req, res, next) => {
  const version = req.query.v;
  const hasVersionQuery = typeof version === 'string' && version.length > 0;
  res.setHeader('Cache-Control', getStaticCacheControl(req.path, hasVersionQuery));
  next();
});
registerPageViewDownloads(app);
app.use('/static', express.static(path.resolve(process.cwd(), 'public')));
app.use(languagePrefixMiddleware);
app.use(i18nMiddleware.handle(i18next));
app.use((req, res, next) => {
  const locale = (req.language ?? 'en') as AgpWiki.LocaleCode;
  res.locals.locale = locale;
  res.locals.languageOptions = getLanguageOptions(locale);
  res.locals.siteDescription = req.t('site.description');
  res.locals.siteCardUrl = absoluteUrl(getSiteBaseUrl(), SITE_CARD_PATH);
  res.locals.ogLocale = openGraphLocale(locale);
  next();
});
app.use(async (req, res, next) => {
  const session = await resolveSessionUser(req);
  res.locals.signedIn = Boolean(session);
  res.locals.currentUserId = null;
  res.locals.currentUserName = null;
  res.locals.currentUserProfilePath = null;
  res.locals.currentPath = req.originalUrl || '/';
  res.locals.navSection = navSectionFor(req.path);
  res.locals.accountState = null;
  res.locals.accountBannerHtml = '';
  res.locals.assets = layoutAssets;
  res.locals.isSiteAdmin = false;
  res.locals.unreadNotificationCount = 0;
  res.locals.notificationBellLabel = req.t('notifications.title');

  if (session) {
    const dal = await initializePostgreSQL();
    const [user, roles] = await Promise.all([
      User.filterWhere({ id: session.userId }).first(),
      getUserRoles(dal, session.userId),
    ]);
    res.locals.currentUserId = session.userId;
    res.locals.currentUserName = user?.displayName ?? null;
    res.locals.currentUserProfilePath = user ? profilePath(user.username) : null;
    res.locals.accountState = await getAccountLifecycleState(session.userId);
    res.locals.isSiteAdmin = hasRole(roles, SITE_ADMIN_ROLE);

    const unreadCount = await countUnreadNotifications(dal, session.userId);
    res.locals.unreadNotificationCount = unreadCount;
    res.locals.notificationBellLabel = unreadCount
      ? req.t('notifications.bellUnread', { count: unreadCount })
      : req.t('notifications.title');
  }

  res.locals.accountBannerHtml = renderAccountBanner(req, res);

  next();
});

app.use(countPageViews);

registerLocaleRoutes(app);
registerSearchRoutes(app);
registerSettingsRoutes(app);
registerNotificationRoutes(app);
registerFollowRoutes(app);
registerMentionRoutes(app);
registerAuthRoutes(app);
registerOAuthRoutes(app);
registerToolRoutes(app);
registerPageViewRoutes(app);
registerBlogRoutes(app);
registerCitationRoutes(app);
registerMediaRoutes(app);
registerForumRoutes(app);
registerAccountRequestRoutes(app);
registerDiscussionRoutes(app);
registerPageRoutes(app);
app.use(notFoundFallback);

const port = config.get<number>('server.port');

async function start(): Promise<void> {
  await initializeI18n();
  const dal = await initializePostgreSQL();
  startInfoboxRefresh(dal);
  void initializeCountryLookup();
  startPageViewJobs(dal);

  app.listen(port, () => {
    debug.app(`AGP Wiki listening on port ${port}`);
  });
}

start().catch(error => {
  debug.error('Failed to start AGP Wiki', { error });
  process.exitCode = 1;
});
