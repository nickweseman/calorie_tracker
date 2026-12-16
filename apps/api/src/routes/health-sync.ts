import {
  addDays,
  dateKey,
  daysBetween,
  errorResponse,
  healthExportResponse,
  healthMetricEntryResponse,
  healthSyncStatusResponse,
  historyImportBody,
  historyImportResponse,
  rangeQuery,
  toDateKey,
} from '@eats/shared';
import { and, desc, eq, gte, isNull, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { type AppDeps, requireUser } from '../app.ts';
import { apiTokens, healthMetrics, users, weights } from '../db/schema.ts';
import {
  buildHealthExport,
  getHealthMetrics,
  importWeightHistory,
} from '../lib/apple-health.ts';
import { MAX_SUMMARY_DAYS } from '../lib/log.ts';

/**
 * Web-session endpoints for Apple Health sync preview, inbound activity/recovery
 * metrics on Trends, and one-time VeSync / Apple Health weight history import.
 */
export const healthSyncRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db } = deps;
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/status',
    {
      schema: {
        response: { 200: healthSyncStatusResponse },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      const since = addDays(toDateKey(), -30);
      const [[userRow], [latestMetric], [latestWeight], tokenRows, [countRow]] = await Promise.all([
        db
          .select({ lastHealthExportAt: users.lastHealthExportAt })
          .from(users)
          .where(eq(users.id, user.id))
          .limit(1),
        db
          .select({ createdAt: healthMetrics.createdAt })
          .from(healthMetrics)
          .where(eq(healthMetrics.userId, user.id))
          .orderBy(desc(healthMetrics.createdAt))
          .limit(1),
        db
          .select({ createdAt: weights.createdAt })
          .from(weights)
          .where(and(eq(weights.userId, user.id), eq(weights.origin, 'apple_health')))
          .orderBy(desc(weights.createdAt))
          .limit(1),
        db
          .select({ lastUsedAt: apiTokens.lastUsedAt })
          .from(apiTokens)
          .where(and(eq(apiTokens.userId, user.id), isNull(apiTokens.revokedAt)))
          .orderBy(desc(apiTokens.lastUsedAt)),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(healthMetrics)
          .where(and(eq(healthMetrics.userId, user.id), gte(healthMetrics.measuredOn, since))),
      ]);
      const latestAuth = tokenRows.find((t) => t.lastUsedAt !== null)?.lastUsedAt ?? null;
      return {
        lastExportAt: userRow?.lastHealthExportAt?.toISOString() ?? null,
        lastMetricSyncAt: latestMetric?.createdAt.toISOString() ?? null,
        lastWeightImportAt: latestWeight?.createdAt.toISOString() ?? null,
        lastShortcutAuthAt: latestAuth?.toISOString() ?? null,
        hasApiToken: tokenRows.length > 0,
        metricCount30d: countRow?.count ?? 0,
      };
    },
  );

  r.get(
    '/metrics',
    {
      schema: {
        querystring: rangeQuery,
        response: {
          200: z.array(healthMetricEntryResponse),
          400: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const { from, to } = req.query;
      if (from > to) {
        return reply.status(400).send({ error: '`from` must not be after `to`.' });
      }
      if (daysBetween(from, to) > MAX_SUMMARY_DAYS) {
        return reply
          .status(400)
          .send({ error: `Range is longer than ${MAX_SUMMARY_DAYS} days.` });
      }
      return getHealthMetrics(db, user.id, from, to);
    },
  );

  r.get(
    '/export',
    {
      schema: {
        querystring: z.object({
          date: dateKey.optional(),
          from: dateKey.optional(),
          to: dateKey.optional(),
        }),
        response: { 200: healthExportResponse, 400: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const today = toDateKey();
      const from = req.query.date ?? req.query.from ?? today;
      const to = req.query.date ?? req.query.to ?? from;
      if (from > to) {
        return reply.status(400).send({ error: '`from` must not be after `to`.' });
      }
      if (daysBetween(from, to) > 90) {
        return reply.status(400).send({ error: 'Export range cannot exceed 90 days.' });
      }
      return buildHealthExport(db, user.id, from, to);
    },
  );

  r.post(
    '/import-history',
    {
      bodyLimit: 14 * 1024 * 1024,
      schema: {
        body: historyImportBody,
        response: {
          200: historyImportResponse,
          400: errorResponse,
        },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      return importWeightHistory(db, user.id, req.body);
    },
  );
};
