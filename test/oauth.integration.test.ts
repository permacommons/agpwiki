import './_use-database.js';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import test, { type TestContext } from 'node:test';

import express from 'express';
import { decodeHTML } from 'entities';

import {
  computeCodeChallenge,
  generateOAuthAccessToken,
  generateOAuthRefreshToken,
  getTokenMetadata,
  verifyPkceChallenge,
} from '../src/auth/oauth.js';
import { createSession } from '../src/auth/session.js';
import { initializePostgreSQL } from '../src/db.js';
import { resolveAuthInfoFromToken } from '../src/mcp/auth.js';
import AgentAccessRequest from '../src/models/agent-access-request.js';
import OAuthAccessToken from '../src/models/oauth-access-token.js';
import OAuthClient from '../src/models/oauth-client.js';
import OAuthRefreshToken from '../src/models/oauth-refresh-token.js';
import User from '../src/models/user.js';
import { registerAuthRoutes } from '../src/routes/auth.js';
import { registerOAuthRoutes } from '../src/routes/oauth.js';
import { securityHeaders } from '../src/routes/security-headers.js';
import { insertTestUser, uniqueSuffix } from './_test-users.js';


let sharedDal: Awaited<ReturnType<typeof initializePostgreSQL>> | null = null;

const getDal = async () => {
  if (sharedDal) return sharedDal;
  sharedDal = await initializePostgreSQL();
  return sharedDal;
};

test.after(async () => {
  if (sharedDal) {
    await sharedDal.disconnect();
    sharedDal = null;
  }
});

const makeTestServer = () => {
  const app = express();
  app.use(securityHeaders);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  // stub req.t so OAuth error paths don't throw
  app.use((req, res, next) => {
    (req as express.Request & { t: (k: string) => string }).t = (k: string) => k;
    res.render = ((_view: string, options: { bodyHtml: string }) =>
      res.send(options.bodyHtml)) as express.Response['render'];
    next();
  });
  registerAuthRoutes(app);
  registerOAuthRoutes(app);
  const server = http.createServer(app);
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') return reject(new Error('No address'));
      const url = `http://127.0.0.1:${addr.port}`;
      const close = () => new Promise<void>((res, rej) => server.close(e => e ? rej(e) : res()));
      resolve({ url, close });
    });
  });
};

test('OAuth access token resolves to MCP auth info', async () => {
  const dal = await getDal();
  const clientId = `test-client-${Date.now()}`;

  const user = await User.create({
    username: `oauthtest${Date.now()}`,
    displayName: 'OAuth Test',
    email: `oauth-test-${Date.now()}@example.com`,
    passwordHash: randomBytes(32).toString('hex'),
    createdAt: new Date(),
    emailVerifiedAt: new Date(),
  });

  await AgentAccessRequest.create({
    userId: user.id,
    interests: 'OAuth testing',
    profileUrl: 'https://example.com/profile',
    status: 'approved',
    createdAt: new Date(),
    submittedAt: new Date(),
    reviewedAt: new Date(),
    approvedAt: new Date(),
  });

  await OAuthClient.create({
    clientId,
    clientName: 'OAuth Test Client',
    redirectUris: ['https://example.com/callback'],
    grantTypes: ['authorization_code', 'refresh_token'],
    tokenEndpointAuthMethod: 'none',
    createdAt: new Date(),
  });

  const token = generateOAuthAccessToken();
  const tokenMeta = getTokenMetadata(token);

  await OAuthAccessToken.create({
    ...tokenMeta,
    clientId,
    userId: user.id,
    scopes: ['mcp.read', 'mcp.write'],
    issuedAt: new Date(),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });

  const authInfo = await resolveAuthInfoFromToken(token);
  assert.equal(authInfo.extra?.userId, user.id);
  assert.equal(authInfo.extra?.oauthClientId, clientId);
});

