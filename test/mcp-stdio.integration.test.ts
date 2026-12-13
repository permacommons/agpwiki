import './_use-database.js';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { generateApiToken, hashToken } from '../src/auth/tokens.js';
import ApiToken from '../src/models/api-token.js';
import { BLOG_ADMIN_ROLE, grantRoleUpsert, revokeRole } from '../src/services/roles.js';
import { getDal } from './_service-fixtures.js';
import { insertTestUser } from './_test-users.js';

const connectStdio = async (t: TestContext, token?: string) => {
  const client = new Client({ name: 'stdio-test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', 'src/mcp/stdio.ts'],
    env: { NODE_ENV: 'test', NODE_CONFIG: process.env.NODE_CONFIG!, ...(token && { AGPWIKI_MCP_TOKEN: token }) },
  }));
  return client;
};

for (const token of [undefined, 'invalid']) {
  test(`stdio keeps public reads available with a ${token ? 'bad' : 'missing'} token`, async t => {
    const client = await connectStdio(t, token);
    const { tools } = await client.listTools();
    const names = new Set(tools.map(tool => tool.name));
    assert.ok(names.has('blog_readPost'));
    assert.ok(!names.has('blog_createPost'));
    assert.ok(!names.has('blog_updatePost'));
  });
}

test('stdio loads blog admin tools from the token and rechecks write access on each call', async t => {
  const dal = await getDal();
  const user = await insertTestUser({ prefix: 'stdio', emailVerified: true, approvedAt: new Date() });
  await grantRoleUpsert(dal, user.id, BLOG_ADMIN_ROLE);
  const token = generateApiToken();
  await ApiToken.create({
    userId: user.id,
    tokenHash: hashToken(token),
    tokenPrefix: token.slice(0, 8),
    tokenLast4: token.slice(-4),
    createdAt: new Date(),
  });

  const client = await connectStdio(t, token);
  const { tools } = await client.listTools();
  const names = new Set(tools.map(tool => tool.name));
  for (const name of ['blog_createPost', 'blog_updatePost', 'blog_deletePost']) {
    assert.ok(names.has(name), name);
  }
  assert.ok(!names.has('wiki_deletePage'));

  const slug = 'stdio-blog-admin';
  const created = await client.callTool({
    name: 'blog_createPost',
    arguments: { slug, title: { en: 'Stdio post' }, body: { en: 'Original.' } },
  });
  assert.equal(created.structuredContent?.slug, slug);
  const update = {
    name: 'blog_updatePost',
    arguments: { slug, body: { en: 'Updated.' }, revSummary: { en: 'Edit post.' } },
  };
  const updated = await client.callTool(update);
  assert.equal(updated.structuredContent?.slug, slug);
  assert.notEqual(updated.structuredContent?.currentRevId, created.structuredContent?.currentRevId);
  const history = await client.callTool({ name: 'history_list', arguments: { kind: 'blog_post', slug } });
  assert.equal(history.isError, undefined);

  await revokeRole(dal, user.id, BLOG_ADMIN_ROLE);
  const denied = await client.callTool(update);
  assert.equal((denied.structuredContent?.error as { code: string }).code, 'forbidden');
});
