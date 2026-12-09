import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import express from 'express';

import {
  buildContentSecurityPolicy,
  buildStaticSecurityHeaders,
  formActionSourceForRedirect,
} from '../src/lib/security-headers.js';
import {
  allowFormRedirectTo,
  apiSecurityHeaders,
  scriptNonceAttr,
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
  assert.deepEqual(policy.get('script-src'), ["'self'", "'nonce-abc'"]);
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

test('form-action sources for OAuth redirects keep only the origin or scheme', () => {
  assert.equal(formActionSourceForRedirect('https://client.example/cb?x=1'), 'https://client.example');
  assert.equal(formActionSourceForRedirect('http://127.0.0.1:33418/callback'), 'http://127.0.0.1:33418');
  assert.equal(formActionSourceForRedirect('cursor://anysphere.cursor-mcp/oauth/callback'), 'cursor:');
  assert.equal(formActionSourceForRedirect('not a url'), null);
});

test('HSTS is omitted when its max age is zero', () => {
  assert.equal(buildStaticSecurityHeaders({ hstsMaxAgeSeconds: 31536000 })['Strict-Transport-Security'], 'max-age=31536000');
  assert.equal(buildStaticSecurityHeaders({ hstsMaxAgeSeconds: 0 })['Strict-Transport-Security'], undefined);
});

test('pages get the headers and a fresh nonce per response', async () => {
  const app = express();
  app.use(securityHeaders);
  app.get('/', (_req, res) => {
    res.send(`<script${scriptNonceAttr(res)}></script>`);
  });
  app.get('/consent', (_req, res) => {
    allowFormRedirectTo(res, 'https://client.example/cb');
    res.send('ok');
  });

  await withServer(app, async url => {
    const first = await fetch(`${url}/`);
    const second = await fetch(`${url}/`);
    for (const response of [first, second]) {
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('x-frame-options'), 'DENY');
      assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000');
      assert.match(response.headers.get('permissions-policy') ?? '', /camera=\(\)/);
    }
    const nonceOf = async (response: Response) => {
      const policy = response.headers.get('content-security-policy') ?? '';
      const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
      assert.ok(nonce);
      assert.equal(await response.text(), `<script nonce="${nonce}"></script>`);
      return nonce;
    };
    assert.notEqual(await nonceOf(first), await nonceOf(second));

    const consent = await fetch(`${url}/consent`);
    const policy = directives(consent.headers.get('content-security-policy') ?? '');
    assert.deepEqual(policy.get('form-action'), ["'self'", 'https://client.example']);
  });
});

test('API responses get the headers without a page policy', async () => {
  const app = express();
  app.use(apiSecurityHeaders);
  app.get('/mcp', (_req, res) => {
    res.json({});
  });
  await withServer(app, async url => {
    const response = await fetch(`${url}/mcp`);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('content-security-policy'), null);
  });
});
