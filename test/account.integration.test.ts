import './_use-database.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  generateOAuthAccessToken,
  generateOAuthClientId,
  generateOAuthCode,
  generateOAuthRefreshToken,
  getTokenMetadata,
} from '../src/auth/oauth.js';
import { createSession } from '../src/auth/session.js';
import { generateApiToken, hashToken } from '../src/auth/tokens.js';
import { hashPassword, verifyPassword } from '../src/auth/password.js';
import { blockUserAccount, getAccountLifecycleState, unblockUserAccount } from '../src/services/account-lifecycle.js';
import { createPasswordResetToken, requestPasswordReset, resetPasswordWithToken } from '../src/services/password-reset.js';
import ApiToken from '../src/models/api-token.js';
import AuthSession from '../src/models/auth-session.js';
import OAuthAccessToken from '../src/models/oauth-access-token.js';
import OAuthAuthorizationCode from '../src/models/oauth-authorization-code.js';
import OAuthClient from '../src/models/oauth-client.js';
import OAuthRefreshToken from '../src/models/oauth-refresh-token.js';
import PasswordResetToken from '../src/models/password-reset-token.js';
import User from '../src/models/user.js';
import { createTestUser, getDal } from './_service-fixtures.js';

test('Service unblockUserAccount clears blocked account state', async () => {
  const dal = await getDal();

  const user = await createTestUser();

  await blockUserAccount(dal, user.id, user.id, 'Test block');
  const blockedState = await getAccountLifecycleState(user.id);
  assert.equal(blockedState?.isBlocked, true);

  await unblockUserAccount(user.id);
  const unblockedState = await getAccountLifecycleState(user.id);

  assert.equal(unblockedState?.isBlocked, false);
  assert.equal(unblockedState?.user.blockedAt, null);
  assert.equal(unblockedState?.user.blockedBy, null);
  assert.equal(unblockedState?.user.blockReason, null);
});

test('Service resetPasswordWithToken updates password and revokes sessions', async () => {
  const dal = await getDal();

  const user = await createTestUser();
  user.passwordHash = await hashPassword('old-password');
  await user.save();

  const session = await createSession(user.id);
  const { token } = await createPasswordResetToken(user);
  const { token: otherToken } = await createPasswordResetToken(user);
  const records = await PasswordResetToken.filterWhere({ userId: user.id }).run();

  assert.equal(records.length, 2);
  assert.notEqual(records[0]?.tokenHash, token);
  assert.equal(records.every(record => record.usedAt === null), true);

  const resetUser = await resetPasswordWithToken(dal, token, 'new-password');
  assert.equal(resetUser?.id, user.id);

  const reloadedUser = await User.filterWhere({ id: user.id }).first();
  assert.ok(reloadedUser);
  assert.equal(await verifyPassword('new-password', reloadedUser.passwordHash), true);
  assert.equal(await verifyPassword('old-password', reloadedUser.passwordHash), false);

  const usedRecords = await PasswordResetToken.filterWhere({ userId: user.id }).run();
  assert.equal(usedRecords.every(record => Boolean(record.usedAt)), true);

  const activeSession = await AuthSession.findActiveByHash(hashToken(session.token));
  assert.equal(activeSession, null);

  const secondUse = await resetPasswordWithToken(dal, token, 'another-password');
  assert.equal(secondUse, null);

  const otherUse = await resetPasswordWithToken(dal, otherToken, 'another-password');
  assert.equal(otherUse, null);
});

test('Service requestPasswordReset skips blocked accounts', async () => {
  const dal = await getDal();

  const user = await createTestUser();
  await blockUserAccount(dal, user.id, user.id, 'Test block');

  const result = await requestPasswordReset(user.email);
  const records = await PasswordResetToken.filterWhere({ userId: user.id }).run();

  assert.equal(result.requested, false);
  assert.equal(records.length, 0);
});

test('Service resetPasswordWithToken rejects expired tokens without using them', async () => {
  const dal = await getDal();

  const user = await createTestUser();
  user.passwordHash = await hashPassword('old-password');
  await user.save();

  const { token } = await createPasswordResetToken(user);
  const record = await PasswordResetToken.filterWhere({ userId: user.id }).first();
  assert.ok(record);
  record.expiresAt = new Date(Date.now() - 1000);
  await record.save();

  assert.equal(await resetPasswordWithToken(dal, token, 'new-password'), null);

  const reloadedRecord = await PasswordResetToken.filterWhere({ id: record.id }).first();
  assert.equal(reloadedRecord?.usedAt, null);
  const reloadedUser = await User.filterWhere({ id: user.id }).first();
  assert.ok(reloadedUser);
  assert.equal(await verifyPassword('old-password', reloadedUser.passwordHash), true);
});

test('Service blockUserAccount revokes every kind of credential', async () => {
  const dal = await getDal();

  const user = await createTestUser();
  const otherUser = await createTestUser();
  const clientId = generateOAuthClientId();
  await OAuthClient.create({
    clientId,
    clientName: 'Revocation Test Client',
    redirectUris: ['https://example.com/callback'],
    grantTypes: ['authorization_code', 'refresh_token'],
    tokenEndpointAuthMethod: 'none',
  });
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  const issueCredentials = async (userId: string) => {
    await createSession(userId);
    await ApiToken.create({ ...getTokenMetadata(generateApiToken()), userId });
    const oauthGrant = { clientId, userId, scopes: ['mcp.read'], expiresAt };
    await OAuthAccessToken.create({ ...getTokenMetadata(generateOAuthAccessToken()), ...oauthGrant });
    await OAuthRefreshToken.create({ ...getTokenMetadata(generateOAuthRefreshToken()), ...oauthGrant });
    const codeMeta = getTokenMetadata(generateOAuthCode());
    await OAuthAuthorizationCode.create({
      codeHash: codeMeta.tokenHash,
      codePrefix: codeMeta.tokenPrefix,
      clientId,
      userId,
      redirectUri: 'https://example.com/callback',
      scopes: ['mcp.read'],
      codeChallenge: 'challenge',
      codeChallengeMethod: 'S256',
      expiresAt,
    });
  };
  await issueCredentials(user.id);
  await issueCredentials(otherUser.id);

  await blockUserAccount(dal, user.id, otherUser.id, 'Test block');

  const credentialStates = async (userId: string) => {
    const rows = [
      ...(await AuthSession.filterWhere({ userId }).run()).map(row => row.revokedAt),
      ...(await ApiToken.filterWhere({ userId }).run()).map(row => row.revokedAt),
      ...(await OAuthAccessToken.filterWhere({ userId }).run()).map(row => row.revokedAt),
      ...(await OAuthRefreshToken.filterWhere({ userId }).run()).map(row => row.revokedAt),
      ...(await OAuthAuthorizationCode.filterWhere({ userId }).run()).map(row => row.consumedAt),
    ];
    assert.equal(rows.length, 5);
    return rows.map(value => value instanceof Date);
  };
  assert.deepEqual(await credentialStates(user.id), [true, true, true, true, true]);
  assert.deepEqual(await credentialStates(otherUser.id), [false, false, false, false, false]);
});
