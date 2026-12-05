import type { NextFunction, Request, Response } from 'express';
import { canonicalLocaleCode, parseLanguagePrefix } from '../../lib/language-paths.js';
import { isBlockedSlug } from '../../lib/slug.js';
import { HOME_PAGE_SLUG } from '../../services/home-service.js';
import { queryStringOf } from './canonical.js';

const decodePath = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

/**
 * Serves `/<language>/<page>` as the page in that language: the address is
 * handed on without the language, which is kept in `res.locals.languagePrefix`
 * for the language detector and the page route. Runs before the language
 * detector. Only page addresses take a language; tool and API addresses do
 * not, so `/de/tool/pages` stays unknown.
 */
export const languagePrefixMiddleware = (req: Request, res: Response, next: NextFunction) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    next();
    return;
  }
  const query = queryStringOf(req.originalUrl);

  const languageOnly = /^\/([^/]+)\/?$/.exec(req.path);
  if (languageOnly) {
    const lang = canonicalLocaleCode(languageOnly[1]);
    if (lang) {
      res.redirect(301, `/${lang}/${HOME_PAGE_SLUG}${query}`);
      return;
    }
    next();
    return;
  }

  const match = parseLanguagePrefix(req.path);
  if (!match) {
    next();
    return;
  }
  const restSlug = decodePath(match.rest.slice(1).replace(/\/+$/, ''));
  if (!restSlug || isBlockedSlug(restSlug.toLowerCase())) {
    next();
    return;
  }
  if (match.written !== match.lang) {
    res.redirect(301, `/${match.lang}${match.rest}${query}`);
    return;
  }

  res.locals.languagePrefix = match.lang;
  req.url = `${match.rest}${query}`;
  next();
};
