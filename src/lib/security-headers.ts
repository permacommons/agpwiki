export type ContentSecurityPolicyOptions = {
  nonce?: string;
  formActionSources?: readonly string[];
};

// The fixed inline script in views/layout.hbs must keep ordinary page bodies cacheable.
const LAYOUT_SCRIPT_HASH = "'sha256-47Y7xRUIVXITmosjladRK60OPYEE3BWeBiiCmfU0d8s='";

const IMAGE_DOMAINS = [
  { hostname: 'agpedia.org', includeSubdomains: false },
  { hostname: 'wikimedia.org', includeSubdomains: true },
];

export const EXTERNAL_IMAGE_DOMAINS = IMAGE_DOMAINS.map(({ hostname }) => hostname).join(', ');

const IMAGE_SOURCES = IMAGE_DOMAINS.flatMap(({ hostname, includeSubdomains }) =>
  includeSubdomains ? [`https://${hostname}`, `https://*.${hostname}`] : [`https://${hostname}`]
);

export const isAllowedMarkdownImageSource = (src: string, publicUrl: URL): boolean => {
  const url = URL.parse(src, publicUrl);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return false;
  if (url.origin === publicUrl.origin) return true;
  if (url.protocol !== 'https:' || url.port) return false;
  return IMAGE_DOMAINS.some(({ hostname, includeSubdomains }) =>
    url.hostname === hostname || (includeSubdomains && url.hostname.endsWith(`.${hostname}`))
  );
};

export const buildContentSecurityPolicy = ({
  nonce,
  formActionSources = [],
}: ContentSecurityPolicyOptions = {}): string => {
  const scriptSources = ["'self'", LAYOUT_SCRIPT_HASH];
  if (nonce) scriptSources.push(`'nonce-${nonce}'`);
  return [
    "default-src 'self'",
    `script-src ${scriptSources.join(' ')}`,
    // Rendered markdown uses style attributes (table of contents indents,
    // figure widths), and the ALTCHA widget injects its own styles.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' ${IMAGE_SOURCES.join(' ')}`,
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
};

const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:$/;

// HTTP(S) OAuth callbacks use a separate navigation so the form policy
// does not constrain the client's subsequent redirects.
export const formActionSourceForRedirect = (redirectUri: string): string | null => {
  const url = URL.parse(redirectUri);
  if (!url || url.protocol === 'http:' || url.protocol === 'https:') return null;
  return SCHEME_PATTERN.test(url.protocol) ? url.protocol : null;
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
