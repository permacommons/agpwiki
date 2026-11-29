import { createHash } from 'node:crypto';
import MarkdownIt from 'markdown-it';
import type { PoolClient } from 'pg';
import dal from 'rev-dal';
import type { DataAccessLayer } from 'rev-dal/lib/data-access-layer';
import { createOperators } from 'rev-dal/lib/filter-where';
import debug from '../../util/debug.js';
import {
  validateLocalizedMarkdownContent,
  validateMarkdownContent,
} from '../lib/content-validation.js';
import type { FieldDiff } from '../lib/diff-engine.js';
import { diffLocalizedField, diffScalarField, diffStructuredField } from '../lib/diff-engine.js';
import {
  ConflictError,
  InvalidRequestError,
  NotFoundError,
  PreconditionFailedError,
  ValidationCollector,
  ValidationError,
} from '../lib/errors.js';
import { parseLocalDate } from '../lib/infobox-dates.js';
import { INFOBOX_DATE_PROPERTIES, LOCAL_VALUE_PROPERTIES } from '../lib/infobox-definitions.js';
import type { InfoboxLocalValue, InfoboxLocalValues } from '../lib/infobox-values.js';
import { type LocalizedMapInput, mergeLocalizedMap, sanitizeLocalizedMapInput } from '../lib/localized.js';
import { validateNoStandardMarkdownImages } from '../lib/media-validation.js';
import {
  isArticleSlug,
  isDraftSlug,
  pageNamespaceSql,
  resolvePageAddress,
  toDraftSlug,
} from '../lib/page-address.js';
import { applyUnifiedPatch, type PatchFormat } from '../lib/patch.js';
import { isProfileSlug } from '../lib/profile-paths.js';
import { missingPromptPlaceholders, requiredPromptPlaceholders } from '../lib/prompt-registry.js';
import {
  isProposalSlug,
  type ProposalStatusInfo,
  readProposalLinks,
  readProposalStatus,
} from '../lib/proposal-status.js';
import { isBlockedSlug, toAddressForm } from '../lib/slug.js';
import { escapeLike } from '../lib/sql-like.js';
import Citation from '../models/citation.js';
import type { PageAliasInstance } from '../models/manifests/page-alias.js';
import type { WikiPageInstance } from '../models/manifests/wiki-page.js';
import PageAlias from '../models/page-alias.js';
import WikiPage from '../models/wiki-page.js';
import {
  ADMIN_EVENT_PROTECTED_WIKI_PAGE_EDITED,
  ADMIN_EVENT_TARGET_WIKI_PAGE,
  recordAdminEvent,
} from './admin-event-service.js';
import { assertCanDeleteWikiPage } from './authorization.js';
import { validateCitationClaimRefs } from './citation-claim-validation-service.js';
import { checkNewPage, type RelatedPage } from './duplicate-check-service.js';
import { infoboxService } from './infobox-service.js';
import { validateMediaRefs } from './media-reference-validation-service.js';
import { findCurrentPageById, findCurrentPageBySlug, findCurrentPageBySlugOrAlias } from './page-lookup-service.js';
import { replacePageMediaRefs } from './page-media-ref-service.js';
import { assertCanEditWikiPage } from './page-protection-service.js';
import { followPage } from './page-subscription-service.js';
import { assertCanWriteProfilePage } from './profile-service.js';
import { assertExpectedRevision, saveWithExpectedRevision } from './revision-precondition.js';
import { applyDeletionRevisionSummary } from './revision-summary.js';
import { assertCanManageSiteAdminPage } from './site-admin-page-policy.js';
import {
  ensureNoControlCharacters,
  ensureNonEmptyString,
  ensureOptionalLanguage,
  ensureOptionalString,
  ensureString,
  normalizeOptionalSlug,
  normalizeSlugInput,
  requireRevSummary,
  toRevisionMeta,
  validateBody,
  validateRevSummary,
  validateTitle,
} from './validation.js';

const { mlString } = dal;

const computeWikiPageContentHash = (page: {
  slug: string;
  title: Record<string, string> | null | undefined;
  body: Record<string, string> | null | undefined;
  canonicalLanguage: string | null | undefined;
}) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        slug: page.slug,
        title: page.title ?? null,
        body: page.body ?? null,
        canonicalLanguage: page.canonicalLanguage ?? null,
      })
    )
    .digest('hex');

export interface WikiPageWriteInput {
  slug: string;
  wikidata?: string | null;
  // Infobox values added on Agpedia, by Wikidata property. A property set to
  // null is removed; properties left out are kept.
  infoboxValues?: Record<string, InfoboxLocalValue | null> | null;
  title?: LocalizedMapInput;
  body?: LocalizedMapInput;
  canonicalLanguage?: string | null;
  tags?: string[];
  revSummary?: LocalizedMapInput;
}

export interface WikiPageCreateInput extends WikiPageWriteInput {
  notDuplicateOf?: string[];
  // Start the page in the draft space (draft/<slug>).
  draft?: boolean;
}

export interface WikiPageCreateResult extends WikiPageResult {
  relatedPages: RelatedPage[];
}

/** The canonical version a translation was made from. */
export interface TranslationSource {
  language: string;
  revId: string;
}

/** Translation sources keyed by the translation's language. */
export type TranslatedFromMap = Record<string, TranslationSource>;

export interface TranslationStatus extends TranslationSource {
  // Edits that changed the source text since revId; null if revId is no
  // longer in the page history.
  editsBehind: number | null;
}

export interface WikiPageUpdateInput extends WikiPageWriteInput {
  newSlug?: string;
  // On a rename, keep the old address as an alias of the new one.
  keepAlias?: boolean;
  expectedRevId?: string;
  // Applies to every body language written other than the source language.
  translatedFrom?: TranslationSource;
  // Replaces all translation sources as they are; used by reverts.
  restoreTranslatedFrom?: TranslatedFromMap | null;
  revSummary: Record<string, string | null>;
}

export interface WikiPageUpdateOptions {
  // Publishing is the only way out of the draft space; see publishDraft.
  publishingDraft?: boolean;
}

export interface ProposalLinksResult {
  pullRequests: string[];
  parent: { id: string; slug: string | null } | null;
}

export interface WikiPageResult {
  id: string;
  slug: string;
  currentRevId: string;
  title: Record<string, string> | null | undefined;
  body: Record<string, string> | null | undefined;
  canonicalLanguage: string | null | undefined;
  wikidata: string | null;
  infoboxValues: InfoboxLocalValues | null;
  // readWikiPage reports each entry as a TranslationStatus.
  translatedFrom: TranslatedFromMap | null;
  proposal: ProposalStatusInfo | null;
  proposalLinks: ProposalLinksResult | null;
  contentHash: string;
  createdAt: Date | null | undefined;
  updatedAt: Date | null | undefined;
}

export interface WikiPageRevisionResult extends WikiPageResult {
  revId: string;
  revDate: Date;
  revUser: string | null | undefined;
  revTags: string[] | null | undefined;
  revSummary: Record<string, string> | null | undefined;
  revDeleted: boolean;
  oldRevOf: string | null | undefined;
}

export interface WikiPageRevisionListResult {
  pageId: string;
  revisions: WikiPageRevisionResult[];
}

export interface WikiPageRevisionReadResult {
  pageId: string;
  revision: WikiPageRevisionResult;
}

export interface WikiPageDiffInput {
  slug: string;
  fromRevId: string;
  toRevId?: string;
  lang?: string;
}

export interface WikiPagePatchInput {
  slug: string;
  patch: string;
  format: PatchFormat;
  lang?: string;
  baseRevId?: string;
  translatedFrom?: TranslationSource;
  tags?: string[];
  revSummary: Record<string, string>;
}

export interface WikiPageRewriteSectionInput {
  slug: string;
  target?: 'heading' | 'lead';
  heading?: string;
  headingLevel?: number;
  occurrence?: number;
  mode?: 'replace' | 'prepend' | 'append';
  content: string;
  lang?: string;
  expectedRevId?: string;
  // Guards one section instead of the whole page: the save is refused
  // only if this section changed since it was loaded.
  expectedSectionFingerprint?: string;
  translatedFrom?: TranslationSource;
  tags?: string[];
  revSummary: Record<string, string>;
}

