import { randomBytes } from 'node:crypto';
import config from 'config';
import type { NextFunction, Request, Response } from 'express';

import {
  buildContentSecurityPolicy,
  buildStaticSecurityHeaders,
  formActionSourceForRedirect,
} from '../lib/security-headers.js';

type SecurityHeadersConfig = {
  enabled: boolean;
  hstsMaxAgeSeconds: number;
  cspReportOnly: boolean;
};

const DEFAULT_CONFIG: SecurityHeadersConfig = {
  enabled: true,
  hstsMaxAgeSeconds: 31536000,
  cspReportOnly: false,
};

export const getSecurityHeadersConfig = (): SecurityHeadersConfig => {
  if (!config.has('security.headers')) return DEFAULT_CONFIG;
  return { ...DEFAULT_CONFIG, ...config.get<Partial<SecurityHeadersConfig>>('security.headers') };
};

const cspHeaderName = (settings: SecurityHeadersConfig) =>
  settings.cspReportOnly ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy';

const setContentSecurityPolicy = (res: Response, formActionSources: readonly string[] = []) => {
  const settings = getSecurityHeadersConfig();
  const nonce = res.locals.cspNonce;
  if (!settings.enabled || typeof nonce !== 'string' || !nonce) return;
  res.setHeader(cspHeaderName(settings), buildContentSecurityPolicy({ nonce, formActionSources }));
};

const setStaticSecurityHeaders = (res: Response, settings: SecurityHeadersConfig) => {
  for (const [name, value] of Object.entries(buildStaticSecurityHeaders(settings))) {
    res.setHeader(name, value);
  }
};

/** Headers for responses that are never rendered as pages, such as the MCP endpoint. */
export const apiSecurityHeaders = (_req: Request, res: Response, next: NextFunction) => {
  const settings = getSecurityHeadersConfig();
  if (settings.enabled) setStaticSecurityHeaders(res, settings);
  next();
};

export const securityHeaders = (_req: Request, res: Response, next: NextFunction) => {
  const settings = getSecurityHeadersConfig();
  if (!settings.enabled) {
    res.locals.cspNonce = '';
    next();
    return;
  }
  setStaticSecurityHeaders(res, settings);
  res.locals.cspNonce = randomBytes(16).toString('base64');
  setContentSecurityPolicy(res);
  next();
};

export const allowOAuthPopup = (res: Response) => {
  if (res.hasHeader('Cross-Origin-Opener-Policy')) {
    res.setHeader('Cross-Origin-Opener-Policy', 'unsafe-none');
  }
};

/** Lets a form on this response submit to a page that redirects to `redirectUri`. */
export const allowFormRedirectTo = (res: Response, redirectUri: string) => {
  const source = formActionSourceForRedirect(redirectUri);
  if (source) setContentSecurityPolicy(res, [source]);
};

export const scriptNonceAttr = (res: Response | undefined): string => {
  const nonce = res?.locals.cspNonce;
  return typeof nonce === 'string' && nonce ? ` nonce="${nonce}"` : '';
};
