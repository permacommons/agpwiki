import type { Express } from 'express';
import languages from '../../locales/languages.js';
import { parseLanguagePrefix } from '../lib/language-paths.js';
import { isBlockedSlug } from '../lib/slug.js';

/**
 * Where to go after choosing a language: the page the reader came from, at
 * its plain address. The page route then sends a reader who chose a language
 * to the page's translation into it, when there is one.
 */
export const localeReturnPath = (referer: string | undefined) => {
  const returnUrl = referer ? URL.parse(referer, 'http://localhost') : null;
  if (!returnUrl) return '/';
  let pathname = returnUrl.pathname;
  const prefix = parseLanguagePrefix(pathname);
  if (prefix && !isBlockedSlug(prefix.rest.slice(1).toLowerCase())) pathname = prefix.rest;
  returnUrl.searchParams.delete('lang');
  return `${pathname}${returnUrl.search}${returnUrl.hash}`;
};

export const registerLocaleRoutes = (app: Express) => {
  app.post('/set-locale', (req, res) => {
    const locale = req.body?.locale;

    if (typeof locale === 'string' && languages.isValid(locale)) {
      res.cookie('locale', locale, {
        maxAge: 365 * 24 * 60 * 60 * 1000,
        httpOnly: true,
        sameSite: 'lax',
      });
    }

    res.redirect(303, localeReturnPath(req.get('Referer')));
  });
};