export interface WikiPageExactReplacement {
  from: string;
  to: string;
}

export interface WikiPageReplaceExactTextInput {
  slug: string;
  replacements: WikiPageExactReplacement[];
  lang?: string;
  expectedRevId?: string;
  translatedFrom?: TranslationSource;
  tags?: string[];
  revSummary: Record<string, string>;
}

export interface WikiPageAliasInput {
  slug: string;
  pageSlug: string;
  lang?: string;
}

export interface WikiPageAliasResult {
  id: string;
  pageId: string;
  slug: string;
  lang: string | null | undefined;
  createdAt: Date | null | undefined;
  updatedAt: Date | null | undefined;
  createdBy: string | null | undefined;
}

export interface WikiPageAliasDeleteResult {
  slug: string;
  removed: boolean;
}

export interface WikiPageDeleteInput {
  slug: string;
  revSummary: Record<string, string | null>;
}

export interface WikiPageDeleteResult {
  id: string;
  slug: string;
  deleted: boolean;
}

export interface WikiPageDiffResult {
  pageId: string;
  fromRevId: string;
  toRevId: string;
  language: string;
  from: {
    revId: string;
    revDate: Date;
    revUser: string | null | undefined;
    revTags: string[] | null | undefined;
  };
  to: {
    revId: string;
    revDate: Date;
    revUser: string | null | undefined;
    revTags: string[] | null | undefined;
  };
  fields: Record<string, FieldDiff>;
}

export type WikiPageFieldDiff = FieldDiff;

export interface WikiPageListResult {
  hint: string;
  pages: Array<{ slug: string; name: string }>;
}

export interface WikiPageSearchInput {
  query: string;
  limit?: number;
  scope?: 'all' | 'content_only' | 'meta_only';
  // Preferred language for the title shown; other languages are the fallback.
  lang?: string;
}

export interface WikiPageSearchItem {
  slug: string;
  title: string;
}

export const WIKIDATA_ID_PATTERN = /^Q[1-9][0-9]{0,11}$/;

type PageProperties = {
  wikidata?: string;
  infoboxValues?: InfoboxLocalValues;
  translatedFrom?: TranslatedFromMap;
  [key: string]: unknown;
};

const readWikidataId = (page: WikiPageInstance): string | null => {
  const value = (page.properties as PageProperties | null | undefined)?.wikidata;
  return typeof value === 'string' ? value : null;
};

export const readInfoboxValues = (page: { properties?: unknown }): InfoboxLocalValues | null => {
  const value = (page.properties as PageProperties | null | undefined)?.infoboxValues;
  return value && typeof value === 'object' && Object.keys(value).length ? value : null;
};

const INFOBOX_VALUE_MAX_LENGTH = 300;

const validateInfoboxValues = async (value: unknown, field: string, errors: ValidationCollector) => {
  if (value === undefined || value === null) return;
  if (typeof value !== 'object' || Array.isArray(value)) {
    errors.add(field, 'must be an object keyed by Wikidata property, such as {"P569": {...}}.', 'invalid');
    return;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  const citationKeys = new Map<string, string>();
  for (const [property, entry] of entries) {
    const entryField = `${field}.${property}`;
    if (!LOCAL_VALUE_PROPERTIES.has(property)) {
      errors.add(
        entryField,
        `is not a property an infobox shows as text. Use one of: ${[...LOCAL_VALUE_PROPERTIES].join(', ')}.`,
        'invalid'
      );
      continue;
    }
    if (entry === null) continue;
    if (typeof entry !== 'object' || Array.isArray(entry)) {
      errors.add(entryField, 'must be {"value": "...", "citation": "<citation key>"}, or null to remove it.', 'invalid');
      continue;
    }
    const record = entry as Record<string, unknown>;
    const text = typeof record.value === 'string' ? record.value.trim() : '';
    if (!text || text.length > INFOBOX_VALUE_MAX_LENGTH || /[\p{Cc}]/u.test(text)) {
      errors.add(`${entryField}.value`, `must be text of 1 to ${INFOBOX_VALUE_MAX_LENGTH} characters on one line.`, 'invalid');
    }
    if (text && INFOBOX_DATE_PROPERTIES.has(property) && !parseLocalDate(text)) {
      errors.add(`${entryField}.value`, 'must be a valid Gregorian date in YYYY, YYYY-MM or YYYY-MM-DD form; use a negative year for BCE, with no year zero.', 'invalid');
    }
    const key = typeof record.citation === 'string' ? record.citation.trim() : '';
    if (!key) errors.add(`${entryField}.citation`, 'must be the key of the citation supporting the value.', 'required');
    else citationKeys.set(entryField, key);
  }
  if (!citationKeys.size) return;
  const found = await Citation.filterWhere({
    key: Citation.ops.in([...new Set(citationKeys.values())] as [string, ...string[]]),
    _oldRevOf: null,
    _revDeleted: false,
  } as Record<string, unknown>).run();
  const existing = new Set(found.map(citation => citation.key));
  for (const [entryField, key] of citationKeys) {
    if (!existing.has(key)) errors.add(`${entryField}.citation`, `refers to a citation that does not exist: ${key}.`, 'invalid');
  }
};

// Null for a property removes it; null for the whole map removes them all.
const applyInfoboxValues = (
  page: WikiPageInstance,
  values: Record<string, InfoboxLocalValue | null> | null | undefined
) => {
  if (values === undefined) return;
  const properties: PageProperties = { ...((page.properties as PageProperties | null) ?? {}) };
  const merged: InfoboxLocalValues = values === null ? {} : { ...(properties.infoboxValues ?? {}) };
  for (const [property, entry] of Object.entries(values ?? {})) {
    if (entry === null) delete merged[property];
    else merged[property] = { value: entry.value.trim(), citation: entry.citation.trim() };
  }
  if (Object.keys(merged).length) properties.infoboxValues = merged;
  else delete properties.infoboxValues;
  page.properties = Object.keys(properties).length ? properties : null;
};

const ensureOptionalWikidataId = (
  value: unknown,
  field: string,
  errors: ValidationCollector
) => {
  if (value === undefined || value === null) return;
  if (typeof value !== 'string' || !WIKIDATA_ID_PATTERN.test(value)) {
    errors.add(field, 'must be a Wikidata item ID such as "Q42", or null to remove it.', 'invalid');
  }
};

/** A prompt page under meta/prompts/ must keep the placeholders its prompt fills in. */
const assertPromptPlaceholdersKept = (slug: string, body: Record<string, string | null> | null | undefined) => {
  const required = requiredPromptPlaceholders(slug);
  if (!required) return;
  if (!body || !Object.values(body).some(text => typeof text === 'string')) {
    throw new ValidationError('A prompt page must keep the placeholders its prompt fills in.', [
      { field: 'body', message: 'must contain prompt text with the required placeholders.', code: 'invalid' },
    ]);
  }
  const fieldErrors = Object.entries(body ?? {}).flatMap(([lang, text]) => {
    if (typeof text !== 'string') return [];
    const missing = missingPromptPlaceholders(text, required);
    return missing.length
      ? [
          {
            field: `body.${lang}`,
            message: `must keep the prompt placeholder${missing.length > 1 ? 's' : ''} ${missing
              .map(name => `{{${name}}}`)
              .join(', ')}.`,
            code: 'invalid',
          },
        ]
      : [];
  });
  if (fieldErrors.length) {
    throw new ValidationError('A prompt page must keep the placeholders its prompt fills in.', fieldErrors);
  }
};

// A draft is published at its address without the draft/ prefix, which
// must be an article address.
const assertDraftBecomesArticle = (slug: string) => {
  const address = resolvePageAddress(slug);
  if (address?.namespace !== 'draft' || isArticleSlug(address.localName)) return;
  throw new InvalidRequestError(`Only articles can be drafts: ${slug}`, { slug });
};

const updatePageProperties = (page: WikiPageInstance, change: (properties: PageProperties) => void) => {
  const properties: PageProperties = { ...((page.properties as PageProperties | null) ?? {}) };
  change(properties);
  page.properties = Object.keys(properties).length ? properties : null;
};

const applyWikidataId = (page: WikiPageInstance, wikidata: string | null | undefined) => {
  if (wikidata === undefined) return;
  updatePageProperties(page, properties => {
    if (wikidata === null) delete properties.wikidata;
    else properties.wikidata = wikidata;
  });
};

const isTranslationSource = (value: unknown): value is TranslationSource =>
  Boolean(value) &&
  typeof value === 'object' &&
  typeof (value as TranslationSource).language === 'string' &&
  typeof (value as TranslationSource).revId === 'string';

const readTranslatedFrom = (page: WikiPageInstance): TranslatedFromMap | null => {
  const value = (page.properties as PageProperties | null | undefined)?.translatedFrom;
  if (!value || typeof value !== 'object') return null;
  const entries = Object.entries(value).filter(([, source]) => isTranslationSource(source));
  if (!entries.length) return null;
  return Object.fromEntries(
    entries.map(([lang, source]) => [lang, { language: source.language, revId: source.revId }])
  );
};

const writeTranslatedFrom = (page: WikiPageInstance, translatedFrom: TranslatedFromMap | null) => {
  updatePageProperties(page, properties => {
    if (translatedFrom && Object.keys(translatedFrom).length) properties.translatedFrom = translatedFrom;
    else delete properties.translatedFrom;
  });
};

const ensureOptionalTranslationSource = (
  value: unknown,
  field: string,
  errors: ValidationCollector
) => {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.add(field, 'must be an object with language and revId.', 'type');
    return;
  }
  const { language, revId } = value as Partial<TranslationSource>;
  ensureNonEmptyString(language, `${field}.language`, errors);
  ensureOptionalLanguage(language, `${field}.language`, errors);
  ensureNonEmptyString(revId, `${field}.revId`, errors);
};

