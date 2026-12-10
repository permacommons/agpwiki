export const HISTORY_KINDS = ['page', 'citation', 'claim', 'media', 'check', 'blog_post'] as const;

export type HistoryKind = (typeof HISTORY_KINDS)[number];

type HistoryTargetField = 'slug' | 'key' | 'claimId' | 'checkId';

export const HISTORY_TARGET_FIELDS: Record<HistoryKind, readonly HistoryTargetField[]> = {
  page: ['slug'],
  citation: ['key'],
  claim: ['key', 'claimId'],
  media: ['slug'],
  check: ['checkId'],
  blog_post: ['slug'],
};

export interface HistoryTargetInput {
  kind: HistoryKind;
  slug?: string;
  key?: string;
  claimId?: string;
  checkId?: string;
}

const historyTool = (tool: 'history_list' | 'history_read' | 'history_diff', kind: HistoryKind) => ({
  replacement: tool,
  howTo: `Call it with kind "${kind}" and ${HISTORY_TARGET_FIELDS[kind].join(' and ')}, as before.`,
});

const OLD_HISTORY_PREFIXES: Record<HistoryKind, string> = {
  page: 'wiki',
  citation: 'citation',
  claim: 'claim',
  media: 'media',
  check: 'page_check',
  blog_post: 'blog',
};

export const REMOVED_HISTORY_TOOLS = Object.fromEntries(
  HISTORY_KINDS.flatMap(kind => {
    const prefix = OLD_HISTORY_PREFIXES[kind];
    return [
      [`${prefix}_listRevisions`, historyTool('history_list', kind)],
      [`${prefix}_readRevision`, historyTool('history_read', kind)],
      [`${prefix}_diffRevisions`, historyTool('history_diff', kind)],
    ];
  })
);
