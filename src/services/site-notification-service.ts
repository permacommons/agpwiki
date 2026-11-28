import type { DataAccessLayer } from 'rev-dal/lib/data-access-layer';
import { type ChangeCursor, cursorTimeSql } from '../lib/change-cursor.js';
import { NotFoundError } from '../lib/errors.js';
import { isUuid } from '../lib/uuid.js';
import Notification from '../models/notification.js';
import User from '../models/user.js';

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

const toSiteNotification = (row: Record<string, unknown>): SiteNotification => ({
  id: row.id as string,
  kind: row.kind as string,
  actorUserId: (row.actor_user_id as string | null) ?? null,
  actorName: (row.actor_name as string | null) ?? null,
  url: row.url as string,
  subject: row.subject as string,
  excerpt: (row.excerpt as string | null) ?? null,
  createdAt: row.created_at as Date,
  readAt: (row.read_at as Date | null) ?? null,
});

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

export interface SiteNotificationSince extends SiteNotification {
  cursor: ChangeCursor;
}

/**
 * Someone's notifications after a cursor, oldest first. Stays in SQL because
 * every page, including the last, must return a cursor with Postgres's
 * microseconds; chronologicalFeed() returns no cursor for the last page.
 */
export const listSiteNotificationsAfter = async (
  dal: DataAccessLayer,
  userId: string,
  { after, limit, unreadOnly = false }: { after: ChangeCursor; limit: number; unreadOnly?: boolean }
) => {
  const result = await dal.query(
    `SELECT n.id, n.kind, n.actor_user_id, u.display_name AS actor_name, n.url, n.subject,
            n.excerpt, n.created_at, n.read_at, ${cursorTimeSql('n.created_at')} AS cursor_time
       FROM ${Notification.tableName} n
       LEFT JOIN ${User.tableName} u ON u.id = n.actor_user_id
      WHERE n.user_id = $1
        AND (n.created_at, n.id) > ($2::timestamptz, $3::uuid)
        AND ($4::boolean = false OR n.read_at IS NULL)
      ORDER BY n.created_at, n.id
      LIMIT $5`,
    [userId, after.time, after.id, unreadOnly, limit + 1]
  );
  const rows = result.rows as Array<Record<string, unknown>>;
  const notifications: SiteNotificationSince[] = rows.slice(0, limit).map(row => ({
    ...toSiteNotification(row),
    cursor: { time: row.cursor_time as string, id: row.id as string },
  }));
  return { notifications, hasMore: rows.length > limit };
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
