import fs from 'node:fs';
import path from 'node:path';
import { Driver } from '@citeproc-rs/wasm';
import { diffWordsWithSpace } from 'diff';
import hbs from 'hbs';
import MarkdownIt from 'markdown-it';
import { escapeHtml } from './lib/html.js';
import type { MediaRegistryEntry } from './lib/media-render.js';
import type { MentionMap } from './lib/mentions.js';
import { documentTitle } from './lib/seo.js';
import { normalizeLineEndings } from './lib/text-normalization.js';
import { parseWikiLinkSlug } from './lib/wiki-links.js';
import citationsPlugin from './markdown/citations.js';
import { mediaPlugin } from './markdown/media.js';
import { mentionsPlugin } from './markdown/mentions.js';
import { type SectionEditLinkRenderer, sectionEditPlugin } from './markdown/section-edit.js';
import { type TocItem, tocPlugin } from './markdown/toc.js';
import { variablesPlugin } from './markdown/variables.js';
import { getArticleCount } from './metrics.js';


export { escapeHtml } from './lib/html.js';
export { renderToc, type TocItem } from './markdown/toc.js';

/**
 * SafeText represents HTML-safe text. It may include HTML entities or special
 * characters, but it must not contain HTML tags.
 * It should be rendered without additional escaping to avoid double-encoding
 * when entities are already encoded.
 */
export type SafeText = { __safeText: true; value: string };

/**
 * Wrap a string that is HTML-safe (no tags; may include entities or special characters).
 */
export const toSafeText = (value: string): SafeText => ({
  __safeText: true,
  value,
});

export const isSafeText = (value: unknown): value is SafeText =>
  typeof value === 'object' && value !== null && (value as SafeText).__safeText === true;

/**
 * Render SafeText without escaping (entities, if present, remain as-is).
 */
export const renderSafeText = (value: SafeText) => value.value;

/**
 * Render any text as HTML-safe, escaping only when needed.
 */
export const renderText = (value: SafeText | string) =>
  isSafeText(value) ? renderSafeText(value) : escapeHtml(value);

export const concatSafeText = (...parts: Array<SafeText | string>) =>
  toSafeText(parts.map(part => renderText(part)).join(''));

// FontAwesome Free v7.2.0 — triangle-exclamation
export const iconWarningTriangle =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640"><path d="M320 64C334.7 64 348.2 72.1 355.2 85L571.2 485C577.9 497.4 577.6 512.4 570.4 524.5C563.2 536.6 550.1 544 536 544L104 544C89.9 544 76.8 536.6 69.6 524.5C62.4 512.4 62.1 497.4 68.8 485L284.8 85C291.8 72.1 305.3 64 320 64zM320 416C302.3 416 288 430.3 288 448C288 465.7 302.3 480 320 480C337.7 480 352 465.7 352 448C352 430.3 337.7 416 320 416zM320 224C301.8 224 287.3 239.5 288.6 257.7L296 361.7C296.9 374.2 307.4 384 319.9 384C332.5 384 342.9 374.3 343.8 361.7L351.2 257.7C352.5 239.5 338.1 224 319.8 224z"/></svg>';

export const formatDateUTC = (value: Date | string | null | undefined) => {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-US', { timeZone: 'UTC', timeZoneName: 'short' });
};

