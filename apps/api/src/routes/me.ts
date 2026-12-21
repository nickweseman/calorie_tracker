import { existsSync, readdirSync, readFileSync, statfsSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  activityLevelSchema,
  ageFrom,
  allergenKeySchema,
  bmr,
  createWeightBody,
  dateKey,
  errorResponse,
  goalBody,
  goalsResponse,
  goalTargetsResponse,
  profileBody,
  rangeQuery,
  sexSchema,
  suggestMacroSplit,
  targetCalories,
  tdee,
  toDateKey,
  WEIGHT_GOALS,
  weightEntryResponse,
  withDefaultKinds,
} from '@eats/shared';
import { and, asc, between, desc, eq, lte, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { type AppDeps, getServerVersion, requireUser } from '../app.ts';
import { goals, users, weights } from '../db/schema.ts';
import { goalOf, goalOn } from '../lib/log.ts';
import { freezePastAutoEatenDefaults } from '../lib/planning.ts';
import {
  canonicalWeightIds,
  pickCanonicalWeights,
  toWeightEntry,
  upsertWeight,
} from '../lib/weights.ts';
import { listGrants, revokeGrant } from '../lib/oauth.ts';
import {
  createToken,
  generatePassphrase,
  listTokens,
  revokeToken,
  secretProblem,
} from '../lib/tokens.ts';

const profileShape = z.object({
  sex: sexSchema.nullable(),
  birthDate: dateKey.nullable(),
  heightCm: z.number().nullable(),
  activityLevel: activityLevelSchema.nullable(),
  targetWeightKg: z.number().nullable(),
  useOff: z.boolean(),
  useOffBarcode: z.boolean(),
  useUsda: z.boolean(),
  useFatsecret: z.boolean(),
  agentHistory: z.boolean(),
  defaultsAutoEaten: z.boolean(),
  avoidAllergens: z.array(allergenKeySchema),
  scaleMinLb: z.number().nullable(),
  scaleMaxLb: z.number().nullable(),
});

export const meRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { db } = deps;
  const r = app.withTypeProvider<ZodTypeProvider>();

  /* ----------------------------------------------------------- profile --- */

  r.get('/profile', { schema: { response: { 200: profileShape } } }, async (req) => {
    const user = await requireUser(req);
    const [row] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
    if (!row) throw new Error('session user missing from users table');
    return {
      sex: row.sex,
      birthDate: row.birthDate,
      heightCm: row.heightCm,
      activityLevel: row.activityLevel,
      targetWeightKg: row.targetWeightKg,
      useOff: row.useOff,
      useOffBarcode: row.useOffBarcode,
      useUsda: row.useUsda,
      useFatsecret: row.useFatsecret,
      agentHistory: row.agentHistory,
      defaultsAutoEaten: row.defaultsAutoEaten,
      avoidAllergens: row.avoidAllergens ?? [],
      scaleMinLb: row.scaleMinLb ?? null,
      scaleMaxLb: row.scaleMaxLb ?? null,
    };
  });

  r.put(
    '/profile',
    { schema: { body: profileBody, response: { 200: profileShape, 400: errorResponse } } },
    async (req, reply) => {
      const user = await requireUser(req);
      const [before] = await db
        .select({
          defaultsAutoEaten: users.defaultsAutoEaten,
          scaleMinLb: users.scaleMinLb,
          scaleMaxLb: users.scaleMaxLb,
        })
        .from(users)
        .where(eq(users.id, user.id))
        .limit(1);

      // Validate partial scale window updates against existing stored values.
      if (req.body.scaleMinLb !== undefined || req.body.scaleMaxLb !== undefined) {
        const effMin =
          req.body.scaleMinLb !== undefined
            ? req.body.scaleMinLb
            : (before?.scaleMinLb ?? null);
        const effMax =
          req.body.scaleMaxLb !== undefined
            ? req.body.scaleMaxLb
            : (before?.scaleMaxLb ?? null);
        if ((effMin === null) !== (effMax === null)) {
          return reply
            .status(400)
            .send({ error: 'Set both scale min and max, or leave both blank.' });
        }
        if (effMin !== null && effMax !== null && effMin >= effMax) {
          return reply
            .status(400)
            .send({ error: 'Scale min weight must be less than scale max weight.' });
        }
      }

      // Turning auto-eaten defaults OFF applies from today onward: materialize
      // past un-overridden days as eaten so history never disappears retroactively.
      if (before?.defaultsAutoEaten === true && req.body.defaultsAutoEaten === false) {
        await freezePastAutoEatenDefaults(db, user.id);
      }

      const [row] = await db
        .update(users)
        .set(req.body)
        .where(eq(users.id, user.id))
        .returning();
      if (!row) throw new Error('profile update returned no row');
      return {
        sex: row.sex,
        birthDate: row.birthDate,
        heightCm: row.heightCm,
        activityLevel: row.activityLevel,
        targetWeightKg: row.targetWeightKg,
        useOff: row.useOff,
        useOffBarcode: row.useOffBarcode,
        useUsda: row.useUsda,
        useFatsecret: row.useFatsecret,
        agentHistory: row.agentHistory,
        defaultsAutoEaten: row.defaultsAutoEaten,
        avoidAllergens: row.avoidAllergens ?? [],
        scaleMinLb: row.scaleMinLb ?? null,
        scaleMaxLb: row.scaleMaxLb ?? null,
      };
    },
  );

  /* ------------------------------------------------------------- goals --- */

  r.get(
    '/goals',
    { schema: { response: { 200: goalsResponse.nullable() } } },
    async (req) => {
      const user = await requireUser(req);
      const row = await goalOn(db, user.id, toDateKey());
      return row ? goalOf(row) : null;
    },
  );

  r.put(
    '/goals',
    { schema: { body: goalBody, response: { 200: goalsResponse } } },
    async (req) => {
      const user = await requireUser(req);
      const effectiveFrom = req.body.effectiveFrom ?? toDateKey();
      const targets = withDefaultKinds(req.body.targets);
      const values = {
        userId: user.id,
        effectiveFrom,
        targets,
        origin: 'web' as const,
      };

      // Goals are append-only by date, but setting one twice in a day is an
      // edit of today's target, not a second historical row.
      const [row] = await db
        .insert(goals)
        .values(values)
        .onConflictDoUpdate({
          target: [goals.userId, goals.effectiveFrom],
          set: { targets, origin: values.origin },
        })
        .returning();
      if (!row) throw new Error('goal upsert returned no row');
      return goalOf(row);
    },
  );

  /* -------------------------------------------------------------- tdee --- */

  r.get(
    '/tdee',
    {
      schema: {
        // Goal and rate are query parameters rather than stored settings: this
        // endpoint only ever advises, and what it advises should change as you
        // move the controls without writing anything down.
        querystring: z.object({
          goal: z.enum(WEIGHT_GOALS).default('maintain'),
          kgPerWeek: z.coerce.number().min(0).max(1).default(0.5),
        }),
        response: {
          200: z.object({
            tdee: z.number(),
            bmr: z.number(),
            weightKg: z.number(),
            /** What to eat for the requested goal. */
            calories: z.number(),
            dailyDelta: z.number(),
            /** True when the rate was clamped to keep intake above resting. */
            limited: z.boolean(),
            /** A goal to start from: calories, fat, carbs, protein, default kinds. */
            suggested: goalTargetsResponse,
          }),
          409: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const [profile] = await db
        .select()
        .from(users)
        .where(eq(users.id, user.id))
        .limit(1);
      const [latestDateRow] = await db
        .select({ measuredOn: weights.measuredOn })
        .from(weights)
        .where(eq(weights.userId, user.id))
        .orderBy(desc(weights.measuredOn))
        .limit(1);
      const latestDayRows = latestDateRow
        ? await db
            .select()
            .from(weights)
            .where(
              and(
                eq(weights.userId, user.id),
                eq(weights.measuredOn, latestDateRow.measuredOn),
              ),
            )
        : [];
      const latestWeight = pickCanonicalWeights(latestDayRows)[0];

      // Every input is required; guessing any of them would produce a number
      // that looks authoritative and isn't.
      const missing: string[] = [];
      if (!profile?.sex) missing.push('sex');
      if (!profile?.birthDate) missing.push('date of birth');
      if (!profile?.heightCm) missing.push('height');
      if (!profile?.activityLevel) missing.push('activity level');
      if (!latestWeight) missing.push('a weight entry');
      if (missing.length > 0 || !profile || !latestWeight) {
        return reply.status(409).send({
          error: `Add ${missing.join(', ')} to estimate your daily energy use.`,
        });
      }

      const body = {
        sex: profile.sex!,
        weightKg: latestWeight.weightKg,
        heightCm: profile.heightCm!,
        ageYears: ageFrom(profile.birthDate!),
      };
      const maintenance = tdee({
        ...body,
        activityLevel: profile.activityLevel!,
      });
      const resting = bmr(body);

      const { goal, kgPerWeek } = req.query;
      const target = targetCalories({
        tdee: maintenance,
        goal,
        kgPerWeek,
        bmr: resting,
      });

      return {
        tdee: maintenance,
        bmr: resting,
        weightKg: latestWeight.weightKg,
        calories: target.calories,
        dailyDelta: target.dailyDelta,
        limited: target.limited,
        suggested: withDefaultKinds({
          kcal: { amount: target.calories },
          ...Object.fromEntries(
            Object.entries(
              suggestMacroSplit({
                calories: target.calories,
                weightKg: latestWeight.weightKg,
                goal,
              }),
            ).map(([k, amount]) => [k, { amount }]),
          ),
        }),
      };
    },
  );

  /* ------------------------------------------------------ agent tokens --- */

  const tokenShape = z.object({
    id: z.string(),
    name: z.string(),
    hint: z.string(),
    lastUsedAt: z.string().nullable(),
    createdAt: z.string(),
  });

  r.get(
    '/tokens',
    { schema: { response: { 200: z.array(tokenShape) } } },
    async (req) => {
      const user = await requireUser(req);
      const rows = await listTokens(db, user.id);
      return rows.map((t) => ({
        id: t.id,
        name: t.name,
        hint: t.hint,
        lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
        createdAt: t.createdAt.toISOString(),
      }));
    },
  );

  // A phrase to hand to an agent, for when you would rather not think one up.
  r.get(
    '/tokens/suggestion',
    { schema: { response: { 200: z.object({ secret: z.string() }) } } },
    async (req) => {
      await requireUser(req);
      return { secret: generatePassphrase() };
    },
  );

  r.post(
    '/tokens',
    {
      schema: {
        body: z.object({
          name: z.string().min(1).max(60),
          secret: z.string().min(1).max(200),
        }),
        response: {
          200: z.object({ id: z.string(), secret: z.string() }),
          400: errorResponse,
        },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const secret = req.body.secret.trim();
      const problem = secretProblem(secret);
      if (problem) return reply.status(400).send({ error: problem });

      const { id } = await createToken(db, user.id, req.body.name.trim(), secret);
      // Echoed back so the UI can show what was saved; the phrase itself is
      // the user's to keep, and only its argon2 digest is stored.
      return { id, secret };
    },
  );

  /* --------------------------------------------------- connected apps --- */

  const grantShape = z.object({
    clientId: z.string(),
    clientName: z.string(),
    connectedAt: z.string().nullable(),
    lastUsedAt: z.string().nullable(),
  });

  r.get(
    '/connections',
    { schema: { response: { 200: z.array(grantShape) } } },
    async (req) => {
      const user = await requireUser(req);
      const rows = await listGrants(db, user.id);
      return rows.map((g) => ({
        clientId: g.clientId,
        clientName: g.clientName,
        connectedAt: g.connectedAt?.toISOString() ?? null,
        lastUsedAt: g.lastUsedAt?.toISOString() ?? null,
      }));
    },
  );

  r.delete(
    '/connections/:clientId',
    {
      schema: {
        params: z.object({ clientId: z.uuid() }),
        response: { 200: z.object({ ok: z.boolean() }), 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const revoked = await revokeGrant(db, user.id, req.params.clientId);
      if (revoked === 0) {
        return reply.status(404).send({ error: 'Not connected.' });
      }
      return { ok: true };
    },
  );

  r.delete(
    '/tokens/:id',
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        response: { 200: z.object({ ok: z.boolean() }), 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const revoked = await revokeToken(db, user.id, req.params.id);
      if (revoked.length === 0) {
        return reply.status(404).send({ error: 'No such token.' });
      }
      return { ok: true };
    },
  );

  /* ----------------------------------------------------------- weights --- */

  r.get(
    '/weights/latest',
    {
      schema: {
        response: {
          200: z.object({
            latestMeasuredOn: dateKey.nullable(),
            latestScaleMeasuredOn: dateKey.nullable(),
          }),
        },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      const today = toDateKey();
      const [[anyRow], [scaleRow]] = await Promise.all([
        db
          .select({ measuredOn: weights.measuredOn })
          .from(weights)
          .where(and(eq(weights.userId, user.id), lte(weights.measuredOn, today)))
          .orderBy(desc(weights.measuredOn))
          .limit(1),
        db
          .select({ measuredOn: weights.measuredOn })
          .from(weights)
          .where(
            and(
              eq(weights.userId, user.id),
              eq(weights.origin, 'scale'),
              lte(weights.measuredOn, today),
            ),
          )
          .orderBy(desc(weights.measuredOn))
          .limit(1),
      ]);
      return {
        latestMeasuredOn: anyRow?.measuredOn ?? null,
        latestScaleMeasuredOn: scaleRow?.measuredOn ?? null,
      };
    },
  );

  r.get(
    '/weights',
    {
      schema: {
        querystring: rangeQuery.extend({
          all: z.enum(['true', 'false']).optional(),
        }),
        response: { 200: z.array(weightEntryResponse) },
      },
    },
    async (req) => {
      const user = await requireUser(req);
      const rows = await db
        .select()
        .from(weights)
        .where(
          and(
            eq(weights.userId, user.id),
            between(weights.measuredOn, req.query.from, req.query.to),
          ),
        )
        .orderBy(asc(weights.measuredOn), asc(weights.measuredAt));

      if (req.query.all === 'true') {
        const canonical = canonicalWeightIds(rows);
        return [...rows]
          .sort(
            (a, b) =>
              b.measuredOn.localeCompare(a.measuredOn) ||
              b.measuredAt.getTime() - a.measuredAt.getTime(),
          )
          .map((r) => toWeightEntry(r, canonical.has(r.id)));
      }
      return pickCanonicalWeights(rows).map((r) => toWeightEntry(r, true));
    },
  );

  r.post(
    '/weights',
    {
      schema: {
        body: createWeightBody,
        response: { 200: weightEntryResponse, 400: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      if (req.body.measuredOn && req.body.measuredOn > toDateKey()) {
        return reply
          .status(400)
          .send({ error: "Can't log a weight for a future date." });
      }
      return upsertWeight(db, user.id, req.body, 'web');
    },
  );

  r.delete(
    '/weights/id/:id',
    {
      schema: {
        params: z.object({ id: z.uuid() }),
        response: { 200: z.object({ ok: z.boolean() }), 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const deleted = await db
        .delete(weights)
        .where(and(eq(weights.userId, user.id), eq(weights.id, req.params.id)))
        .returning({ id: weights.id });
      if (deleted.length === 0) {
        return reply.status(404).send({ error: 'No such weigh-in.' });
      }
      return { ok: true };
    },
  );

  r.delete(
    '/weights/:date',
    {
      schema: {
        params: z.object({ date: dateKey }),
        response: { 200: z.object({ ok: z.boolean() }), 404: errorResponse },
      },
    },
    async (req, reply) => {
      const user = await requireUser(req);
      const deleted = await db
        .delete(weights)
        .where(
          and(eq(weights.userId, user.id), eq(weights.measuredOn, req.params.date)),
        )
        .returning({ id: weights.id });
      if (deleted.length === 0) {
        return reply.status(404).send({ error: 'No weight recorded on that date.' });
      }
      return { ok: true };
    },
  );

  /** System & ops health snapshot for Settings -> System status (Phase 14 WS7). */
  r.get('/ops/status', async (req) => {
    const user = await requireUser(req);
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

    let dbOk = false;
    try {
      await db.execute(sql`select 1`);
      dbOk = true;
    } catch {
      dbOk = false;
    }

    const [latestScale] = await db
      .select({ measuredAt: weights.measuredAt, weightKg: weights.weightKg })
      .from(weights)
      .where(and(eq(weights.userId, user.id), eq(weights.origin, 'scale')))
      .orderBy(desc(weights.measuredAt))
      .limit(1);

    let lastBackup: { filename: string; ageHours: number; sizeKb: number } | null = null;
    try {
      const backupsDir = deps.env.BACKUPS_DIR ? resolve(deps.env.BACKUPS_DIR) : resolve(repoRoot, 'backups');
      if (existsSync(backupsDir)) {
        const dumps = readdirSync(backupsDir)
          .filter((f) => f.endsWith('.dump'))
          .map((f) => {
            const st = statSync(resolve(backupsDir, f));
            return { filename: f, mtimeMs: st.mtimeMs, size: st.size };
          })
          .sort((a, b) => b.mtimeMs - a.mtimeMs);
        if (dumps[0]) {
          lastBackup = {
            filename: dumps[0].filename,
            ageHours: Math.round(((Date.now() - dumps[0].mtimeMs) / 3_600_000) * 10) / 10,
            sizeKb: Math.round(dumps[0].size / 1024),
          };
        }
      }
    } catch {
      // ignore fs errors
    }

    let listenerHeartbeat: {
      updatedAt: string;
      ageMinutes: number;
      status: string;
      lastError: string | null;
    } | null = null;
    try {
      const capturesDir = deps.env.CAPTURES_DIR
        ? resolve(deps.env.CAPTURES_DIR)
        : resolve(repoRoot, 'captures');
      const hbPath = resolve(capturesDir, 'scale-heartbeat.json');
      if (existsSync(hbPath)) {
        const parsed = JSON.parse(readFileSync(hbPath, 'utf8')) as {
          updatedAt?: string;
          status?: string;
          lastError?: string;
        };
        const ts = parsed.updatedAt ? Date.parse(parsed.updatedAt) : statSync(hbPath).mtimeMs;
        listenerHeartbeat = {
          updatedAt: parsed.updatedAt ?? new Date(ts).toISOString(),
          ageMinutes: Math.max(0, Math.round((Date.now() - ts) / 60_000)),
          status: parsed.status ?? 'ok',
          lastError: parsed.lastError ?? null,
        };
      }
    } catch {
      // ignore parse errors
    }

    let diskFreeGb: number | null = null;
    try {
      const sf = statfsSync(repoRoot);
      diskFreeGb = Math.round(((sf.bavail * sf.bsize) / (1024 ** 3)) * 10) / 10;
    } catch {
      diskFreeGb = null;
    }

    const fsStatus = deps.fatsecret ? deps.fatsecret.status() : null;
    const ipBlocked = Boolean(fsStatus?.lastError && /21|invalid ip/i.test(fsStatus.lastError));

    const ver = getServerVersion();
    return {
      serverVersion: `${ver.version} (${ver.commit})`,
      uptimeSec: Math.round(process.uptime()),
      dbOk,
      fatsecret: fsStatus
        ? {
            edition: fsStatus.edition,
            ipBlocked,
            lastError: fsStatus.lastError,
          }
        : { edition: 'disabled', ipBlocked: false, lastError: null },
      usdaConfigured: Boolean(deps.usda),
      labelReader: {
        enabled: Boolean(deps.labelReader),
        provider: deps.labelReader?.provider ?? null,
      },
      lastBackup,
      lastScaleReading: latestScale
        ? {
            measuredAt: latestScale.measuredAt.toISOString(),
            ageHours:
              Math.round(((Date.now() - latestScale.measuredAt.getTime()) / 3_600_000) * 10) / 10,
          }
        : null,
      listenerHeartbeat,
      diskFreeGb,
    };
  });
};
