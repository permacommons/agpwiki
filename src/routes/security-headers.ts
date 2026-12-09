import { randomBytes } from 'node:crypto';
import config from 'config';
import type { NextFunction, Request, Response } from 'express';

import {
  buildContentSecurityPolicy,
  buildStaticSecurityHeaders,
  type ContentSecurityPolicyOptions,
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

const setContentSecurityPolicy = (res: Response, overrides: ContentSecurityPolicyOptions = {}) => {
  const settings = getSecurityHeadersConfig();
  if (!settings.enabled) return;
  const options = { ...res.locals.cspOptions, ...overrides } as ContentSecurityPolicyOptions;
  res.locals.cspOptions = options;
  res.setHeader(cspHeaderName(settings), buildContentSecurityPolicy(options));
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
  if (settings.enabled) {
    setStaticSecurityHeaders(res, settings);
    setContentSecurityPolicy(res);
  }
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
  if (source) setContentSecurityPolicy(res, { formActionSources: [source] });
};

export const requestScriptNonceAttr = (res: Response | undefined): string => {
  const options = res?.locals.cspOptions as ContentSecurityPolicyOptions | undefined;
  if (!res || !options) return '';
  const nonce = options.nonce ?? randomBytes(16).toString('base64');
  if (!options.nonce) setContentSecurityPolicy(res, { nonce });
  return ` nonce="${nonce}"`;
};
