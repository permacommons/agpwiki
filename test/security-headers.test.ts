import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { json } from 'node:stream/consumers';
import test from 'node:test';

import express from 'express';

import { initializeI18n, i18next } from '../src/i18n.js';
import {
  buildContentSecurityPolicy,
  buildStaticSecurityHeaders,
  formActionSourceForRedirect,
  isAllowedMarkdownImageSource,
} from '../src/lib/security-headers.js';
import { createMcpHttpApp } from '../src/mcp/http-app.js';
import { registerAccountRequestRoutes } from '../src/routes/account-requests.js';
import {
  allowFormRedirectTo,
  securityHeaders,
} from '../src/routes/security-headers.js';

const directives = (policy: string) =>
  new Map(
    policy.split(';').map(part => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name, values] as const;
    })
  );

const withServer = async (app: express.Express, run: (url: string) => Promise<void>) => {
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  }
};

test('the policy allows nonced scripts and restricts images to this origin and approved domains', () => {
  const policy = directives(buildContentSecurityPolicy({ nonce: 'abc' }));
  assert.deepEqual(policy.get('default-src'), ["'self'"]);
  const scriptSources = policy.get('script-src') ?? [];
  assert.equal(scriptSources[0], "'self'");
  assert.equal(scriptSources[2], "'nonce-abc'");
  assert.deepEqual(policy.get('img-src'), [
    "'self'",
    'https://agpedia.org',
    'https://wikimedia.org',
    'https://*.wikimedia.org',
  ]);
  assert.deepEqual(policy.get('object-src'), ["'none'"]);
  assert.deepEqual(policy.get('frame-ancestors'), ["'none'"]);
  assert.deepEqual(policy.get('form-action'), ["'self'"]);
  assert.equal(policy.get('script-src')?.includes("'unsafe-inline'"), false);
});

test('only non-web OAuth callback schemes extend form-action', () => {
  assert.equal(formActionSourceForRedirect('https://client.example/cb?x=1'), null);
  assert.equal(formActionSourceForRedirect('http://127.0.0.1:33418/callback'), null);
  assert.equal(formActionSourceForRedirect('http://[::1]:33418/callback'), null);
  assert.equal(formActionSourceForRedirect('cursor://anysphere.cursor-mcp/oauth/callback'), 'cursor:');
  assert.equal(formActionSourceForRedirect('not a url'), null);
});

test('Markdown image validation uses the deployment origin and scheme', () => {
  const httpsSite = new URL('https://wiki.example.org');
  const httpSite = new URL('http://wiki.example.org:3000');
  const commonsImage = '//upload.wikimedia.org/image.png';
  assert.equal(isAllowedMarkdownImageSource('https://wiki.example.org/image.png', httpsSite), true);
  assert.equal(isAllowedMarkdownImageSource('http://wiki.example.org:3000/image.png', httpSite), true);
  assert.equal(isAllowedMarkdownImageSource('/image.png', httpSite), true);
  assert.equal(isAllowedMarkdownImageSource(commonsImage, httpsSite), true);
  assert.equal(isAllowedMarkdownImageSource(commonsImage, httpSite), false);
  assert.equal(isAllowedMarkdownImageSource(`https:${commonsImage}`, httpSite), true);
  assert.equal(isAllowedMarkdownImageSource('http://wiki.example.org:3001/image.png', httpSite), false);
  assert.equal(isAllowedMarkdownImageSource('blob:https://wiki.example.org/image.png', httpsSite), false);
});

test('HSTS is omitted when its max age is zero', () => {
  assert.equal(buildStaticSecurityHeaders({ hstsMaxAgeSeconds: 31536000 })['Strict-Transport-Security'], 'max-age=31536000');
  assert.equal(buildStaticSecurityHeaders({ hstsMaxAgeSeconds: 0 })['Strict-Transport-Security'], undefined);
});

test('ordinary HTML revalidates with a CSP hash and signup scripts get fresh nonces', async () => {
  await initializeI18n();
  const app = express();
  app.set('view engine', 'hbs');
  app.use(securityHeaders);
  app.use((req, _res, next) => {
    req.t = i18next.getFixedT('en');
    next();
  });
  app.get('/', (_req, res) => {
    res.render('layout', { title: 'Stable page', bodyHtml: '<p>Unchanged.</p>' });
  });
  app.get('/consent', (_req, res) => {
    allowFormRedirectTo(res, 'cursor://anysphere.cursor-mcp/oauth/callback');
    res.send('ok');
  });
  registerAccountRequestRoutes(app);

  await withServer(app, async url => {
    const first = await fetch(`${url}/`);
    const etag = first.headers.get('etag');
    assert.equal(first.status, 200);
    assert.ok(etag);
    const second = await fetch(`${url}/`, {
      cache: 'force-cache',
      headers: { 'if-none-match': etag },
    });
    assert.equal(second.status, 304);
    assert.equal(second.headers.get('etag'), etag);
    assert.equal(await second.text(), '');

    const html = await first.text();
    const inlineScript = html.match(/<script>([^<]+)<\/script>/)?.[1];
    assert.ok(inlineScript?.includes("classList.add('js-enabled')"));
    const hash = createHash('sha256').update(inlineScript).digest('base64');
    for (const response of [first, second]) {
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('x-frame-options'), 'DENY');
      assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
      assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000');
      assert.match(response.headers.get('permissions-policy') ?? '', /camera=\(\)/);
      const policy = directives(response.headers.get('content-security-policy') ?? '');
      assert.deepEqual(policy.get('script-src'), ["'self'", `'sha256-${hash}'`]);
    }
    const signupNonce = async () => {
      const response = await fetch(`${url}/tool/create-account`);
      const policy = response.headers.get('content-security-policy') ?? '';
      const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
      assert.equal(response.status, 200);
      assert.ok(nonce);
      assert.ok(directives(policy).get('script-src')?.includes(`'sha256-${hash}'`));
      const signupHtml = await response.text();
      const widgetScript = signupHtml.match(/<script[^>]+altcha\.min\.js[^>]+>/)?.[0];
      assert.ok(widgetScript?.includes(` nonce="${nonce}"`));
      return nonce;
    };
    assert.notEqual(await signupNonce(), await signupNonce());

    const consent = await fetch(`${url}/consent`);
    const policy = directives(consent.headers.get('content-security-policy') ?? '');
    assert.deepEqual(policy.get('form-action'), ["'self'", 'cursor:']);
  });
});

test('MCP responses get security headers even when Host validation or JSON parsing rejects', async () => {
  const app = createMcpHttpApp({ host: '127.0.0.1' });
  app.post('/mcp', (req, res) => {
    res.json(req.body);
  });
  await withServer(app, async url => {
    const cases = [
      { body: '{}', status: 200 },
      { body: '{', status: 400 },
      { host: 'example.com', body: '{', status: 403 },
    ];
    for (const { host, body, status } of cases) {
      const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const request = http.request(`${url}/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(host ? { host } : {}) },
        }, resolve);
        request.on('error', reject);
        request.end(body);
      });
      assert.equal(response.statusCode, status);
      assert.equal(response.headers['x-content-type-options'], 'nosniff');
      assert.equal(response.headers['strict-transport-security'], 'max-age=31536000');
      assert.equal(response.headers['content-security-policy'], undefined);
      assert.equal(response.headers['x-powered-by'], undefined);
      const payload = await json(response) as { error?: { message: string } };
      if (status === 200) assert.deepEqual(payload, {});
      if (status === 400) assert.equal(payload.error?.message, 'Invalid request: malformed JSON.');
    }
  });
});