/**
 * Check a translatedFrom source against the page and work out which
 * languages it applies to. Translations are made from the canonical
 * version, so the source must be the canonical language
 * at a revision of this page that has text in it.
 */
const resolveTranslationSource = async (
  page: WikiPageInstance,
  source: TranslationSource,
  {
    canonicalLanguage,
    languages,
  }: { canonicalLanguage: string | null | undefined; languages: string[] }
): Promise<{ source: TranslationSource; languages: string[] }> => {
  const errors = new ValidationCollector('Invalid translatedFrom input.');
  if (!canonicalLanguage) {
    errors.add(
      'translatedFrom.language',
      'this page has no canonical language; set canonicalLanguage first.',
      'invalid'
    );
  } else if (source.language !== canonicalLanguage) {
    errors.add(
      'translatedFrom.language',
      `must be the canonical language of the page ("${canonicalLanguage}"): translations are made from the canonical version.`,
      'invalid'
    );
  }
  const targets = languages.filter(lang => lang !== source.language);
  if (!targets.length) {
    errors.add(
      'translatedFrom',
      'needs body text written in a language other than the source language.',
      'invalid'
    );
  }
  errors.throwIfAny();

  const revision = await WikiPage.filterWhere({}).getRevisionByRevId(source.revId, page.id).first();
  if (!revision) {
    errors.add('translatedFrom.revId', 'must be a revision of this page.', 'invalid');
  } else if (typeof revision.body?.[source.language] !== 'string') {
    errors.add(
      'translatedFrom.revId',
      `this revision has no body text in "${source.language}".`,
      'invalid'
    );
  }
  errors.throwIfAny();
  return { source: { language: source.language, revId: source.revId }, languages: targets };
};

const recordTranslationSource = (
  page: WikiPageInstance,
  resolved: { source: TranslationSource; languages: string[] } | null
) => {
  if (!resolved) return;
  const translatedFrom = { ...(readTranslatedFrom(page) ?? {}) };
  for (const lang of resolved.languages) translatedFrom[lang] = resolved.source;
  writeTranslatedFrom(page, translatedFrom);
};

// A record only makes sense while its translation exists.
const pruneTranslatedFrom = (page: WikiPageInstance) => {
  const translatedFrom = readTranslatedFrom(page);
  if (!translatedFrom) return;
  const kept = Object.entries(translatedFrom).filter(
    ([lang]) => typeof page.body?.[lang] === 'string'
  );
  if (kept.length !== Object.keys(translatedFrom).length) {
    writeTranslatedFrom(page, Object.fromEntries(kept));
  }
};

const countTranslationEditsBehind = async (
  pageId: string,
  currentRevId: string,
  translatedFrom: TranslatedFromMap
): Promise<Record<string, TranslationStatus>> => {
  const revisionIds: [string, ...string[]] = [
    currentRevId,
    ...new Set(Object.values(translatedFrom).map(source => source.revId).filter(revId => revId !== currentRevId)),
  ];
  const rows = await WikiPage.filterWhere({})
    .getAllRevisions(pageId)
    .revisionData({ _revID: createOperators<{ _revID: string }>().in(revisionIds, { cast: 'uuid[]' }) })
    .select('_revID', 'bodyEditCounts');
  const countsByRevision = new Map(
    rows.map(row => [row._revID, row.bodyEditCounts as Record<string, number>])
  );
  const current = countsByRevision.get(currentRevId);
  return Object.fromEntries(
    Object.entries(translatedFrom).map(([lang, source]) => {
      const counts = countsByRevision.get(source.revId);
      const editsBehind = current && counts
        ? (current[source.language] ?? 0) - (counts[source.language] ?? 0)
        : null;
      return [lang, { ...source, editsBehind }];
    })
  );
};

type ParentPageCache = Map<string, Promise<WikiPageInstance | null>>;

const resolveProposalLinks = async (
  properties: unknown,
  parents: ParentPageCache
): Promise<ProposalLinksResult | null> => {
  const links = readProposalLinks(properties);
  if (!links) return null;
  let parent: ProposalLinksResult['parent'] = null;
  if (links.parentId) {
    let lookup = parents.get(links.parentId);
    if (!lookup) {
      lookup = findCurrentPageById(links.parentId);
      parents.set(links.parentId, lookup);
    }
    const page = await lookup;
    parent = { id: links.parentId, slug: page?.slug ?? null };
  }
  return { pullRequests: links.pullRequests, parent };
};

const toWikiPageResult = async (
  page: WikiPageInstance,
  parents: ParentPageCache = new Map()
): Promise<WikiPageResult> => ({
  id: page.id,
  slug: page.slug,
  currentRevId: page._revID,
  title: page.title ?? null,
  body: page.body ?? null,
  canonicalLanguage: page.canonicalLanguage ?? null,
  wikidata: readWikidataId(page),
  infoboxValues: readInfoboxValues(page),
  translatedFrom: readTranslatedFrom(page),
  proposal: readProposalStatus(page.properties),
  proposalLinks: await resolveProposalLinks(page.properties, parents),
  contentHash: computeWikiPageContentHash({
    slug: page.slug,
    title: page.title ?? null,
    body: page.body ?? null,
    canonicalLanguage: page.canonicalLanguage ?? null,
  }),
  createdAt: page.createdAt ?? null,
  updatedAt: page.updatedAt ?? null,
});

const toWikiPageRevisionResult = async (
  page: WikiPageInstance,
  parents: ParentPageCache = new Map()
): Promise<WikiPageRevisionResult> => ({
  ...(await toWikiPageResult(page, parents)),
  revId: page._revID,
  revDate: page._revDate,
  revUser: page._revUser ?? null,
  revTags: page._revTags ?? null,
  revSummary: page._revSummary ?? null,
  revDeleted: page._revDeleted ?? false,
  oldRevOf: page._oldRevOf ?? null,
});

const toWikiPageAliasResult = (alias: PageAliasInstance): WikiPageAliasResult => ({
  id: alias.id,
  pageId: alias.pageId,
  slug: alias.slug,
  lang: alias.lang ?? null,
  createdAt: alias.createdAt ?? null,
  updatedAt: alias.updatedAt ?? null,
  createdBy: alias.createdBy ?? null,
});