export const normalizeForDiff = (value: string) => {
  const normalized = normalizeLineEndings(value);
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`;
};

export const renderUnifiedDiff = (diffText: string) => {
  const lines = diffText.split('\n');
  const rendered: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const isOld = line.startsWith('-') && !line.startsWith('---');
    const isAdded = line.startsWith('+') && !line.startsWith('+++');

    if (isOld && i + 1 < lines.length) {
      const nextLine = lines[i + 1];
      const nextIsNew = nextLine.startsWith('+') && !nextLine.startsWith('+++');
      if (nextIsNew) {
        const oldContent = line.slice(1);
        const newContent = nextLine.slice(1);
        const wordDiff = diffWordsWithSpace(oldContent, newContent);

        const oldHtml = wordDiff
          .map(part => {
            const value = escapeHtml(part.value);
            if (part.added) return '';
            if (part.removed) return `<del>${value}</del>`;
            return value;
          })
          .join('');

        const newHtml = wordDiff
          .map(part => {
            const value = escapeHtml(part.value);
            if (part.removed) return '';
            if (part.added) return `<ins>${value}</ins>`;
            return value;
          })
          .join('');

        rendered.push(
          `<span class="diff-line removed"><span class="diff-sign">-</span><span class="diff-text">${oldHtml}</span></span>`
        );
        rendered.push(
          `<span class="diff-line added"><span class="diff-sign">+</span><span class="diff-text">${newHtml}</span></span>`
        );
        i += 1;
        continue;
      }
    }

    if (isOld) {
      rendered.push(
        `<span class="diff-line removed"><span class="diff-sign">-</span><span class="diff-text">${escapeHtml(
          line.slice(1)
        )}</span></span>`
      );
      continue;
    }

    if (isAdded) {
      rendered.push(
        `<span class="diff-line added"><span class="diff-sign">+</span><span class="diff-text">${escapeHtml(
          line.slice(1)
        )}</span></span>`
      );
      continue;
    }

    rendered.push(escapeHtml(line));
  }

  return rendered.join('\n');
};

type CiteprocCluster = { id: string; note: number };

const citationStylePath = path.resolve(process.cwd(), 'vendor/csl/agpwiki-author-date.csl');
const citationStyle = fs.readFileSync(citationStylePath, 'utf8');
const markdown = new MarkdownIt({ html: false, linkify: true });
markdown.use(variablesPlugin());
markdown.use(tocPlugin());
markdown.use(sectionEditPlugin());

type RuleName = 'table_open' | 'table_close';
const getRuleOrDefault = (name: RuleName) =>
  markdown.renderer.rules[name] ??
  ((tokens: MarkdownIt.Token[], idx: number, options: MarkdownIt.Options, _env: unknown, self: MarkdownIt.Renderer) =>
    self.renderToken(tokens, idx, options));

const defaultTableOpen = getRuleOrDefault('table_open');
const defaultTableClose = getRuleOrDefault('table_close');
const defaultLinkOpen =
  markdown.renderer.rules.link_open ??
  ((tokens: MarkdownIt.Token[], idx: number, options: MarkdownIt.Options, _env: unknown, self: MarkdownIt.Renderer) =>
    self.renderToken(tokens, idx, options));

markdown.renderer.rules.table_open = (tokens, idx, options, env, self) =>
  `<div class="table-scroll">${defaultTableOpen(tokens, idx, options, env, self)}`;
markdown.renderer.rules.table_close = (tokens, idx, options, env, self) =>
  `${defaultTableClose(tokens, idx, options, env, self)}</div>`;

markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const href = tokens[idx].attrGet('href');
  const slug = href ? parseWikiLinkSlug(href) : null;
  const wikiLinks = (env as RenderEnv).wikiLinks;

  if (slug) {
    const existingClass = tokens[idx].attrGet('class');
    const className = wikiLinks?.missingSlugs.has(slug)
      ? existingClass
        ? `${existingClass} wiki-red-link`
        : 'wiki-red-link'
      : existingClass;
    if (className) {
      tokens[idx].attrSet('class', className);
    }
    tokens[idx].attrSet('data-wiki-link', 'true');
    tokens[idx].attrSet('data-wiki-link-slug', slug);
    if (wikiLinks?.pathPrefix && href && /^\/(?!\/)/.test(href.trim())) {
      tokens[idx].attrSet('href', `${wikiLinks.pathPrefix}${href.trim()}`);
    }
  } else if ((env as RenderEnv).nofollowLinks && href && /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) {
    tokens[idx].attrSet('rel', 'nofollow ugc');
  }

  return defaultLinkOpen(tokens, idx, options, env, self);
};

const toBacklinkSuffix = (index: number) => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz';
  let value = index;
  let suffix = '';
  do {
    suffix = alphabet[value % 26] + suffix;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);
  return suffix;
};

type CitationClusterItem = { citationId: string; claimId?: string };
type BacklinkEntry = {
  anchorId: string;
  claimId?: string;
  targetId?: string;
  claimSlot?: number;
};

const buildCiteproc = (
  references: Array<Record<string, unknown>>,
  backToCitationLabel: string,
  citationIdPrefix = ''
) => {
  const anchorPrefix = escapeHtml(citationIdPrefix);
  const driver = new Driver({
    style: citationStyle,
    format: 'html',
    bibliographyNoSort: true,
  });

  driver.insertReferences(references);

  const clusters: CiteprocCluster[] = [];
  const clusterMap = new Map<string, CitationClusterItem[]>();
  const refOrder: string[] = [];
  const refNumberById = new Map<string, number>();
  const refBacklinks = new Map<string, BacklinkEntry[]>();
  const citationClaimSlots = new Map<string, Map<string, number>>();
  let renderCache: ReturnType<Driver['fullRender']> | null = null;
  let noteCounter = 0;
  let claimSuffixesReady = false;
  const escapedBackToCitationLabel = escapeHtml(backToCitationLabel);

  const ensureRender = () => {
    if (renderCache) return renderCache;
    driver.setClusterOrder(clusters);
    renderCache = driver.fullRender();
    return renderCache;
  };

  const normalizeClaimId = (claimId: string | undefined) => {
    const normalized = claimId?.trim();
    return normalized ? normalized : undefined;
  };

  const ensureClaimSlots = () => {
    if (claimSuffixesReady) return;
    claimSuffixesReady = true;
    const claimIdsByCitation = new Map<string, string[]>();

    for (const { id } of clusters) {
      const cluster = clusterMap.get(id) ?? [];
      for (const cite of cluster) {
        const claimId = normalizeClaimId(cite.claimId);
        if (!claimId) continue;
        if (!claimIdsByCitation.has(cite.citationId)) {
          claimIdsByCitation.set(cite.citationId, []);
        }
        const claimIds = claimIdsByCitation.get(cite.citationId);
        if (claimIds && !claimIds.includes(claimId)) {
          claimIds.push(claimId);
        }
      }
    }

    // Slots are per-citation and stable by first-seen claim order in the rendered doc.
    // This keeps in-text labels deterministic: 12:1 always means the same claim.
    for (const [citationId, claimIds] of claimIdsByCitation.entries()) {
      const slots = new Map<string, number>();
      for (const [index, claimId] of claimIds.entries()) {
        slots.set(claimId, index + 1);
      }
      citationClaimSlots.set(citationId, slots);
    }
  };

  return {
    appendCluster(cluster: CitationClusterItem[]) {
      const id = `cluster-${noteCounter + 1}`;
      noteCounter += 1;
      const citationIds = cluster.map(cite => cite.citationId);
      clusterMap.set(id, cluster);
      clusters.push({ id, note: noteCounter });
      driver.insertCluster({
        id,
        cites: citationIds.map(citeId => ({ id: citeId })),
      });
      return id;
    },
    renderCluster(id: string) {
      ensureClaimSlots();
      const cluster = clusterMap.get(id) ?? [];
      if (cluster.length === 0) return '';

      const parts = cluster.map(({ citationId, claimId }) => {
        let refNumber = refNumberById.get(citationId);
        if (!refNumber) {
          refNumber = refOrder.length + 1;
          refOrder.push(citationId);
          refNumberById.set(citationId, refNumber);
        }
        const backlinkList = refBacklinks.get(citationId) ?? [];
        const backlinkIndex = backlinkList.length;
        const suffix = toBacklinkSuffix(backlinkIndex);
        const anchorId = `${anchorPrefix}cite-ref-${refNumber}-${suffix}`;
        const normalizedClaimId = normalizeClaimId(claimId);
        const claimSlots = citationClaimSlots.get(citationId);
        const claimSlot = normalizedClaimId ? claimSlots?.get(normalizedClaimId) : undefined;
        const refLabel = claimSlot ? `${refNumber}:${claimSlot}` : `${refNumber}`;
        // Claim slots distinguish assertions while plain references identify the source.
        const targetId = claimSlot ? `${anchorPrefix}ref-${refNumber}-${claimSlot}` : undefined;
        backlinkList.push({ anchorId, claimId: normalizedClaimId, targetId, claimSlot });
        refBacklinks.set(citationId, backlinkList);
        const targetHref = targetId ? `#${targetId}` : `#${anchorPrefix}ref-${refNumber}`;
        return `<sup class="citation-ref" id="${anchorId}">[<a href="${targetHref}">${refLabel}</a>]</sup>`;
      });

      return `<span class="citation-group">${parts.join('')}</span>`;
    },
    renderBibliography() {
      const render = ensureRender();
      const entryMap = new Map(render.bibEntries.map(entry => [entry.id, entry.value]));
      const items = refOrder
        .map((citationId, index) => {
          const refNumber = index + 1;
          const entry = entryMap.get(citationId);
          if (!entry) return '';
          const anchors = refBacklinks.get(citationId) ?? [];
          let linkPairs = '';
          if (anchors.length > 0) {
            const claimGroups = new Map<
              string,
              { claimId: string; claimSlot: number; targetId: string; anchorIds: string[] }
            >();
            const nonClaimAnchors: string[] = [];

            for (const entry of anchors) {
              const claimId = entry.claimId?.trim();
              if (claimId && entry.claimSlot && entry.targetId) {
                const key = `${entry.claimSlot}:${claimId}`;
                if (!claimGroups.has(key)) {
                  claimGroups.set(key, {
                    claimId,
                    claimSlot: entry.claimSlot,
                    targetId: entry.targetId,
                    anchorIds: [],
                  });
                }
                claimGroups.get(key)?.anchorIds.push(entry.anchorId);
              } else {
                nonClaimAnchors.push(entry.anchorId);
              }
            }

            // Deduplicate by claim slot: repeated cites to the same claim share one
            // bibliography target and collect multiple backlinks (^a, ^b, ...).
            const claimGroupHtml = Array.from(claimGroups.values())
              .sort((a, b) => a.claimSlot - b.claimSlot)
              .map(group => {
                const backlinks = group.anchorIds
                  .map((anchorId, backlinkIndex) => {
                    const suffix = toBacklinkSuffix(backlinkIndex);
                    const backlinkLabel = group.anchorIds.length === 1 ? '^' : `^${suffix}`;
                    return `<a class="ref-backlink" href="#${anchorId}" aria-label="${escapedBackToCitationLabel}">${backlinkLabel}</a>`;
                  })
                  .join(' ');
                const claimLink = `<a class="ref-claim-link" href="/cite/${encodeURIComponent(
                  citationId
                )}#claim-${encodeURIComponent(group.claimId)}">↗ ${escapeHtml(group.claimId)}</a>`;
                return `<span id="${group.targetId}" class="ref-claim-pair">${backlinks} ${claimLink}</span>`;
              });

            const nonClaimHtml =
              nonClaimAnchors.length > 0
                ? `<span class="ref-claim-pair">${nonClaimAnchors
                    .map((anchorId, backlinkIndex) => {
                      const suffix = toBacklinkSuffix(backlinkIndex);
                      const backlinkLabel =
                        nonClaimAnchors.length === 1 ? '^' : `^${suffix}`;
                      return `<a class="ref-backlink" href="#${anchorId}" aria-label="${escapedBackToCitationLabel}">${backlinkLabel}</a>`;
                    })
                    .join(' ')}</span>`
                : '';

            linkPairs = [...claimGroupHtml, nonClaimHtml].filter(Boolean).join(' ');
          }
          const linkHtml = linkPairs ? `<span class="ref-claim-pairs">${linkPairs}</span> ` : '';
          return `<li id="${anchorPrefix}ref-${refNumber}">${linkHtml}${entry}</li>`;
        })
        .filter(Boolean)
        .join('\n');
      if (!items) return '';
      return `<ol class="citation-notes">${items}</ol>`;
    },
    free() {
      driver.free();
    },
  };
};

