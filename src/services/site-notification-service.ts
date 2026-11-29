import type { DataAccessLayer } from 'rev-dal/lib/data-access-layer';
import { type ChangeCursor, toCursorTime } from '../lib/change-cursor.js';
import { NotFoundError } from '../lib/errors.js';
import { isUuid } from '../lib/uuid.js';
import type { UserInstance } from '../models/manifests/user.js';
import Notification from '../models/notification.js';

export interface SiteNotification {
  id: string;
  kind: string;
  actorUserId: string | null;
  actorName: string | null;
  url: string;
  subject: string;
  excerpt: string | null;
  createdAt: Date;
  readAt: Date | null;
}

export interface SiteNotificationInput {
  userId: string;
  kind: string;
  actorUserId?: string | null;
  url: string;
  subject: string;
  excerpt?: string | null;
  jobId?: string | null;
}

const selectWithActor = async (query: ReturnType<typeof Notification.filterWhere>) => {
  const rows = await query.selectRelated({
    fields: ['id', 'kind', 'actorUserId', 'url', 'subject', 'excerpt', 'createdAt', 'readAt'],
    relations: { actor: { fields: ['displayName'] } },
  });
  return rows.map(
    ({ actor, ...row }): SiteNotification => ({
      id: row.id as string,
      kind: row.kind,
      actorUserId: row.actorUserId ?? null,
      actorName: actor?.displayName ?? null,
      url: row.url,
      subject: row.subject,
      excerpt: row.excerpt ?? null,
      createdAt: row.createdAt as Date,
      readAt: row.readAt ?? null,
    })
  );
};

/** Notification links stay on the site: only local paths are stored. */
const ensureLocalPath = (url: string) => (url.startsWith('/') && !url.startsWith('//') ? url : '/');

export const createSiteNotification = async (
  dal: DataAccessLayer,
  input: SiteNotificationInput
): Promise<string> => {
  const notification = await dal.getModel(Notification).create({
    userId: input.userId,
    kind: input.kind,
    actorUserId: input.actorUserId ?? null,
    url: ensureLocalPath(input.url),
    subject: input.subject,
    excerpt: input.excerpt ?? null,
    jobId: input.jobId ?? null,
  });
  return notification.id as string;
};

export const countUnreadNotifications = (dal: DataAccessLayer, userId: string) =>
  dal.getModel(Notification).filterWhere({ userId, readAt: null }).count();

export const countSiteNotifications = (dal: DataAccessLayer, userId: string) =>
  dal.getModel(Notification).filterWhere({ userId }).count();

export const findLatestUnreadNotification = async (dal: DataAccessLayer, userId: string) => {
  const [latest] = await selectWithActor(
    dal
      .getModel(Notification)
      .filterWhere({ userId, readAt: null })
      .orderBy('createdAt', 'DESC')
      .orderBy('id', 'DESC')
      .limit(1)
  );
  return latest ?? null;
};

export const listSiteNotifications = (
  dal: DataAccessLayer,
  userId: string,
  { limit = 50, offset = 0 }: { limit?: number; offset?: number } = {}
) =>
  selectWithActor(
    dal
      .getModel(Notification)
      .filterWhere({ userId })
      .orderBy('createdAt', 'DESC')
      .orderBy('id', 'DESC')
      .limit(Math.min(Math.max(limit, 1), 200))
      .offset(Math.max(offset, 0))
  );

/** Mark one notification as read and return where it points. */
export const openSiteNotification = async (dal: DataAccessLayer, userId: string, id: string) => {
  if (!isUuid(id)) throw new NotFoundError('Notification not found.', { id });
  const Notifications = dal.getModel(Notification);
  const { rows } = await Notifications.filterWhere({ id, userId, readAt: null }).update(
    { readAt: new Date() },
    { returning: ['url'] }
  );
  const url = rows[0]?.url ?? (await Notifications.filterWhere({ id, userId }).first())?.url;
  if (!url) throw new NotFoundError('Notification not found.', { id });
  return url;
};

export const markSiteNotificationsRead = async (dal: DataAccessLayer, userId: string, id?: string) => {
  // A malformed ID matches no notification. It must not fall through to
  // "mark all as read", which is what a missing ID means.
  if (id !== undefined && !isUuid(id)) return 0;
  const { rowCount } = await dal
    .getModel(Notification)
    .filterWhere({ userId, readAt: null, ...(id ? { id } : {}) })
    .update({ readAt: new Date() });
  return rowCount;
};

/** Someone's notifications after a cursor, oldest first. */
export const listSiteNotificationsAfter = async (
  dal: DataAccessLayer,
  userId: string,
  { after, limit, unreadOnly = false }: { after: ChangeCursor; limit: number; unreadOnly?: boolean }
) => {
  const page = await dal
    .getModel(Notification)
    .filterWhere({ userId, ...(unreadOnly ? { readAt: null } : {}) })
    .getJoin({ actor: {} })
    .chronologicalFeed({
      cursorField: 'createdAt',
      tieBreaker: 'id',
      direction: 'ASC',
      limit,
      cursor: { timestamp: after.time, tieBreaker: after.id },
    });
  const notifications: SiteNotification[] = page.rows.map(row => ({
    id: row.id as string,
    kind: row.kind,
    actorUserId: row.actorUserId ?? null,
    actorName: (row.actor as UserInstance | null | undefined)?.displayName ?? null,
    url: row.url,
    subject: row.subject,
    excerpt: row.excerpt ?? null,
    createdAt: row.createdAt as Date,
    readAt: row.readAt ?? null,
  }));
  const cursor: ChangeCursor | null = page.lastCursor
    ? { time: toCursorTime(page.lastCursor.timestamp), id: page.lastCursor.tieBreaker }
    : null;
  return { notifications, hasMore: page.hasMore, cursor };
};

/** Mark some of someone's notifications as read; IDs that are not theirs are skipped. */
export const markSiteNotificationsReadByIds = async (dal: DataAccessLayer, userId: string, ids: string[]) => {
  const [first, ...rest] = ids.filter(isUuid);
  if (!first) return 0;
  const Notifications = dal.getModel(Notification);
  const { rowCount } = await Notifications.filterWhere({
    id: Notifications.ops.in([first, ...rest]),
    userId,
    readAt: null,
  }).update({ readAt: new Date() });
  return rowCount;
};