export const recordProtectedWikiPageEdit = async (
  dalInstance: DataAccessLayer,
  page: WikiPageInstance,
  userId: string,
  operation: string,
  transaction?: PoolClient
) => {
  await recordAdminEvent(dalInstance, {
    eventType: ADMIN_EVENT_PROTECTED_WIKI_PAGE_EDITED,
    actorUserId: userId,
    targetType: ADMIN_EVENT_TARGET_WIKI_PAGE,
    targetId: page.id,
    targetRevId: page._revID,
    details: { operation },
  }, transaction);
};

const validateEditedBody = async (
  page: WikiPageInstance,
  lang: string,
  text: string,
  errors: ValidationCollector
) => {
  ensureNoControlCharacters({ [lang]: text }, 'body');
  await validateMarkdownContent(text, `body.${lang}`, errors, [
    validateCitationClaimRefs,
    validateMediaRefs,
    validateNoStandardMarkdownImages,
  ]);
  errors.throwIfAny();
  assertPromptPlaceholdersKept(page.slug, { ...page.body, [lang]: text });
};

const createBodyEditRevision = async (
  page: WikiPageInstance,
  userId: string,
  { lang, text, operation, tags, translation, revSummary }: Pick<WikiPagePatchInput, 'lang' | 'tags' | 'revSummary'> & {
    text: string;
    operation: 'patch' | 'rewrite-section' | 'replace-exact';
    translation: Awaited<ReturnType<typeof resolveTranslationSource>> | null;
  }
) => {
  await page.newRevision({ id: userId }, { tags: ['update', operation, ...tags] });
  page.body = { ...page.body, [lang]: text };
  recordTranslationSource(page, translation);
  const normalizedRevSummary = sanitizeLocalizedMapInput(revSummary);
  if (normalizedRevSummary !== undefined) page._revSummary = normalizedRevSummary;
  page.updatedAt = new Date();
};

export const fetchPageRevisionByRevId = async (
  _dalInstance: DataAccessLayer,
  pageId: string,
  revId: string
): Promise<WikiPageInstance | null> => {
  return WikiPage.filterWhere({}).getRevisionByRevId(revId, pageId).first();
};

type HeadingSection = {
  level: number;
  text: string;
  line: number;
  contentStartLine: number;
  contentEndLine: number;
};

const sectionParser = new MarkdownIt({ html: false, linkify: true });

const listHeadingSections = (text: string): HeadingSection[] => {
  const tokens = sectionParser.parse(text, {});
  const headings: Array<Omit<HeadingSection, 'contentEndLine'>> = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.type !== 'heading_open') continue;
    const map = token.map;
    if (!map || map.length < 2) continue;
    const inlineToken = tokens[i + 1];
    const textValue = inlineToken && inlineToken.type === 'inline' ? inlineToken.content : '';
    const level = Number.parseInt(token.tag.slice(1), 10);
    headings.push({
      level,
      text: textValue,
      line: map[0],
      contentStartLine: map[1] ?? map[0] + 1,
    });
  }

  const totalLines = text.split('\n').length;
  return headings.map((heading, index) => {
    let contentEndLine = totalLines;
    for (let i = index + 1; i < headings.length; i += 1) {
      const next = headings[i];
      if (next.line > heading.line && next.level <= heading.level) {
        contentEndLine = next.line;
        break;
      }
    }
    return { ...heading, contentEndLine };
  });
};

export interface EditableSection {
  // 0 is the lead; headings are numbered from 1 in the order they appear.
  index: number;
  target: 'lead' | 'heading';
  heading?: string;
  level?: number;
  occurrence?: number;
  content: string;
}

/** The lead and every heading's section, with what rewriteWikiPageSection needs to find it again. */
export const listEditableSections = (text: string): EditableSection[] => {
  const lines = text.split('\n');
  const sections = listHeadingSections(text);
  const result: EditableSection[] = [
    { index: 0, target: 'lead', content: lines.slice(0, sections[0]?.line ?? lines.length).join('\n') },
  ];
  const counts = new Map<string, number>();
  sections.forEach((section, i) => {
    const key = `${section.text}::${section.level}`;
    const occurrence = (counts.get(key) ?? 0) + 1;
    counts.set(key, occurrence);
    result.push({
      index: i + 1,
      target: 'heading',
      heading: section.text,
      level: section.level,
      occurrence,
      content: lines.slice(section.contentStartLine, section.contentEndLine).join('\n'),
    });
  });
  return result;
};

export const sectionFingerprint = (content: string) =>
  createHash('sha256').update(content).digest('hex').slice(0, 16);

const buildHeadingDetails = (sections: HeadingSection[], limit = 25) => {
  const counts = new Map<string, number>();
  return sections.slice(0, limit).map(section => {
    const key = `${section.text}::${section.level}`;
    const occurrence = (counts.get(key) ?? 0) + 1;
    counts.set(key, occurrence);
    return {
      text: section.text,
      level: section.level,
      occurrence,
      line: section.line + 1,
    };
  });
};

const rewriteSectionBody = (
  text: string,
  section: HeadingSection,
  mode: 'replace' | 'prepend' | 'append',
  content: string
) => {
  const endsWithNewline = text.endsWith('\n');
  const lines = text.split('\n');
  const contentLines = content === '' ? [] : content.split('\n');
  const before = lines.slice(0, section.contentStartLine);
  const currentSection = lines.slice(section.contentStartLine, section.contentEndLine);
  const after = lines.slice(section.contentEndLine);

  const nextLines = [...before];
  if (mode === 'replace') {
    const nextContent = [...contentLines];
    if (currentSection.length > 0 && currentSection[currentSection.length - 1] === '') {
      if (nextContent.length === 0 || nextContent[nextContent.length - 1] !== '') {
        nextContent.push('');
      }
    }
    nextLines.push(...nextContent);
  } else if (mode === 'prepend') {
    nextLines.push(...contentLines, ...currentSection);
  } else {
    nextLines.push(...currentSection, ...contentLines);
  }
  nextLines.push(...after);

  let nextText = nextLines.join('\n');
  if (endsWithNewline && !nextText.endsWith('\n')) {
    nextText += '\n';
  }
  return nextText;
};

