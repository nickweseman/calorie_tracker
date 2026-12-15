import {
  dateKey,
  daysBetween,
  errorResponse,
  healthExportResponse,
  healthMetricEntryResponse,
  historyImportBody,
  historyImportResponse,
  rangeQuery,
  toDateKey,
} from '@eats/shared';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { type AppDeps, requireUser } from '../app.ts';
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