markdown.use(citationsPlugin, {
  citeproc: env => {
    const citeproc = env.citeprocFactory?.() ?? env.citeprocInstance;
    if (citeproc) {
      env.citeprocInstance = citeproc;
      return citeproc;
    }
    return {
      appendCluster: () => '',
      renderCluster: () => '',
      renderBibliography: () => '',
    };
  },
});
markdown.use(mediaPlugin());
markdown.use(mentionsPlugin());

export type RenderResult = {
  html: string;
  toc: TocItem[];
};

export type RenderMarkdownOptions = {
  afterLeadHtml?: string;
  backToCitationLabel?: string;
  citationIdPrefix?: string;
  wikiLinks?: {
    missingSlugs: Set<string>;
    // Put in front of site-relative wiki links, such as "/de" on a page read
    // in German, so readers stay in the language they chose.
    pathPrefix?: string;
  };
  mediaRegistry?: Map<string, MediaRegistryEntry>;
  locale?: string;
  // Show {{name}} placeholders without a value instead of dropping them.
  showUnknownVariables?: boolean;
  // Adds an edit link inside each heading of the source text.
  sectionEditLink?: SectionEditLinkRenderer;
  // Links to other sites pass no search ranking, as in text that is not reviewed content.
  nofollowLinks?: boolean;
  // Comments only: the mentioned usernames that exist, linked to profiles.
  mentions?: MentionMap;
};

