import assert from 'node:assert/strict';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createMcpServer, SERVER_INSTRUCTIONS } from '../src/mcp/core.js';
import { toValidationErrorFromZod } from '../src/mcp/errors.js';

const getSchemaShape = (schema: unknown): Record<string, { description?: string }> => {
  if (!schema || typeof schema !== 'object') return {};
  const asAny = schema as { _zod?: { def?: { shape?: unknown } }; shape?: unknown };
  const rawShape = asAny._zod?.def?.shape ?? asAny.shape;
  if (typeof rawShape === 'function') {
    try {
      return rawShape() as Record<string, { description?: string }>;
    } catch {
      return {};
    }
  }
  return (rawShape ?? {}) as Record<string, { description?: string }>;
};

test('MCP tools expose review annotations', () => {
  const { server } = createMcpServer();
  const tools = (server as {
    _registeredTools: Record<
      string,
      { title?: string; annotations?: Record<string, boolean | string> }
    >;
  })._registeredTools;

  const readOnlyTools = new Set([
    'citation_query',
    'blog_readPost',
    'citation_read',
    'claim_read',
    'wiki_readPage',
    'media_query',
    'media_read',
    'page_check_list',
    'history_list',
    'history_read',
    'history_diff',
    'discussion_read',
    'wiki_listArticlesWithIssues',
    'wiki_findPossibleDuplicates',
    'notifications_list',
    'changes_since',
    'stats_pageViews',
    'stats_topPages',
  ]);
  const additiveWriteTools = new Set([
    'discussion_post',
    'wiki_createPage',
    'citation_create',
    'blog_createPost',
    'claim_create',
    'media_create',
    'page_check_create',
    'wiki_addAlias',
    'notifications_markRead',
  ]);
  const destructiveWriteTools = new Set([
    'blog_updatePost',
    'blog_deletePost',
    'citation_update',
    'claim_update',
    'wiki_updatePage',
    'wiki_publishDraft',
    'wiki_restoreRevision',
    'wiki_rollbackPage',
    'wiki_applyPatch',
    'wiki_rewriteSection',
    'wiki_replaceExactText',
    'media_update',
    'media_refresh',
    'page_check_update',
    'proposal_setLinks',
    'proposal_setStatus',
    'wiki_removeAlias',
    'wiki_deletePage',
    'wiki_protectPage',
    'wiki_unprotectPage',
    'citation_delete',
    'claim_delete',
    'media_delete',
    'page_check_delete',
  ]);

  assert.deepEqual(
    new Set(Object.keys(tools)),
    new Set([...readOnlyTools, ...additiveWriteTools, ...destructiveWriteTools])
  );

  for (const [name, tool] of Object.entries(tools)) {
    assert.equal(typeof tool.title, 'string', `${name} must have a title`);
    assert.notEqual(tool.title?.trim(), '', `${name} must have a non-empty title`);
    assert.ok(tool.annotations, `${name} must have annotations`);
    assert.equal(
      tool.annotations?.title,
      tool.title,
      `${name} must repeat its title in annotations.title`
    );
    assert.equal(
      tool.annotations?.idempotentHint,
      undefined,
      `${name} must not set idempotentHint`
    );

    if (readOnlyTools.has(name)) {
      assert.equal(tool.annotations?.readOnlyHint, true, `${name} must be read-only`);
      assert.equal(
        tool.annotations?.destructiveHint,
        undefined,
        `${name} must not set destructiveHint`
      );
    } else if (additiveWriteTools.has(name)) {
      assert.equal(tool.annotations?.readOnlyHint, false, `${name} must be a write tool`);
      assert.equal(tool.annotations?.destructiveHint, false, `${name} must be additive`);
    } else {
      assert.equal(tool.annotations?.readOnlyHint, false, `${name} must be a write tool`);
      assert.equal(tool.annotations?.destructiveHint, true, `${name} must be destructive`);
    }

    if (name === 'media_create' || name === 'media_refresh') {
      assert.equal(tool.annotations?.openWorldHint, true, `${name} imports from Commons`);
    } else {
      assert.equal(tool.annotations?.openWorldHint, false, `${name} must be closed-world`);
    }
  }
});