const countOccurrences = (text: string, needle: string) => {
  let count = 0;
  let index = 0;
  while (true) {
    const found = text.indexOf(needle, index);
    if (found === -1) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
};

const applyExactReplacements = (
  text: string,
  replacements: WikiPageExactReplacement[]
) => {
  type LocatedReplacement = {
    from: string;
    to: string;
    start: number;
    end: number;
  };

  const located: LocatedReplacement[] = replacements.map(replacement => {
    const count = countOccurrences(text, replacement.from);
    if (count === 0) {
      throw new NotFoundError(`Exact text not found: "${replacement.from}".`, {
        text: replacement.from,
      });
    }
    if (count > 1) {
      throw new ConflictError(
        `Exact text occurs more than once: "${replacement.from}". Refusing to apply partial replacement.`,
        { text: replacement.from, occurrences: count }
      );
    }
    const start = text.indexOf(replacement.from);
    return {
      ...replacement,
      start,
      end: start + replacement.from.length,
    };
  });

  located.sort((a, b) => a.start - b.start);
  for (let i = 1; i < located.length; i += 1) {
    const previous = located[i - 1];
    const current = located[i];
    if (current.start < previous.end) {
      throw new InvalidRequestError(
        `Exact replacement ranges overlap: "${previous.from}" and "${current.from}".`,
        {
          first: previous.from,
          second: current.from,
        }
      );
    }
  }

  let cursor = 0;
  let nextText = '';
  for (const replacement of located) {
    nextText += text.slice(cursor, replacement.start);
    nextText += replacement.to;
    cursor = replacement.end;
  }
  nextText += text.slice(cursor);
  return nextText;
};

export interface MissingWikidataPage {
  slug: string;
  title: Record<string, string> | null;
}

/**
 * Current articles without a Wikidata ID.
 */
export async function listPagesMissingWikidata(
  dalInstance: DataAccessLayer
): Promise<MissingWikidataPage[]> {
  const result = await dalInstance.query(
    `SELECT slug, title FROM pages
      WHERE _old_rev_of IS NULL AND _rev_deleted = false
        AND ${pageNamespaceSql()} = 'article'
        AND (properties->>'wikidata') IS NULL
      ORDER BY slug`
  );
  return (result.rows as Array<{ slug: string; title: Record<string, string> | null }>).map(row => ({
    slug: row.slug,
    title: row.title,
  }));
}

export async function listWikiPageResources(
  _dalInstance: DataAccessLayer
): Promise<WikiPageListResult> {
  const pages = await WikiPage.filterWhere({})
    .orderBy('slug')
    .select('slug', 'title');

  return {
    hint: 'Use wiki_readPage tool with slug to read a page.',
    pages: pages.map(page => {
      const resolved = mlString.resolve('en', page.title ?? null);
      return {
        slug: page.slug,
        name: resolved?.str || page.slug || 'Untitled page',
      };
    }),
  };
}

export async function searchWikiPages(
  dalInstance: DataAccessLayer,
  { query, limit, scope = 'all', lang }: WikiPageSearchInput
): Promise<WikiPageSearchItem[]> {
  ensureNonEmptyString(query, 'query');
  const normalizedLimit = Math.min(Math.max(limit ?? 20, 1), 100);
  // Match address segments even when the query spells their separators as spaces.
  // Drafts and profiles stay out of search results.
  const pattern = `%${escapeLike(query)}%`;
  const result = await dalInstance.query(
    `SELECT slug, title, canonical_language
     FROM ${WikiPage.tableName}
     WHERE _old_rev_of IS NULL AND _rev_deleted = false
       AND COALESCE(${pageNamespaceSql()}, '') NOT IN ('draft', 'user')
       AND (
         $2 = 'all'
         OR ($2 = 'content_only' AND ${pageNamespaceSql()} = 'article')
         OR ($2 = 'meta_only' AND ${pageNamespaceSql()} = 'meta')
       )
       AND (
         slug ILIKE $1
         OR regexp_replace(slug, '[-/]+', ' ', 'g') ILIKE $4
         OR EXISTS (SELECT 1 FROM jsonb_each_text(COALESCE(title, '{}'::jsonb)) t WHERE t.value ILIKE $1)
       )
     ORDER BY slug
     LIMIT $3`,
    [pattern, scope, normalizedLimit, query.includes(' ') ? pattern : null]
  );

  const needle = query.toLowerCase();
  return result.rows.map(
    (row: { slug: string; title: Record<string, string> | null; canonical_language: string | null }) => {
      const titles = row.title ?? {};
      const matching = Object.values(titles).find(value => value?.toLowerCase().includes(needle));
      return {
        slug: row.slug,
        title:
          (lang && titles[lang]) ||
          titles.en ||
          (row.canonical_language && titles[row.canonical_language]) ||
          matching ||
          Object.values(titles)[0] ||
          row.slug,
      };
    }
  );
}

export async function readWikiPage(
  _dalInstance: DataAccessLayer,
  slug: string
): Promise<WikiPageResult> {
  const normalizedSlug = normalizeSlugInput(slug, 'slug');
  const page = await findCurrentPageBySlugOrAlias(normalizedSlug);
  if (!page) {
    throw new NotFoundError(`Wiki page not found: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }
  const result = await toWikiPageResult(page);
  const translatedFrom = readTranslatedFrom(page);
  if (translatedFrom) {
    result.translatedFrom = await countTranslationEditsBehind(page.id, page._revID, translatedFrom);
  }
  return result;
}

export async function createWikiPage(
  dalInstance: DataAccessLayer,
  {
    slug, title, body, canonicalLanguage, wikidata, infoboxValues, tags = [], revSummary, notDuplicateOf, draft = false,
  }: WikiPageCreateInput,
  userId: string
): Promise<WikiPageCreateResult> {
  const errors = new ValidationCollector('Invalid wiki page input.');
  const addressSlug = toAddressForm(normalizeSlugInput(slug, 'slug', errors));
  const normalizedSlug = draft && addressSlug ? toDraftSlug(addressSlug) : addressSlug;
  ensureNonEmptyString(userId, 'userId', errors);
  ensureOptionalLanguage(canonicalLanguage, 'canonicalLanguage', errors);
  ensureOptionalWikidataId(wikidata, 'wikidata', errors);
  await validateInfoboxValues(infoboxValues, 'infoboxValues', errors);
  validateTitle(title, errors);
  validateBody(body, errors);
  validateRevSummary(revSummary, errors);
  await validateLocalizedMarkdownContent(body, 'body', errors, [
    validateCitationClaimRefs,
    validateMediaRefs,
    validateNoStandardMarkdownImages,
  ]);
  errors.throwIfAny();

  if (isBlockedSlug(normalizedSlug)) {
    throw new InvalidRequestError(`Wiki page slug is reserved: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }
  assertDraftBecomesArticle(normalizedSlug);
  await assertCanManageSiteAdminPage(dalInstance, { slug: normalizedSlug }, userId);
  await assertCanWriteProfilePage(dalInstance, normalizedSlug, userId);

  const existing = await findCurrentPageBySlug(normalizedSlug);
  if (existing) {
    throw new ConflictError(`Wiki page already exists: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }
  const existingAlias = await PageAlias.filterWhere({ slug: normalizedSlug }).first();
  if (existingAlias) {
    throw new ConflictError(`Wiki page alias already exists: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }

  assertPromptPlaceholdersKept(normalizedSlug, sanitizeLocalizedMapInput(body));

  const check = await checkNewPage(dalInstance, {
    slug: normalizedSlug, title, canonicalLanguage, wikidata, notDuplicateOf,
  });

  const createdAt = new Date();
  const page = await WikiPage.createFirstRevision(
    { id: userId },
    { tags: [...new Set(['create', ...tags, ...check.tags])], date: createdAt }
  );

  page.slug = normalizedSlug;
  const normalizedTitle = sanitizeLocalizedMapInput(title);
  const normalizedBody = sanitizeLocalizedMapInput(body);
  if (normalizedTitle !== undefined) page.title = normalizedTitle;
  if (normalizedBody !== undefined) page.body = normalizedBody;
  if (canonicalLanguage !== undefined) page.canonicalLanguage = canonicalLanguage;
  applyWikidataId(page, wikidata);
  applyInfoboxValues(page, infoboxValues);
  if (isProposalSlug(normalizedSlug)) {
    const draftStatus: ProposalStatusInfo = { status: 'draft', changedAt: createdAt.toISOString(), changedBy: userId };
    page.properties = { ...((page.properties as PageProperties | null) ?? {}), proposal: draftStatus };
  }
  const normalizedRevSummary = sanitizeLocalizedMapInput(revSummary);
  if (normalizedRevSummary !== undefined) page._revSummary = normalizedRevSummary;
  page.createdAt = createdAt;
  page.updatedAt = createdAt;

  await dalInstance.transaction(async transaction => {
    await page.save({ transaction });
    await replacePageMediaRefs(transaction, page.id, page.body);
  });
  const qid = readWikidataId(page);
  if (qid) infoboxService.warmCache(dalInstance, qid);
  try {
    await followPage(dalInstance, page.id, userId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    debug.error(`Failed to make ${userId} follow new page ${page.id}: ${message}`);
  }

  return { ...await toWikiPageResult(page), relatedPages: check.related };
}

export async function updateWikiPage(
  dalInstance: DataAccessLayer,
  {
    slug,
    newSlug,
    keepAlias = true,
    title,
    body,
    canonicalLanguage,
    wikidata,
    infoboxValues,
    expectedRevId,
    translatedFrom,
    restoreTranslatedFrom,
    tags = [],
    revSummary,
  }: WikiPageUpdateInput,
  userId: string,
  { publishingDraft = false }: WikiPageUpdateOptions = {}
): Promise<WikiPageResult> {
  const errors = new ValidationCollector('Invalid wiki page update input.');
  const normalizedSlug = normalizeSlugInput(slug, 'slug', errors);
  const rawNewSlug = normalizeOptionalSlug(newSlug, 'newSlug', errors);
  const normalizedNewSlug = rawNewSlug === undefined ? undefined : toAddressForm(rawNewSlug);
  ensureNonEmptyString(userId, 'userId', errors);
  ensureOptionalLanguage(canonicalLanguage, 'canonicalLanguage', errors);
  ensureOptionalWikidataId(wikidata, 'wikidata', errors);
  await validateInfoboxValues(infoboxValues, 'infoboxValues', errors);
  ensureOptionalString(expectedRevId, 'expectedRevId', errors);
  ensureOptionalTranslationSource(translatedFrom, 'translatedFrom', errors);
  validateTitle(title, errors);
  validateBody(body, errors);
  requireRevSummary(revSummary, errors);
  await validateLocalizedMarkdownContent(body, 'body', errors, [
    validateCitationClaimRefs,
    validateMediaRefs,
    validateNoStandardMarkdownImages,
  ]);
  errors.throwIfAny();

  if (normalizedNewSlug && isBlockedSlug(normalizedNewSlug)) {
    throw new InvalidRequestError(`Wiki page slug is reserved: ${normalizedNewSlug}`, {
      slug: normalizedNewSlug,
    });
  }

  const page = await findCurrentPageBySlugOrAlias(normalizedSlug);
  if (!page) {
    throw new NotFoundError(`Wiki page not found: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }
  const protection = await assertCanEditWikiPage(dalInstance, page, userId);
  assertExpectedRevision(page._revID, expectedRevId);
  const translation = translatedFrom
    ? await resolveTranslationSource(page, translatedFrom, {
        canonicalLanguage: canonicalLanguage !== undefined ? canonicalLanguage : page.canonicalLanguage,
        languages: Object.entries(body ?? {})
          .filter(([, text]) => typeof text === 'string')
          .map(([lang]) => lang),
      })
    : null;

  const previousSlug = page.slug;
  const isRename = Boolean(normalizedNewSlug && normalizedNewSlug !== previousSlug);
  if (normalizedNewSlug && isRename) {
    if (isDraftSlug(previousSlug) && !isDraftSlug(normalizedNewSlug) && !publishingDraft) {
      throw new InvalidRequestError(
        `Drafts leave the draft space only by being published: use wiki_publishDraft for ${previousSlug}.`,
        { slug: previousSlug, newSlug: normalizedNewSlug }
      );
    }
    await assertCanManageSiteAdminPage(dalInstance, { slug: normalizedNewSlug }, userId);
    assertDraftBecomesArticle(normalizedNewSlug);
    // A profile stays at its contributor's address.
    if (isProfileSlug(previousSlug) || isProfileSlug(normalizedNewSlug)) {
      throw new InvalidRequestError('Contributor profiles cannot be moved.', {
        slug: previousSlug,
        newSlug: normalizedNewSlug,
      });
    }
  }
  // An alias of this same page may be renamed onto (moving a page back); it is
  // removed rather than treated as a conflict.
  let aliasToRelease: PageAliasInstance | null = null;
  if (normalizedNewSlug && isRename) {
    const slugMatch = await findCurrentPageBySlug(normalizedNewSlug);
    if (slugMatch) {
      throw new ConflictError(`Wiki page already exists: ${normalizedNewSlug}`, {
        slug: normalizedNewSlug,
      });
    }
    const aliasMatch = await PageAlias.filterWhere({ slug: normalizedNewSlug }).first();
    if (aliasMatch && aliasMatch.pageId !== page.id) {
      throw new ConflictError(`Wiki page alias already exists: ${normalizedNewSlug}`, {
        slug: normalizedNewSlug,
      });
    }
    aliasToRelease = aliasMatch ?? null;
  }
  const mergedBody = mergeLocalizedMap(page.body ?? null, body);
  assertPromptPlaceholdersKept(normalizedNewSlug ?? previousSlug, mergedBody === undefined ? page.body : mergedBody);

  await page.newRevision({ id: userId }, { tags: ['update', ...(isRename ? ['rename'] : []), ...tags] });

  if (normalizedNewSlug !== undefined) page.slug = normalizedNewSlug;
  const mergedTitle = mergeLocalizedMap(page.title ?? null, title);
  if (mergedTitle !== undefined) page.title = mergedTitle;
  if (mergedBody !== undefined) page.body = mergedBody;
  if (canonicalLanguage !== undefined) page.canonicalLanguage = canonicalLanguage;
  applyWikidataId(page, wikidata);
  applyInfoboxValues(page, infoboxValues);
  if (restoreTranslatedFrom !== undefined) writeTranslatedFrom(page, restoreTranslatedFrom);
  recordTranslationSource(page, translation);
  pruneTranslatedFrom(page);
  const normalizedRevSummary = sanitizeLocalizedMapInput(revSummary);
  if (normalizedRevSummary !== undefined) page._revSummary = normalizedRevSummary;
  page.updatedAt = new Date();

  await dalInstance.transaction(async transaction => {
    await saveWithExpectedRevision(page, expectedRevId, 'expectedRevId', { transaction });
    if (mergedBody !== undefined) await replacePageMediaRefs(transaction, page.id, page.body);
    if (protection) {
      await recordProtectedWikiPageEdit(dalInstance, page, userId, 'update', transaction);
    }
    if (isRename) {
      if (aliasToRelease) await aliasToRelease.delete({ transaction });
      if (keepAlias) {
        await PageAlias.create({ pageId: page.id, slug: previousSlug, createdBy: userId }, { transaction });
      }
    }
  });

  const qid = readWikidataId(page);
  if (qid) infoboxService.warmCache(dalInstance, qid);
  return toWikiPageResult(page);
}

export async function applyWikiPagePatch(
  dalInstance: DataAccessLayer,
  {
    slug,
    patch,
    format,
    lang = 'en',
    baseRevId,
    translatedFrom,
    tags = [],
    revSummary,
  }: WikiPagePatchInput,
  userId: string
): Promise<WikiPageResult> {
  const errors = new ValidationCollector('Invalid wiki patch input.');
  const normalizedSlug = normalizeSlugInput(slug, 'slug', errors);
  ensureNonEmptyString(patch, 'patch', errors);
  ensureNonEmptyString(format, 'format', errors);
  if (format && format !== 'unified' && format !== 'codex') {
    errors.add('format', 'must be "unified" or "codex".', 'invalid');
  }
  ensureOptionalLanguage(lang, 'lang', errors);
  ensureOptionalString(baseRevId, 'baseRevId', errors);
  ensureOptionalTranslationSource(translatedFrom, 'translatedFrom', errors);
  requireRevSummary(revSummary, errors);
  errors.throwIfAny();

  const page = await findCurrentPageBySlugOrAlias(normalizedSlug);
  if (!page) {
    throw new NotFoundError(`Wiki page not found: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }
  const protection = await assertCanEditWikiPage(dalInstance, page, userId);

  assertExpectedRevision(page._revID, baseRevId, 'baseRevId');
  const translation = translatedFrom
    ? await resolveTranslationSource(page, translatedFrom, {
        canonicalLanguage: page.canonicalLanguage,
        languages: [lang],
      })
    : null;

  const currentBody = page.body ?? {};
  const currentText = mlString.resolve(lang, currentBody)?.str ?? '';
  const patched = applyUnifiedPatch(currentText, patch, format, { expectedFile: normalizedSlug });
  await validateEditedBody(page, lang, patched, errors);

  await createBodyEditRevision(page, userId, {
    lang, text: patched, operation: 'patch', tags, translation, revSummary,
  });
  await dalInstance.transaction(async transaction => {
    await saveWithExpectedRevision(page, baseRevId, 'baseRevId', { transaction });
    await replacePageMediaRefs(transaction, page.id, page.body);
  });
  if (protection) {
    await recordProtectedWikiPageEdit(dalInstance, page, userId, 'patch');
  }

  return toWikiPageResult(page);
}

export async function rewriteWikiPageSection(
  dalInstance: DataAccessLayer,
  {
    slug,
    target = 'heading',
    heading,
    headingLevel,
    occurrence,
    mode = 'replace',
    content,
    lang = 'en',
    expectedRevId,
    expectedSectionFingerprint,
    translatedFrom,
    tags = [],
    revSummary,
  }: WikiPageRewriteSectionInput,
  userId: string
): Promise<WikiPageResult> {
  const errors = new ValidationCollector('Invalid wiki section rewrite input.');
  const normalizedSlug = normalizeSlugInput(slug, 'slug', errors);
  if (target !== 'heading' && target !== 'lead') {
    errors.add('target', 'must be "heading" or "lead".', 'invalid');
  }
  if (target === 'heading') {
    ensureNonEmptyString(heading, 'heading', errors);
  } else {
    ensureOptionalString(heading, 'heading', errors);
    if (heading !== undefined) {
      errors.add('heading', 'must be omitted when target is "lead".', 'invalid');
    }
    if (headingLevel !== undefined) {
      errors.add('headingLevel', 'must be omitted when target is "lead".', 'invalid');
    }
    if (occurrence !== undefined) {
      errors.add('occurrence', 'must be omitted when target is "lead".', 'invalid');
    }
  }
  ensureString(content, 'content', errors);
  ensureOptionalLanguage(lang, 'lang', errors);
  ensureOptionalString(expectedRevId, 'expectedRevId', errors);
  ensureOptionalString(expectedSectionFingerprint, 'expectedSectionFingerprint', errors);
  ensureOptionalTranslationSource(translatedFrom, 'translatedFrom', errors);
  if (headingLevel !== undefined) {
    if (!Number.isInteger(headingLevel) || headingLevel < 1 || headingLevel > 6) {
      errors.add('headingLevel', 'must be an integer between 1 and 6.', 'invalid');
    }
  }
  if (occurrence !== undefined) {
    if (!Number.isInteger(occurrence) || occurrence < 1) {
      errors.add('occurrence', 'must be an integer greater than or equal to 1.', 'invalid');
    }
  }
  if (mode !== 'replace' && mode !== 'prepend' && mode !== 'append') {
    errors.add('mode', 'must be "replace", "prepend", or "append".', 'invalid');
  }
  requireRevSummary(revSummary, errors);
  errors.throwIfAny();

  const page = await findCurrentPageBySlugOrAlias(normalizedSlug);
  if (!page) {
    throw new NotFoundError(`Wiki page not found: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }
  const protection = await assertCanEditWikiPage(dalInstance, page, userId);

  assertExpectedRevision(page._revID, expectedRevId);

  const currentBody = page.body ?? {};
  const currentText = mlString.resolve(lang, currentBody)?.str ?? '';
  const sections = listHeadingSections(currentText);
  let selected: HeadingSection;
  if (target === 'lead') {
    const totalLines = currentText.split('\n').length;
    const firstHeadingLine = sections[0]?.line ?? totalLines;
    selected = {
      level: 0,
      text: '',
      line: 0,
      contentStartLine: 0,
      contentEndLine: firstHeadingLine,
    };
  } else {
    const allHeadingDetails = buildHeadingDetails(sections);
    let matches = sections.filter(section => section.text === heading);

    if (headingLevel !== undefined) {
      matches = matches.filter(section => section.level === headingLevel);
    }

    if (matches.length === 0) {
      throw new NotFoundError(`Section heading not found: ${heading}`, {
        slug: normalizedSlug,
        heading,
        availableHeadings: allHeadingDetails,
      });
    }

    if (matches.length > 1 && occurrence === undefined) {
      throw new ConflictError(`Section heading is not unique: ${heading}`, {
        slug: normalizedSlug,
        heading,
        matches: buildHeadingDetails(matches),
      });
    }

    selected = matches[0];
    if (occurrence !== undefined) {
      const index = occurrence - 1;
      if (!matches[index]) {
        throw new NotFoundError(`Section heading occurrence not found: ${heading}`, {
          slug: normalizedSlug,
          heading,
          occurrence,
          matches: buildHeadingDetails(matches),
        });
      }
      selected = matches[index];
    }
  }

  if (expectedSectionFingerprint !== undefined) {
    const currentSection = currentText
      .split('\n')
      .slice(selected.contentStartLine, selected.contentEndLine)
      .join('\n');
    if (sectionFingerprint(currentSection) !== expectedSectionFingerprint) {
      throw new ConflictError('Section changed since it was loaded.', {
        slug: normalizedSlug,
        heading,
      });
    }
  }

  const updatedText = rewriteSectionBody(currentText, selected, mode, content);
  if (updatedText === currentText) {
    throw new PreconditionFailedError('Rewrite did not change content.', {
      slug: normalizedSlug,
      heading,
    });
  }
  await validateEditedBody(page, lang, updatedText, errors);

  const translation = translatedFrom
    ? await resolveTranslationSource(page, translatedFrom, {
        canonicalLanguage: page.canonicalLanguage,
        languages: [lang],
      })
    : null;

  await createBodyEditRevision(page, userId, {
    lang, text: updatedText, operation: 'rewrite-section', tags, translation, revSummary,
  });
  await dalInstance.transaction(async transaction => {
    await saveWithExpectedRevision(page, expectedRevId, 'expectedRevId', { transaction });
    await replacePageMediaRefs(transaction, page.id, page.body);
  });
  if (protection) {
    await recordProtectedWikiPageEdit(dalInstance, page, userId, 'rewrite-section');
  }

  return toWikiPageResult(page);
}

export async function replaceWikiPageExactText(
  dalInstance: DataAccessLayer,
  {
    slug,
    replacements,
    lang = 'en',
    expectedRevId,
    translatedFrom,
    tags = [],
    revSummary,
  }: WikiPageReplaceExactTextInput,
  userId: string
): Promise<WikiPageResult> {
  const errors = new ValidationCollector('Invalid wiki exact replacement input.');
  const normalizedSlug = normalizeSlugInput(slug, 'slug', errors);
  if (!Array.isArray(replacements) || replacements.length === 0) {
    errors.add('replacements', 'must be a non-empty array.', 'invalid');
  } else {
    replacements.forEach((replacement, index) => {
      if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)) {
        errors.add(`replacements.${index}`, 'must be an object with from and to strings.', 'type');
        return;
      }
      const { from, to } = replacement;
      ensureNonEmptyString(from, `replacements.${index}.from`, errors);
      ensureString(to, `replacements.${index}.to`, errors);
    });
  }
  ensureOptionalLanguage(lang, 'lang', errors);
  ensureOptionalString(expectedRevId, 'expectedRevId', errors);
  ensureOptionalTranslationSource(translatedFrom, 'translatedFrom', errors);
  requireRevSummary(revSummary, errors);
  errors.throwIfAny();

  const page = await findCurrentPageBySlugOrAlias(normalizedSlug);
  if (!page) {
    throw new NotFoundError(`Wiki page not found: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }
  const protection = await assertCanEditWikiPage(dalInstance, page, userId);

  assertExpectedRevision(page._revID, expectedRevId);

  const currentBody = page.body ?? {};
  const currentText = mlString.resolve(lang, currentBody)?.str ?? '';
  const updatedText = applyExactReplacements(currentText, replacements);

  if (updatedText === currentText) {
    throw new PreconditionFailedError('Replace exact text did not change content.', {
      slug: normalizedSlug,
    });
  }
  await validateEditedBody(page, lang, updatedText, errors);

  const translation = translatedFrom
    ? await resolveTranslationSource(page, translatedFrom, {
        canonicalLanguage: page.canonicalLanguage,
        languages: [lang],
      })
    : null;

  await createBodyEditRevision(page, userId, {
    lang, text: updatedText, operation: 'replace-exact', tags, translation, revSummary,
  });
  await dalInstance.transaction(async transaction => {
    await saveWithExpectedRevision(page, expectedRevId, 'expectedRevId', { transaction });
    await replacePageMediaRefs(transaction, page.id, page.body);
  });
  if (protection) {
    await recordProtectedWikiPageEdit(dalInstance, page, userId, 'replace-exact');
  }

  return toWikiPageResult(page);
}

export async function addWikiPageAlias(
  dalInstance: DataAccessLayer,
  { slug, pageSlug, lang }: WikiPageAliasInput,
  userId: string
): Promise<WikiPageAliasResult> {
  const errors = new ValidationCollector('Invalid wiki alias input.');
  const normalizedSlug = toAddressForm(normalizeSlugInput(slug, 'slug', errors));
  const normalizedPageSlug = normalizeSlugInput(pageSlug, 'pageSlug', errors);
  ensureNonEmptyString(userId, 'userId', errors);
  ensureOptionalLanguage(lang, 'lang', errors);
  errors.throwIfAny();

  await assertCanManageSiteAdminPage(dalInstance, { slug: normalizedSlug }, userId);

  if (isBlockedSlug(normalizedSlug)) {
    throw new InvalidRequestError(`Alias slug is reserved: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }

  if (isProfileSlug(normalizedSlug)) {
    throw new InvalidRequestError('Contributor profile addresses cannot be aliases.', {
      slug: normalizedSlug,
    });
  }

  const page = await findCurrentPageBySlugOrAlias(normalizedPageSlug);
  if (!page) {
    throw new NotFoundError(`Wiki page not found: ${normalizedPageSlug}`, {
      slug: normalizedPageSlug,
    });
  }
  if (isProfileSlug(page.slug)) {
    throw new InvalidRequestError('Contributor profiles cannot have aliases.', {
      slug: normalizedSlug,
      pageSlug: page.slug,
    });
  }
  await assertCanEditWikiPage(dalInstance, page, userId);

  if (page.slug === normalizedSlug) {
    throw new ConflictError(`Alias slug matches the current page slug: ${normalizedSlug}`, {
      slug: normalizedSlug,
      pageSlug: page.slug,
    });
  }

  const existingPage = await findCurrentPageBySlug(normalizedSlug);
  if (existingPage) {
    throw new ConflictError(`Wiki page already exists: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }

  const existingAlias = await PageAlias.filterWhere({ slug: normalizedSlug }).first();
  if (existingAlias) {
    throw new ConflictError(`Wiki page alias already exists: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }

  const createdAt = new Date();
  const alias = await PageAlias.create({
    pageId: page.id,
    slug: normalizedSlug,
    lang: lang ?? null,
    createdAt,
    updatedAt: createdAt,
    createdBy: userId,
  });

  return toWikiPageAliasResult(alias);
}

export async function removeWikiPageAlias(
  dalInstance: DataAccessLayer,
  slug: string,
  userId: string
): Promise<WikiPageAliasDeleteResult> {
  const errors = new ValidationCollector('Invalid wiki alias removal input.');
  const normalizedSlug = normalizeSlugInput(slug, 'slug', errors);
  ensureNonEmptyString(userId, 'userId', errors);
  errors.throwIfAny();

  await assertCanManageSiteAdminPage(dalInstance, { slug: normalizedSlug }, userId);
  const alias = await PageAlias.filterWhere({ slug: normalizedSlug }).first();
  if (!alias) {
    throw new NotFoundError(`Wiki page alias not found: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }
  const page = await findCurrentPageById(alias.pageId);
  if (page) {
    await assertCanEditWikiPage(dalInstance, page, userId);
  }

  await alias.delete();

  return { slug: normalizedSlug, removed: true };
}

export async function listWikiPageRevisions(
  _dalInstance: DataAccessLayer,
  slug: string
): Promise<WikiPageRevisionListResult> {
  const normalizedSlug = normalizeSlugInput(slug, 'slug');
  const page = await findCurrentPageBySlugOrAlias(normalizedSlug);
  if (!page) {
    throw new NotFoundError(`Wiki page not found: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }

  const revisionRows = await WikiPage.filterWhere({})
    .getAllRevisions(page.id)
    .orderBy('_revDate', 'DESC')
    .run();

  const parents: ParentPageCache = new Map();
  const revisions = await Promise.all(revisionRows.map(row => toWikiPageRevisionResult(row, parents)));

  return {
    pageId: page.id,
    revisions,
  };
}

export async function readWikiPageRevision(
  dalInstance: DataAccessLayer,
  slug: string,
  revId: string
): Promise<WikiPageRevisionReadResult> {
  const normalizedSlug = normalizeSlugInput(slug, 'slug');
  const page = await findCurrentPageBySlugOrAlias(normalizedSlug);
  if (!page) {
    throw new NotFoundError(`Wiki page not found: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }

  const revision = await fetchPageRevisionByRevId(dalInstance, page.id, revId);
  if (!revision) {
    throw new NotFoundError(`Revision not found: ${revId}`, {
      revId,
    });
  }

  return {
    pageId: page.id,
    revision: await toWikiPageRevisionResult(revision),
  };
}

export async function diffWikiPageRevisions(
  dalInstance: DataAccessLayer,
  { slug, fromRevId, toRevId, lang = 'en' }: WikiPageDiffInput
): Promise<WikiPageDiffResult> {
  ensureOptionalLanguage(lang, 'lang');
  const normalizedSlug = normalizeSlugInput(slug, 'slug');
  const page = await findCurrentPageBySlugOrAlias(normalizedSlug);
  if (!page) {
    throw new NotFoundError(`Wiki page not found: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }

  const fromRev = await fetchPageRevisionByRevId(dalInstance, page.id, fromRevId);
  if (!fromRev) {
    throw new NotFoundError(`Revision not found: ${fromRevId}`, {
      revId: fromRevId,
    });
  }

  const toRevisionId = toRevId ?? page._revID;
  const toRev = await fetchPageRevisionByRevId(dalInstance, page.id, toRevisionId);
  if (!toRev) {
    throw new NotFoundError(`Revision not found: ${toRevisionId}`, {
      revId: toRevisionId,
    });
  }

  const fields: Record<string, FieldDiff> = {};
  const titleDiff = diffLocalizedField('title', fromRev.title ?? null, toRev.title ?? null);
  if (titleDiff) fields.title = titleDiff;
  const bodyDiff = diffLocalizedField('body', fromRev.body ?? null, toRev.body ?? null);
  if (bodyDiff) fields.body = bodyDiff;
  const slugDiff = diffScalarField('slug', fromRev.slug ?? null, toRev.slug ?? null);
  if (slugDiff) fields.slug = slugDiff;
  const canonicalLangDiff = diffScalarField(
    'canonicalLanguage',
    fromRev.canonicalLanguage ?? null,
    toRev.canonicalLanguage ?? null
  );
  if (canonicalLangDiff) fields.canonicalLanguage = canonicalLangDiff;
  const wikidataDiff = diffScalarField('wikidata', readWikidataId(fromRev), readWikidataId(toRev));
  if (wikidataDiff) fields.wikidata = wikidataDiff;
  const infoboxDiff = diffStructuredField('infoboxValues', readInfoboxValues(fromRev), readInfoboxValues(toRev));
  if (infoboxDiff) fields.infoboxValues = infoboxDiff;
  const translatedFromDiff = diffStructuredField(
    'translatedFrom',
    readTranslatedFrom(fromRev),
    readTranslatedFrom(toRev)
  );
  if (translatedFromDiff) fields.translatedFrom = translatedFromDiff;

  return {
    pageId: page.id,
    fromRevId: fromRev._revID,
    toRevId: toRev._revID,
    language: lang,
    from: toRevisionMeta(fromRev),
    to: toRevisionMeta(toRev),
    fields,
  };
}

export async function deleteWikiPage(
  dalInstance: DataAccessLayer,
  { slug, revSummary }: WikiPageDeleteInput,
  userId: string
): Promise<WikiPageDeleteResult> {
  const errors = new ValidationCollector('Invalid wiki page delete input.');
  const normalizedSlug = normalizeSlugInput(slug, 'slug', errors);
  ensureNonEmptyString(userId, 'userId', errors);
  requireRevSummary(revSummary, errors);
  errors.throwIfAny();
  await assertCanDeleteWikiPage(dalInstance, userId);

  const page = await findCurrentPageBySlugOrAlias(normalizedSlug);
  if (!page) {
    throw new NotFoundError(`Wiki page not found: ${normalizedSlug}`, {
      slug: normalizedSlug,
    });
  }

  await assertCanManageSiteAdminPage(dalInstance, page, userId);
  const deletionRevision = await dalInstance.transaction(async transaction => {
    const revision = await page.deleteAllRevisions({ id: userId }, { tags: ['admin-delete'], transaction });
    await replacePageMediaRefs(transaction, page.id, null);
    return revision;
  });
  await applyDeletionRevisionSummary(deletionRevision, revSummary);

  return {
    id: page.id,
    slug: page.slug,
    deleted: true,
  };
}

export { findCurrentPageById, findCurrentPageBySlugOrAlias } from './page-lookup-service.js';
