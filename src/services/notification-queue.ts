import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { DataAccessLayer } from 'rev-dal/lib/data-access-layer';

import NotificationDelivery from '../models/notification-delivery.js';
import NotificationJob from '../models/notification-job.js';

export type NotificationJobStatus = 'pending' | 'processing' | 'processed' | 'failed';

export type NotificationJobRecord<TPayload = Record<string, unknown>> = {
  id: string;
  type: string;
  payload: TPayload;
  status: NotificationJobStatus;
  availableAt: Date;
  lockedAt: Date | null;
  lockToken: string | null;
  attemptCount: number;
  lastError: string | null;
  createdAt: Date;
  processedAt: Date | null;
};

export const enqueueNotificationJob = async <TPayload extends Record<string, unknown>>(
  type: string,
  payload: TPayload,
  options: { availableAt?: Date } = {}
) =>
  NotificationJob.create({
    type,
    payload,
    status: 'pending',
    availableAt: options.availableAt ?? new Date(),
    attemptCount: 0,
    createdAt: new Date(),
  });

const NOTIFICATION_JOB_FIELDS = [
  'id',
  'type',
  'payload',
  'status',
  'availableAt',
  'lockedAt',
  'lockToken',
  'attemptCount',
  'lastError',
  'createdAt',
  'processedAt',
] as const;

export const claimPendingNotificationJobs = async (
  dal: DataAccessLayer,
  limit: number,
  now = new Date(),
  transaction?: PoolClient
) => {
  const lockToken = randomUUID();
  const Jobs = dal.getModel(NotificationJob);
  const { rows } = await Jobs.filterWhere({ status: 'pending', availableAt: Jobs.ops.lte(now) })
    .orderBy('availableAt')
    .orderBy('createdAt')
    .orderBy('id')
    .limit(limit)
    .forUpdate({ skipLocked: true })
    .update(
      { status: 'processing', lockedAt: now, lockToken },
      { returning: NOTIFICATION_JOB_FIELDS, transaction }
    );

  return {
    lockToken,
    jobs: rows.map(
      (row): NotificationJobRecord => ({
        id: row.id as string,
        type: row.type,
        payload: (row.payload as Record<string, unknown> | null) ?? {},
        status: row.status as NotificationJobStatus,
        availableAt: row.availableAt as Date,
        lockedAt: row.lockedAt ?? null,
        lockToken: row.lockToken ?? null,
        attemptCount: Number(row.attemptCount) || 0,
        lastError: row.lastError ?? null,
        createdAt: row.createdAt as Date,
        processedAt: row.processedAt ?? null,
      })
    ),
  };
};

export const resetProcessingNotificationJobs = async (dal: DataAccessLayer, transaction?: PoolClient) => {
  const Jobs = dal.getModel(NotificationJob);
  const result = await Jobs.filterWhere({
    status: 'processing',
    lockedAt: Jobs.ops.neq(null),
  }).update({ status: 'pending', lockedAt: null, lockToken: null }, { transaction });

  return result.rowCount;
};

export const markNotificationJobProcessed = async (jobId: string) => {
  const job = await NotificationJob.filterWhere({ id: jobId }).first();
  if (!job) return;
  job.status = 'processed';
  job.processedAt = new Date();
  job.lockedAt = null;
  job.lockToken = null;
  await job.save();
};

export const markNotificationJobPendingRetry = async (
  jobId: string,
  lastError: string,
  availableAt: Date
) => {
  const job = await NotificationJob.filterWhere({ id: jobId }).first();
  if (!job) return;
  job.status = 'pending';
  job.availableAt = availableAt;
  job.attemptCount = (job.attemptCount ?? 0) + 1;
  job.lastError = lastError;
  job.lockedAt = null;
  job.lockToken = null;
  await job.save();
};

export const markNotificationJobFailed = async (jobId: string, lastError: string) => {
  const job = await NotificationJob.filterWhere({ id: jobId }).first();
  if (!job) return;
  job.status = 'failed';
  job.attemptCount = (job.attemptCount ?? 0) + 1;
  job.lastError = lastError;
  job.lockedAt = null;
  job.lockToken = null;
  await job.save();
};

export const recordNotificationDelivery = async ({
  jobId,
  userId,
  channel,
  status,
  error,
}: {
  jobId: string;
  userId: string;
  channel: string;
  status: string;
  error?: string | null;
}) => {
  const existing = await NotificationDelivery.filterWhere({ jobId, userId, channel }).first();
  if (existing) {
    if (existing.status === 'sent' && status !== 'sent') {
      return existing;
    }
    existing.status = status;
    existing.error = error ?? null;
    existing.attemptedAt = new Date();
    await existing.save();
    return existing;
  }

  return NotificationDelivery.create({
    jobId,
    userId,
    channel,
    status,
    error: error ?? null,
    attemptedAt: new Date(),
  });
};

export const listDeliveredUserIds = async (jobId: string, channel: string) => {
  const deliveries = await NotificationDelivery.filterWhere({
    jobId,
    channel,
    status: 'sent',
  }).run();
  return new Set(deliveries.map(delivery => delivery.userId));
};