test('refresh token rotation: new tokens issued before old token is consumed', async () => {
  const dal = await getDal();
  const clientId = `test-refresh-client-${Date.now()}`;
  const server = await makeTestServer();

  try {
    const user = await User.create({
      username: `refreshtest${Date.now()}`,
      displayName: 'Refresh Test',
      email: `refresh-test-${Date.now()}@example.com`,
      passwordHash: randomBytes(32).toString('hex'),
      createdAt: new Date(),
    });

    await OAuthClient.create({
      clientId,
      clientName: 'Refresh Test Client',
      redirectUris: ['https://example.com/callback'],
      grantTypes: ['authorization_code', 'refresh_token'],
      tokenEndpointAuthMethod: 'none',
      createdAt: new Date(),
    });

    const refreshToken = generateOAuthRefreshToken();
    const refreshMeta = getTokenMetadata(refreshToken);
    await OAuthRefreshToken.create({
      ...refreshMeta,
      clientId,
      userId: user.id,
      scopes: ['mcp.read', 'mcp.write'],
      issuedAt: new Date(),
      expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
    });

    // Use the refresh token
    const res = await fetch(`${server.url}/tool/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
      }),
    });

    assert.equal(res.status, 200);
    const body = await res.json() as Record<string, unknown>;
    assert.ok(body.access_token, 'response includes access_token');
    assert.ok(body.refresh_token, 'response includes refresh_token');
    assert.notEqual(body.refresh_token, refreshToken, 'new refresh token differs from old');

    // Old token must be rotated in the DB
    const consumed = await OAuthRefreshToken.filterWhere({ tokenHash: refreshMeta.tokenHash }).first();
    assert.ok(consumed?.rotatedAt, 'old refresh token has rotated_at set');

    // Old token must be rejected on a second attempt
    const retry = await fetch(`${server.url}/tool/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refreshToken,
      }),
    });
    assert.equal(retry.status, 400);
    const retryBody = await retry.json() as Record<string, unknown>;
    assert.equal(retryBody.error, 'invalid_grant');
  } finally {
    await server.close();
  }
});

test('PKCE verification accepts only S256', () => {
  const verifier = 'a'.repeat(43);
  assert.equal(verifyPkceChallenge(verifier, computeCodeChallenge(verifier), 'S256'), true);
  assert.equal(verifyPkceChallenge(verifier, verifier, 'plain'), false);
});

test('authorization server metadata advertises only S256 PKCE', async () => {
  const server = await makeTestServer();
  try {
    const res = await fetch(`${server.url}/.well-known/oauth-authorization-server`);
    const body = (await res.json()) as { code_challenge_methods_supported: string[] };
    assert.deepEqual(body.code_challenge_methods_supported, ['S256']);
  } finally {
    await server.close();
  }
});

test('authorize rejects the plain PKCE method', async () => {
  await getDal();
  const clientId = `test-plain-client-${Date.now()}`;
  await OAuthClient.create({
    clientId,
    clientName: 'Plain PKCE Test Client',
    redirectUris: ['https://example.com/callback'],
    grantTypes: ['authorization_code', 'refresh_token'],
    tokenEndpointAuthMethod: 'none',
    createdAt: new Date(),
  });
  const server = await makeTestServer();
  try {
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: 'https://example.com/callback',
      code_challenge: 'x'.repeat(43),
      code_challenge_method: 'plain',
      state: 'abc',
    });
    const res = await fetch(`${server.url}/tool/oauth/authorize?${params}`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    const location = new URL(res.headers.get('location') ?? '');
    assert.equal(location.origin + location.pathname, 'https://example.com/callback');
    assert.equal(location.searchParams.get('error'), 'invalid_request');
    assert.equal(location.searchParams.get('state'), 'abc');
  } finally {
    await server.close();
  }
});

