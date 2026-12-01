import type { DataAccessLayer } from 'rev-dal/lib/data-access-layer';
import PageSubscription from '../models/page-subscription.js';

export interface FollowedPage {
  pageId: string;
  slug: string;
  title: Record<string, string> | null;
  subscribedAt: Date;
}

export const followPage = async (dalInstance: DataAccessLayer, pageId: string, userId: string) => {
  await dalInstance.getModel(PageSubscription).insertIfAbsent(
    { pageId, userId },
    { conflictFields: ['pageId', 'userId'] }
  );
};

export const unfollowPage = async (dalInstance: DataAccessLayer, pageId: string, userId: string) => {
  await dalInstance.getModel(PageSubscription).filterWhere({ pageId, userId }).delete();
};

export const isFollowingPage = async (dalInstance: DataAccessLayer, pageId: string, userId: string) => {
  const subscription = await dalInstance.getModel(PageSubscription).filterWhere({ pageId, userId })
    .select('pageId').first();
  return subscription !== null;
};

export const listPageFollowerUserIds = async (dalInstance: DataAccessLayer, pageId: string) => {
  const subscriptions = await dalInstance.getModel(PageSubscription).filterWhere({ pageId }).select('userId');
  return subscriptions.map(subscription => subscription.userId);
};

/** The pages someone follows, newest first, with their current address and title. */
export const listFollowedPages = async (dalInstance: DataAccessLayer, userId: string): Promise<FollowedPage[]> => {
  const subscriptions = await dalInstance.getModel(PageSubscription)
    .filterWhere({ userId })
    .getJoin({ page: { fields: ['slug', 'title'] } })
    .orderBy('subscribedAt', 'DESC');
  // A subscription to a deleted page has no current page to join.
  return subscriptions.flatMap(({ pageId, page, subscribedAt }) =>
    page ? [{ pageId, slug: page.slug, title: page.title ?? null, subscribedAt }] : []
  );
};