test('MCP tool schemas describe localized fields', () => {
  const { server } = createMcpServer();
  const tools = (server as { _registeredTools: Record<string, { inputSchema: unknown }> })
    ._registeredTools;

  const wikiCreate = getSchemaShape(tools.wiki_createPage.inputSchema);
  assert.ok(wikiCreate.title?.description?.includes('language map'));
  assert.ok(wikiCreate.body?.description?.includes('language map'));
  assert.ok(wikiCreate.body?.description?.includes('Each value is Markdown.'));
  assert.ok(wikiCreate.revSummary?.description?.includes('language map'));

  const blogCreate = getSchemaShape(tools.blog_createPost.inputSchema);
  assert.ok(blogCreate.body?.description?.includes('Each value is Markdown.'));
  assert.ok(blogCreate.summary?.description?.includes('language map'));
  assert.ok(blogCreate.canonicalLanguage?.description?.includes('agpwiki://locales'));

  const blogUpdate = getSchemaShape(tools.blog_updatePost.inputSchema);
  assert.ok(blogUpdate.body?.description?.includes('Each value is Markdown.'));

  const wikiApply = getSchemaShape(tools.wiki_applyPatch.inputSchema);
  assert.ok(wikiApply.lang?.description?.includes('agpwiki://locales'));
  assert.ok(wikiApply.policyHash);

  const wikiRewrite = getSchemaShape(tools.wiki_rewriteSection.inputSchema);
  assert.ok(wikiRewrite.lang?.description?.includes('agpwiki://locales'));
  assert.ok(wikiRewrite.policyHash);

  const wikiReplaceExact = getSchemaShape(tools.wiki_replaceExactText.inputSchema);
  assert.ok(wikiReplaceExact.lang?.description?.includes('agpwiki://locales'));
  assert.ok(wikiReplaceExact.policyHash);

  assert.ok(wikiCreate.policyHash);

  const wikiUpdate = getSchemaShape(tools.wiki_updatePage.inputSchema);
  assert.ok(wikiUpdate.policyHash);
  assert.ok(wikiUpdate.body?.description?.includes('Each value is Markdown.'));

  const wikiAddAlias = getSchemaShape(tools.wiki_addAlias.inputSchema);
  assert.ok(wikiAddAlias.policyHash);

  const wikiRemoveAlias = getSchemaShape(tools.wiki_removeAlias.inputSchema);
  assert.ok(wikiRemoveAlias.policyHash);

  const blogDelete = getSchemaShape(tools.blog_deletePost.inputSchema);
  assert.ok(blogDelete.revSummary?.description?.includes('language map'));

  const citationCreate = getSchemaShape(tools.citation_create.inputSchema);
  assert.ok(citationCreate.policyHash);

  const citationUpdate = getSchemaShape(tools.citation_update.inputSchema);
  assert.ok(citationUpdate.policyHash);

  const claimCreate = getSchemaShape(tools.claim_create.inputSchema);
  assert.ok(claimCreate.policyHash);
  assert.ok(claimCreate.assertion?.description?.includes('Plain-text assertion'));
  assert.ok(claimCreate.assertion?.description?.includes('not Markdown'));
  assert.ok(claimCreate.quote?.description?.includes('Plain-text quote'));
  assert.ok(claimCreate.quote?.description?.includes('not Markdown'));

  const claimUpdate = getSchemaShape(tools.claim_update.inputSchema);
  assert.ok(claimUpdate.policyHash);

  const pageCheckCreate = getSchemaShape(tools.page_check_create.inputSchema);
  assert.ok(pageCheckCreate.policyHash);

  const pageCheckUpdate = getSchemaShape(tools.page_check_update.inputSchema);
  assert.ok(pageCheckUpdate.policyHash);

  const wikiDelete = getSchemaShape(tools.wiki_deletePage.inputSchema);
  assert.ok(wikiDelete.policyHash);

  const citationDelete = getSchemaShape(tools.citation_delete.inputSchema);
  assert.ok(citationDelete.policyHash);

  const claimDelete = getSchemaShape(tools.claim_delete.inputSchema);
  assert.ok(claimDelete.policyHash);

  const pageCheckDelete = getSchemaShape(tools.page_check_delete.inputSchema);
  assert.ok(pageCheckDelete.policyHash);
});

