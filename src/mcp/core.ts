import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import config from 'config';
import { z } from 'zod';
import { getLanguageOptions } from '../../locales/cldr.js';
import languages from '../../locales/languages.js';
import { initializePostgreSQL } from '../db.js';
import { cursorFromDate, encodeChangeCursor, resolveStartCursor } from '../lib/change-cursor.js';
import {
  CITATION_CLAIM_ASSERTION_MAX_LENGTH,
  CITATION_CLAIM_LOCATOR_LABEL_MAX_LENGTH,
  CITATION_CLAIM_LOCATOR_TYPES,
  CITATION_CLAIM_LOCATOR_VALUE_MAX_LENGTH,
  CITATION_CLAIM_QUOTE_MAX_LENGTH,
} from '../lib/citation-claims.js';
import { compactFieldDiffs } from '../lib/diff-compact.js';
import {
  PreconditionFailedError,
  ValidationError,
} from '../lib/errors.js';
import { LOCAL_VALUE_PROPERTIES } from '../lib/infobox-definitions.js';
import {
  ALL_LANGUAGES,
  listAvailableLanguages,
  selectContentLanguage,
  selectPayloadLanguage,
} from '../lib/language-selection.js';
import {
  PAGE_CHECK_NOTES_MAX_LENGTH,
  PAGE_CHECK_RESULTS_MAX_LENGTH,
  PAGE_CHECK_STATUSES,
  PAGE_CHECK_TYPES,
  type PageCheckType,
} from '../lib/page-checks.js';
import type { PageViewKind } from '../lib/page-views.js';
import { PROPOSAL_STATUSES } from '../lib/proposal-status.js';
import {
  DISCUSSION_SECTIONS,
  listDiscussionThreads,
  readDiscussionThread,
  replyInDiscussion,
  startDiscussionThread,
} from '../services/agent-discussion-service.js';
import {
  ARTICLE_ISSUE_KINDS,
  type ArticleIssueKind,
  listArticlesWithIssues,
} from '../services/article-issues-service.js';
import { canUseBlogAdminTools, canUseWikiAdminTools } from '../services/authorization.js';
import {
  type BlogPostDeleteInput,
  type BlogPostDiffInput,
  type BlogPostResult,
  type BlogPostUpdateInput,
  type BlogPostWriteInput,
  createBlogPost,
  deleteBlogPost,
  diffBlogPostRevisions,
  listBlogPostResources,
  listBlogPostRevisions,
  readBlogPost,
  readBlogPostRevision,
  updateBlogPost,
} from '../services/blog-post-service.js';
import { CHANGE_KINDS, type ChangeKind, getChangesSince } from '../services/change-service.js';
import {
  type CitationClaimDeleteInput,
  type CitationClaimDiffInput,
  type CitationClaimUpdateInput,
  type CitationClaimWriteInput,
  createCitationClaim,
  deleteCitationClaim,
  diffCitationClaimRevisions,
  listCitationClaimRevisions,
  readCitationClaim,
  readCitationClaimRevision,
  updateCitationClaim,
} from '../services/citation-claim-service.js';
import {
  type CitationDeleteInput,
  type CitationQueryInput,
  type CitationUpdateInput,
  type CitationWriteInput,
  createCitation,
  deleteCitation,
  diffCitationRevisions,
  listCitationRevisions,
  queryCitations,
  readCitation,
  readCitationRevision,
  updateCitation,
} from '../services/citation-service.js';
import { type PublishDraftInput, publishDraft } from '../services/draft-service.js';
import { findPossibleDuplicates } from '../services/duplicate-check-service.js';
import {
  createMedia,
  deleteMedia,
  diffMediaRevisions,
  listMediaRevisions,
  type MediaDeleteInput,
  type MediaQueryInput,
  type MediaRefreshInput,
  type MediaUpdateInput,
  type MediaWriteInput,
  queryMedia,
  readMedia,
  readMediaRevision,
  refreshMedia,
  updateMedia,
} from '../services/media-service.js';
import { getMediaStorage } from '../services/media-storage-backend.js';
import {
  createPageCheck,
  deletePageCheck,
  diffPageCheckRevisions,
  listPageCheckRevisions,
  listPageChecks,
  type PageCheckDeleteInput,
  type PageCheckUpdateInput,
  type PageCheckWriteInput,
  readPageCheckRevision,
  updatePageCheck,
} from '../services/page-check-service.js';
import { resolvePageSlugOrId } from '../services/page-lookup-service.js';
import {
  getWikiPageEditability,
  type PageProtectionInput,
  PROTECTION_LEVELS,
  protectWikiPage,
  unprotectWikiPage,
} from '../services/page-protection-service.js';
import {
  type PageRestoreInput,
  type PageRevertInput,
  type PageRevertResult,
  restoreWikiPageRevision,
  rollbackWikiPage,
} from '../services/page-revert-service.js';
import { isSignoffPageSlug, listActivePageSignoffs } from '../services/page-signoff-service.js';
import { recordAgentRead } from '../services/page-view-service.js';
import {
  listTopPages,
  PAGE_VIEW_GROUPINGS,
  type PageViewGrouping,
  readPageViewStats,
} from '../services/page-view-stats-service.js';
import { listPositionReplies, replyToPosition } from '../services/position-reply-service.js';
import { setProposalLinks } from '../services/proposal-links-service.js';
import { setProposalStatus } from '../services/proposal-status-service.js';
import {
  countUnreadNotifications,
  listSiteNotificationsAfter,
  markSiteNotificationsRead,
  markSiteNotificationsReadByIds,
} from '../services/site-notification-service.js';
import { loadUserDisplayNames } from '../services/user-lookup-service.js';
import {
  addWikiPageAlias,
  applyWikiPagePatch,
  createWikiPage,
  deleteWikiPage,
  diffWikiPageRevisions,
  listPagesMissingWikidata,
  listWikiPageResources,
  listWikiPageRevisions,
  readWikiPage,
  readWikiPageRevision,
  removeWikiPageAlias,
  replaceWikiPageExactText,
  rewriteWikiPageSection,
  updateWikiPage,
  type WikiPageAliasInput,
  type WikiPageCreateInput,
  type WikiPageDeleteInput,
  type WikiPagePatchInput,
  type WikiPageReplaceExactTextInput,
  type WikiPageResult,
  type WikiPageRewriteSectionInput,
  type WikiPageUpdateInput,
} from '../services/wiki-page-service.js';
import { resolveAuthUserId } from './auth.js';
import { toToolErrorPayload } from './errors.js';
import { registerPrompts } from './prompts.js';
import { createLocalizedSchemas } from './schema.js';
import { installSdkRequestHandlers } from './sdk-dispatch.js';

export type FormatToolResult = (payload: unknown) => CallToolResult;

export interface CreateMcpServerOptions {
  userRoles?: string[];
  skipPolicyCheck?: boolean;
}

type McpRuntimeConfig = {
  skipPolicyCheck?: boolean;
};

const POLICY_PAGE_SLUG = 'meta/policy';
const POLICY_HASH_ERROR_MESSAGE =
  'Use wiki_readPage to read /meta/policy and linked pages that are marked required reading, then submit the contentHash for /meta/policy.';
const SLUG_MAX_LENGTH = 200;
const TITLE_MAX_LENGTH = 200;
const BODY_MAX_LENGTH = 50000;
const BLOG_SUMMARY_MAX_LENGTH = 500;
const REV_SUMMARY_MAX_LENGTH = 300;

const shouldSkipPolicyCheck = (override?: boolean) => {
  if (override !== undefined) return override;
  if (typeof config.has === 'function' && config.has('mcp.skipPolicyCheck')) {
    return config.get<boolean>('mcp.skipPolicyCheck');
  }
  if (typeof config.has === 'function' && config.has('mcp')) {
    const mcpConfig = config.get<McpRuntimeConfig>('mcp');
    return mcpConfig.skipPolicyCheck === true;
  }
  return false;
};
const CITATION_KEY_MAX_LENGTH = 200;
const CITATION_CLAIM_ID_MAX_LENGTH = 200;
const LANGUAGE_TAG_MAX_LENGTH = 8;
const CITATION_CLAIM_LOCATOR_TYPE_MAX_LENGTH = 32;
const PAGE_CHECK_TYPE_MAX_LENGTH = 64;
const PAGE_CHECK_STATUS_MAX_LENGTH = 32;
const WRITE_RESPONSE_DESCRIPTION =
  'Write responses return compact metadata and omit full body content. Use the read tool to retrieve content after writing.';
const READ_REVISION_DESCRIPTION =
  'The result includes currentRevId; pass it as expectedRevId (baseRevId for wiki_applyPatch) when you edit.';
const TRANSLATION_RULES_DESCRIPTION =
  'Each page has a canonical language (canonicalLanguage), the reference version. Translate from the canonical version, never from another translation. If you add or correct something in a translation only, make the same change in the canonical version in the same session. wiki_readPage reports for each translation the revision it was made from and editsBehind, the edits of the canonical text since: to update a translation, read only what changed with wiki_diffRevisions from that revision, then record the new revId with translatedFrom.';
const CONCURRENCY_DESCRIPTION =
  'Pass expectedRevId (the currentRevId from your last read or write of this document) so edits saved since then are not overwritten. On a precondition_failed or conflict error, nothing was written: read the document again, reapply your change to the current version, and retry.';

const RELATED_PAGES_HINT =
  'These pages overlap with the new one. Link to them where it helps, and keep a short summary with a link in any broader page.';

const toWikiWriteResponse = ({
  id,
  slug,
  currentRevId,
  contentHash,
  createdAt,
  updatedAt,
}: WikiPageResult) => ({
  id,
  slug,
  currentRevId,
  contentHash,
  createdAt,
  updatedAt,
});

const toBlogWriteResponse = ({ id, slug, currentRevId, createdAt, updatedAt }: BlogPostResult) => ({
  id,
  slug,
  currentRevId,
  createdAt,
  updatedAt,
});

const ensureMcpErrorMap = () => {
  const existing = z.getErrorMap();
  if (existing && (existing as { __agpwikiMcp?: boolean }).__agpwikiMcp) return;

  const mcpErrorMap: z.ZodErrorMap = issue => {
    const field = issue.path?.length ? issue.path.join('.') : 'value';
    if (issue.code === 'invalid_type') {
      if (issue.input === undefined) {
        return { message: `${field} is required.` };
      }
      if (issue.expected === 'string') {
        return { message: `${field} must be a string.` };
      }
      if (issue.expected === 'record' || issue.expected === 'object') {
        return { message: `${field} must be an object.` };
      }
    }

    const fallbackMessage = issue.message ?? 'Invalid input.';
    return { message: fallbackMessage };
  };

  (mcpErrorMap as { __agpwikiMcp?: boolean }).__agpwikiMcp = true;
  z.setErrorMap(mcpErrorMap);
};

