export type ContentSecurityPolicyOptions = {
  nonce: string;
  formActionSources?: readonly string[];
};

// Infobox images come straight from Commons thumbnails; everything else
// (article media, fonts, scripts) is served from this origin.
const IMAGE_HOSTS = ['https://upload.wikimedia.org'];

export const buildContentSecurityPolicy = ({
  nonce,
  formActionSources = [],
}: ContentSecurityPolicyOptions): string =>
  [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    // Rendered markdown uses style attributes (table of contents indents,
    // figure widths), and the ALTCHA widget injects its own styles.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: ${IMAGE_HOSTS.join(' ')}`,
    "font-src 'self'",
    "connect-src 'self'",
    // The ALTCHA widget solves its proof of work in a worker it builds
    // from a blob or data URL.
    "worker-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'self'",
    ["form-action 'self'", ...formActionSources].join(' '),
    "frame-ancestors 'none'",
  ].join('; ');

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:$/;

// A form whose submission redirects elsewhere (the OAuth consent form
// redirects to the client) is checked against form-action at the
// redirect target too, so that target must be listed.
export const formActionSourceForRedirect = (redirectUri: string): string | null => {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return null;
  }
  const protocol = url.protocol.toLowerCase();
  if (protocol === 'http:' || protocol === 'https:') return url.origin;
  return SCHEME_PATTERN.test(protocol) ? protocol : null;
};

export const PERMISSIONS_POLICY = [
  'accelerometer=()',
  'camera=()',
  'geolocation=()',
  'gyroscope=()',
  'magnetometer=()',
  'microphone=()',
  'payment=()',
  'usb=()',
  'browsing-topics=()',
].join(', ');

export type StaticSecurityHeaderOptions = {
  hstsMaxAgeSeconds: number;
};

export const buildStaticSecurityHeaders = ({
  hstsMaxAgeSeconds,
}: StaticSecurityHeaderOptions): Record<string, string> => {
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': PERMISSIONS_POLICY,
  };
  if (hstsMaxAgeSeconds > 0) {
    headers['Strict-Transport-Security'] = `max-age=${Math.floor(hstsMaxAgeSeconds)}`;
  }
  return headers;
};