test('MCP server instructions explain what tools share', () => {
  for (const phrase of [
    'policyHash',
    'contentHash of /meta/policy',
    'permanent ID',
    'currentRevId',
    'expectedRevId',
    'baseRevId',
    'precondition_failed',
    'conflict',
    'agpwiki://locales',
    'compact metadata',
    'possible_duplicate',
    'notDuplicateOf',
    'edit_war_guard',
    'hasMore',
    'selectedLanguage',
  ]) {
    assert.ok(SERVER_INSTRUCTIONS.includes(phrase), `instructions mention ${phrase}`);
  }
});

test('MCP tools that take policyHash point to the instructions', () => {
  const { server } = createMcpServer();
  const tools = (server as { _registeredTools: Record<string, { inputSchema: unknown }> })
    ._registeredTools;
  for (const [name, tool] of Object.entries(tools)) {
    const policyHash = getSchemaShape(tool.inputSchema).policyHash;
    if (!policyHash) continue;
    assert.ok(
      policyHash.description?.includes('contentHash of /meta/policy'),
      `${name} policyHash says what to pass`
    );
  }
});

test('MCP update tools accept an optional expected revision', () => {
  const { server } = createMcpServer();
  const tools = (server as {
    _registeredTools: Record<string, { description?: string; inputSchema: unknown }>;
  })._registeredTools;
  const revisionParams: Record<string, 'expectedRevId' | 'baseRevId'> = {
    wiki_updatePage: 'expectedRevId',
    wiki_applyPatch: 'baseRevId',
    wiki_rewriteSection: 'expectedRevId',
    wiki_replaceExactText: 'expectedRevId',
    blog_updatePost: 'expectedRevId',
    citation_update: 'expectedRevId',
    claim_update: 'expectedRevId',
    media_update: 'expectedRevId',
    media_refresh: 'expectedRevId',
    page_check_update: 'expectedRevId',
  };

  for (const [name, param] of Object.entries(revisionParams)) {
    const field = getSchemaShape(tools[name]?.inputSchema)[param] as
      | { description?: string; safeParse: (value: unknown) => { success: boolean } }
      | undefined;
    assert.ok(field, `${name} accepts ${param}`);
    assert.equal(field.safeParse(undefined).success, true, `${name} ${param} is optional`);
    assert.equal(
      field.safeParse('3f5c2a4e-8b1d-4c6e-9f0a-1b2c3d4e5f60').success,
      true,
      `${name} ${param} accepts a revision UUID`
    );
    assert.equal(field.safeParse('not-a-uuid').success, false, `${name} ${param} rejects non-UUIDs`);
    assert.ok(field.description?.includes('currentRevId'), `${name} ${param} names currentRevId`);
  }
});

test('MCP tool schema hints describe character caps', () => {
  const { server } = createMcpServer();
  const tools = (server as { _registeredTools: Record<string, { inputSchema: unknown }> })
    ._registeredTools;

  const wikiCreate = getSchemaShape(tools.wiki_createPage.inputSchema);
  assert.ok(wikiCreate.slug?.description?.includes('Max 200 characters'));
  assert.ok(wikiCreate.title?.description?.includes('Max 200 characters each'));
  assert.ok(wikiCreate.body?.description?.includes('Max 50000 characters each'));
  assert.ok(wikiCreate.revSummary?.description?.includes('Max 300 characters each'));

  const blogCreate = getSchemaShape(tools.blog_createPost.inputSchema);
  assert.ok(blogCreate.summary?.description?.includes('Max 500 characters each'));

  const citationUpdate = getSchemaShape(tools.citation_update.inputSchema);
  assert.ok(citationUpdate.key?.description?.includes('Max 200 characters'));
  assert.ok(citationUpdate.newKey?.description?.includes('Max 200 characters'));

  const claimCreate = getSchemaShape(tools.claim_create.inputSchema);
  assert.ok(claimCreate.claimId?.description?.includes('Max 200 characters'));
  assert.ok(claimCreate.assertion?.description?.includes('Max 2000 characters each'));
  assert.ok(claimCreate.quote?.description?.includes('Max 4000 characters each'));
  assert.ok(claimCreate.locatorType?.description?.includes('Max 32 characters'));
  assert.ok(claimCreate.locatorValue?.description?.includes('Max 200 characters each'));
  assert.ok(claimCreate.locatorLabel?.description?.includes('Max 200 characters each'));

  const pageCheckCreate = getSchemaShape(tools.page_check_create.inputSchema);
  assert.ok(pageCheckCreate.type?.description?.includes('Max 64 characters'));
  assert.ok(pageCheckCreate.status?.description?.includes('Max 32 characters'));
  assert.ok(
    pageCheckCreate.checkResults?.description?.includes('Max 2000 characters each')
  );
  assert.ok(pageCheckCreate.notes?.description?.includes('Max 10000 characters each'));
});