test('login preserves the opener only when returning to OAuth consent', async t => {
  await getDal();
  const server = await makeTestServer();
  t.after(server.close);
  const loginUrl = `${server.url}/tool/login`;
  const redirect = '/tool/oauth/authorize?client_id=client';
  const ordinaryLogin = await fetch(loginUrl);
  assert.equal(ordinaryLogin.headers.get('cross-origin-opener-policy'), 'same-origin');
  await ordinaryLogin.text();

  const oauthLogin = await fetch(`${loginUrl}?${new URLSearchParams({ redirect })}`);
  assert.equal(oauthLogin.headers.get('cross-origin-opener-policy'), 'unsafe-none');
  assert.match(await oauthLogin.text(), /name="redirect" value="\/tool\/oauth\/authorize\?/);

  const rejectedLogin = await fetch(loginUrl, {
    method: 'POST',
    body: new URLSearchParams({ redirect, identifier: 'no-such-oauth-user', password: 'bad-password' }),
  });
  assert.equal(rejectedLogin.headers.get('cross-origin-opener-policy'), 'unsafe-none');
  assert.match(await rejectedLogin.text(), /auth.login.errorInvalid/);

  const callback = await fetch(`${server.url}/tool/oauth/callback`);
  assert.equal(callback.headers.get('cross-origin-opener-policy'), 'unsafe-none');
  await callback.text();
});

const assertConsentHandoff = async (t: TestContext, redirectUri: string) => {
  await getDal();
  const user = await insertTestUser({ prefix: 'consentoauth', emailVerified: true, approvedAt: new Date() });
  const { token } = await createSession(user.id);
  const clientId = `test-consent-client-${uniqueSuffix()}`;
  const verifier = randomBytes(32).toString('base64url');
  await OAuthClient.create({
    clientId,
    clientName: 'OAuth Consent Test Client',
    redirectUris: [redirectUri],
    grantTypes: ['authorization_code'],
    tokenEndpointAuthMethod: 'none',
    createdAt: new Date(),
  });

  const server = await makeTestServer();
  t.after(server.close);
  const authorizeUrl = `${server.url}/tool/oauth/authorize`;
  const cookie = `agpwiki_session=${token}`;
  const state = 'state & client/callback';
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: computeCodeChallenge(verifier),
    state,
  });
  const consent = await fetch(`${authorizeUrl}?${params}`, { headers: { cookie } });
  assert.equal(consent.status, 200);
  assert.equal(consent.headers.get('cross-origin-opener-policy'), 'unsafe-none');
  assert.match(consent.headers.get('content-security-policy') ?? '', /form-action 'self';/);
  assert.match(await consent.text(), /<form method="post"/);

  for (const decision of ['deny', 'approve']) {
    const body = new URLSearchParams(params);
    body.set('decision', decision);
    const response = await fetch(authorizeUrl, {
      method: 'POST',
      headers: { cookie },
      body,
      redirect: 'manual',
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cross-origin-opener-policy'), 'unsafe-none');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    const refresh = response.headers.get('refresh');
    assert.ok(refresh?.startsWith('0; url='));
    const callback = new URL(refresh.slice('0; url='.length));
    const handoffLink = (await response.text()).match(/<a href="([^"]+)">oauth.callback.continue<\/a>/);
    assert.ok(handoffLink);
    assert.equal(decodeHTML(handoffLink[1]), callback.href);
    assert.equal(callback.origin, new URL(redirectUri).origin);
    assert.equal(callback.pathname, '/callback');
    assert.equal(callback.searchParams.get('existing'), '1');
    assert.equal(callback.searchParams.get('state'), state);
    if (decision === 'deny') {
      assert.equal(callback.searchParams.get('error'), 'access_denied');
      assert.equal(callback.searchParams.has('code'), false);
    } else {
      const code = callback.searchParams.get('code');
      assert.ok(code);
      const tokenResponse = await fetch(`${server.url}/tool/oauth/token`, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: clientId,
          redirect_uri: redirectUri,
          code,
          code_verifier: verifier,
        }),
      });
      assert.equal(tokenResponse.status, 200);
      assert.ok((await tokenResponse.json()).access_token);
    }
  }
};

test('IPv6 consent returns approval and denial through a same-origin handoff', t =>
  assertConsentHandoff(t, 'http://[::1]:49152/callback?existing=1'));

test('HTTPS consent returns approval and denial through a same-origin handoff', t =>
  assertConsentHandoff(t, 'https://client.example/callback?existing=1'));
