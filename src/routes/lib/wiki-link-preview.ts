import type { Request } from 'express';
import { WIKI_LINK_PREVIEW_ENDPOINT } from '../../lib/wiki-link-preview.js';
import { createWikiLinkPreviewToken } from '../../lib/wiki-link-preview-token.js';
import { escapeHtml } from '../../render.js';

export const buildRedLinkIntroHtml = (req: Request, signedIn: boolean) =>
  signedIn
    ? req.t('redLink.hover.signedIn', {
        link: `<a href="/meta/help">${escapeHtml(req.t('redLink.hover.signedInCta'))}</a>`,
      })
    : req.t('redLink.hover.signedOut', {
        link: `<a href="/tool/signup">${escapeHtml(req.t('redLink.hover.signedOutCta'))}</a>`,
      });

export const buildWikiLinkPreviewConfig = (req: Request, locale: string, signedIn: boolean) => ({
  endpoint: WIKI_LINK_PREVIEW_ENDPOINT,
  introHtml: buildRedLinkIntroHtml(req, signedIn),
  missingLoading: req.t('redLink.hover.loading'),
  token: createWikiLinkPreviewToken({ pagePath: req.path, locale }),
  wikipediaAttributionHtml: req.t('redLink.hover.wikipediaAttribution', {
    license: '<a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noreferrer noopener">CC-BY-SA 4.0</a>',
  }),
  wikipediaHeading: req.t('redLink.hover.wikipediaHeading'),
  wikipediaLinkLabel: req.t('redLink.hover.wikipediaLinkLabel'),
});