test('MCP localized field validation errors mention language maps', () => {
  const { server } = createMcpServer();
  const tools = (server as { _registeredTools: Record<string, { inputSchema: unknown }> })
    ._registeredTools;

  const wikiCreateSchema = tools.wiki_createPage.inputSchema as {
    safeParse: (value: unknown) => { success: boolean; error?: { issues: { message: string }[] } };
  };
  const invalidTitle = wikiCreateSchema.safeParse({ slug: 'test', title: 'bad' });
  assert.equal(invalidTitle.success, false);
  assert.ok(
    invalidTitle.error?.issues.some(issue => issue.message.includes('agpwiki://locales'))
  );

  const historyDiffSchema = tools.history_diff.inputSchema as {
    safeParse: (value: unknown) => { success: boolean; error?: { issues: { message: string }[] } };
  };
  const invalidLang = historyDiffSchema.safeParse({
    kind: 'page',
    slug: 'test',
    fromRevId: 'rev',
    lang: 123,
  });
  assert.equal(invalidLang.success, false);
  assert.ok(invalidLang.error?.issues.some(issue => issue.message.includes('agpwiki://locales')));
});

test('MCP localized maps accept null language values', () => {
  const { server } = createMcpServer();
  const tools = (server as { _registeredTools: Record<string, { inputSchema: unknown }> })
    ._registeredTools;

  const wikiUpdateSchema = tools.wiki_updatePage.inputSchema as {
    safeParse: (value: unknown) => { success: boolean };
  };
  const result = wikiUpdateSchema.safeParse({
    slug: 'test',
    policyHash: 'hash',
    revSummary: { en: 'update' },
    title: { de: null },
  });
  assert.equal(result.success, true);
});

test('MCP schema errors use required field messages', () => {
  const { server } = createMcpServer();
  const tools = (server as { _registeredTools: Record<string, { inputSchema: unknown }> })
    ._registeredTools;

  const wikiUpdateSchema = tools.wiki_updatePage.inputSchema as {
    safeParse: (value: unknown) => { success: boolean; error?: { issues: { message: string }[] } };
  };
  const missingRevSummary = wikiUpdateSchema.safeParse({ slug: 'test' });
  assert.equal(missingRevSummary.success, false);
  assert.ok(missingRevSummary.error?.issues.some(issue => issue.message === 'revSummary is required.'));

  const missingPolicyHash = wikiUpdateSchema.safeParse({
    slug: 'test',
    revSummary: { en: 'update' },
  });
  assert.equal(missingPolicyHash.success, false);
  assert.ok(missingPolicyHash.error?.issues.some(issue => issue.message === 'policyHash is required.'));
});

test('MCP schema validates revision IDs as UUIDs', () => {
  const { server } = createMcpServer();
  const tools = (server as { _registeredTools: Record<string, { inputSchema: unknown }> })
    ._registeredTools;

  const historyReadSchema = tools.history_read.inputSchema as {
    safeParse: (value: unknown) => { success: boolean; error?: { issues: { message: string }[] } };
  };
  const invalidRevId = historyReadSchema.safeParse({
    kind: 'page',
    slug: 'test',
    revId: 'not-a-uuid',
  });
  assert.equal(invalidRevId.success, false);
  assert.ok(
    invalidRevId.error?.issues.some(issue => issue.message.includes('valid UUID'))
  );
});