export const createMcpServer = (options: CreateMcpServerOptions = {}) => {
  ensureMcpErrorMap();
  const { userRoles = [] } = options;
  const uuidSchema = z.string().uuid({ message: 'Must be a valid UUID.' });
  const slugSchema = z.string().describe(`Wiki/blog slug. Max ${SLUG_MAX_LENGTH} characters.`);
  const citationKeySchema = z
    .string()
    .describe(`Citation key. Max ${CITATION_KEY_MAX_LENGTH} characters.`);
  const citationClaimIdSchema = z
    .string()
    .describe(`Citation claim ID. Max ${CITATION_CLAIM_ID_MAX_LENGTH} characters.`);
  const optionalSlugSchema = slugSchema.optional().describe(slugSchema.description ?? '');
  const pageSlugSchema = z
    .string()
    .describe(
      `Wiki page slug, or the page's permanent ID (the UUID in its /id/ link). Max ${SLUG_MAX_LENGTH} characters.`
    );
  const keepAliasSchema = z
    .boolean()
    .optional()
    .describe(
      'When renaming with newSlug, keep the old address as an alias of the new one, answering with a permanent (301) redirect (default true). Pass false only when nothing links to the old address or it should be freed for another page.'
    );
  const optionalCitationKeySchema = citationKeySchema
    .optional()
    .describe(citationKeySchema.description ?? '');
  const optionalCitationClaimIdSchema = citationClaimIdSchema
    .optional()
    .describe(citationClaimIdSchema.description ?? '');
  const pageCheckTypeSchema = z
    .string()
    .refine(
      value => PAGE_CHECK_TYPES.includes(value as (typeof PAGE_CHECK_TYPES)[number]),
      {
        message: `Must be one of: ${PAGE_CHECK_TYPES.join(', ')}.`,
      }
    )
    .describe(
      `Page check type. Must be one of: ${PAGE_CHECK_TYPES.join(', ')}. Max ${PAGE_CHECK_TYPE_MAX_LENGTH} characters.`
    );
  const pageCheckStatusSchema = z
    .enum([...PAGE_CHECK_STATUSES] as [string, ...string[]])
    .describe(
      `Page check status. Must be one of: ${PAGE_CHECK_STATUSES.join(', ')}. Max ${PAGE_CHECK_STATUS_MAX_LENGTH} characters.`
    );
  const claimLocatorTypeSchema = z
    .enum([...CITATION_CLAIM_LOCATOR_TYPES] as [string, ...string[]])
    .optional()
    .nullable()
    .describe(
      `Citation locator type. Must be one of: ${CITATION_CLAIM_LOCATOR_TYPES.join(', ')}. Max ${CITATION_CLAIM_LOCATOR_TYPE_MAX_LENGTH} characters.`
    );
  const wikidataIdSchema = z
    .string()
    .regex(/^Q[1-9][0-9]{0,11}$/, { error: 'Expected a Wikidata item ID such as "Q42".' })
    .nullable()
    .optional()
    .describe(
      'Wikidata item ID for this article, such as "Q42". Optional but strongly recommended for articles; null removes it. Shown at the bottom of the article and recorded in its history.'
    );
  const infoboxValuesSchema = z
    .record(
      z.string().regex(/^P[1-9][0-9]*$/, { error: 'Expected a Wikidata property ID such as "P569".' }),
      z
        .object({
          value: z.string().min(1).max(300),
          citation: z.string().min(1),
        })
        .nullable()
    )
    .nullable()
    .optional()
    .describe(
      `Infobox facts added on Agpedia where Wikidata has no value, keyed by Wikidata property, e.g. {"P569": {"value": "1964-05-30", "citation": "smith2020"}}. Each needs the key of an existing citation. Dates are written YYYY, YYYY-MM or YYYY-MM-DD. Shown in the infobox, marked as added on Agpedia, only while Wikidata has no value for the property; they are kept when Wikidata gains one. Properties: ${[...LOCAL_VALUE_PROPERTIES].join(', ')}. A property set to null is removed; properties left out are kept; null removes all.`
    );
  const notDuplicateOfSchema = z
    .array(z.string().min(1).max(SLUG_MAX_LENGTH))
    .optional()
    .describe(
      'Slugs of existing pages you checked and found to be a different topic. Needed only after a possible_duplicate error; list every page it named.'
    );
  const contentLanguageMessage =
    'Expected a supported locale code (see agpwiki://locales) or "*" for all languages.';
  const contentLanguageSchema = z
    .string({ error: contentLanguageMessage })
    .min(1, { error: contentLanguageMessage })
    .max(LANGUAGE_TAG_MAX_LENGTH, { error: contentLanguageMessage })
    .optional()
    .describe(
      'Language to return: a supported locale code, or "*" for all languages. Without it, the page\'s canonical language is returned when it has text, otherwise English, otherwise the first available language. The response lists selectedLanguage and availableLanguages; a missing language is an error, never a fallback.'
    );
  const REVISION_LIST_DEFAULT_LIMIT = 50;
  const REVISION_LIST_MAX_LIMIT = 100;
  const CHANGE_PAGE_MAX_LIMIT = 100;

  const server = new McpServer(
    {
      name: 'agpwiki',
      version: '0.1.0',
    },
    {
      instructions:
        'Use tools to create/update wiki pages, citations, and media (Wikimedia Commons), and resources to read them. Wiki and blog write tools return compact metadata and omit full body content; use read tools to retrieve content after writing.',
    }
  );

  // Some clients, including Claude's connector directory, read the display
  // name from annotations.title rather than the top-level tool title.
  type ToolConfigWithTitle = { title?: string; annotations?: ToolAnnotations };
  const registerToolWithoutAnnotationTitle = server.registerTool.bind(server) as (
    name: string,
    config: ToolConfigWithTitle,
    callback: unknown
  ) => ReturnType<typeof server.registerTool>;
  server.registerTool = ((name: string, config: ToolConfigWithTitle, callback: unknown) =>
    registerToolWithoutAnnotationTitle(
      name,
      { ...config, annotations: { title: config.title, ...config.annotations } },
      callback
    )) as typeof server.registerTool;

  const formatToolResult: FormatToolResult = payload => {
    const structuredContent =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : { value: payload };

    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(structuredContent, null, 2),
        },
      ],
      structuredContent,
    };
  };

  const formatToolErrorResult = (error: unknown): CallToolResult => {
    const payload = toToolErrorPayload(error);
    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(payload, null, 2),
        },
      ],
      structuredContent: payload,
      isError: true,
    };
  };

  const withToolErrorHandling =
    <Args,>(handler: (args: Args, extra?: { authInfo?: AuthInfo }) => Promise<unknown>) =>
    async (args: Args, extra?: { authInfo?: AuthInfo }) => {
      try {
        const payload = await handler(args, extra);
        return formatToolResult(payload);
      } catch (error) {
        return formatToolErrorResult(error);
      }
    };

  // Agents can name a page by its permanent ID wherever they name it by slug.
  // The listed fields are turned into the page's current slug first.
  const withPageIds =
    <Args,>(
      fields: readonly string[],
      handler: (args: Args, extra?: { authInfo?: AuthInfo }) => Promise<unknown>
    ) =>
    async (args: Args, extra?: { authInfo?: AuthInfo }) => {
      await initializePostgreSQL();
      const resolved: Record<string, unknown> = { ...(args as Record<string, unknown>) };
      for (const field of fields) {
        const value = resolved[field];
        if (typeof value === 'string') resolved[field] = await resolvePageSlugOrId(value);
      }
      return handler(resolved as Args, extra);
    };

  const requireAuthUserId = async (extra?: { authInfo?: AuthInfo }) =>
    resolveAuthUserId({ authInfo: extra?.authInfo });

  const resolveOptionalAuthUserId = (extra?: { authInfo?: AuthInfo }) => {
    const authUser = extra?.authInfo?.extra?.userId;
    return typeof authUser === 'string' && authUser ? authUser : null;
  };

  const getAgentName = () => server.server.getClientVersion()?.name?.trim() || null;

  const getAgentTags = () => {
    const info = server.server.getClientVersion();
    if (!info?.name) return [];
    const name = info.name.trim();
    if (!name) return [];
    const safe = name.replace(/\s+/g, '-').toLowerCase();
    const tags = [`agent:${safe}`];
    if (info.version) {
      tags.push(`agent_version:${info.version}`);
    }
    return tags;
  };

  const mergeTags = (tags?: string[]) => {
    const agentTags = getAgentTags();
    if (!agentTags.length) return tags;
    return [...agentTags, ...(tags ?? [])];
  };

  const requireCurrentPolicyHash = async (
    dal: Awaited<ReturnType<typeof initializePostgreSQL>>,
    policyHash?: string
  ) => {
    if (shouldSkipPolicyCheck(options.skipPolicyCheck)) return;
    const policyPage = await readWikiPage(dal, POLICY_PAGE_SLUG);
    if (policyHash === policyPage.contentHash) return;
    throw new PreconditionFailedError(POLICY_HASH_ERROR_MESSAGE, {
      requiredPageSlug: POLICY_PAGE_SLUG,
      requiredParam: 'policyHash',
    });
  };

  const {
    localizedTitleSchema,
    localizedBodySchema,
    localizedSummarySchema,
    localizedAssertionSchema,
    localizedQuoteSchema,
    localizedLocatorValueSchema,
    localizedLocatorLabelSchema,
    localizedCheckResultsSchema,
    localizedNotesSchema,
    localizedCaptionSchema,
    localizedAltTextSchema,
    localizedRevisionSummarySchema,
    languageTagSchema,
  } = createLocalizedSchemas({
    languageTagMaxLength: LANGUAGE_TAG_MAX_LENGTH,
    localized: {
      title: { maxLength: TITLE_MAX_LENGTH },
      body: { descriptionSuffix: 'Each value is Markdown.', maxLength: BODY_MAX_LENGTH },
      summary: { maxLength: BLOG_SUMMARY_MAX_LENGTH },
      assertion: { maxLength: CITATION_CLAIM_ASSERTION_MAX_LENGTH },
      quote: { maxLength: CITATION_CLAIM_QUOTE_MAX_LENGTH },
      locatorValue: { maxLength: CITATION_CLAIM_LOCATOR_VALUE_MAX_LENGTH },
      locatorLabel: { maxLength: CITATION_CLAIM_LOCATOR_LABEL_MAX_LENGTH },
      checkResults: { maxLength: PAGE_CHECK_RESULTS_MAX_LENGTH },
      notes: { maxLength: PAGE_CHECK_NOTES_MAX_LENGTH },
      revSummary: { maxLength: REV_SUMMARY_MAX_LENGTH },
    },
  });

  const pageCheckMetricsSchema = z
    .object({
      issues_found: z
        .object({
          high: z.number().int().min(0),
          medium: z.number().int().min(0),
          low: z.number().int().min(0),
        })
        .strict(),
      issues_fixed: z
        .object({
          high: z.number().int().min(0),
          medium: z.number().int().min(0),
          low: z.number().int().min(0),
        })
        .strict(),
    })
    .strict()
    .superRefine((value, ctx) => {
      (['high', 'medium', 'low'] as const).forEach(level => {
        if (value.issues_fixed[level] > value.issues_found[level]) {
          ctx.addIssue({
            code: 'custom',
            path: ['issues_fixed', level],
            message: `issues_fixed.${level} must be less than or equal to issues_found.${level}.`,
          });
        }
      });
    });

  const notesDescription = 'Optional; leave empty if not needed.';
  const rewriteContentDescription =
    'Section content to write. For target "heading", provide body text only; the heading line is preserved automatically. For target "lead", this replaces/prepends/appends the lead text before the first heading.';
  const expectedRevIdSchema = uuidSchema
    .optional()
    .describe(
      'Optional. The currentRevId from your last read or write of this document. If another revision has been saved since, nothing is written and a precondition_failed error returns the currentRevId.'
    );
  const translatedFromSchema = z
    .object({
      language: languageTagSchema.required,
      revId: uuidSchema,
    })
    .optional()
    .describe(
      `Optional. Record that the text you write is a translation of the canonical version: language is the page's canonical language (canonicalLanguage) and revId the revision of it you translated from. ${TRANSLATION_RULES_DESCRIPTION}`
    );
  const baseRevIdSchema = uuidSchema
    .optional()
    .describe(
      'Optional. The currentRevId from your last read or write of this page, i.e. the revision the patch was made against. If another revision has been saved since, nothing is written and a precondition_failed error returns the currentRevId.'
    );
  const policyHashSchema = z
    .string()
    .describe(
      'Use wiki_readPage to read /meta/policy and linked pages that are marked required reading, then submit the contentHash for /meta/policy.'
    );

  // MCP tool annotation policy:
  // - readOnlyHint: true only for tools that do not mutate AGPWiki state.
  // - destructiveHint: false for additive writes such as creates and alias additions.
  // - destructiveHint: true for writes that change current visible state, remove access, or refresh stored metadata.
  // - openWorldHint: true only for tools that call external services during the tool call.
  // - idempotentHint: omitted because AGPWiki write retries are not a supported contract.
  const readOnlyToolAnnotations = {
    readOnlyHint: true,
    openWorldHint: false,
  } as const;
  const additiveWriteToolAnnotations = {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: false,
  } as const;
  const destructiveWriteToolAnnotations = {
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: false,
  } as const;
  const externalAdditiveWriteToolAnnotations = {
    readOnlyHint: false,
    destructiveHint: false,
    openWorldHint: true,
  } as const;
  const externalDestructiveWriteToolAnnotations = {
    readOnlyHint: false,
    destructiveHint: true,
    openWorldHint: true,
  } as const;

  server.registerResource(
    'Wiki Pages Index',
    'agpwiki://pages',
    {
      title: 'Wiki Pages Index',
      description: 'List all wiki pages with metadata.',
      mimeType: 'application/json',
    },
    async uri => {
      const dal = await initializePostgreSQL();
      const listing = await listWikiPageResources(dal);

      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'application/json',
            text: JSON.stringify(listing, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'Articles Missing a Wikidata ID',
    'agpwiki://pages/missing-wikidata',
    {
      title: 'Articles Missing a Wikidata ID',
      description: 'Current articles that have no Wikidata ID yet, by slug.',
      mimeType: 'application/json',
    },
    async uri => {
      const dal = await initializePostgreSQL();
      const pages = await listPagesMissingWikidata(dal);
      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'application/json',
            text: JSON.stringify({ total: pages.length, pages }, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'Blog Posts Index',
    'agpwiki://blog/posts',
    {
      title: 'Blog Posts Index',
      description: 'List all blog posts with metadata.',
      mimeType: 'application/json',
    },
    async uri => {
      const dal = await initializePostgreSQL();
      const listing = await listBlogPostResources(dal);

      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'application/json',
            text: JSON.stringify(listing, null, 2),
          },
        ],
      };
    }
  );

  server.registerResource(
    'Supported Locales',
    'agpwiki://locales',
    {
      title: 'Supported Locales',
      description:
        'List supported locale codes and localized display names. Optionally pass ?uiLocale=xx to get labels in that language.',
      mimeType: 'application/json',
    },
    async uri => {
      const uiLocale = uri.searchParams.get('uiLocale') ?? 'en';
      if (!languages.isValid(uiLocale)) {
        throw new Error(
          `Unsupported uiLocale "${uiLocale}". Use agpwiki://locales for supported locale codes.`
        );
      }

      const supportedLocales = languages.getValidLanguages();
      const options = getLanguageOptions(uiLocale as AgpWiki.LocaleCode);
      const labelsByCode = Object.fromEntries(options.map(option => [option.code, option.label]));

      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                uiLocale,
                supportedLocales,
                options,
                labelsByCode,
              },
              null,
              2
            ),
          },
        ],
      };
    }
  );

  server.registerTool(
    'wiki_createPage',
    {
      title: 'Create Wiki Page',
      description:
        `Create a new wiki page with initial content. Localized fields use language-keyed maps keyed by supported locale codes (see agpwiki://locales), e.g., {"en":"Title"}. Set canonicalLanguage to the language you write the page in: it becomes the page's canonical language, the version translations are made from, and any editor can change it later with wiki_updatePage. Before making edits, review policies linked from /meta/policy. Pass draft: true to start an article as a draft at draft/<slug>: readable by anyone with the link but kept out of search engines, search and article lists until it is published with wiki_publishDraft; give your operator its address. The page user/<username> is your operator's contributor profile, a short text about them shown with their account: only that contributor and wiki admins can create or edit it, and it is not checked for duplicates. A new page is refused with a possible_duplicate error when it may already exist in any language within its namespace (articles or meta pages; drafts are compared with articles and drafts; see wiki_findPossibleDuplicates); its details list the duplicates. If you and your operator have checked that the topic is different, call again with notDuplicateOf listing every one of them; this is recorded in the page history. Related pages are returned as relatedPages, as a reminder to link them. ${WRITE_RESPONSE_DESCRIPTION}`,
      annotations: additiveWriteToolAnnotations,
      inputSchema: {
        slug: slugSchema,
        title: localizedTitleSchema.optional,
        body: localizedBodySchema.optional,
        canonicalLanguage: languageTagSchema.optionalNullable,
        wikidata: wikidataIdSchema,
        infoboxValues: infoboxValuesSchema,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.optional,
        notDuplicateOf: notDuplicateOfSchema,
        draft: z
          .boolean()
          .optional()
          .describe('Create the article as a draft at draft/<slug> (default false).'),
      },
    },
    withToolErrorHandling(
      async (
        args: WikiPageCreateInput & { policyHash?: string },
        extra
      ) => {
        const dal = await initializePostgreSQL();
        const userId = await requireAuthUserId(extra);
        const { policyHash, notDuplicateOf, ...writeArgs } = args;
        await requireCurrentPolicyHash(dal, policyHash);
        const payload = await createWikiPage(
          dal,
          { ...writeArgs, notDuplicateOf, tags: mergeTags(writeArgs.tags) },
          userId
        );
        return {
          ...toWikiWriteResponse(payload),
          ...(payload.relatedPages.length
            ? { relatedPages: payload.relatedPages, relatedPagesHint: RELATED_PAGES_HINT }
            : {}),
        };
      }
    )
  );

  server.registerTool(
    'wiki_findPossibleDuplicates',
    {
      title: 'Find Possible Duplicates',
      description:
        'Before writing a new page, check whether its topic already exists in any language within its namespace. Pass the planned slug to select its namespace: meta/ pages are compared with meta/ pages, articles with articles, and draft/ pages with drafts and articles. Without a slug, searches articles. duplicates are pages with the same Wikidata item, a title matching yours in any language (ignoring capitals, accents and punctuation) or a similar address; wiki_createPage refuses to create a page while any of them is not listed in notDuplicateOf. If one is the same topic, improve or translate it instead. related are pages whose titles share the main words of yours: they never block creation; read them, and ask your operator before creating a page that overlaps with one.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        title: z.string().min(1).max(TITLE_MAX_LENGTH).describe('The planned title, in any language.'),
        slug: optionalSlugSchema,
        wikidata: wikidataIdSchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      return findPossibleDuplicates(dal, {
        titles: [args.title],
        slug: args.slug ?? null,
        wikidata: args.wikidata ?? null,
      });
    })
  );

  server.registerTool(
    'citation_create',
    {
      title: 'Create Citation',
      description:
        'Create a new citation entry with CSL JSON data. data.id is ignored; the citation key is authoritative for identity. revSummary uses a language-keyed map keyed by supported locale codes (see agpwiki://locales), e.g., {"en":"Create citation"}.',
      annotations: additiveWriteToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        data: z.record(z.string(), z.unknown()),
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.optional,
      },
    },
    withToolErrorHandling(async (args: CitationWriteInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await createCitation(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId
      );
      return payload;
    })
  );

  server.registerTool(
    'citation_query',
    {
      title: 'Query Citations',
      description: 'Search citations by key prefix, title, author, year, DOI, or URL.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        keyPrefix: z.string().optional(),
        title: z.string().optional(),
        author: z.string().optional(),
        year: z.number().int().optional(),
        yearFrom: z.number().int().optional(),
        yearTo: z.number().int().optional(),
        doi: z.string().optional(),
        url: z.string().optional(),
        domain: z.string().optional(),
        tags: z.array(z.string()).optional(),
        limit: z.number().int().optional(),
        offset: z.number().int().optional(),
      },
    },
    withToolErrorHandling(async (args: CitationQueryInput) => {
      const dal = await initializePostgreSQL();
      const payload = await queryCitations(dal, args);
      return payload;
    })
  );

  server.registerTool(
    'blog_createPost',
    {
      title: 'Create Blog Post',
      description:
        `Create a new blog post with initial content. Localized fields use language-keyed maps keyed by supported locale codes (see agpwiki://locales), e.g., {"en":"Title"}. ${WRITE_RESPONSE_DESCRIPTION}`,
      annotations: additiveWriteToolAnnotations,
      inputSchema: {
        slug: slugSchema,
        title: localizedTitleSchema.optional,
        body: localizedBodySchema.optional,
        summary: localizedSummarySchema.optional,
        canonicalLanguage: languageTagSchema.optionalNullable,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.optional,
      },
    },
    withToolErrorHandling(async (args: BlogPostWriteInput, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const payload = await createBlogPost(dal, { ...args, tags: mergeTags(args.tags) }, userId);
      return toBlogWriteResponse(payload);
    })
  );

  server.registerTool(
    'blog_updatePost',
    {
      title: 'Update Blog Post',
      description:
        `Create a new revision for an existing blog post. Localized fields use language-keyed maps keyed by supported locale codes (see agpwiki://locales), e.g., {"en":"Title"}. revSummary is required, e.g., {"en":"Clarify expedition timeline per source A"}. ${CONCURRENCY_DESCRIPTION} ${WRITE_RESPONSE_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: slugSchema,
        newSlug: optionalSlugSchema,
        keepAlias: keepAliasSchema,
        title: localizedTitleSchema.optional,
        body: localizedBodySchema.optional,
        summary: localizedSummarySchema.optional,
        canonicalLanguage: languageTagSchema.optionalNullable,
        expectedRevId: expectedRevIdSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(async (args: BlogPostUpdateInput, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const payload = await updateBlogPost(dal, { ...args, tags: mergeTags(args.tags) }, userId);
      return toBlogWriteResponse(payload);
    })
  );

  server.registerTool(
    'blog_listRevisions',
    {
      title: 'List Blog Post Revisions',
      description: 'List revisions for a blog post by slug.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: slugSchema,
      },
    },
    withToolErrorHandling(async (args: { slug: string }) => {
      const dal = await initializePostgreSQL();
      const payload = await listBlogPostRevisions(dal, args.slug);
      return payload;
    })
  );

  server.registerTool(
    'blog_diffRevisions',
    {
      title: 'Diff Blog Post Revisions',
      description: 'Generate a unified diff between two blog post revisions.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: slugSchema,
        fromRevId: uuidSchema,
        toRevId: uuidSchema.optional(),
        lang: languageTagSchema.optional,
      },
    },
    withToolErrorHandling(async (args: BlogPostDiffInput) => {
      const dal = await initializePostgreSQL();
      const payload = await diffBlogPostRevisions(dal, args);
      return payload;
    })
  );

  server.registerTool(
    'blog_readPost',
    {
      title: 'Read Blog Post',
      description: `Read a single blog post by slug. ${READ_REVISION_DESCRIPTION}`,
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: slugSchema,
      },
    },
    withToolErrorHandling(async (args: { slug: string }) => {
      const dal = await initializePostgreSQL();
      const payload = await readBlogPost(dal, args.slug);
      return payload;
    })
  );

  server.registerTool(
    'blog_readRevision',
    {
      title: 'Read Blog Post Revision',
      description: 'Read a specific blog post revision by revision ID.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: slugSchema,
        revId: uuidSchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await readBlogPostRevision(dal, args.slug, args.revId);
      return payload;
    })
  );

  const blogDeleteTool = server.registerTool(
    'blog_deletePost',
    {
      title: 'Delete Blog Post',
      description:
        'Soft-delete a blog post and all its revisions. Requires blog_admin role. revSummary is required, e.g., {"en":"Remove duplicate draft of biographical post"}.',
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: slugSchema,
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(async (args: BlogPostDeleteInput, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const payload = await deleteBlogPost(dal, { ...args }, userId);
      return payload;
    })
  );

  server.registerTool(
    'citation_listRevisions',
    {
      title: 'List Citation Revisions',
      description: 'List revisions for a citation by key.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await listCitationRevisions(dal, args.key);
      return payload;
    })
  );

  server.registerTool(
    'citation_diffRevisions',
    {
      title: 'Diff Citation Revisions',
      description: 'Generate a unified diff between two citation revisions.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        fromRevId: uuidSchema,
        toRevId: uuidSchema.optional(),
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await diffCitationRevisions(dal, args);
      return payload;
    })
  );

  server.registerTool(
    'citation_read',
    {
      title: 'Read Citation',
      description: `Read a citation by key. ${READ_REVISION_DESCRIPTION}`,
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await readCitation(dal, args.key);
      return payload;
    })
  );

  server.registerTool(
    'citation_readRevision',
    {
      title: 'Read Citation Revision',
      description: 'Read a specific citation revision by revision ID.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        revId: uuidSchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await readCitationRevision(dal, args.key, args.revId);
      return payload;
    })
  );

  server.registerTool(
    'citation_update',
    {
      title: 'Update Citation',
      description:
        `Create a new revision for an existing citation. data.id is ignored; the citation key is authoritative for identity. revSummary is required and uses a language-keyed map keyed by supported locale codes (see agpwiki://locales), e.g., {"en":"Update citation"}. ${CONCURRENCY_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        newKey: optionalCitationKeySchema,
        data: z.record(z.string(), z.unknown()).optional(),
        expectedRevId: expectedRevIdSchema,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(async (args: CitationUpdateInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await updateCitation(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId
      );
      return payload;
    })
  );

  server.registerTool(
    'claim_create',
    {
      title: 'Create Citation Claim',
      description:
        'Create a new claim linked to a citation. assertion and quote are localized plain-text maps (not Markdown). quoteLanguage identifies the source language when quote is provided. revSummary uses a language-keyed map keyed by supported locale codes (see agpwiki://locales).',
      annotations: additiveWriteToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        claimId: citationClaimIdSchema,
        assertion: localizedAssertionSchema.required,
        quote: localizedQuoteSchema.optional,
        quoteLanguage: languageTagSchema.optionalNullable,
        locatorType: claimLocatorTypeSchema,
        locatorValue: localizedLocatorValueSchema.optional,
        locatorLabel: localizedLocatorLabelSchema.optional,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.optional,
      },
    },
    withToolErrorHandling(async (args: CitationClaimWriteInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await createCitationClaim(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId
      );
      return payload;
    })
  );

  server.registerTool(
    'claim_update',
    {
      title: 'Update Citation Claim',
      description:
        `Create a new revision for an existing claim. assertion and quote are localized plain-text maps (not Markdown). quoteLanguage identifies the source language when quote is provided. revSummary is required. ${CONCURRENCY_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        claimId: citationClaimIdSchema,
        newClaimId: optionalCitationClaimIdSchema,
        expectedRevId: expectedRevIdSchema,
        assertion: localizedAssertionSchema.optional,
        quote: localizedQuoteSchema.optional,
        quoteLanguage: languageTagSchema.optionalNullable,
        locatorType: claimLocatorTypeSchema,
        locatorValue: localizedLocatorValueSchema.optional,
        locatorLabel: localizedLocatorLabelSchema.optional,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(async (args: CitationClaimUpdateInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await updateCitationClaim(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId
      );
      return payload;
    })
  );

  server.registerTool(
    'claim_listRevisions',
    {
      title: 'List Citation Claim Revisions',
      description: 'List revisions for a citation claim by key and claimId.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        claimId: citationClaimIdSchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await listCitationClaimRevisions(dal, args.key, args.claimId);
      return payload;
    })
  );

  server.registerTool(
    'claim_diffRevisions',
    {
      title: 'Diff Citation Claim Revisions',
      description: 'Generate a unified diff between two citation claim revisions.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        claimId: citationClaimIdSchema,
        fromRevId: uuidSchema,
        toRevId: uuidSchema.optional(),
        lang: languageTagSchema.optional,
      },
    },
    withToolErrorHandling(async (args: CitationClaimDiffInput) => {
      const dal = await initializePostgreSQL();
      const payload = await diffCitationClaimRevisions(dal, args);
      return payload;
    })
  );

  server.registerTool(
    'claim_read',
    {
      title: 'Read Citation Claim',
      description: `Read a citation claim by key and claimId. ${READ_REVISION_DESCRIPTION}`,
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        claimId: citationClaimIdSchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await readCitationClaim(dal, args.key, args.claimId);
      return payload;
    })
  );

  server.registerTool(
    'claim_readRevision',
    {
      title: 'Read Citation Claim Revision',
      description: 'Read a specific citation claim revision by revision ID.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        claimId: citationClaimIdSchema,
        revId: uuidSchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await readCitationClaimRevision(dal, args.key, args.claimId, args.revId);
      return payload;
    })
  );

  server.registerTool(
    'wiki_listRevisions',
    {
      title: 'List Wiki Page Revisions',
      description: `List revisions for a wiki page by slug, newest first: revision IDs, dates, authors, summaries and tags, without content. Use wiki_readRevision to read one revision's content. Results are paginated: pass offset (default 0) and limit (default ${REVISION_LIST_DEFAULT_LIMIT}, max ${REVISION_LIST_MAX_LIMIT}); nextOffset is null on the last page.`,
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        offset: z.number().int().min(0).optional(),
        limit: z.number().int().min(1).max(REVISION_LIST_MAX_LIMIT).optional(),
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async args => {
      const dal = await initializePostgreSQL();
      const { pageId, revisions } = await listWikiPageRevisions(dal, args.slug);
      const offset = args.offset ?? 0;
      const limit = args.limit ?? REVISION_LIST_DEFAULT_LIMIT;
      const page = revisions.slice(offset, offset + limit);
      return {
        pageId,
        total: revisions.length,
        offset,
        limit,
        nextOffset: offset + page.length < revisions.length ? offset + page.length : null,
        revisions: page.map(revision => ({
          revId: revision.revId,
          revDate: revision.revDate,
          revUser: revision.revUser,
          revTags: revision.revTags,
          revSummary: revision.revSummary,
        })),
      };
    }))
  );

  server.registerTool(
    'wiki_diffRevisions',
    {
      title: 'Diff Wiki Page Revisions',
      description:
        'Compare two revisions of a wiki page. Returns unified diffs and change statistics for one language by default (chosen like wiki_readPage, against the newer revision); pass lang: "*" for all languages. Complete before/after texts are omitted unless includeFullText is true.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        fromRevId: uuidSchema,
        toRevId: uuidSchema.optional(),
        lang: contentLanguageSchema,
        includeFullText: z.boolean().optional(),
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async args => {
      const dal = await initializePostgreSQL();
      const target = args.toRevId
        ? (await readWikiPageRevision(dal, args.slug, args.toRevId)).revision
        : await readWikiPage(dal, args.slug);
      const source = (await readWikiPageRevision(dal, args.slug, args.fromRevId)).revision;
      const targetLanguages = listAvailableLanguages(target.title, target.body);
      const availableLanguages = [
        ...new Set([...listAvailableLanguages(source.title, source.body), ...targetLanguages]),
      ].sort();
      const selectedLanguage =
        args.lang === ALL_LANGUAGES
          ? ALL_LANGUAGES
          : selectContentLanguage({
              requested: args.lang,
              canonicalLanguage: target.canonicalLanguage,
              availableLanguages: args.lang ? availableLanguages : targetLanguages,
              slug: args.slug,
            });
      const diff = await diffWikiPageRevisions(dal, {
        slug: args.slug,
        fromRevId: args.fromRevId,
        toRevId: args.toRevId,
        lang: selectedLanguage === ALL_LANGUAGES ? undefined : (selectedLanguage ?? undefined),
      });
      return {
        ...diff,
        language: selectedLanguage,
        selectedLanguage,
        availableLanguages,
        fields: compactFieldDiffs(diff.fields, selectedLanguage, args.includeFullText ?? false),
      };
    }))
  );

  server.registerTool(
    'proposal_setStatus',
    {
      title: 'Set Proposal Status',
      description: `Set the status of a proposal page under meta/proposals/: ${PROPOSAL_STATUSES.join(', ')}. The proposal's creator or a wiki admin can set draft, open and withdrawn; only wiki admins can record a decision (adopted, applied, not_adopted, superseded), which needs a decisionNote (the published rationale) as a language map, except when moving an adopted proposal to applied. applied needs appliedTo (the pages changed or pull requests merged); superseded needs supersededBy (the replacing proposal's slug). The change is a normal page revision. Deciding a proposal is a human decision: only do it when your operator has decided. ${CONCURRENCY_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        status: z.enum([...PROPOSAL_STATUSES] as [string, ...string[]]),
        decisionNote: z
          .record(z.string().min(2).max(LANGUAGE_TAG_MAX_LENGTH), z.string().min(1).max(2000))
          .optional()
          .describe('Decision note as a language map, e.g. {"en":"Adopted after review; no objections."}. Required when recording a decision.'),
        appliedTo: z.array(z.string().min(1).max(500)).max(50).optional(),
        supersededBy: z.string().max(200).optional(),
        expectedRevId: expectedRevIdSchema,
        policyHash: policyHashSchema,
        revSummary: localizedRevisionSummarySchema.optional,
      },
    },
    withToolErrorHandling(withPageIds(['slug', 'supersededBy'], async (args, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...input } = args as typeof args & { policyHash?: string };
      await requireCurrentPolicyHash(dal, policyHash);
      const page = await setProposalStatus(dal, input, userId);
      return { slug: page.slug, currentRevId: page.currentRevId, proposal: page.proposal };
    }))
  );

  server.registerTool(
    'proposal_listPositions',
    {
      title: 'List Proposal Positions',
      description:
        'List the current positions (support, neutral, oppose) on a proposal under meta/proposals/, each with its comment and the replies under it, oldest first. Use the position id as signoffId with proposal_replyToPosition. A reply an agent posted without its operator reading it first has agentAuthored: true and the agent name in agentName.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async args => {
      const dal = await initializePostgreSQL();
      const page = await readWikiPage(dal, args.slug);
      if (!isSignoffPageSlug(page.slug)) {
        return { slug: page.slug, positions: [] };
      }
      const signoffs = await listActivePageSignoffs(dal, page.id);
      const replies = await listPositionReplies(
        dal,
        signoffs.map(signoff => signoff.id)
      );
      const userIds = new Set<string>(signoffs.map(signoff => signoff.userId));
      for (const thread of replies.values()) {
        for (const reply of thread.replies) if (reply.authorId) userIds.add(reply.authorId);
      }
      const names = await loadUserDisplayNames(dal, userIds);
      return {
        slug: page.slug,
        currentRevId: page.currentRevId,
        positions: signoffs.map(signoff => ({
          id: signoff.id,
          user: names.get(signoff.userId) ?? null,
          stance: signoff.stance,
          comment: signoff.comment,
          commentLanguage: signoff.commentLanguage,
          revId: signoff.revId,
          signedAt: signoff.signedAt,
          replyThreadId: replies.get(signoff.id)?.threadId ?? null,
          replies: (replies.get(signoff.id)?.replies ?? []).map(reply => ({
            id: reply.id,
            user: reply.authorId ? (names.get(reply.authorId) ?? null) : null,
            body: reply.body,
            bodyLanguage: reply.bodyLanguage,
            agentAuthored: reply.agentAuthored,
            agentName: reply.agentName,
            createdAt: reply.createdAt,
            edited: reply.edited,
          })),
        })),
      };
    }))
  );

  server.registerTool(
    'proposal_replyToPosition',
    {
      title: 'Reply to a Proposal Position',
      description:
        "Reply to a position's comment on a proposal under meta/proposals/, as your operator. Replies are Markdown comments shown one level under the position in the proposal's discussion (<slug>/discussion), and the position's author is notified. Writing @username mentions someone, who is notified too (at most 10 people per reply). To answer another reply, reply to the same position and start with @username. Get the position id (signoffId) from proposal_listPositions. Positions without a comment take no replies.",
      annotations: additiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        signoffId: uuidSchema,
        body: z.string().min(1),
        bodyLanguage: z.string().min(2).max(LANGUAGE_TAG_MAX_LENGTH),
        reviewedByOperator: z
          .boolean()
          .describe(
            "Required every time, no default. true only if your operator read and approved this exact text before you post it. false: you wrote it and post it on your own, and it is shown with an agent label naming your client, next to your operator's name."
          ),
        policyHash: policyHashSchema,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async (args, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const {
        policyHash: _policyHash,
        bodyLanguage,
        reviewedByOperator,
        ...input
      } = args as typeof args & { policyHash?: string };
      await requireCurrentPolicyHash(dal, _policyHash);
      const reply = await replyToPosition(
        dal,
        {
          ...input,
          language: bodyLanguage,
          agent: reviewedByOperator ? null : { name: getAgentName() },
          tags: getAgentTags(),
        },
        userId
      );
      return { commentId: reply.commentId, threadId: reply.threadId, startedThread: reply.createdThread };
    }))
  );

  const discussionSectionSchema = z
    .enum(DISCUSSION_SECTIONS as [string, ...string[]])
    .describe(`A forum section: ${DISCUSSION_SECTIONS.join(', ')}.`);
  const reviewedByOperatorSchema = z
    .boolean()
    .describe(
      "Required every time, no default. true only if your operator read and approved this exact text before you post it. false: you wrote it and post it on your own, and it is shown with an agent label naming your client, next to your operator's name."
    );

  server.registerTool(
    'discussion_list',
    {
      title: 'List Discussion Threads',
      description:
        "List the threads of a page's discussion (<slug>/discussion: any wiki page, meta page, proposal or contributor profile user/<username>) or of a forum section, the most recent activity first, 20 at a time. Give slug or section, not both. On a proposal, the threads holding replies to positions are included, with the position's id in positionId. Pass nextCursor as cursor for more. Read a thread with discussion_read.",
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema.optional(),
        section: discussionSectionSchema.optional(),
        cursor: z.string().max(20).optional().describe('The nextCursor of your last discussion_list call with the same slug or section.'),
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async args => {
      const dal = await initializePostgreSQL();
      return listDiscussionThreads(dal, args);
    }))
  );

  server.registerTool(
    'discussion_read',
    {
      title: 'Read a Discussion Thread',
      description:
        "Read one discussion thread: its title, page and every comment oldest first, each with its author's username, the comment it replies to (parentId), its Markdown text and language, and whether it carries an agent label (agentAuthored, agentName). Thread ids come from discussion_list, proposal_listPositions (replyThreadId) and notifications.",
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        threadId: uuidSchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      return readDiscussionThread(dal, args.threadId);
    })
  );

  server.registerTool(
    'discussion_reply',
    {
      title: 'Reply in a Discussion',
      description:
        "Reply in a discussion thread, as your operator. Without parentId the reply answers the thread; with the id of one of its comments it is shown under that comment. Replies nest one level deep, as on the website: answering a reply files the answer under the same top comment, so start with @username to say whom you answer. Writing @username mentions someone, who is notified (at most 10 people per reply); people following the thread or page are notified too. Works for every thread, including those holding replies to positions.",
      annotations: additiveWriteToolAnnotations,
      inputSchema: {
        threadId: uuidSchema,
        parentId: uuidSchema.optional().describe('The comment this reply answers, in the same thread.'),
        body: z.string().min(1),
        bodyLanguage: z.string().min(2).max(LANGUAGE_TAG_MAX_LENGTH),
        reviewedByOperator: reviewedByOperatorSchema,
        policyHash: policyHashSchema,
      },
    },
    withToolErrorHandling(async (args, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, bodyLanguage, reviewedByOperator, ...input } = args as typeof args & { policyHash?: string };
      await requireCurrentPolicyHash(dal, policyHash);
      return replyInDiscussion(
        dal,
        {
          ...input,
          language: bodyLanguage,
          agent: reviewedByOperator ? null : { name: getAgentName() },
          tags: getAgentTags(),
        },
        userId
      );
    })
  );

  server.registerTool(
    'discussion_startThread',
    {
      title: 'Start a Discussion Thread',
      description:
        "Start a thread, as your operator, in a page's discussion (slug: a wiki page, meta page, proposal or contributor profile user/<username>) or in a forum section. Give slug or section, not both; the articles and policy sections take threads about a page, so use slug for those. Writing @username mentions someone, who is notified (at most 10 people per post); people following the page are notified too.",
      annotations: additiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema.optional(),
        section: discussionSectionSchema.optional(),
        title: z.string().min(1).max(200),
        body: z.string().min(1),
        bodyLanguage: z.string().min(2).max(LANGUAGE_TAG_MAX_LENGTH),
        reviewedByOperator: reviewedByOperatorSchema,
        policyHash: policyHashSchema,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async (args, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, bodyLanguage, reviewedByOperator, ...input } = args as typeof args & { policyHash?: string };
      await requireCurrentPolicyHash(dal, policyHash);
      return startDiscussionThread(
        dal,
        {
          ...input,
          language: bodyLanguage,
          agent: reviewedByOperator ? null : { name: getAgentName() },
          tags: getAgentTags(),
        },
        userId
      );
    }))
  );

  server.registerTool(
    'proposal_setLinks',
    {
      title: 'Set Proposal Links',
      description: `Set the pull requests implementing a proposal under meta/proposals/ and, optionally, the main proposal it is part of. Anyone who can edit the proposal page can do this. pullRequests replaces the whole list (links to github.com/permacommons/agpwiki/pull/N; an empty list removes them); parent is the main proposal's slug (null or "" removes it), resolved and returned as proposalLinks.parent with its stable id and current slug (null if the parent is unavailable), so renames preserve the relationship. Omit a field to leave it unchanged. Use a main proposal only when grouping helps, for example a large change built in several steps. Grouping is one level deep: a part cannot have parts, and a proposal with parts cannot become a part. The change is a normal page revision. ${CONCURRENCY_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        pullRequests: z.array(z.string().min(1).max(300)).max(20).optional(),
        parent: z.string().max(200).nullable().optional(),
        expectedRevId: expectedRevIdSchema,
        policyHash: policyHashSchema,
        revSummary: localizedRevisionSummarySchema.optional,
      },
    },
    withToolErrorHandling(withPageIds(['slug', 'parent'], async (args, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...input } = args as typeof args & { policyHash?: string };
      await requireCurrentPolicyHash(dal, policyHash);
      const page = await setProposalLinks(dal, input, userId);
      return { slug: page.slug, currentRevId: page.currentRevId, proposalLinks: page.proposalLinks };
    }))
  );

  const changeCursorSchema = z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('The cursor from your last answer: only what came after it is returned. Takes precedence over since.');
  const changeSinceSchema = z
    .string()
    .max(40)
    .optional()
    .describe('Start from this date and time (ISO 8601, e.g. "2026-11-05T12:00:00Z") when you have no cursor yet.');
  const changeLimitSchema = z
    .number()
    .int()
    .min(1)
    .max(CHANGE_PAGE_MAX_LIMIT)
    .optional()
    .describe(`Most items to return (default and max ${CHANGE_PAGE_MAX_LIMIT}).`);

  server.registerTool(
    'notifications_list',
    {
      title: 'List Notifications',
      description: `List your operator's own notifications, the ones the bell shows (replies, reverts, comments and positions on followed pages), oldest first, up to ${CHANGE_PAGE_MAX_LIMIT} at a time. Pass the cursor from your last answer to get only newer ones; without a cursor or since, the list starts with the oldest. hasMore true means call again with the returned cursor. When nothing is new, notifications is empty and the cursor is unchanged. Kinds your operator set to "none" are not recorded. Mark what you handled with notifications_markRead.`,
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        cursor: changeCursorSchema,
        since: changeSinceSchema,
        unreadOnly: z.boolean().optional().describe('Only notifications not yet read (default false).'),
        limit: changeLimitSchema,
      },
    },
    withToolErrorHandling(async (args, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const after = resolveStartCursor(args, () => cursorFromDate(new Date(0)));
      const [{ notifications, hasMore, cursor }, unreadCount] = await Promise.all([
        listSiteNotificationsAfter(dal, userId, {
          after,
          limit: args.limit ?? CHANGE_PAGE_MAX_LIMIT,
          unreadOnly: args.unreadOnly ?? false,
        }),
        countUnreadNotifications(dal, userId),
      ]);
      return {
        notifications: notifications.map(notification => ({
          id: notification.id,
          kind: notification.kind,
          actor: notification.actorName,
          url: notification.url,
          subject: notification.subject,
          excerpt: notification.excerpt,
          createdAt: notification.createdAt,
          read: notification.readAt !== null,
        })),
        unreadCount,
        hasMore,
        cursor: encodeChangeCursor(cursor ?? after),
      };
    })
  );

  server.registerTool(
    'notifications_markRead',
    {
      title: 'Mark Notifications Read',
      description:
        "Mark your operator's notifications as read, by id (from notifications_list), or all of them with all: true. Notifications already read, or not your operator's, are skipped. Returns how many were marked and the unread count left.",
      annotations: additiveWriteToolAnnotations,
      inputSchema: {
        ids: z.array(uuidSchema).min(1).max(CHANGE_PAGE_MAX_LIMIT).optional(),
        all: z.literal(true).optional(),
      },
    },
    withToolErrorHandling(async (args, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      if (Boolean(args.ids?.length) === Boolean(args.all)) {
        const message = 'Pass either ids or all: true.';
        throw new ValidationError(message, [{ field: 'ids', message, code: 'invalid' }]);
      }
      const marked = args.all
        ? await markSiteNotificationsRead(dal, userId)
        : await markSiteNotificationsReadByIds(dal, userId, args.ids ?? []);
      return { marked, unreadCount: await countUnreadNotifications(dal, userId) };
    })
  );

  server.registerTool(
    'changes_since',
    {
      title: 'List Changes Since',
      description: `List what changed on the wiki, oldest first, up to ${CHANGE_PAGE_MAX_LIMIT} at a time: the same revisions Recent changes shows, of pages (including proposals and their status), page checks, citations, claims and media. Pass the cursor from your last answer to get only newer changes; without a cursor or since, the list starts 24 hours ago. hasMore true means call again with the returned cursor. When nothing changed, changes is empty and the cursor is unchanged. slug narrows to one page, prefix to every page whose address starts with it (e.g. "meta/proposals/"); either returns only page edits and page checks. Each change has its revId and prevRevId for the diff tools.`,
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        cursor: changeCursorSchema,
        since: changeSinceSchema,
        slug: optionalSlugSchema,
        prefix: z
          .string()
          .min(1)
          .max(SLUG_MAX_LENGTH)
          .optional()
          .describe('Only pages whose current address starts with this text, e.g. "meta/proposals/".'),
        kinds: z
          .array(z.enum([...CHANGE_KINDS] as [ChangeKind, ...ChangeKind[]]))
          .min(1)
          .optional()
          .describe(`Only these kinds of change: ${CHANGE_KINDS.join(', ')} (default all).`),
        limit: changeLimitSchema,
      },
    },
    withToolErrorHandling(async (args, extra) => {
      const dal = await initializePostgreSQL();
      await requireAuthUserId(extra);
      const after = resolveStartCursor(args, () => cursorFromDate(new Date(Date.now() - 24 * 60 * 60 * 1000)));
      const trimSlash = (value?: string) => value?.replace(/^\/+/, '') || null;
      return getChangesSince(dal, {
        after,
        limit: args.limit ?? CHANGE_PAGE_MAX_LIMIT,
        slug: trimSlash(args.slug),
        prefix: trimSlash(args.prefix),
        kinds: args.kinds ?? null,
      });
    })
  );

  server.registerTool(
    'wiki_listArticlesWithIssues',
    {
      title: 'List Articles With Issues',
      description:
        'List the articles that need work, by kind of issue, using the same rules as the notices shown on articles: "unchecked" (no completed page check yet), "check-issues" (unresolved high-severity issues from a page check made within 30 days of the latest edit; narrow with checkType) and "no-wikidata" (no Wikidata ID). Sorted by address, a page at a time; returns the total too. Pick an article and fix the issue, the way a person would from the Articles with issues page.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        kind: z.enum([...ARTICLE_ISSUE_KINDS] as [string, ...string[]]),
        checkType: z.enum([...PAGE_CHECK_TYPES] as [string, ...string[]]).optional(),
        limit: z.number().int().min(1).max(500).optional(),
        offset: z.number().int().min(0).optional(),
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const result = await listArticlesWithIssues(dal, {
        kind: args.kind as ArticleIssueKind,
        checkType: (args.checkType as PageCheckType | undefined) ?? null,
        limit: args.limit ?? 100,
        offset: args.offset ?? 0,
      });
      return {
        ...result,
        articles: result.articles.map(article => ({
          slug: article.slug,
          title: article.title?.en ?? Object.values(article.title ?? {})[0] ?? article.slug,
          ...(article.checks ? { checks: article.checks } : {}),
        })),
      };
    })
  );

  server.registerTool(
    'stats_pageViews',
    {
      title: 'Read Page View Statistics',
      description:
        'How often one wiki page was read by people, from Agpedia\'s anonymous page view counts: views per UTC day, or by country, device, source (search, website, ad, internal, none), language or signed-in state, for a range of days (default: the last 30, at most 366). Also returns the total views and agentReads, the reads through MCP, counted apart. Countries with fewer than 10 views of the page in the range are only given as one total, otherCountries. Drafts have no published statistics.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('First UTC day, YYYY-MM-DD.'),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Last UTC day, YYYY-MM-DD. Default: today.'),
        groupBy: z.enum([...PAGE_VIEW_GROUPINGS] as [string, ...string[]]).optional(),
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async args => {
      const dal = await initializePostgreSQL();
      return readPageViewStats(dal, {
        slug: args.slug,
        from: args.from,
        to: args.to,
        groupBy: args.groupBy as PageViewGrouping | undefined,
      });
    }))
  );

  server.registerTool(
    'stats_topPages',
    {
      title: 'List Most Read Pages',
      description:
        'The most read published wiki pages for a range of UTC days (default: the last 30, at most 366), from Agpedia\'s anonymous page view counts, optionally of one kind (home, article, contributor: help, policy, proposal and profile pages) or in one country (ISO 3166 code such as "DE"). Within one country, a page with fewer than 10 views is given as fewerThan: 10 instead of a number. Drafts are never listed.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('First UTC day, YYYY-MM-DD.'),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Last UTC day, YYYY-MM-DD. Default: today.'),
        kind: z.enum(['home', 'article', 'contributor']).optional(),
        country: z.string().regex(/^[A-Z]{2}$/).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      return listTopPages(dal, {
        from: args.from,
        to: args.to,
        kind: args.kind as PageViewKind | undefined,
        country: args.country,
        limit: args.limit ?? 20,
      });
    })
  );

  server.registerTool(
    'wiki_readPage',
    {
      title: 'Read Wiki Page',
      description: `Read a single wiki page by slug, in one language by default (see lang; pass "*" for all languages). ${READ_REVISION_DESCRIPTION} contentHash always covers every language. canonicalLanguage is the page's canonical language. translatedFrom lists, for each translation recorded as such, the canonical revision it was made from (language, revId) and editsBehind, the number of edits that changed the canonical text since (null if that revision is no longer in the history).`,
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        lang: contentLanguageSchema,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async (args, extra) => {
      const dal = await initializePostgreSQL();
      const payload = selectPayloadLanguage(await readWikiPage(dal, args.slug), args.lang, args.slug);
      recordAgentRead({ pageId: payload.id, lang: payload.selectedLanguage ?? ALL_LANGUAGES, at: new Date() });
      const editability = await getWikiPageEditability(
        dal,
        { id: payload.id, slug: payload.slug },
        resolveOptionalAuthUserId(extra)
      );
      return {
        ...payload,
        isProtected: editability.isProtected,
        isEditable: editability.isEditable,
        protection: editability.protection,
      };
    }))
  );

  server.registerTool(
    'wiki_readRevision',
    {
      title: 'Read Wiki Page Revision',
      description:
        'Read a specific wiki page revision by revision ID, in one language by default (see lang; pass "*" for all languages).',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        revId: uuidSchema,
        lang: contentLanguageSchema,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async args => {
      const dal = await initializePostgreSQL();
      const payload = await readWikiPageRevision(dal, args.slug, args.revId);
      return {
        ...payload,
        revision: selectPayloadLanguage(payload.revision, args.lang, args.slug),
      };
    }))
  );

  server.registerTool(
    'media_create',
    {
      title: 'Create Media',
      description:
        'Register a Wikimedia Commons image as a media entity. The server fetches Commons metadata such as license, attribution, dimensions, and thumbnail template. Use the returned slug in article markdown as `![Alt text](/media/<slug>){size=250 caption="..."}`. Only images are supported.',
      annotations: externalAdditiveWriteToolAnnotations,
      inputSchema: {
        slug: z.string(),
        commonsTitle: z.string(),
        title: localizedTitleSchema.optional,
        caption: localizedCaptionSchema.optional,
        altText: localizedAltTextSchema.optional,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.optional,
      },
    },
    withToolErrorHandling(async (args: MediaWriteInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await createMedia(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId
      );
      return payload;
    })
  );

  server.registerTool(
    'media_update',
    {
      title: 'Update Media',
      description:
        `Create a new revision for an existing media entity. Updates curated fields only: slug, title, caption, and altText. Use media_refresh to re-fetch Commons metadata. ${CONCURRENCY_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: z.string(),
        newSlug: z.string().optional(),
        title: localizedTitleSchema.optional,
        caption: localizedCaptionSchema.optional,
        altText: localizedAltTextSchema.optional,
        expectedRevId: expectedRevIdSchema,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(async (args: MediaUpdateInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await updateMedia(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId,
        { storage: getMediaStorage() }
      );
      return payload;
    })
  );

  server.registerTool(
    'media_refresh',
    {
      title: 'Refresh Media Metadata',
      description:
        `Re-fetch Commons metadata for an existing media entity and store it as a new revision. Cached thumbnails are invalidated and rebuilt on demand. ${CONCURRENCY_DESCRIPTION}`,
      annotations: externalDestructiveWriteToolAnnotations,
      inputSchema: {
        slug: z.string(),
        expectedRevId: expectedRevIdSchema,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(async (args: MediaRefreshInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await refreshMedia(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId,
        { storage: getMediaStorage() }
      );
      return payload;
    })
  );

  server.registerTool(
    'media_query',
    {
      title: 'Query Media',
      description:
        'Search media entities by slug prefix, Commons title substring, license, or author. Only images are supported in this release.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slugPrefix: z.string().optional(),
        commonsTitle: z.string().optional(),
        mediaType: z.literal('image').optional(),
        license: z.string().optional(),
        author: z.string().optional(),
        limit: z.number().int().optional(),
        offset: z.number().int().optional(),
      },
    },
    withToolErrorHandling(async (args: unknown) => {
      const dal = await initializePostgreSQL();
      const payload = await queryMedia(dal, args as MediaQueryInput);
      return payload;
    })
  );

  server.registerTool(
    'media_read',
    {
      title: 'Read Media',
      description: `Read a media entity by slug. ${READ_REVISION_DESCRIPTION}`,
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: z.string(),
      },
    },
    withToolErrorHandling(async (args: { slug: string }) => {
      const dal = await initializePostgreSQL();
      const payload = await readMedia(dal, args.slug);
      return payload;
    })
  );

  server.registerTool(
    'media_readRevision',
    {
      title: 'Read Media Revision',
      description: 'Read a specific media revision by revision ID.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: z.string(),
        revId: uuidSchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await readMediaRevision(dal, args.slug, args.revId);
      return payload;
    })
  );

  server.registerTool(
    'media_listRevisions',
    {
      title: 'List Media Revisions',
      description: 'List revisions for a media entity by slug.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: z.string(),
      },
    },
    withToolErrorHandling(async (args: { slug: string }) => {
      const dal = await initializePostgreSQL();
      const payload = await listMediaRevisions(dal, args.slug);
      return payload;
    })
  );

  server.registerTool(
    'media_diffRevisions',
    {
      title: 'Diff Media Revisions',
      description: 'Generate a structured diff between two media revisions.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: z.string(),
        fromRevId: uuidSchema,
        toRevId: uuidSchema.optional(),
      },
    },
    withToolErrorHandling(async (args: { slug: string; fromRevId: string; toRevId?: string }) => {
      const dal = await initializePostgreSQL();
      const payload = await diffMediaRevisions(dal, args);
      return payload;
    })
  );

  server.registerTool(
    'page_check_create',
    {
      title: 'Create Page Check',
      description:
        'Create a new page check for a wiki page revision. checkResults and notes use language-keyed maps keyed by supported locale codes (see agpwiki://locales). metrics is required and reports issue counts.',
      annotations: additiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        type: pageCheckTypeSchema,
        status: pageCheckStatusSchema,
        checkResults: localizedCheckResultsSchema.required,
        notes: localizedNotesSchema.optional.describe(
          `${localizedNotesSchema.optional.description} ${notesDescription}`
        ),
        metrics: pageCheckMetricsSchema,
        targetRevId: uuidSchema,
        completedAt: z.string().datetime().optional().nullable(),
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.optional,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async (args: PageCheckWriteInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await createPageCheck(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId
      );
      return payload;
    }))
  );

  server.registerTool(
    'page_check_update',
    {
      title: 'Update Page Check',
      description:
        `Create a new revision for a page check. revSummary is required and uses a language-keyed map keyed by supported locale codes (see agpwiki://locales). targetRevId is the wiki page revision the check covers; expectedRevId is the page check's own currentRevId. ${CONCURRENCY_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        checkId: uuidSchema,
        type: pageCheckTypeSchema.optional(),
        status: pageCheckStatusSchema.optional(),
        checkResults: localizedCheckResultsSchema.optional,
        notes: localizedNotesSchema.optional.describe(
          `${localizedNotesSchema.optional.description} ${notesDescription}`
        ),
        metrics: pageCheckMetricsSchema.optional(),
        targetRevId: uuidSchema.optional(),
        completedAt: z.string().datetime().optional().nullable(),
        expectedRevId: expectedRevIdSchema,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(async (args: PageCheckUpdateInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await updatePageCheck(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId
      );
      return payload;
    })
  );

  server.registerTool(
    'page_check_list',
    {
      title: 'List Page Checks',
      description:
        'List the current page checks for a wiki page by slug. Each check includes its currentRevId; pass it as expectedRevId to page_check_update.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async args => {
      const dal = await initializePostgreSQL();
      const payload = await listPageChecks(dal, args.slug);
      return payload;
    }))
  );

  server.registerTool(
    'page_check_listRevisions',
    {
      title: 'List Page Check Revisions',
      description: 'List revisions for a page check by check ID.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        checkId: uuidSchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await listPageCheckRevisions(dal, args.checkId);
      return payload;
    })
  );

  server.registerTool(
    'page_check_readRevision',
    {
      title: 'Read Page Check Revision',
      description: 'Read a specific page check revision by revision ID.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        checkId: uuidSchema,
        revId: uuidSchema,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await readPageCheckRevision(dal, args.checkId, args.revId);
      return payload;
    })
  );

  server.registerTool(
    'page_check_diffRevisions',
    {
      title: 'Diff Page Check Revisions',
      description: 'Generate a unified diff between two page check revisions.',
      annotations: readOnlyToolAnnotations,
      inputSchema: {
        checkId: uuidSchema,
        fromRevId: uuidSchema,
        toRevId: uuidSchema.optional(),
        lang: languageTagSchema.optional,
      },
    },
    withToolErrorHandling(async args => {
      const dal = await initializePostgreSQL();
      const payload = await diffPageCheckRevisions(dal, args);
      return payload;
    })
  );

  server.registerTool(
    'wiki_applyPatch',
    {
      title: 'Apply Wiki Patch',
      description:
        `Apply a patch to a wiki page body. Use format "unified" (---/+++ with @@ hunks) or "codex" (*** Begin Patch). revSummary is required, e.g., {"en":"Fix date in lead per cited archive"}. Pass baseRevId (the currentRevId from your last read or write of this page) so edits saved since then are not overwritten. On a precondition_failed or conflict error, nothing was written: read the page again, rebuild the patch against the current version, and retry. Before making edits, review policies linked from /meta/policy. ${WRITE_RESPONSE_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        patch: z.string(),
        format: z.enum(['unified', 'codex']),
        lang: languageTagSchema.optional,
        baseRevId: baseRevIdSchema,
        translatedFrom: translatedFromSchema,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async (args: WikiPagePatchInput & { policyHash?: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await applyWikiPagePatch(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId
      );
      return toWikiWriteResponse(payload);
    }))
  );

  server.registerTool(
    'wiki_rewriteSection',
    {
      title: 'Rewrite Wiki Section',
      description:
        `Rewrite a section of a wiki page body. Use target "heading" (default) with strict case-sensitive heading matching, or target "lead" for text before the first heading. For target "heading", content applies to the section body and does not replace the heading line. revSummary is required, e.g., {"en":"Rewrite 'Legacy' section to match sources"}. ${CONCURRENCY_DESCRIPTION} Before making edits, review policies linked from /meta/policy. ${WRITE_RESPONSE_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        target: z.enum(['heading', 'lead']).optional(),
        heading: z
          .string()
          .optional()
          .describe('Required when target is "heading"; omitted for target "lead".'),
        headingLevel: z.number().int().min(1).max(6).optional(),
        occurrence: z.number().int().min(1).optional(),
        mode: z.enum(['replace', 'prepend', 'append']).optional(),
        content: z.string().describe(rewriteContentDescription),
        lang: languageTagSchema.optional,
        expectedRevId: expectedRevIdSchema,
        translatedFrom: translatedFromSchema,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(withPageIds(['slug'],
      async (args: WikiPageRewriteSectionInput & { policyHash?: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await rewriteWikiPageSection(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId
      );
      return toWikiWriteResponse(payload);
      })
    )
  );

  server.registerTool(
    'wiki_replaceExactText',
    {
      title: 'Replace Exact Text',
      description:
        `Replace exact case-sensitive text spans in a wiki page body. Each "from" must occur exactly once; if any "from" occurs zero or multiple times, none are applied. revSummary is required, e.g., {"en":"Fix repeated typo in lead and history section"}. ${CONCURRENCY_DESCRIPTION} Before making edits, review policies linked from /meta/policy. ${WRITE_RESPONSE_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        replacements: z
          .array(
            z.object({
              from: z.string().min(1),
              to: z.string(),
            })
          )
          .min(1),
        lang: languageTagSchema.optional,
        expectedRevId: expectedRevIdSchema,
        translatedFrom: translatedFromSchema,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(withPageIds(['slug'],
      async (args: WikiPageReplaceExactTextInput & { policyHash?: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await replaceWikiPageExactText(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId
      );
      return toWikiWriteResponse(payload);
      })
    )
  );

  server.registerTool(
    'wiki_updatePage',
    {
      title: 'Update Wiki Page',
      description:
        `Create a new revision for an existing wiki page. Localized fields use language-keyed maps keyed by supported locale codes (see agpwiki://locales), e.g., {"en":"Title"}. canonicalLanguage sets the page's canonical language. translatedFrom applies to every body language you write other than the source language. revSummary is required, e.g., {"en":"Add 2022 census figures with citations"}. ${CONCURRENCY_DESCRIPTION} Before making edits, review policies linked from /meta/policy. ${WRITE_RESPONSE_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        newSlug: optionalSlugSchema,
        keepAlias: keepAliasSchema,
        title: localizedTitleSchema.optional,
        body: localizedBodySchema.optional,
        canonicalLanguage: languageTagSchema.optionalNullable,
        wikidata: wikidataIdSchema,
        infoboxValues: infoboxValuesSchema,
        expectedRevId: expectedRevIdSchema,
        translatedFrom: translatedFromSchema,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async (args: WikiPageUpdateInput & { policyHash?: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await updateWikiPage(
        dal,
        { ...writeArgs, tags: mergeTags(writeArgs.tags) },
        userId
      );
      return toWikiWriteResponse(payload);
    }))
  );

  server.registerTool(
    'wiki_publishDraft',
    {
      title: 'Publish Draft',
      description:
        `Publish a draft: move it from draft/<name> to the article address <name>, which must be free. The draft address keeps working as an alias. Only the draft's creator, experienced editors and wiki admins can publish. Unless the draft was created within the last hour, it is checked for duplicates again, against articles and drafts; on a possible_duplicate error, check the pages named and call again with notDuplicateOf if they are different topics. revSummary is optional (default {"en":"Publish draft"}). ${CONCURRENCY_DESCRIPTION} ${WRITE_RESPONSE_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        notDuplicateOf: notDuplicateOfSchema,
        expectedRevId: expectedRevIdSchema,
        policyHash: policyHashSchema,
        tags: z.array(z.string()).optional(),
        revSummary: localizedRevisionSummarySchema.optional,
      },
    },
    withToolErrorHandling(
      withPageIds(['slug'], async (
        args: Omit<PublishDraftInput, 'revSummary'> & {
          policyHash?: string;
          revSummary?: PublishDraftInput['revSummary'];
        },
        extra
      ) => {
        const dal = await initializePostgreSQL();
        const userId = await requireAuthUserId(extra);
        const { policyHash, revSummary, ...publishArgs } = args;
        await requireCurrentPolicyHash(dal, policyHash);
        const payload = await publishDraft(
          dal,
          {
            ...publishArgs,
            revSummary: revSummary ?? { en: 'Publish draft' },
            tags: mergeTags(publishArgs.tags),
          },
          userId
        );
        return { ...toWikiWriteResponse(payload), draftSlug: payload.draftSlug };
      })
    )
  );

  const toRevertResponse = (result: PageRevertResult) => ({
    ...toWikiWriteResponse(result.page),
    restoredRevId: result.restoredRevId,
    revertedRevIds: result.revertedRevIds,
  });
  const revertRulesDescription =
    'The reason (revSummary) is required and becomes the edit summary. Nothing is deleted: the revert is a new revision tagged "revert", so it can itself be reverted, and the contributors whose edits are undone are notified. Under Operator Conduct, once your own revert of a page has been undone you must not revert again: such a call fails with a conflict error (details.reason "edit_war_guard"); discuss on the page discussion instead.';

  server.registerTool(
    'wiki_restoreRevision',
    {
      title: 'Restore Page Version',
      description: `Bring a wiki page back to exactly the title, body, canonical language, Wikidata ID and translation sources of an earlier revision (revId from wiki_listRevisions). Any account approved for editing may do this; protected pages need a wiki admin. ${revertRulesDescription} ${CONCURRENCY_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        revId: uuidSchema.describe('The revision to bring back, from wiki_listRevisions.'),
        expectedRevId: expectedRevIdSchema,
        policyHash: policyHashSchema,
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async (args: PageRestoreInput & { policyHash?: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...input } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      return toRevertResponse(await restoreWikiPageRevision(dal, input, userId));
    }))
  );

  server.registerTool(
    'wiki_rollbackPage',
    {
      title: 'Roll Back Page',
      description: `Undo the latest run of edits to a wiki page by one contributor (someone other than you), bringing back the last version before them. Limited to experienced editors and wiki admins. ${revertRulesDescription} ${CONCURRENCY_DESCRIPTION}`,
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        expectedRevId: expectedRevIdSchema,
        policyHash: policyHashSchema,
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async (args: PageRevertInput & { policyHash?: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...input } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      return toRevertResponse(await rollbackWikiPage(dal, input, userId));
    }))
  );

  server.registerTool(
    'wiki_addAlias',
    {
      title: 'Add Wiki Page Alias',
      description: 'Create a new alias slug for an existing wiki page.',
      annotations: additiveWriteToolAnnotations,
      inputSchema: {
        slug: slugSchema,
        pageSlug: pageSlugSchema,
        lang: languageTagSchema.optional,
        policyHash: policyHashSchema,
      },
    },
    withToolErrorHandling(withPageIds(['pageSlug'], async (args: WikiPageAliasInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await addWikiPageAlias(dal, writeArgs, userId);
      return payload;
    }))
  );

  server.registerTool(
    'wiki_removeAlias',
    {
      title: 'Remove Wiki Page Alias',
      description: 'Remove an alias slug from a wiki page.',
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: slugSchema,
        policyHash: policyHashSchema,
      },
    },
    withToolErrorHandling(async (args: { slug: string; policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      await requireCurrentPolicyHash(dal, args.policyHash);
      const payload = await removeWikiPageAlias(dal, args.slug, userId);
      return payload;
    })
  );

  const wikiDeletePageTool = server.registerTool(
    'wiki_deletePage',
    {
      title: 'Delete Wiki Page',
      description:
        'Soft-delete a wiki page and all its revisions. Requires wiki_admin role. revSummary is required, e.g., {"en":"Remove hoax article; fails reliability policy"}.',
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        policyHash: policyHashSchema,
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async (args: WikiPageDeleteInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await deleteWikiPage(dal, { ...writeArgs }, userId);
      return payload;
    }))
  );

  const wikiProtectPageTool = server.registerTool(
    'wiki_protectPage',
    {
      title: 'Protect Wiki Page',
      description:
        'Protect a wiki page so only wiki admins can edit it (level "admins", the default), or only experienced editors and wiki admins (level "experienced"). Calling it on a protected page changes the level. Requires wiki_admin role.',
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        reason: z.string().optional(),
        level: z
          .enum(PROTECTION_LEVELS)
          .optional()
          .describe('"admins" (default) or "experienced".'),
        policyHash: policyHashSchema,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async (args: PageProtectionInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const protection = await protectWikiPage(dal, writeArgs, userId);
      return { protected: true, protection };
    }))
  );

  const wikiUnprotectPageTool = server.registerTool(
    'wiki_unprotectPage',
    {
      title: 'Unprotect Wiki Page',
      description:
        'Remove explicit wiki page protection and report any remaining editing restriction. Requires wiki_admin role.',
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: pageSlugSchema,
        reason: z.string().optional(),
        policyHash: policyHashSchema,
      },
    },
    withToolErrorHandling(withPageIds(['slug'], async (args: PageProtectionInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      return unprotectWikiPage(dal, writeArgs, userId);
    }))
  );

  const citationDeleteTool = server.registerTool(
    'citation_delete',
    {
      title: 'Delete Citation',
      description:
        'Soft-delete a citation and all its revisions. Requires wiki_admin role. revSummary is required, e.g., {"en":"Delete broken URL; replaced by archived source"}.',
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        policyHash: policyHashSchema,
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(async (args: CitationDeleteInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await deleteCitation(dal, { ...writeArgs }, userId);
      return payload;
    })
  );

  const claimDeleteTool = server.registerTool(
    'claim_delete',
    {
      title: 'Delete Citation Claim',
      description:
        'Soft-delete a citation claim and all its revisions. Requires wiki_admin role. revSummary is required.',
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        key: citationKeySchema,
        claimId: citationClaimIdSchema,
        policyHash: policyHashSchema,
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(async (args: CitationClaimDeleteInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await deleteCitationClaim(dal, { ...writeArgs }, userId);
      return payload;
    })
  );

  const mediaDeleteTool = server.registerTool(
    'media_delete',
    {
      title: 'Delete Media',
      description:
        'Soft-delete a media entity and all its revisions. Requires wiki_admin role. Cached thumbnails are also reclaimed from disk. revSummary is required, e.g., {"en":"Delete duplicate media entry"}.',
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        slug: z.string(),
        policyHash: policyHashSchema,
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(async (args: MediaDeleteInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await deleteMedia(
        dal,
        { ...writeArgs },
        userId,
        { storage: getMediaStorage() }
      );
      return payload;
    })
  );

  const pageCheckDeleteTool = server.registerTool(
    'page_check_delete',
    {
      title: 'Delete Page Check',
      description:
        'Soft-delete a page check and all its revisions. Requires wiki_admin role. revSummary is required, e.g., {"en":"Remove duplicate check"}.',
      annotations: destructiveWriteToolAnnotations,
      inputSchema: {
        checkId: uuidSchema,
        policyHash: policyHashSchema,
        revSummary: localizedRevisionSummarySchema.required,
      },
    },
    withToolErrorHandling(async (args: PageCheckDeleteInput & { policyHash: string }, extra) => {
      const dal = await initializePostgreSQL();
      const userId = await requireAuthUserId(extra);
      const { policyHash, ...writeArgs } = args;
      await requireCurrentPolicyHash(dal, policyHash);
      const payload = await deletePageCheck(dal, { ...writeArgs }, userId);
      return payload;
    })
  );

  const adminTools = {
    wikiDeletePageTool,
    wikiProtectPageTool,
    wikiUnprotectPageTool,
    citationDeleteTool,
    claimDeleteTool,
    mediaDeleteTool,
    pageCheckDeleteTool,
    blogDeleteTool,
  };

  if (!canUseWikiAdminTools(userRoles)) {
    wikiDeletePageTool.disable();
    wikiProtectPageTool.disable();
    wikiUnprotectPageTool.disable();
    citationDeleteTool.disable();
    claimDeleteTool.disable();
    mediaDeleteTool.disable();
    pageCheckDeleteTool.disable();
  }
  if (!canUseBlogAdminTools(userRoles)) {
    blogDeleteTool.disable();
  }

  registerPrompts(server);

  installSdkRequestHandlers(server, formatToolErrorResult);

  return { server, formatToolResult, formatToolErrorResult, adminTools };
};
