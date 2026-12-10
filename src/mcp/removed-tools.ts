import { REMOVED_HISTORY_TOOLS } from './history.js';

export interface RemovedTool {
  replacement: string;
  howTo: string;
}

export type RemovedTools = Readonly<Record<string, RemovedTool>>;

// Agents keep calling tool names they learned earlier; an error naming the
// replacement lets them recover in the same turn.
export const REMOVED_TOOLS: RemovedTools = {
  ...REMOVED_HISTORY_TOOLS,
  proposal_listPositions: {
    replacement: 'discussion_read',
    howTo: 'Call it with the proposal slug: the result includes its positions and their replies.',
  },
  proposal_replyToPosition: {
    replacement: 'discussion_post',
    howTo: 'Call it with signoffId and the proposal slug.',
  },
};