type RenderEnv = Record<string, unknown> & {
  variables: Record<string, string>;
  toc: TocItem[];
  tocSlugs: Set<string>;
  wikiLinks?: RenderMarkdownOptions['wikiLinks'];
  citeprocFactory?: () => ReturnType<typeof buildCiteproc>;
  citeprocInstance?: { free?: () => void };
  mediaRegistry?: Map<string, MediaRegistryEntry>;
  locale?: string;
  sectionEditLink?: SectionEditLinkRenderer;
  citationIdPrefix?: string;
  nofollowLinks?: boolean;
};

export const renderMarkdown = async (
  bodySource: string,
  citationEntries: Array<Record<string, unknown>>,
  options: RenderMarkdownOptions = {}
): Promise<RenderResult> => {
  const backToCitationLabel = options.backToCitationLabel ?? 'Back to citation';
  const env: RenderEnv = {
    variables: {},
    toc: [],
    tocSlugs: new Set(),
    wikiLinks: options.wikiLinks,
    mediaRegistry: options.mediaRegistry,
    locale: options.locale,
    showUnknownVariables: options.showUnknownVariables,
    sectionEditLink: options.sectionEditLink,
    citationIdPrefix: options.citationIdPrefix,
    nofollowLinks: options.nofollowLinks,
    mentions: options.mentions,
  };
  if (citationEntries.length > 0) {
    env.citeprocFactory = () => buildCiteproc(citationEntries, backToCitationLabel, options.citationIdPrefix);
  }

  if (bodySource.includes('{{article_count}}')) {
    const count = await getArticleCount();
    (env.variables as Record<string, string>).article_count = String(count);
  }

  let html: string;
  if (options.afterLeadHtml) {
    const tokens = markdown.parse(bodySource, env);
    const boundary = tokens.findIndex(token => token.level === 0 &&
      (token.type === 'heading_open' || token.type === 'refs_container'));
    const index = boundary < 0 ? tokens.length : boundary;
    html = markdown.renderer.render(tokens.slice(0, index), markdown.options, env) +
      options.afterLeadHtml +
      markdown.renderer.render(tokens.slice(index), markdown.options, env);
  } else {
    html = markdown.render(bodySource, env);
  }
  const citeprocInstance = env.citeprocInstance as { free?: () => void } | undefined;
  if (typeof citeprocInstance?.free === 'function') {
    citeprocInstance.free();
  }
  const toc = (env.toc ?? []) as TocItem[];
  return { html, toc };
};