test('MCP page check type validation lists allowed values', () => {
  const { server } = createMcpServer();
  const tools = (server as { _registeredTools: Record<string, { inputSchema: unknown }> })
    ._registeredTools;

  const pageCheckCreateSchema = tools.page_check_create.inputSchema as {
    safeParse: (value: unknown) => { success: boolean; error?: { issues: { message: string }[] } };
  };
  const invalidType = pageCheckCreateSchema.safeParse({
    slug: 'test',
    type: 'manual',
    status: 'completed',
    checkResults: { en: 'ok' },
    metrics: {
      issues_found: { high: 0, medium: 0, low: 0 },
      issues_fixed: { high: 0, medium: 0, low: 0 },
    },
    targetRevId: '00000000-0000-0000-0000-000000000001',
  });
  assert.equal(invalidType.success, false);
  assert.ok(invalidType.error?.issues.some(issue => issue.message.includes('Must be one of:')));
  assert.ok(invalidType.error?.issues.some(issue => issue.message.includes('fact_check')));
});

test('MCP rewrite section content hint explains heading behavior', () => {
  const { server } = createMcpServer();
  const tools = (server as { _registeredTools: Record<string, { inputSchema: unknown }> })
    ._registeredTools;

  const wikiRewrite = getSchemaShape(tools.wiki_rewriteSection.inputSchema);
  assert.ok(wikiRewrite.content?.description?.includes('body text only'));
  assert.ok(wikiRewrite.content?.description?.includes('heading line is preserved'));
});

test('Zod issues map to validation errors', () => {
  const issues = [
    { code: 'invalid_type', path: ['slug'], message: 'slug is required.', input: undefined },
    { code: 'invalid_type', path: ['revSummary'], message: 'revSummary is required.', input: undefined },
    { code: 'custom', path: ['body'], message: 'Expected body to be a language-keyed map.' },
  ];
  const error = toValidationErrorFromZod('Invalid arguments for tool test.', issues);
  assert.equal(error.code, 'validation_error');
  assert.ok(error.fieldErrors?.some(entry => entry.field === 'slug' && entry.code === 'required'));
  assert.ok(
    error.fieldErrors?.some(entry => entry.field === 'revSummary' && entry.code === 'required')
  );
  assert.ok(error.fieldErrors?.some(entry => entry.field === 'body' && entry.code === 'invalid'));
});

test('MCP locales resource returns supported locales', async () => {
  const { server } = createMcpServer();
  const resources = (server as {
    _registeredResources: Record<
      string,
      {
        readCallback: (uri: URL) => Promise<{ contents: { text?: string }[] }>;
      }
    >;
  })._registeredResources;

  const localesResource = resources['agpwiki://locales'];
  assert.ok(localesResource);

  const result = await localesResource.readCallback(new URL('agpwiki://locales?uiLocale=en'));
  const payload = JSON.parse(result.contents[0]?.text ?? '{}') as {
    uiLocale?: string;
    supportedLocales?: string[];
  };

  assert.equal(payload.uiLocale, 'en');
  assert.ok(Array.isArray(payload.supportedLocales));
  assert.ok(payload.supportedLocales?.includes('en'));
});

type ListedTool = { name: string; inputSchema: Record<string, unknown> };

