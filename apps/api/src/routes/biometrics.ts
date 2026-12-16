import {
  biometricEntryResponse,
  computeCaliperBodyFat,
  dateKey,
  daysBetween,
  errorResponse,
  rangeQuery,
  toDateKey,
  upsertBiometricBody,
  type BiometricEntryResponse,
  type CaliperMethod,
} from '@eats/shared';
import { and, asc, between, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { type AppDeps, requireUser } from '../app.ts';
import { biometrics, users } from '../db/schema.ts';
import { MAX_SUMMARY_DAYS, normalizeNote } from '../lib/log.ts';

function ageOnDate(birthDate: string | null, onDate: string): number {
  if (!birthDate) return 35;
  const [by, bm, bd] = birthDate.split('-').map(Number) as [number, number, number];
  const [oy, om, od] = onDate.split('-').map(Number) as [number, number, number];
  let age = oy - by;
  if (om < bm || (om === bm && od < bd)) age -= 1;
  return Math.max(18, Math.min(90, age));
}

function toBiometricResponse(
  row: typeof biometrics.$inferSelect,
  birthDate: string | null,
): BiometricEntryResponse {
  const method = (row.caliperMethod as CaliperMethod | null) ?? null;
  const recomputed =
    method !== null
      ? computeCaliperBodyFat({
          method,
          ageYears: ageOnDate(birthDate, row.measuredOn),
          suprailiacMm: row.caliperSuprailiacMm,
          chestMm: row.caliperChestMm,
          abdomenMm: row.caliperAbdomenMm,
          thighMm: row.caliperThighMm,
        })
      : null;

  return {
    id: row.id,
    measuredOn: row.measuredOn,
    measuredAt: row.measuredAt.toISOString(),
    waistCm: row.waistCm,
    caliperMethod: method,
    caliperSuprailiacMm: row.caliperSuprailiacMm,
    caliperChestMm: row.caliperChestMm,
    caliperAbdomenMm: row.caliperAbdomenMm,
    caliperThighMm: row.caliperThighMm,
    caliperBodyFatPct: recomputed ?? row.caliperBodyFatPct,
    note: row.note ?? null,
    origin: row.origin,
  };
}

/**
 * App-only waist circumference and caliper skinfold measurements (Phase 12).
 * Never exported to or imported from Apple Health.
 */
export const biometricsRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db } = deps;
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get(
    '/',
    {
      schema: {
        querystring: rangeQuery.partial(),
        response: {
          200: z.array(biometricEntryResponse),
          400: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const today = toDateKey();
      const from = req.query.from ?? '2000-01-01';
      const to = req.query.to ?? today;
      if (from > to) {
        return reply.status(400).send({ error: '`from` must not be after `to`.' });
      }
      if (req.query.from && req.query.to && daysBetween(from, to) > MAX_SUMMARY_DAYS * 3) {
        return reply.status(400).send({ error: 'Date range is too long.' });
      }

      const [[profile], rows] = await Promise.all([
        db
          .select({ birthDate: users.birthDate })
          .from(users)
          .where(eq(users.id, user.id))
          .limit(1),
        db
          .select()
          .from(biometrics)
          .where(
            and(
              eq(biometrics.userId, user.id),
              between(biometrics.measuredOn, from, to),
            ),
          )
          .orderBy(asc(biometrics.measuredOn)),
      ]);

      const birthDate = profile?.birthDate ?? null;
      return rows.map((row) => toBiometricResponse(row, birthDate));
    },
  );

  r.post(
    '/',
    {
      schema: {
        body: upsertBiometricBody,
        response: { 200: biometricEntryResponse },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      const b = req.body;
      const [[profile], [existing]] = await Promise.all([
        db
          .select({ birthDate: users.birthDate })
          .from(users)
          .where(eq(users.id, user.id))
          .limit(1),
        db
          .select()
          .from(biometrics)
          .where(
            and(
              eq(biometrics.userId, user.id),
              eq(biometrics.measuredOn, b.measuredOn),
            ),
          )
          .limit(1),
      ]);

      const birthDate = profile?.birthDate ?? null;
      const waistCm = b.waistCm !== undefined ? b.waistCm : (existing?.waistCm ?? null);
      const caliperMethod =
        b.caliperMethod !== undefined
          ? b.caliperMethod
          : ((existing?.caliperMethod as CaliperMethod | null) ?? null);
      const caliperSuprailiacMm =
        b.caliperSuprailiacMm !== undefined
          ? b.caliperSuprailiacMm
          : (existing?.caliperSuprailiacMm ?? null);
      const caliperChestMm =
        b.caliperChestMm !== undefined
          ? b.caliperChestMm
          : (existing?.caliperChestMm ?? null);
      const caliperAbdomenMm =
        b.caliperAbdomenMm !== undefined
          ? b.caliperAbdomenMm
          : (existing?.caliperAbdomenMm ?? null);
      const caliperThighMm =
        b.caliperThighMm !== undefined
          ? b.caliperThighMm
          : (existing?.caliperThighMm ?? null);
      const note =
        b.note !== undefined ? normalizeNote(b.note) : (existing?.note ?? null);

      const caliperBodyFatPct =
        caliperMethod !== null
          ? computeCaliperBodyFat({
              method: caliperMethod,
              ageYears: ageOnDate(birthDate, b.measuredOn),
              suprailiacMm: caliperSuprailiacMm,
              chestMm: caliperChestMm,
              abdomenMm: caliperAbdomenMm,
              thighMm: caliperThighMm,
            })
          : null;

      const now = new Date();
      const [row] = await db
        .insert(biometrics)
        .values({
          userId: user.id,
          measuredOn: b.measuredOn,
          measuredAt: now,
          waistCm,
          caliperMethod,
          caliperSuprailiacMm,
          caliperChestMm,
          caliperAbdomenMm,
          caliperThighMm,
          caliperBodyFatPct,
          note,
          origin: 'web',
        })
        .onConflictDoUpdate({
          target: [biometrics.userId, biometrics.measuredOn],
          set: {
            measuredAt: now,
            waistCm,
            caliperMethod,
            caliperSuprailiacMm,
            caliperChestMm,
            caliperAbdomenMm,
            caliperThighMm,
            caliperBodyFatPct,
            note,
            origin: 'web',
          },
        })
        .returning();
      if (!row) throw new Error('biometric upsert returned no row');
      return toBiometricResponse(row, birthDate);
    },
  );

  r.delete(
    '/:date',
    {
      schema: {
        params: z.object({ date: dateKey }),
        response: { 200: z.object({ ok: z.boolean() }), 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const deleted = await db
        .delete(biometrics)
        .where(
          and(
            eq(biometrics.userId, user.id),
            eq(biometrics.measuredOn, req.params.date),
          ),
        )
        .returning({ id: biometrics.id });
      if (deleted.length === 0) {
        return reply.status(404).send({ error: 'No biometric entry on that date.' });
      }
      return { ok: true };
    },
  );
};