/**
 * The usernames a Markdown text mentions with @, normalized, in order. Code
 * spans, code blocks, links, and image alt text are skipped.
 */
export const findMarkdownMentionNames = (bodySource: string) => {
  const env: RenderEnv = { variables: {}, toc: [], tocSlugs: new Set(), mentionNames: [] };
  markdown.parse(bodySource, env);
  return env.mentionNames as string[];
};

const { handlebars: Handlebars } = hbs;

Handlebars.registerPartial(
  'header',
  fs.readFileSync(path.resolve(process.cwd(), 'views/partials/header.hbs'), 'utf8')
);
Handlebars.registerPartial(
  'footer',
  fs.readFileSync(path.resolve(process.cwd(), 'views/partials/footer.hbs'), 'utf8')
);

Handlebars.registerPartial(
  'not-found',
  fs.readFileSync(path.resolve(process.cwd(), 'views/partials/not-found.hbs'), 'utf8')
);

Handlebars.registerHelper('eq', (a: unknown, b: unknown) => a === b);
// Titles reach the layout either escaped (SafeString) or as plain text.
Handlebars.registerHelper('documentTitle', (value: unknown) => {
  const html =
    value instanceof Handlebars.SafeString ? value.toString() : escapeHtml(typeof value === 'string' ? value : '');
  return new Handlebars.SafeString(documentTitle(html));
});
Handlebars.registerHelper('urlencode', (value: unknown) =>
  encodeURIComponent(typeof value === 'string' ? value : '')
);
Handlebars.registerHelper(
  'findLanguageLabel',
  (languageOptions: unknown, code: unknown) => {
    if (!Array.isArray(languageOptions) || typeof code !== 'string') {
      return '';
    }

    const match = languageOptions.find(
      (option): option is LanguageOption =>
        Boolean(option) &&
        typeof option === 'object' &&
        'code' in option &&
        'label' in option &&
        typeof option.code === 'string' &&
        typeof option.label === 'string' &&
        option.code === code
    );

    return match?.label ?? code;
  }
);

export const prepareTitle = (value: SafeText | string): hbs.handlebars.SafeString =>
  new hbs.handlebars.SafeString(renderText(value));

export interface LanguageOption {
  code: string;
  label: string;
}