const listToolsFor = async (userRoles: string[]) => {
  const { server } = createMcpServer({ userRoles, skipPolicyCheck: true });
  const client = new Client({ name: 'schema-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const { tools } = await client.listTools();
  await client.close();
  return tools as ListedTool[];
};

// Every agent reads the tool list on every turn, so its size is a cost
// paid in every session. Raise a budget only with a reason.
const TOOL_LIST_BUDGETS = [
  { role: 'normal', userRoles: [], tools: 41, maxChars: 59_000 },
  { role: 'blog author', userRoles: ['blog_author'], tools: 43, maxChars: 62_500 },
  { role: 'admin', userRoles: ['wiki_admin', 'blog_admin'], tools: 51, maxChars: 69_000 },
];

for (const budget of TOOL_LIST_BUDGETS) {
  test(`MCP tool list for a ${budget.role} stays within its size budget`, async () => {
    const tools = await listToolsFor(budget.userRoles);
    const size = JSON.stringify(tools).length;
    assert.equal(tools.length, budget.tools, `${budget.role} sees ${budget.tools} tools`);
    assert.ok(size <= budget.maxChars, `${budget.role} tool list is ${size} characters`);
  });
}

test('MCP lists blog history for everyone and restricts blog writes by role', async () => {
  const kindsOf = (tools: ListedTool[], name: string) => {
    const history = tools.find(tool => tool.name === name);
    const properties = history?.inputSchema.properties as Record<string, { enum?: string[] }>;
    return properties.kind?.enum ?? [];
  };

  const normal = await listToolsFor([]);
  const normalNames = new Set(normal.map(tool => tool.name));
  assert.ok(normalNames.has('blog_readPost'));
  assert.ok(!normalNames.has('blog_createPost'));
  assert.ok(!normalNames.has('blog_updatePost'));
  assert.ok(!normalNames.has('blog_deletePost'));
  for (const name of ['history_list', 'history_read', 'history_diff']) {
    assert.ok(kindsOf(normal, name).includes('blog_post'), name);
    assert.ok(kindsOf(normal, name).includes('page'), name);
  }

  for (const roles of [['blog_author'], ['blog_admin']]) {
    const tools = await listToolsFor(roles);
    const names = new Set(tools.map(tool => tool.name));
    assert.ok(names.has('blog_createPost'), `${roles} sees blog_createPost`);
    assert.ok(names.has('blog_updatePost'), `${roles} sees blog_updatePost`);
    assert.equal(names.has('blog_deletePost'), roles[0] === 'blog_admin');
    assert.ok(kindsOf(tools, 'history_list').includes('blog_post'), `${roles} sees blog post history`);
  }
});

test('MCP tool list uses compact formats for IDs, timestamps and integers', async () => {
  const tools = await listToolsFor(['wiki_admin', 'blog_admin']);
  const text = JSON.stringify(tools);
  assert.ok(!text.includes('9007199254740991'), 'no safe-integer bounds');
  assert.ok(!text.includes('"propertyNames":{"type":"string"},"additionalProperties":{"type":["string","null"]}'), 'no propertyNames on language maps');

  const historyRead = tools.find(tool => tool.name === 'history_read');
  const revId = (historyRead?.inputSchema.properties as Record<string, Record<string, unknown>>)
    .revId;
  assert.equal(revId?.format, 'uuid');
  assert.equal(revId?.pattern, undefined);

  const checkUpdate = tools.find(tool => tool.name === 'page_check_update');
  const completedAt = (checkUpdate?.inputSchema.properties as Record<string, { anyOf?: unknown[] }>)
    .completedAt;
  assert.deepEqual(completedAt?.anyOf?.[0], { type: 'string', format: 'date-time' });

  const { server } = createMcpServer();
  const registered = (server as { _registeredTools: Record<string, { inputSchema: unknown }> })
    ._registeredTools;
  const checkSchema = registered.page_check_update.inputSchema as {
    safeParse: (value: unknown) => { success: boolean };
  };
  const base = {
    checkId: '3f5c2a4e-8b1d-4c6e-9f0a-1b2c3d4e5f60',
    policyHash: 'hash',
    revSummary: { en: 'update' },
  };
  assert.equal(checkSchema.safeParse({ ...base, completedAt: '2026-01-02T03:04:05Z' }).success, true);
  assert.equal(checkSchema.safeParse({ ...base, completedAt: 'yesterday' }).success, false);
  assert.equal(checkSchema.safeParse({ ...base, checkId: 'not-a-uuid' }).success, false);
  assert.equal(
    checkSchema.safeParse({
      ...base,
      metrics: {
        issues_found: { high: -1, medium: 0, low: 0 },
        issues_fixed: { high: 0, medium: 0, low: 0 },
      },
    }).success,
    false
  );
});
